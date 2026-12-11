import { createHmac, timingSafeEqual } from "crypto";
import { getPack, SUBSCRIPTION_PLANS, SUB_REF_PREFIX, USD_REF_PREFIX, type PlanId } from "./packs";
import { creditFromTransaction, type CreditOutcome } from "./credit.server";
import { isTransientKorapayError, korapayProvider } from "./adapters/korapay.server";
import { getProvider } from "./registry.server";
import { isFinalFailure } from "../pending-payment";
import type { PaymentProvider, PaymentProviderId, TransactionStatus, WebhookRequest } from "./types";

export type PaymentIntentKind = "subscription" | "topup" | "usd_deposit";
export type PaymentIntentStatus = "pending" | "confirming" | "confirmed" | "failed" | "expired";

export interface PaymentIntentRecord {
  id: string;
  reference: string;
  user_id: string;
  provider: string;
  kind: PaymentIntentKind;
  plan_id: string | null;
  credits: number | null;
  amount: number;
  currency: string;
  checkout_url: string | null;
  status: PaymentIntentStatus;
  provider_status: string | null;
  attempt_count: number;
  last_checked_at: string | null;
  next_retry_at: string | null;
  last_error: string | null;
  confirmed_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface CreateIntentInput {
  reference: string;
  user_id: string;
  provider: string;
  kind: PaymentIntentKind;
  plan_id?: string | null;
  credits?: number | null;
  amount: number;
  currency: string;
  checkout_url?: string | null;
  expires_at?: string;
}

export interface PaymentIntentStore {
  isAvailable(): Promise<boolean>;
  getByReference(reference: string): Promise<PaymentIntentRecord | null>;
  listUserPending(userId: string, limit?: number): Promise<PaymentIntentRecord[]>;
  listUserRecent(userId: string, limit?: number): Promise<PaymentIntentRecord[]>;
  listDuePending(nowIso: string, limit?: number): Promise<PaymentIntentRecord[]>;
  insertPending(input: CreateIntentInput, nowIso: string): Promise<PaymentIntentRecord | null>;
  updateByReference(
    reference: string,
    patch: Partial<Omit<PaymentIntentRecord, "id" | "reference" | "user_id" | "created_at">>,
  ): Promise<PaymentIntentRecord | null>;
}

export interface RecoveryDeps {
  store: PaymentIntentStore;
  getProvider: (id: string) => PaymentProvider | undefined;
  creditTransaction: (tx: TransactionStatus, opts?: { expectUserId?: string }) => Promise<CreditOutcome>;
  notifyConfirmed?: (intent: PaymentIntentRecord, outcome: CreditOutcome) => Promise<void>;
  now?: () => number;
}

export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;
const BASE_RETRY_SECONDS = 15;
const MAX_RETRY_SECONDS = 300;

export function nextRetryAtIso(nowMs: number, attemptCount: number): string {
  const backoff = Math.min(MAX_RETRY_SECONDS, BASE_RETRY_SECONDS * 2 ** Math.min(Math.max(attemptCount, 0), 4));
  return new Date(nowMs + backoff * 1000).toISOString();
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String((err as any)?.message ?? err ?? "");
  const code = (err as any)?.code;
  return code === "42P01" || code === "PGRST205" || /relation .*payment_intents.* does not exist|schema cache/i.test(msg);
}

export function inferProviderForReference(reference: string, fallbackProvider: PaymentProviderId = "korapay"): PaymentProviderId {
  if (reference.startsWith("ntcrypto_")) return "crypto";
  if (reference.startsWith(USD_REF_PREFIX)) return "paystack";
  return fallbackProvider;
}

/** Fallback intent inference for legacy in-flight checkouts created before `payment_intents`. */
export function inferLegacyIntentInput(reference: string, userId: string, nowMs: number): CreateIntentInput | null {
  if (!reference || !userId) return null;
  const isSub = reference.startsWith(SUB_REF_PREFIX) || reference.startsWith(`${USD_REF_PREFIX}sub_`);
  return {
    reference,
    user_id: userId,
    provider: inferProviderForReference(reference),
    kind: isSub ? "subscription" : "topup",
    plan_id: null,
    credits: null,
    amount: 0,
    currency: reference.startsWith(USD_REF_PREFIX) ? "USD" : "NGN",
    checkout_url: null,
    expires_at: new Date(nowMs + INTENT_TTL_MS).toISOString(),
  };
}

function mergeTxWithIntent(tx: TransactionStatus, intent: PaymentIntentRecord | null): { tx: TransactionStatus; mismatchReason?: string } {
  if (!intent) return { tx };

  const meta = { ...tx.metadata };
  if (meta.user_id && meta.user_id !== intent.user_id) {
    return { tx, mismatchReason: "user_mismatch" };
  }
  if (!meta.user_id) meta.user_id = intent.user_id;

  if (intent.kind === "subscription" && intent.plan_id) {
    if (meta.plan && meta.plan !== intent.plan_id) {
      return { tx, mismatchReason: "plan_mismatch" };
    }
    if (!meta.plan) meta.plan = intent.plan_id;
  }

  if (intent.kind === "topup" && intent.credits != null) {
    if (meta.credits && Number(meta.credits) !== intent.credits) {
      return { tx, mismatchReason: "credits_mismatch" };
    }
    if (!meta.credits) meta.credits = String(intent.credits);
  }

  if (!meta.currency && intent.currency) {
    meta.currency = intent.currency;
  }

  // Re-validate against server catalog if amount was missing on a sparse response only? Never invent amount:
  // creditFromTransaction checks tx.amount when non-null and reads prices from packs.ts.
  return {
    tx: {
      ...tx,
      reference: tx.reference || intent.reference,
      currency: tx.currency ?? intent.currency,
      metadata: meta,
    },
  };
}

export async function recordPendingIntent(deps: RecoveryDeps, input: CreateIntentInput): Promise<PaymentIntentRecord | null> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  try {
    return await deps.store.insertPending(
      {
        ...input,
        expires_at: input.expires_at ?? new Date(nowMs + INTENT_TTL_MS).toISOString(),
      },
      nowIso,
    );
  } catch (err) {
    if (isMissingTableError(err)) {
      console.warn("[payment-recovery] payment_intents table not migrated yet; continuing without server intent row.");
      return null;
    }
    throw err;
  }
}

