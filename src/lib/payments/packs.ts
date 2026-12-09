/**
 * Credit pack catalogue. Client-safe (no secrets), but the server always
 * re-reads prices from here so the browser cannot rewrite an amount.
 */
export interface CreditPack {
  credits: number;
  naira: number;
  /** International USD price (Paystack USD). Omitted = NGN only. */
  usd?: number;
  /** Marketing label shown in the wallet grid. */
  tag?: string;
  /** Optional small badge, e.g. "Best Value". */
  badge?: string;
}

export const CREDIT_PACKS: Record<number, CreditPack> = {
  150: { naira: 1000, credits: 150, tag: "Flash", badge: "Quick top-up" },
  500: { naira: 2500, usd: 3, credits: 500, tag: "Starter" },
  1500: { naira: 6500, usd: 7.5, credits: 1500, tag: "Popular", badge: "Best Value" },
  5000: { naira: 18000, usd: 20, credits: 5000, tag: "Pro" },
  15000: { naira: 48000, usd: 50, credits: 15000, tag: "Elite" },
};

/** Ordered list for UI rendering (cheapest first). */
export const PACK_LIST: CreditPack[] = Object.values(CREDIT_PACKS).sort(
  (a, b) => a.naira - b.naira,
);

/** The micro pack offered in the zero-credit paywall sheet. */
export const MICRO_PACK: CreditPack = CREDIT_PACKS[150];

export function formatNaira(naira: number): string {
  return `₦${naira.toLocaleString()}`;
}

export function getPack(credits: number): CreditPack | undefined {
  return CREDIT_PACKS[credits];
}

export type Currency = "NGN" | "USD" | "USDT";

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

export function packPrice(pack: CreditPack, currency: Currency): number | undefined {
  return currency === "NGN" ? pack.naira : pack.usd;
}

export function formatPackPrice(pack: CreditPack, currency: Currency): string {
  if (currency === "USDT" && pack.usd != null) return `${pack.usd.toFixed(2)} USDT`;
  if (currency === "USDT" && pack.usd != null) return `${pack.usd.toFixed(2)} USDT`;
  return currency === "USD" && pack.usd != null ? formatUsd(pack.usd) : formatNaira(pack.naira);
}

/** USD checkouts always use Paystack; references carry this prefix so verify can route. */
export const USD_REF_PREFIX = "ntusd_";

/** Premium subscription plans (NGN, Korapay). Server re-reads prices from here. */
export type PlanId = "weekly" | "monthly" | "yearly";
export interface SubscriptionPlan {
  id: PlanId;
  name: string;
  naira: number;
  usd: number;
  period: string;
  days: number;
  dailyCredits: number;
  badge?: string;
}
export const SUBSCRIPTION_PLANS: Record<PlanId, SubscriptionPlan> = {
  weekly: { id: "weekly", name: "Weekly Pro", naira: 3950, usd: 3, period: "week", days: 7, dailyCredits: 1500 },
  monthly: { id: "monthly", name: "Monthly Pro", naira: 9950, usd: 10, period: "month", days: 30, dailyCredits: 4000, badge: "POPULAR" },
  yearly: { id: "yearly", name: "Yearly Pro", naira: 64950, usd: 50, period: "year", days: 365, dailyCredits: 7500, badge: "BEST VALUE" },
};
export const PLAN_LIST: SubscriptionPlan[] = [SUBSCRIPTION_PLANS.weekly, SUBSCRIPTION_PLANS.monthly, SUBSCRIPTION_PLANS.yearly];
export const SUB_REF_PREFIX = "ntsub_";

export function formatPlanPrice(plan: SubscriptionPlan, currency: Currency): string {
  if (currency === "USD") return `$${plan.usd.toFixed(2)} / ${plan.period}`;
  if (currency === "USDT") return `${plan.usd.toFixed(2)} USDT / ${plan.period}`;
  return `NGN ₦${plan.naira.toLocaleString("en-NG", { minimumFractionDigits: 2 })} / ${plan.period}`;
}

/** Smallest USDT wallet deposit; Weekly/Monthly are paid from this wallet in USDT mode. */
export const MIN_USDT_DEPOSIT = 10;
/** Only Yearly Pro is sent straight to a USDT network payment; others go through the wallet. */
export const DIRECT_USDT_PLANS: PlanId[] = ["yearly"];
