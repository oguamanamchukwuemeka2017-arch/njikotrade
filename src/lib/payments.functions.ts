import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getRequest } from "@tanstack/react-start/server";

/**
 * Checkout entry points. These are provider-agnostic: all provider specifics
 * live behind the adapter interface in src/lib/payments/.
 */

export const initTopup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { credits: number; currency?: "NGN" | "USD" | "USDT" }) =>
    z.object({ credits: z.number().int(), currency: z.enum(["NGN", "USD", "USDT"]).optional() }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { getPack, USD_REF_PREFIX } = await import("@/lib/payments/packs");
    const { getActiveProvider, getProvider } = await import("@/lib/payments/registry.server");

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

    const email = context.claims?.email || `user-${context.userId}@njikotrade.app`;
    const reference = isCrypto
      ? `ntcrypto_${context.userId}_${pack.credits}_${Date.now().toString(36)}`
      : `${isUsd ? USD_REF_PREFIX : "nt_"}${context.userId.slice(0, 8)}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const req = getRequest();
    const origin = req ? new URL(req.url).origin : "";

    const charge = await provider.createCharge({
      reference,
      amount: isUsd ? pack.usd! : pack.naira,
      currency: isUsd ? "USD" : "NGN",
      email,
      narration: `NjikoTrade ${pack.credits} credits`,
      redirectUrl: `${origin}/wallet?ref=${reference}`,
      notificationUrl: `${origin}/api/public/payments/${provider.id}`,
      metadata: {
        user_id: context.userId,
        credits: String(pack.credits),
        naira: String(pack.naira),
        currency: isUsd ? "USD" : "NGN",
      },
    });

    return {
      provider: provider.id,
      authorization_url: charge.checkoutUrl,
      reference: charge.reference,
    };
  });

export const verifyTopup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { reference: string }) =>
    z.object({ reference: z.string().min(6).max(120) }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { getActiveProvider, getProvider } = await import("@/lib/payments/registry.server");
    const { creditFromTransaction } = await import("@/lib/payments/credit.server");
    const { USD_REF_PREFIX } = await import("@/lib/payments/packs");

    const provider = data.reference.startsWith("ntcrypto_")
      ? getProvider("crypto")!
      : data.reference.startsWith(USD_REF_PREFIX)
      ? getProvider("paystack")!
      : getActiveProvider();
    if (!provider.isConfigured()) throw new Error(`${provider.label} is not configured`);

    const tx = await provider.getTransactionStatus(data.reference);
    const outcome = await creditFromTransaction(tx, { expectUserId: context.userId });
    return outcome.credited
      ? { credited: true as const, credits: outcome.credits, naira: outcome.naira, plan: outcome.plan, status: tx.rawStatus }
      : { credited: false as const, status: tx.rawStatus || outcome.reason };
  });

/** Premium subscription checkout — always NGN via the local provider (Korapay). */
export const initSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { plan: "weekly" | "monthly" | "yearly"; currency?: "NGN" | "USD" | "USDT" }) =>
    z.object({ plan: z.enum(["weekly", "monthly", "yearly"]), currency: z.enum(["NGN", "USD", "USDT"]).optional() }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { SUBSCRIPTION_PLANS, SUB_REF_PREFIX, USD_REF_PREFIX } = await import("@/lib/payments/packs");
    const { getActiveProvider, getProvider } = await import("@/lib/payments/registry.server");
    const plan = SUBSCRIPTION_PLANS[data.plan];
    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled(data.currency);
    const isCrypto = data.currency === "USDT";
    const isUsd = data.currency === "USD" || isCrypto;
    // NGN → Korapay; USD → Paystack; USDT → crypto gateway.
    const provider = isCrypto ? getProvider("crypto")! : isUsd ? getProvider("paystack")! : getActiveProvider();
    if (!provider.isConfigured()) throw new Error(`${provider.label} is not configured`);
    const rand = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const reference = isCrypto
      ? `ntcrypto_${context.userId}_${plan.id}_${rand}`
      : `${isUsd ? USD_REF_PREFIX + "sub_" : SUB_REF_PREFIX}${context.userId.slice(0, 8)}_${rand}`;
    const req = getRequest();
    const origin = req ? new URL(req.url).origin : "";
    const charge = await provider.createCharge({
      reference,
      amount: isUsd ? plan.usd : plan.naira,
      currency: isUsd ? "USD" : "NGN",
      email: context.claims?.email || `user-${context.userId}@njikotrade.app`,
      narration: `NjikoTrade ${plan.name}`,
      redirectUrl: `${origin}/wallet?ref=${reference}`,
      notificationUrl: `${origin}/api/public/payments/${provider.id}`,
      metadata: { user_id: context.userId, plan: plan.id, credits: "0", naira: String(plan.naira), currency: isUsd ? "USD" : "NGN" },
    });
    return { provider: provider.id, authorization_url: charge.checkoutUrl, reference: charge.reference };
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