export interface ReconcileReferenceResult {
  status: PaymentIntentStatus;
  rawStatus: string;
  credited: boolean;
  alreadyConfirmed?: boolean;
  rateLimited?: boolean;
  transientError?: boolean;
  plan?: string;
  credits?: number;
  naira?: number;
  intent: PaymentIntentRecord | null;
}

export async function reconcileReference(
  deps: RecoveryDeps,
  opts: {
    reference: string;
    userId?: string;
    source: "wallet" | "verify" | "webhook" | "cron" | "checkout";
    bypassCooldown?: boolean;
    fallbackProvider?: PaymentProviderId;
  },
): Promise<ReconcileReferenceResult> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let intent: PaymentIntentRecord | null = null;
  let tableAvailable = true;
  try {
    intent = await deps.store.getByReference(opts.reference);
  } catch (err) {
    if (isMissingTableError(err)) {
      tableAvailable = false;
    } else {
      throw err;
    }
  }

  if (intent && opts.userId && intent.user_id !== opts.userId) {
    throw new Error("Reference does not belong to this account");
  }

  if (intent?.status === "confirmed") {
    const planName = intent.plan_id ? SUBSCRIPTION_PLANS[intent.plan_id as PlanId]?.name : undefined;
    return {
      status: "confirmed",
      rawStatus: intent.provider_status ?? "success",
      credited: false,
      alreadyConfirmed: true,
      plan: planName,
      credits: intent.credits ?? 0,
      naira: Number(intent.amount || 0),
      intent,
    };
  }

  const allowExpiredWebhookReverify = opts.source === "webhook";
  if (intent && (intent.status === "failed" || (intent.status === "expired" && !allowExpiredWebhookReverify))) {
    return {
      status: intent.status,
      rawStatus: intent.provider_status ?? intent.status,
      credited: false,
      intent,
    };
  }

  if (!opts.bypassCooldown && intent?.next_retry_at && Date.parse(intent.next_retry_at) > nowMs) {
    return {
      status: intent.status,
      rawStatus: intent.provider_status ?? "pending",
      credited: false,
      rateLimited: true,
      intent,
    };
  }

  const providerId = (intent?.provider as PaymentProviderId | undefined) ??
    inferProviderForReference(opts.reference, opts.fallbackProvider ?? "korapay");
  const provider = deps.getProvider(providerId);
  if (!provider || !provider.isConfigured()) {
    throw new Error(`${provider?.label ?? providerId} is not configured`);
  }

  let tx: TransactionStatus;
  try {
    tx = await provider.getTransactionStatus(opts.reference);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Payment verification failed";
    const transient = isTransientKorapayError(err);
    const nextAttempts = (intent?.attempt_count ?? 0) + 1;

    if (tableAvailable && intent) {
      const expiredNow = intent.status === "expired" || Date.parse(intent.expires_at) <= nowMs;
      const nextStatus: PaymentIntentStatus = expiredNow ? "expired" : "confirming";
      intent = await deps.store.updateByReference(opts.reference, {
        status: nextStatus,
        attempt_count: nextAttempts,
        last_checked_at: nowIso,
        next_retry_at: expiredNow ? null : nextRetryAtIso(nowMs, nextAttempts),
        last_error: message.slice(0, 300),
        updated_at: nowIso,
      });
    }

    if (transient) {
      return {
        status: intent?.status ?? "confirming",
        rawStatus: "api_unavailable",
        credited: false,
        transientError: true,
        intent,
      };
    }
    throw err;
  }

  if (tx.status === "success") {
    // For legacy references with no existing intent row, verify ownership BEFORE inserting or mutating anything.
    if (!intent && opts.userId && tx.metadata.user_id && tx.metadata.user_id !== opts.userId) {
      throw new Error("Reference does not belong to this account");
    }

    const { tx: mergedTx, mismatchReason } = mergeTxWithIntent(tx, intent);
    if (mismatchReason) {
      if (tableAvailable && intent) {
        intent = await deps.store.updateByReference(opts.reference, {
          status: "failed",
          provider_status: mismatchReason,
          last_checked_at: nowIso,
          next_retry_at: null,
          last_error: mismatchReason,
          updated_at: nowIso,
        });
      }
      return { status: "failed", rawStatus: mismatchReason, credited: false, intent };
    }

    const expectUserId = opts.userId ?? intent?.user_id;
    const outcome = await deps.creditTransaction(mergedTx, expectUserId ? { expectUserId } : {});
    if (!outcome.credited) {
      const terminal =
        outcome.reason === "amount_mismatch" ||
        outcome.reason === "currency_mismatch" ||
        outcome.reason === "unknown_pack" ||
        outcome.reason === "invalid_plan" ||
        outcome.reason === "invalid_deposit" ||
        outcome.reason === "missing_metadata" ||
        outcome.reason === "invalid_credits";
      if (tableAvailable && intent && terminal) {
        intent = await deps.store.updateByReference(opts.reference, {
          status: "failed",
          provider_status: outcome.reason,
          last_checked_at: nowIso,
          next_retry_at: null,
          last_error: outcome.reason,
          updated_at: nowIso,
        });
      }
      return {
        status: terminal ? "failed" : intent?.status ?? "confirming",
        rawStatus: outcome.reason,
        credited: false,
        intent,
      };
    }

    if (tableAvailable) {
      const resolvedPlanId = mergedTx.metadata.plan ?? intent?.plan_id ?? null;
      const resolvedCredits = mergedTx.metadata.credits ? Number(mergedTx.metadata.credits) : intent?.credits ?? null;
      if (intent) {
        intent = await deps.store.updateByReference(opts.reference, {
          status: "confirmed",
          provider_status: tx.rawStatus,
          plan_id: resolvedPlanId,
          credits: Number.isFinite(resolvedCredits) ? resolvedCredits : null,
          last_checked_at: nowIso,
          next_retry_at: null,
          last_error: null,
          confirmed_at: nowIso,
          updated_at: nowIso,
        });
      } else if (mergedTx.metadata.user_id) {
        const plan = resolvedPlanId ? SUBSCRIPTION_PLANS[resolvedPlanId as PlanId] : undefined;
        const pack = resolvedCredits ? getPack(resolvedCredits) : undefined;
        intent = await recordPendingIntent(deps, {
          reference: opts.reference,
          user_id: mergedTx.metadata.user_id,
          provider: providerId,
          kind: plan ? "subscription" : "topup",
          plan_id: plan?.id ?? null,
          credits: pack?.credits ?? null,
          amount: plan?.naira ?? pack?.naira ?? Number(tx.amount ?? 0),
          currency: mergedTx.currency ?? "NGN",
        });
        if (intent) {
          intent = await deps.store.updateByReference(opts.reference, {
            status: "confirmed",
            provider_status: tx.rawStatus,
            last_checked_at: nowIso,
            next_retry_at: null,
            last_error: null,
            confirmed_at: nowIso,
            updated_at: nowIso,
          });
        }
      }
    }

    if (intent && deps.notifyConfirmed && opts.source === "cron") {
      await deps.notifyConfirmed(intent, outcome).catch(() => {});
    }

    return {
      status: "confirmed",
      rawStatus: tx.rawStatus,
      credited: true,
      plan: outcome.plan,
      credits: outcome.credits,
      naira: outcome.naira,
      intent,
    };
  }

  if (tx.status === "failed" || isFinalFailure(tx.rawStatus)) {
    const expired = /expired/i.test(tx.rawStatus);
    const nextStatus: PaymentIntentStatus = expired ? "expired" : "failed";
    if (tableAvailable && intent) {
      intent = await deps.store.updateByReference(opts.reference, {
        status: nextStatus,
        provider_status: tx.rawStatus,
        last_checked_at: nowIso,
        next_retry_at: null,
        last_error: null,
        updated_at: nowIso,
      });
    }
    return {
      status: nextStatus,
      rawStatus: tx.rawStatus,
      credited: false,
      intent,
    };
  }

  // Still pending / processing / not_found at Korapay.
  const nextAttempts = (intent?.attempt_count ?? 0) + 1;
  const isExpired = intent ? intent.status === "expired" || Date.parse(intent.expires_at) <= nowMs : false;
  const nextStatus: PaymentIntentStatus = isExpired ? "expired" : nextAttempts >= 1 ? "confirming" : "pending";

  // Only persist a legacy pending row if Korapay already verified its metadata.user_id matches the caller.
  if (!intent && tableAvailable && opts.userId) {
    if (tx.metadata.user_id && tx.metadata.user_id !== opts.userId) {
      throw new Error("Reference does not belong to this account");
    }
    if (tx.metadata.user_id === opts.userId) {
      const legacy = inferLegacyIntentInput(opts.reference, opts.userId, nowMs);
      if (legacy) {
        try {
          intent = await deps.store.insertPending(legacy, nowIso);
        } catch {
          // Concurrent insert; ignore.
        }
      }
    }
  }

  if (tableAvailable && intent) {
    intent = await deps.store.updateByReference(opts.reference, {
      status: nextStatus,
      provider_status: tx.rawStatus,
      attempt_count: nextAttempts,
      last_checked_at: nowIso,
      next_retry_at: isExpired ? null : nextRetryAtIso(nowMs, nextAttempts),
      last_error: null,
      updated_at: nowIso,
    });
  }
  return {
    status: nextStatus,
    rawStatus: tx.rawStatus,
    credited: false,
    intent,
  };
}

