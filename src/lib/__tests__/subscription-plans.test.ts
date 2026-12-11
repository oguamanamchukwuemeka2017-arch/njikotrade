import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_PLANS, formatPlanPrice, getPlanSavings } from "../payments/packs";

describe("premium subscription plans", () => {
  it("weekly is ₦4,950 with 1,500 CR daily", () => {
    expect(SUBSCRIPTION_PLANS.weekly).toMatchObject({ naira: 4950, usd: 3, dailyCredits: 1500, days: 7 });
  });
  it("monthly is ₦12,950 with 2,500 CR daily", () => {
    expect(SUBSCRIPTION_PLANS.monthly).toMatchObject({ naira: 12950, usd: 10, dailyCredits: 2500, badge: "POPULAR" });
  });
  it("yearly is ₦79,950 with 4,000 CR daily", () => {
    expect(SUBSCRIPTION_PLANS.yearly).toMatchObject({ naira: 79950, usd: 50, dailyCredits: 4000, badge: "BEST VALUE" });
  });
  it("formats prices per currency", () => {
    expect(formatPlanPrice(SUBSCRIPTION_PLANS.monthly, "NGN")).toBe("NGN ₦12,950.00 / month");
    expect(formatPlanPrice(SUBSCRIPTION_PLANS.weekly, "USD")).toBe("$3.00 / week");
    expect(formatPlanPrice(SUBSCRIPTION_PLANS.yearly, "USDT")).toBe("50.00 USDT / year");
  });
  it("computes accurate savings for monthly (vs 4x weekly) and yearly (vs 12x monthly)", () => {
    expect(getPlanSavings(SUBSCRIPTION_PLANS.weekly, "NGN")).toBeNull();
    expect(getPlanSavings(SUBSCRIPTION_PLANS.monthly, "NGN")).toMatchObject({
      percent: 35,
      savedAmount: 6850,
      baselineAmount: 19800,
      shortBadge: "Save 35%",
    });
    expect(getPlanSavings(SUBSCRIPTION_PLANS.yearly, "NGN")).toMatchObject({
      percent: 49,
      savedAmount: 75450,
      baselineAmount: 155400,
      shortBadge: "Save 49%",
    });
    expect(getPlanSavings(SUBSCRIPTION_PLANS.monthly, "USD")).toMatchObject({
      percent: 17,
      savedAmount: 2,
      baselineAmount: 12,
    });
    expect(getPlanSavings(SUBSCRIPTION_PLANS.yearly, "USDT")).toMatchObject({
      percent: 58,
      savedAmount: 70,
      baselineAmount: 120,
    });
  });
});
