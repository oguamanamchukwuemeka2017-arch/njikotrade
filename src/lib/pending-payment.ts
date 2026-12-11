import { SUBSCRIPTION_PLANS, SUB_REF_PREFIX, USD_REF_PREFIX, type PlanId } from "./payments/packs";

export type PendingPaymentScope = "topup" | "subscription";

/** Remembers in-flight checkouts per scope so top-up and subscription hints never overwrite each other; server DB is primary. */
const LEGACY_KEY = "njiko:pending-payment";
const TOPUP_KEY = "njiko:pending-topup";
const SUBSCRIPTION_KEY = "njiko:pending-subscription";
const SCOPE_KEYS: Record<PendingPaymentScope, string> = {
  topup: TOPUP_KEY,
  subscription: SUBSCRIPTION_KEY,
};
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CRYPTO_SUB_RE = /^ntcrypto_[^_]+_(weekly|monthly|yearly)(?:_|$)/i;
const CRYPTO_TOPUP_RE = /^ntcrypto_[^_]+_\d+(?:_|$)/i;

export interface PaymentIntentSummary {
  id: string;
  reference: string;
  provider: string;
  kind: "subscription" | "topup" | "usd_deposit" | string;
  plan_id: string | null;
  credits: number | null;
  amount: number;
  currency: string;
  status: "pending" | "confirming" | "confirmed" | "failed" | "expired" | string;
  provider_status: string | null;
  last_error: string | null;
  confirmed_at: string | null;
  expires_at: string;
  created_at: string;
}

interface StoredPendingHint {
  reference: string;
  at: number;
}

export function inferPendingScope(reference: string | null | undefined): PendingPaymentScope {
  const ref = String(reference ?? "").trim();
  if (
    ref.startsWith(SUB_REF_PREFIX) ||
    ref.startsWith(`${USD_REF_PREFIX}sub_`) ||
    CRYPTO_SUB_RE.test(ref)
  ) {
    return "subscription";
  }
  return "topup";
}

function readStoredEntry(key: string): StoredPendingHint | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as { reference?: unknown; at?: unknown };
    if (
      typeof v.reference !== "string" ||
      !v.reference ||
      typeof v.at !== "number" ||
      !Number.isFinite(v.at) ||
      Date.now() - v.at > MAX_AGE_MS
    ) {
      localStorage.removeItem(key);
      return null;
    }
    return { reference: v.reference, at: v.at };
  } catch {
    return null;
  }
}

function readScopedEntry(scope: PendingPaymentScope): StoredPendingHint | null {
  const scoped = readStoredEntry(SCOPE_KEYS[scope]);
  if (scoped) return scoped;
  const legacy = readStoredEntry(LEGACY_KEY);
  if (legacy && inferPendingScope(legacy.reference) === scope) {
    return legacy;
  }
  return null;
}

function removeIfMatchesReference(key: string, reference: string) {
  const entry = readStoredEntry(key);
  if (entry && entry.reference === reference) {
    localStorage.removeItem(key);
  }
}

export function savePendingPayment(reference: string, scope?: PendingPaymentScope) {
  const trimmed = reference.trim();
  if (!trimmed) return;
  const resolvedScope = scope ?? inferPendingScope(trimmed);
  try {
    localStorage.setItem(SCOPE_KEYS[resolvedScope], JSON.stringify({ reference: trimmed, at: Date.now() }));
    const legacy = readStoredEntry(LEGACY_KEY);
    if (legacy && inferPendingScope(legacy.reference) === resolvedScope) {
      localStorage.removeItem(LEGACY_KEY);
    }
  } catch { /* storage unavailable */ }
}

export function readPendingPayment(scope?: PendingPaymentScope): string | null {
  if (scope) {
    return readScopedEntry(scope)?.reference ?? null;
  }
  const sub = readScopedEntry("subscription");
  const topup = readScopedEntry("topup");
  if (sub && topup) {
    return sub.at >= topup.at ? sub.reference : topup.reference;
  }
  return sub?.reference ?? topup?.reference ?? null;
}

export function readAllPendingPayments(): Record<PendingPaymentScope, string | null> {
  return {
    topup: readPendingPayment("topup"),
    subscription: readPendingPayment("subscription"),
  };
}

export function clearPendingPayment(scopeOrReference?: PendingPaymentScope | string) {
  try {
    if (scopeOrReference === undefined) {
      localStorage.removeItem(TOPUP_KEY);
      localStorage.removeItem(SUBSCRIPTION_KEY);
      localStorage.removeItem(LEGACY_KEY);
      return;
    }
    if (scopeOrReference === "topup" || scopeOrReference === "subscription") {
      localStorage.removeItem(SCOPE_KEYS[scopeOrReference]);
      const legacy = readStoredEntry(LEGACY_KEY);
      if (legacy && inferPendingScope(legacy.reference) === scopeOrReference) {
        localStorage.removeItem(LEGACY_KEY);
      }
      return;
    }
    const targetRef = scopeOrReference.trim();
    if (!targetRef) return;
    removeIfMatchesReference(TOPUP_KEY, targetRef);
    removeIfMatchesReference(SUBSCRIPTION_KEY, targetRef);
    removeIfMatchesReference(LEGACY_KEY, targetRef);
  } catch { /* ignore */ }
}