export async function findOrReconcileActiveIntent(
  deps: RecoveryDeps,
  opts: { userId: string; provider?: string; kind?: PaymentIntentKind },
): Promise<{ blockingIntent: PaymentIntentRecord | null; confirmedNow: ReconcileReferenceResult | null }> {
  const nowMs = deps.now ? deps.now() : Date.now();
  let pending: PaymentIntentRecord[] = [];
  try {
    pending = await deps.store.listUserPending(opts.userId, 5);
  } catch (err) {
    if (isMissingTableError(err)) return { blockingIntent: null, confirmedNow: null };
    throw err;
  }

  const candidates = pending.filter(
    (p) =>
      (!opts.provider || p.provider === opts.provider) &&
      (!opts.kind || p.kind === opts.kind) &&
      Date.parse(p.expires_at) > nowMs,
  );
  for (const row of candidates) {
    const res = await reconcileReference(deps, {
      reference: row.reference,
      userId: opts.userId,
      source: "checkout",
      bypassCooldown: true,
    });
    if (res.status === "confirmed") {
      return { blockingIntent: null, confirmedNow: res };
    }
    if (res.status === "pending" || res.status === "confirming") {
      return { blockingIntent: res.intent ?? row, confirmedNow: null };
    }
  }
  return { blockingIntent: null, confirmedNow: null };
}

