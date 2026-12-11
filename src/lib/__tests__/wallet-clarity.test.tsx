import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { evaluateScanEntitlement } from "@/lib/scan-entitlement";

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn(),
  };
});

vi.mock("@/lib/payment-flags", () => ({
  usePaymentFlags: () => ({ data: { usd_enabled: true, usdt_enabled: true } }),
}));

vi.mock("@/lib/track", () => ({
  track: vi.fn(),
}));

import { PremiumSubscriptionCard } from "@/components/PremiumSubscriptionCard";

describe("Phase 4 subscription pricing, savings, and credit clarity", () => {
  it("renders agreed NGN prices, daily CR limits, accurate savings, and Korapay one-time notice", () => {
    const html = renderToStaticMarkup(
      <PremiumSubscriptionCard
        currency="NGN"
        onCurrencyChange={vi.fn()}
        onCryptoCheckout={vi.fn()}
      />,
    );

    expect(html).toContain("Weekly Pro");
    expect(html).toContain("₦4,950.00 / week");
    expect(html).toContain("1,500 CR/day");

    expect(html).toContain("Monthly Pro");
    expect(html).toContain("₦12,950.00 / month");
    expect(html).toContain("2,500 CR/day");
    expect(html).toContain("Save 35%");
    expect(html).toContain("Save ₦6,850 vs 4 wks Weekly (₦19,800)");

    expect(html).toContain("Yearly Pro");
    expect(html).toContain("₦79,950.00 / year");
    expect(html).toContain("4,000 CR/day");
    expect(html).toContain("Save 49%");

    expect(html).toContain("Paid once per period via Korapay — no automatic renewal.");
    expect(html).toContain("no stacking or rollover");
    expect(html).toContain("bg-card");
  });

  it("displays active subscriber daily balance and reset schedule cleanly", () => {
    const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const html = renderToStaticMarkup(
      <PremiumSubscriptionCard
        currency="NGN"
        onCurrencyChange={vi.fn()}
        onCryptoCheckout={vi.fn()}
        activePlan="Monthly Pro"
        expiresAt={future}
        subscriptionCredits={1900}
        subscriptionDailyCredits={2500}
      />,
    );

    expect(html).toContain("Monthly Pro active");
    expect(html).toContain("1,900 / 2,500 CR today");
    expect(html).toContain("Resets to 2,500 CR daily at 00:00 UTC");
  });

  it("preserves purchased wallet credits after subscription expiry while dropping expired sub credits", () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    const active = evaluateScanEntitlement(
      {
        credits: 500,
        subscription_credits: 2500,
        subscription_expires_at: future,
        free_scans_remaining: 0,
        signup_bonus_claimed: true,
      },
      140,
    );
    expect(active.hasActiveSubscription).toBe(true);
    expect(active.subscriptionCredits).toBe(2500);
    expect(active.walletCredits).toBe(500);
    expect(active.availablePaidCredits).toBe(3000);
    expect(active.canScan).toBe(true);

    const expiredWithWallet = evaluateScanEntitlement(
      {
        credits: 500,
        subscription_credits: 2500,
        subscription_expires_at: past,
        free_scans_remaining: 0,
        signup_bonus_claimed: true,
      },
      140,
    );
    expect(expiredWithWallet.hasActiveSubscription).toBe(false);
    expect(expiredWithWallet.subscriptionCredits).toBe(0);
    expect(expiredWithWallet.walletCredits).toBe(500);
    expect(expiredWithWallet.availablePaidCredits).toBe(500);
    expect(expiredWithWallet.canScan).toBe(true);
  });
});