export type PendingVerificationTarget =
  | string
  | null
  | undefined
  | { kind?: string | null; reference?: string | null }
  | { topup?: string | null; subscription?: string | null }
  | Array<string | null | undefined | { kind?: string | null; reference?: string | null }>;

type LabelScope = PendingPaymentScope | "mixed";

function classifySingleTarget(
  target: string | null | undefined | { kind?: string | null; reference?: string | null },
): LabelScope | null {
  if (!target) return null;
  if (typeof target === "object") {
    if (target.kind === "subscription") return "subscription";
    if (target.kind === "topup") return "topup";
    if (target.kind === "usd_deposit") return "mixed";
    return classifySingleTarget(target.reference);
  }
  const value = target.trim();
  if (!value) return null;
  if (value === "subscription") return "subscription";
  if (value === "topup" || value === "top-up") return "topup";
  if (
    value.startsWith(SUB_REF_PREFIX) ||
    value.startsWith(`${USD_REF_PREFIX}sub_`) ||
    CRYPTO_SUB_RE.test(value)
  ) {
    return "subscription";
  }
  if (
    value.startsWith("nt_") ||
    (value.startsWith(USD_REF_PREFIX) && !value.startsWith(`${USD_REF_PREFIX}sub_`)) ||
    CRYPTO_TOPUP_RE.test(value)
  ) {
    return "topup";
  }
  return "mixed";
}

export function pendingVerificationLabel(kindOrRef?: PendingVerificationTarget): string {
  let scope: LabelScope | null = null;

  if (Array.isArray(kindOrRef)) {
    for (const item of kindOrRef) {
      const next = classifySingleTarget(item);
      if (!next) continue;
      if (!scope) scope = next;
      else if (scope !== next) {
        scope = "mixed";
        break;
      }
    }
  } else if (kindOrRef && typeof kindOrRef === "object" && ("topup" in kindOrRef || "subscription" in kindOrRef)) {
    const hasTopup = Boolean(kindOrRef.topup);
    const hasSub = Boolean(kindOrRef.subscription);
    if (hasTopup && hasSub) scope = "mixed";
    else if (hasSub) scope = "subscription";
    else if (hasTopup) scope = "topup";
  } else {
    scope = classifySingleTarget(
      kindOrRef as string | null | undefined | { kind?: string | null; reference?: string | null },
    );
  }

  if (scope === "subscription") return "Verifying subscription…";
  if (scope === "topup") return "Verifying top-up…";
  return "Verifying payment…";
}

/** Gateway statuses that will never turn into a credit. */
export function isFinalFailure(status: string | undefined | null) {
  return /fail|declin|cancel|abandon|reversed|expired/i.test(String(status ?? ""));
}

export function describePaymentIntent(intent: Pick<PaymentIntentSummary, "kind" | "plan_id" | "credits" | "amount" | "currency" | "status" | "last_error">) {
  const planName = intent.plan_id ? SUBSCRIPTION_PLANS[intent.plan_id as PlanId]?.name : undefined;
  const itemLabel =
    planName ??
    (intent.credits ? `${intent.credits.toLocaleString()} CR pack` : intent.kind === "subscription" ? "Subscription" : "Credit top-up");

  const formattedAmount =
    intent.currency === "NGN"
      ? `₦${Number(intent.amount).toLocaleString()}`
      : `${intent.currency} ${Number(intent.amount).toLocaleString()}`;

  if (intent.status === "confirmed") {
    return {
      tone: "confirmed" as const,
      title: `${itemLabel} confirmed`,
      detail: `${formattedAmount} verified — your subscription and credits are active.`,
    };
  }
  if (intent.status === "failed") {
    return {
      tone: "failed" as const,
      title: `${itemLabel} failed`,
      detail: `Payment (${formattedAmount}) did not succeed. No charge was applied — you can safely try again.`,
    };
  }
  if (intent.status === "expired") {
    return {
      tone: "expired" as const,
      title: `${itemLabel} expired`,
      detail: `Checkout (${formattedAmount}) expired without confirmation. Only start a new payment if no transfer left your bank.`,
    };
  }
  return {
    tone: "pending" as const,
    title: `Verifying ${itemLabel} (${formattedAmount})`,
    detail: intent.last_error
      ? "Korapay verification is temporarily delayed — we saved your payment reference and will keep checking automatically. Do not pay again."
      : "Bank transfer confirmation is in progress. Do not pay again — your plan will activate automatically once Korapay confirms.",
  };
}

/** Ad-funded scans are limited to the lighter trade types. */
export const AD_SCAN_TYPES = ["Scalp", "Binary"] as const;
export function adScanAllowed(tradeType: string | null | undefined) {
  return (AD_SCAN_TYPES as readonly string[]).includes(String(tradeType ?? ""));
}