export async function reconcileUserPayments(
  deps: RecoveryDeps,
  opts: { userId: string; explicitRef?: string | null; bypassCooldown?: boolean },
): Promise<{
  activeIntents: PaymentIntentRecord[];
  recentIntents: PaymentIntentRecord[];
  confirmedNow: ReconcileReferenceResult[];
  transientError: boolean;
}> {
  const confirmedNow: ReconcileReferenceResult[] = [];
  let transientError = false;
  const seenRefs = new Set<string>();

  if (opts.explicitRef) {
    seenRefs.add(opts.explicitRef);
    try {
      const res = await reconcileReference(deps, {
        reference: opts.explicitRef,
        userId: opts.userId,
        source: "wallet",
        bypassCooldown: opts.bypassCooldown ?? true,
      });
      if (res.transientError) transientError = true;
      if (res.status === "confirmed" && res.credited) confirmedNow.push(res);
    } catch {
      // Explicit reference may belong to a different account or be unknown; fall through to server intents.
    }
  }

  let pending: PaymentIntentRecord[] = [];
  try {
    pending = await deps.store.listUserPending(opts.userId, 10);
  } catch (err) {
    if (isMissingTableError(err)) {
      return { activeIntents: [], recentIntents: [], confirmedNow, transientError };
    }
    throw err;
  }

  for (const row of pending) {
    if (seenRefs.has(row.reference)) continue;
    seenRefs.add(row.reference);
    try {
      const res = await reconcileReference(deps, {
        reference: row.reference,
        userId: opts.userId,
        source: "wallet",
        bypassCooldown: opts.bypassCooldown ?? false,
      });
      if (res.transientError) transientError = true;
      if (res.status === "confirmed" && res.credited) confirmedNow.push(res);
    } catch {
      transientError = true;
    }
  }

  const recentIntents = await deps.store.listUserRecent(opts.userId, 8).catch(() => []);
  const activeIntents = recentIntents.filter((i) => i.status === "pending" || i.status === "confirming");
  return { activeIntents, recentIntents, confirmedNow, transientError };
}

