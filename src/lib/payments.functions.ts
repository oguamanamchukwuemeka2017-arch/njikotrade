import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getRequest } from "@tanstack/react-start/server";

/**
 * Checkout & recovery entry points. Provider specifics live in src/lib/payments/.
 */

export const initTopup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { credits: number; currency?: "NGN" | "USD" | "USDT" }) =>
    z.object({ credits: z.number().int(), currency: z.enum(["NGN", "USD", "USDT"]).optional() }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { getPack, USD_REF_PREFIX } = await import("@/lib/payments/packs");
    const { getActiveProvider, getProvider } = await import("@/lib/payments/registry.server");
    const { createDefaultRecoveryDeps, findOrReconcileActiveIntent, recordPendingIntent } = await import(
      "@/lib/payments/recovery.server"
    );

    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled(data.currency);
    const pack = getPack(data.credits);
    if (!pack) throw new Error("Unknown credit pack");
    const isCrypto = data.currency === "USDT";
    const isUsd = data.currency === "USD" || isCrypto;
    if (isUsd && pack.usd == null) throw new Error("This pack isn't available in USD");

    // NGN → local provider (Korapay); USD → Paystack; USDT → crypto gateway.
    const provider = isCrypto ? getProvider("crypto")! : isUsd ? getProvider("paystack")! : getActiveProvider();
    if (!provider.isConfigured()) throw new Error(`${provider.label} is not configured`);

    const deps = createDefaultRecoveryDeps();
    if (provider.id === "korapay") {
      const existing = await findOrReconcileActiveIntent(deps, {
        userId: context.userId,
        provider: provider.id,
        kind: "topup",
      });
      if (existing.confirmedNow) {
        return {
          provider: provider.id,
          reference: existing.confirmedNow.intent?.reference ?? "",
          alreadyConfirmed: true as const,
          plan: existing.confirmedNow.plan,
          credits: existing.confirmedNow.credits,
          authorization_url: undefined,
        };
      }
      if (existing.blockingIntent) {
        throw new Error(
          `You already have a pending payment (${existing.blockingIntent.reference}) awaiting confirmation. Do not pay again — wait a moment or check its status.`,
        );
      }
    }

    const email = context.claims?.email || `user-${context.userId}@njikotrade.app`;
    const reference = isCrypto
      ? `ntcrypto_${context.userId}_${pack.credits}_${Date.now().toString(36)}`
      : `${isUsd ? USD_REF_PREFIX : "nt_"}${context.userId.slice(0, 8)}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const req = getRequest();
    const origin = req ? new URL(req.url).origin : "";
    const amount = isUsd ? pack.usd! : pack.naira;
    const currency = isUsd ? "USD" : "NGN";

    const charge = await provider.createCharge({
      reference,
      amount,
      currency,
      email,
      narration: `NjikoTrade ${pack.credits} credits`,
      redirectUrl: `${origin}/wallet?ref=${reference}`,
      notificationUrl: `${origin}/api/public/payments/${provider.id}`,
      metadata: {
        user_id: context.userId,
        credits: String(pack.credits),
        naira: String(pack.naira),
        currency,
      },
    });

    await recordPendingIntent(deps, {
      reference: charge.reference,
      user_id: context.userId,
      provider: provider.id,
      kind: "topup",
      credits: pack.credits,
      amount,
      currency,
      checkout_url: charge.checkoutUrl,
    });

    return {
      provider: provider.id,
      authorization_url: charge.checkoutUrl,
      reference: charge.reference,
      alreadyConfirmed: false as const,
    };
  });

export const verifyTopup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { reference: string }) =>
    z.object({ reference: z.string().min(6).max(120) }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { getActiveProvider, getProvider } = await import("@/lib/payments/registry.server");
    const { createDefaultRecoveryDeps, reconcileReference } = await import("@/lib/payments/recovery.server");
    const { USD_REF_PREFIX } = await import("@/lib/payments/packs");

    const fallbackProvider = data.reference.startsWith("ntcrypto_")
      ? getProvider("crypto")!.id
      : data.reference.startsWith(USD_REF_PREFIX)
        ? getProvider("paystack")!.id
        : getActiveProvider().id;

    const res = await reconcileReference(createDefaultRecoveryDeps(), {
      reference: data.reference,
      userId: context.userId,
      source: "verify",
      bypassCooldown: true,
      fallbackProvider,
    });

    if (res.status === "confirmed") {
      return {
        credited: true as const,
        credits: res.credits ?? 0,
        naira: res.naira ?? 0,
        plan: res.plan,
        amount: res.intent?.amount ?? undefined,
        currency: res.intent?.currency ?? undefined,
        status: res.rawStatus,
        intentStatus: res.status,
      };
    }

    return {
      credited: false as const,
      status: res.transientError ? "pending" : res.rawStatus,
      intentStatus: res.status,
      transient: Boolean(res.transientError),
    };
  });

/** Premium subscription checkout — NGN via Korapay, USD via Paystack, USDT via crypto. */
export const initSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { plan: "weekly" | "monthly" | "yearly"; currency?: "NGN" | "USD" | "USDT" }) =>
    z.object({ plan: z.enum(["weekly", "monthly", "yearly"]), currency: z.enum(["NGN", "USD", "USDT"]).optional() }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { SUBSCRIPTION_PLANS, SUB_REF_PREFIX, USD_REF_PREFIX } = await import("@/lib/payments/packs");
    const { getActiveProvider, getProvider } = await import("@/lib/payments/registry.server");
    const { createDefaultRecoveryDeps, findOrReconcileActiveIntent, recordPendingIntent } = await import(
      "@/lib/payments/recovery.server"
    );
    const plan = SUBSCRIPTION_PLANS[data.plan];
    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled(data.currency);
    const isCrypto = data.currency === "USDT";
    const isUsd = data.currency === "USD" || isCrypto;
    // NGN → Korapay; USD → Paystack; USDT → crypto gateway.
    const provider = isCrypto ? getProvider("crypto")! : isUsd ? getProvider("paystack")! : getActiveProvider();
    if (!provider.isConfigured()) throw new Error(`${provider.label} is not configured`);

    const deps = createDefaultRecoveryDeps();
    if (provider.id === "korapay") {
      const existing = await findOrReconcileActiveIntent(deps, {
        userId: context.userId,
        provider: provider.id,
        kind: "subscription",
      });
      if (existing.confirmedNow) {
        return {
          provider: provider.id,
          reference: existing.confirmedNow.intent?.reference ?? "",
          alreadyConfirmed: true as const,
          plan: existing.confirmedNow.plan ?? plan.name,
          credits: existing.confirmedNow.credits ?? 0,
          authorization_url: undefined,
        };
      }
      if (existing.blockingIntent) {
        throw new Error(
          `You already have a payment awaiting confirmation (${existing.blockingIntent.reference}). Please wait for verification before paying again.`,
        );
      }
    }

    const rand = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const reference = isCrypto
      ? `ntcrypto_${context.userId}_${plan.id}_${rand}`
      : `${isUsd ? USD_REF_PREFIX + "sub_" : SUB_REF_PREFIX}${context.userId.slice(0, 8)}_${rand}`;
    const req = getRequest();
    const origin = req ? new URL(req.url).origin : "";
    const amount = isUsd ? plan.usd : plan.naira;
    const currency = isUsd ? "USD" : "NGN";

    const charge = await provider.createCharge({
      reference,
      amount,
      currency,
      email: context.claims?.email || `user-${context.userId}@njikotrade.app`,
      narration: `NjikoTrade ${plan.name}`,
      redirectUrl: `${origin}/wallet?ref=${reference}`,
      notificationUrl: `${origin}/api/public/payments/${provider.id}`,
      metadata: { user_id: context.userId, plan: plan.id, credits: "0", naira: String(plan.naira), currency },
    });

    await recordPendingIntent(deps, {
      reference: charge.reference,
      user_id: context.userId,
      provider: provider.id,
      kind: "subscription",
      plan_id: plan.id,
      credits: 0,
      amount,
      currency,
      checkout_url: charge.checkoutUrl,
    });

    return {
      provider: provider.id,
      authorization_url: charge.checkoutUrl,
      reference: charge.reference,
      alreadyConfirmed: false as const,
    };
  });

/** Reconcile all server-side pending/confirming payments for the signed-in user. */
export const reconcilePendingPayments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data?: { reference?: string | null; bypassCooldown?: boolean }) =>
    z
      .object({
        reference: z.string().min(6).max(120).nullable().optional(),
        bypassCooldown: z.boolean().optional(),
      })
      .optional()
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { createDefaultRecoveryDeps, reconcileUserPayments } = await import("@/lib/payments/recovery.server");
    const result = await reconcileUserPayments(createDefaultRecoveryDeps(), {
      userId: context.userId,
      explicitRef: data?.reference ?? null,
      bypassCooldown: data?.bypassCooldown ?? false,
    });
    return {
      activeIntents: result.activeIntents,
      recentIntents: result.recentIntents,
      confirmedNow: result.confirmedNow.map((c) => ({
        reference: c.intent?.reference ?? "",
        plan: c.plan,
        credits: c.credits,
        amount: c.intent?.amount ?? null,
        currency: c.intent?.currency ?? null,
      })),
      transientError: result.transientError,
    };
  });

/**
 * Safely syncs the authenticated user's daily subscription credit allowance once
 * per UTC day without granting duplicate or retroactive credits.
 */
export const syncSubscriptionCredits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("sync_subscription_refill", {
      _user_id: context.userId,
    });
    if (error) {
      const msg = error.message ?? "";
      // Before migration 0015 is applied, degrade cleanly without breaking Wallet/Scan.
      if (error.code === "42883" || error.code === "PGRST202" || /sync_subscription_refill|schema cache/i.test(msg)) {
        return { refilled: false, reason: "pending_migration" };
      }
      throw new Error(msg || "Could not sync subscription credits");
    }
    return (data ?? { refilled: false }) as {
      refilled: boolean;
      reason?: string;
      subscription_credits?: number;
      next_refill_at?: string;
    };
  });

/** Which provider the checkout is currently wired to (for admin/UI labels). */
export const getPaymentProviderInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const { getActiveProvider } = await import("@/lib/payments/registry.server");
    const provider = getActiveProvider();
    return {
      id: provider.id,
      label: provider.label,
      configured: provider.isConfigured(),
      webhookPath: `/api/public/payments/${provider.id}`,
    };
  });
