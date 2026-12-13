import type { TransactionStatus } from "./types";
import { getPack, MIN_USDT_DEPOSIT, SUBSCRIPTION_PLANS, type PlanId } from "./packs";

export type CreditOutcome =
  | { credited: true; credits: number; naira: number; plan?: string }
  | { credited: false; reason: string };

/**
 * Shared, provider-agnostic crediting step. Idempotent: the unique index on
 * `reference` means webhook retries and the client-side verify call can both
 * run without double-crediting.
 */
export async function creditFromTransaction(
  tx: TransactionStatus,
  opts: { expectUserId?: string } = {},
): Promise<CreditOutcome> {
  if (tx.status !== "success") return { credited: false, reason: tx.rawStatus };

  const userId = tx.metadata.user_id ?? "";
  if (tx.metadata.deposit) {
    // USDT wallet deposit: adds dollars to the user's wallet balance (min $10).
    if (!userId || !tx.reference || tx.amount === null || tx.amount < MIN_USDT_DEPOSIT) return { credited: false, reason: "invalid_deposit" };
    if (opts.expectUserId && opts.expectUserId !== userId) throw new Error("Reference does not belong to this account");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("credit_usd_deposit", { _user_id: userId, _usd: tx.amount, _ref: tx.reference });
    if (error && !/duplicate key|unique/i.test(error.message)) throw error;
    return { credited: true, credits: 0, naira: 0 };
  }
  if (tx.metadata.plan) {
    const plan = SUBSCRIPTION_PLANS[tx.metadata.plan as PlanId];
    if (!plan || !userId || !tx.reference) return { credited: false, reason: "invalid_plan" };
    if (opts.expectUserId && opts.expectUserId !== userId) throw new Error("Reference does not belong to this account");
    const planUsd = tx.metadata.currency === "USD";
    const expectedCurrency = planUsd ? "USD" : "NGN";
    if (tx.currency && tx.currency.toUpperCase() !== expectedCurrency) return { credited: false, reason: "currency_mismatch" };
    const due = planUsd ? plan.usd : plan.naira;
    if (tx.amount !== null && Math.round(tx.amount * 100) < Math.round(due * 100)) return { credited: false, reason: "amount_mismatch" };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("activate_subscription", {
      _user_id: userId, _plan: plan.name, _daily: plan.dailyCredits, _days: plan.days, _ref: tx.reference, _naira: plan.naira,
    });
    if (error && !/duplicate key|unique/i.test(error.message)) throw error;
    if (!error) {
      const { notifyActivatedSubscriptionBestEffort } = await import(
        "@/lib/subscription-notifications.server"
      );
      await notifyActivatedSubscriptionBestEffort(userId);
    }
    return { credited: true, credits: 0, naira: plan.naira, plan: plan.name };
  }
  const credits = Number(tx.metadata.credits);

  if (!userId || !tx.reference) return { credited: false, reason: "missing_metadata" };
  if (!Number.isFinite(credits) || credits <= 0) return { credited: false, reason: "invalid_credits" };
  if (opts.expectUserId && opts.expectUserId !== userId) {
    throw new Error("Reference does not belong to this account");
  }

  // Never trust the metadata for pricing: the credit amount must correspond to
  // a pack in our own catalogue, and the money actually settled must match that
  // pack's price. This blocks a forged/underpaid charge from minting credits.
  const pack = getPack(credits);
  if (!pack) return { credited: false, reason: "unknown_pack" };
  const isUsd = tx.metadata.currency === "USD";
  if (isUsd && pack.usd == null) return { credited: false, reason: "unknown_pack" };
  const expectedCurrency = isUsd ? "USD" : "NGN";
  if (tx.currency && tx.currency.toUpperCase() !== expectedCurrency) return { credited: false, reason: "currency_mismatch" };
  const expected = isUsd ? pack.usd! : pack.naira;
  if (tx.amount !== null && Math.round(tx.amount * 100) < Math.round(expected * 100)) {
    console.error("payment underpaid", { reference: tx.reference, paid: tx.amount, expected });
    return { credited: false, reason: "amount_mismatch" };
  }
  const naira = pack.naira;

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("credit_topup", {
    _user_id: userId,
    _amount: pack.credits,
    _ref: tx.reference,
    _naira: naira,
  });
  if (error && !/duplicate key|unique/i.test(error.message)) throw error;

  return { credited: true, credits: pack.credits, naira };
}