export async function reconcileDuePendingPayments(
  deps: RecoveryDeps,
  opts: { limit?: number } = {},
): Promise<{ checked: number; confirmed: number; transientErrors: number }> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let due: PaymentIntentRecord[] = [];
  try {
    due = await deps.store.listDuePending(nowIso, opts.limit ?? 25);
  } catch (err) {
    if (isMissingTableError(err)) return { checked: 0, confirmed: 0, transientErrors: 0 };
    throw err;
  }

  let confirmed = 0;
  let transientErrors = 0;
  for (const row of due) {
    try {
      const res = await reconcileReference(deps, {
        reference: row.reference,
        userId: row.user_id,
        source: "cron",
        bypassCooldown: true,
      });
      if (res.status === "confirmed" && res.credited) confirmed += 1;
      if (res.transientError) transientErrors += 1;
    } catch {
      transientErrors += 1;
    }
  }
  return { checked: due.length, confirmed, transientErrors };
}

export async function processPaymentWebhook(
  deps: RecoveryDeps,
  opts: { providerId: string; rawBody: string; headers: Headers },
): Promise<{ statusCode: number; body: string }> {
  const provider = deps.getProvider(opts.providerId);
  if (!provider) return { statusCode: 404, body: "Unknown provider" };
  if (!provider.isConfigured()) return { statusCode: 500, body: "Not configured" };

  const result = await provider.verifyWebhook({ rawBody: opts.rawBody, headers: opts.headers } satisfies WebhookRequest);
  if (!result.valid) {
    return {
      statusCode: result.reason === "invalid_json" ? 400 : 401,
      body: result.reason,
    };
  }

  // Handle verified terminal failures for Korapay without trusting unverified callbacks.
  if (result.type !== "charge.success") {
    if (opts.providerId === "korapay" && result.transaction?.reference && result.transaction.status === "failed") {
      try {
        const existing = await deps.store.getByReference(result.transaction.reference);
        if (existing && (existing.status === "pending" || existing.status === "confirming")) {
          const nowIso = new Date(deps.now ? deps.now() : Date.now()).toISOString();
          const expired = /expired/i.test(result.transaction.rawStatus);
          await deps.store.updateByReference(result.transaction.reference, {
            status: expired ? "expired" : "failed",
            provider_status: result.transaction.rawStatus,
            last_checked_at: nowIso,
            next_retry_at: null,
            updated_at: nowIso,
          });
        }
      } catch {
        // Non-fatal if payment_intents is unavailable.
      }
    }
    return { statusCode: 200, body: "ignored" };
  }

  if (!result.transaction) {
    return { statusCode: 200, body: "ignored" };
  }

  // Korapay charge.success: verify status directly with Korapay API before crediting,
  // and return 503 on transient API outages so Korapay retries the webhook.
  if (opts.providerId === "korapay") {
    try {
      const reconciled = await reconcileReference(deps, {
        reference: result.transaction.reference,
        source: "webhook",
        bypassCooldown: true,
        fallbackProvider: "korapay",
      });
      if (
        reconciled.transientError ||
        reconciled.status === "pending" ||
        reconciled.status === "confirming" ||
        (reconciled.status === "expired" && !isFinalFailure(reconciled.rawStatus))
      ) {
        return { statusCode: 503, body: "Verification pending — retry" };
      }
      if (reconciled.status === "confirmed") {
        return { statusCode: 200, body: "ok" };
      }
      return { statusCode: 400, body: reconciled.rawStatus };
    } catch (e) {
      console.error("korapay webhook verify/credit failed", e);
      return { statusCode: isTransientKorapayError(e) ? 503 : 500, body: "Credit failed" };
    }
  }

  try {
    const outcome = await deps.creditTransaction(result.transaction);
    if (!outcome.credited) {
      console.error(`${provider.id} webhook not credited:`, outcome.reason);
      return { statusCode: 400, body: outcome.reason };
    }
  } catch (e) {
    console.error(`${provider.id} webhook credit failed`, e);
    return { statusCode: 500, body: "Credit failed" };
  }

  if (result.transaction.reference) {
    try {
      const existing = await deps.store.getByReference(result.transaction.reference);
      const txUserId = result.transaction.metadata?.user_id;
      if (existing && txUserId && txUserId !== existing.user_id) {
        console.error(`${provider.id} webhook user_id mismatch for payment_intent`, {
          reference: result.transaction.reference,
        });
      } else if (existing && existing.status !== "confirmed") {
        const nowIso = new Date(deps.now ? deps.now() : Date.now()).toISOString();
        await deps.store.updateByReference(result.transaction.reference, {
          status: "confirmed",
          provider_status: result.transaction.rawStatus,
          confirmed_at: nowIso,
          last_checked_at: nowIso,
          next_retry_at: null,
          last_error: null,
          updated_at: nowIso,
        });
      }
    } catch (err) {
      if (!isMissingTableError(err)) {
        console.error(`${provider.id} webhook payment_intents update failed`, err);
      }
    }
  }
  return { statusCode: 200, body: "ok" };
}

