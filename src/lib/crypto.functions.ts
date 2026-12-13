import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const network = z.enum(["usdttrc20", "usdtbsc"]);

export const getCryptoNetworks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled("USDT");
    const { getUsdtNetworks } = await import("@/lib/payments/adapters/crypto.server");
    return getUsdtNetworks();
  });

/** Direct USDT payment — Yearly Pro only (others are paid from the USDT wallet). */
export const createCryptoSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { plan: "weekly" | "monthly" | "yearly"; network: "usdttrc20" | "usdtbsc" }) =>
    z.object({ plan: z.enum(["weekly", "monthly", "yearly"]), network }).parse(data))
  .handler(async ({ data, context }) => {
    const { SUBSCRIPTION_PLANS, DIRECT_USDT_PLANS } = await import("@/lib/payments/packs");
    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled("USDT");
    if (!DIRECT_USDT_PLANS.includes(data.plan)) throw new Error("Fund your USDT wallet first, then pay for this plan from your wallet.");
    const { createUsdtDeposit } = await import("@/lib/payments/adapters/crypto.server");
    const plan = SUBSCRIPTION_PLANS[data.plan];
    return createUsdtDeposit({
      amount: plan.usd, network: data.network, narration: `NjikoTrade ${plan.name}`,
      reference: `ntcrypto_${context.userId}_${plan.id}_${crypto.randomUUID()}`,
      notificationUrl: `${new URL(getRequest().url).origin}/api/public/payments/crypto`,
    });
  });

/** USDT wallet deposit (minimum $10). Credited to the user's USD wallet by the signed IPN. */
export const createCryptoWalletDeposit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { amountUsd: number; network: "usdttrc20" | "usdtbsc" }) =>
    z.object({ amountUsd: z.number().min(10).max(5000), network }).parse(data))
  .handler(async ({ data, context }) => {
    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled("USDT");
    const { createUsdtDeposit } = await import("@/lib/payments/adapters/crypto.server");
    return createUsdtDeposit({
      amount: Math.round(data.amountUsd * 100) / 100, network: data.network, narration: "NjikoTrade wallet deposit",
      reference: `ntcrypto_${context.userId}_deposit_${crypto.randomUUID()}`,
      notificationUrl: `${new URL(getRequest().url).origin}/api/public/payments/crypto`,
    });
  });

/** Pay for a plan instantly from the USDT-funded wallet balance. */
export const subscribeFromWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { plan: "weekly" | "monthly" | "yearly" }) => z.object({ plan: z.enum(["weekly", "monthly", "yearly"]) }).parse(data))
  .handler(async ({ data, context }) => {
    const { SUBSCRIPTION_PLANS } = await import("@/lib/payments/packs");
    const plan = SUBSCRIPTION_PLANS[data.plan];
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: left, error } = await supabaseAdmin.rpc("subscribe_from_wallet_usd", {
      _user_id: context.userId, _usd: plan.usd, _plan: plan.name, _daily: plan.dailyCredits, _days: plan.days, _naira: plan.naira,
    });
    if (error) {
      if (/insufficient_wallet_usd/.test(error.message)) throw new Error(`Your wallet needs $${plan.usd.toFixed(2)} for ${plan.name}. Fund it with USDT first.`);
      throw new Error("Couldn't activate the plan. Please retry.");
    }
    const { notifyActivatedSubscriptionBestEffort } = await import(
      "@/lib/subscription-notifications.server"
    );
    await notifyActivatedSubscriptionBestEffort(context.userId);
    return { walletUsd: Number(left), plan: plan.name };
  });

export const getCryptoPaymentStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { paymentId: string }) => z.object({ paymentId: z.string().regex(/^\d{1,30}$/) }).parse(data))
  .handler(async ({ data, context }) => {
    const { readUsdtPayment } = await import("@/lib/payments/adapters/crypto.server");
    const payment = await readUsdtPayment(data.paymentId, context.userId);
    // Status reads never grant credits. Only the signed IPN can activate a plan or fund the wallet.
    const { data: transaction, error } = await context.supabase.from("credit_transactions")
      .select("reference").eq("reference", payment.reference).eq("user_id", context.userId).in("type", ["subscription", "usd_deposit"]).maybeSingle();
    if (error) throw new Error("Unable to check payment activation. Please retry.");
    return { status: payment.status, activated: Boolean(transaction) };
  });
