import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_PLANS, formatPlanPrice } from "../payments/packs";

describe("premium subscription plans", () => {
  it("weekly is ₦3,950 with 1,500 CR daily", () => {
    expect(SUBSCRIPTION_PLANS.weekly).toMatchObject({ naira: 3950, usd: 3, dailyCredits: 1500, days: 7 });
  });
  it("monthly is ₦9,950 with 4,000 CR daily", () => {
    expect(SUBSCRIPTION_PLANS.monthly).toMatchObject({ naira: 9950, usd: 10, dailyCredits: 4000, badge: "POPULAR" });
  });
  it("yearly is ₦64,950 with 7,500 CR daily", () => {
    expect(SUBSCRIPTION_PLANS.yearly).toMatchObject({ naira: 64950, usd: 50, dailyCredits: 7500, badge: "BEST VALUE" });
  });
  it("formats prices per currency", () => {
    expect(formatPlanPrice(SUBSCRIPTION_PLANS.monthly, "NGN")).toBe("NGN ₦9,950.00 / month");
    expect(formatPlanPrice(SUBSCRIPTION_PLANS.weekly, "USD")).toBe("$3.00 / week");
    expect(formatPlanPrice(SUBSCRIPTION_PLANS.yearly, "USDT")).toBe("50.00 USDT / year");
  });
});