export function createSupabasePaymentIntentStore(): PaymentIntentStore {
  return {
    async isAvailable() {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { error } = await supabaseAdmin.from("payment_intents").select("id").limit(1);
      if (error && isMissingTableError(error)) return false;
      return true;
    },
    async getByReference(reference) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("payment_intents")
        .select("*")
        .eq("reference", reference)
        .maybeSingle();
      if (error) throw error;
      return (data as PaymentIntentRecord | null) ?? null;
    },
    async listUserPending(userId, limit = 10) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("payment_intents")
        .select("*")
        .eq("user_id", userId)
        .in("status", ["pending", "confirming"])
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data as PaymentIntentRecord[]) ?? [];
    },
    async listUserRecent(userId, limit = 8) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("payment_intents")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data as PaymentIntentRecord[]) ?? [];
    },
    async listDuePending(nowIso, limit = 25) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("payment_intents")
        .select("*")
        .in("status", ["pending", "confirming"])
        .or(`next_retry_at.is.null,next_retry_at.lte.${nowIso}`)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return (data as PaymentIntentRecord[]) ?? [];
    },
    async insertPending(input, nowIso) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("payment_intents")
        .upsert(
          {
            reference: input.reference,
            user_id: input.user_id,
            provider: input.provider,
            kind: input.kind,
            plan_id: input.plan_id ?? null,
            credits: input.credits ?? null,
            amount: input.amount,
            currency: input.currency,
            checkout_url: input.checkout_url ?? null,
            status: "pending",
            expires_at: input.expires_at ?? new Date(Date.now() + INTENT_TTL_MS).toISOString(),
            next_retry_at: nowIso,
            updated_at: nowIso,
          },
          { onConflict: "reference", ignoreDuplicates: false },
        )
        .select("*")
        .single();
      if (error) throw error;
      return (data as PaymentIntentRecord) ?? null;
    },
    async updateByReference(reference, patch) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("payment_intents")
        .update(patch)
        .eq("reference", reference)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return (data as PaymentIntentRecord | null) ?? null;
    },
  };
}

export function createDefaultRecoveryDeps(): RecoveryDeps {
  return {
    store: createSupabasePaymentIntentStore(),
    getProvider,
    creditTransaction: creditFromTransaction,
    async notifyConfirmed(intent, outcome) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { sendPushToUser } = await import("@/lib/push.server");
      const planName = outcome.credited ? outcome.plan : undefined;
      const creditsAdded = outcome.credited ? outcome.credits : 0;
      const label = planName
        ? `${planName} activated`
        : creditsAdded
          ? `+${creditsAdded} credits added`
          : "Payment confirmed";
      const body = planName
        ? `Your delayed transfer for ${planName} is confirmed and active.`
        : "Your delayed payment has been confirmed and credited to your wallet.";
      await supabaseAdmin.from("notifications").insert({
        user_id: intent.user_id,
        type: "payment_confirmed",
        title: label,
        body,
        url: "/wallet",
      });
      await sendPushToUser(intent.user_id, {
        title: label,
        body,
        url: "/wallet",
        tag: `payment-${intent.reference}`,
      });
    },
  };
}

export function isKorapaySecretMismatchError(err: unknown): boolean {
  return err instanceof Error && /Korapay is not configured/i.test(err.message);
}

export { createHmac, timingSafeEqual, korapayProvider };
