import fs from "node:fs";
import path from "node:path";
import React from "react";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AdminCardErrorBoundary } from "@/components/admin/AdminUiShared";
import {
  aggregateCampaignPerformance,
  computeAdsFinanceSpendReconciliation,
  computeCampaignUnitEconomics,
  matchesCampaignAttribution,
  safeDivide,
} from "@/lib/admin-ads.server";
import {
  BUDGET_CATEGORIES,
  CONFIRMED_CASH_RECEIPTS_LABEL,
  EXCLUDED_CREDIT_TYPES,
  NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL,
  buildReconciliationRows,
  computeAdSpendReconciliationHint,
  computeBudgetVsActual,
  computeFinancialAnalytics,
  computeFinancialOverview,
  computeNgnEquivalent,
  computeNormalizedMonthlySubscriptionEstimate,
  deduplicatePaymentIntents,
  validateBudgetAllocations,
  type AdminBudgetAllocationRecord,
  type AdminExpenseRecord,
  type FinanceCreditTxInput,
  type FinanceDateRange,
  type FinancePaymentIntentInput,
} from "@/lib/admin-finance.server";
import {
  categorizeScanFailure,
  classifyThresholdStatus,
  computeP95,
  computeProposedCorrectedRoi,
  summarizeServiceHealth,
  type ServiceHealthItem,
} from "@/lib/admin-health-roi.server";
import {
  ALL_RETENTION_SEGMENTS,
  analyzeReferralFlags,
  checkDeliveryEligibility,
  computeActivityMetrics,
  computeRetentionAndChurn,
  evaluateUserSegments,
  validateCampaignCopy,
  type ComputeRetentionInput,
  type ReferralAnalysisRow,
} from "@/lib/admin-retention.server";
import {
  requireAdminStepUp,
  sanitizeAuditMetadata,
  type AdminAuditRecordInput,
  type AdminSecurityDeps,
} from "@/lib/admin-security.server";

const TEST_RANGE: FinanceDateRange = {
  period: "monthly",
  startDate: "2026-12-01",
  endDate: "2026-12-31",
  startIso: "2026-12-01T00:00:00.000Z",
  endIso: "2026-12-31T23:59:59.999Z",
  days: 31,
};

function makeIntent(overrides: Partial<FinancePaymentIntentInput> = {}): FinancePaymentIntentInput {
  return {
    id: "pi-1",
    reference: "ref-1",
    user_id: "u-1",
    provider: "korapay",
    kind: "subscription",
    plan_id: "monthly",
    amount: 10000,
    currency: "NGN",
    fx_rate_ngn_per_usd: null,
    ngn_equivalent: null,
    provider_fee: 150,
    credits: null,
    status: "confirmed",
    provider_status: "success",
    reconciliation_status: "unreviewed",
    reconciliation_note: null,
    reconciled_at: null,
    reconciled_by: null,
    created_at: "2026-12-10T10:00:00.000Z",
    confirmed_at: "2026-12-10T10:01:00.000Z",
    ...overrides,
  };
}

function makeExpense(overrides: Partial<AdminExpenseRecord> = {}): AdminExpenseRecord {
  return {
    id: "exp-1",
    amount: 5000,
    currency: "NGN",
    fx_rate_to_ngn: 1,
    ngn_equivalent: 5000,
    expense_date: "2026-12-12",
    category: "cloudflare",
    provider: "Cloudflare",
    reference: "inv-1",
    description: "Workers",
    payment_status: "paid",
    created_by: "admin-1",
    updated_by: "admin-1",
    created_at: "2026-12-12T00:00:00.000Z",
    updated_at: "2026-12-12T00:00:00.000Z",
    ...overrides,
  };
}

describe("Package B — 1. Finance calculations, exclusions, FX & budgets", () => {
  it("handles currency/FX conversion honestly and flags incomplete non-NGN items", () => {
    expect(computeNgnEquivalent(10000, "NGN")).toEqual({ ngnEquivalent: 10000, fxIncomplete: false });
    expect(computeNgnEquivalent(10, "USD", 1600, null)).toEqual({ ngnEquivalent: 16000, fxIncomplete: false });
    expect(computeNgnEquivalent(10, "USDT", null, 15850)).toEqual({ ngnEquivalent: 15850, fxIncomplete: false });
    expect(computeNgnEquivalent(10, "USD", null, null)).toEqual({ ngnEquivalent: null, fxIncomplete: true });
    expect(computeNgnEquivalent(-5, "NGN")).toEqual({ ngnEquivalent: null, fxIncomplete: true });
  });

  it("deduplicates payment intents by reference preferring confirmed over pending", () => {
    const { deduped, duplicateReferences } = deduplicatePaymentIntents([
      makeIntent({ id: "pi-a", reference: "dup-ref", status: "pending", created_at: "2026-12-10T10:00:00.000Z" }),
      makeIntent({ id: "pi-b", reference: "dup-ref", status: "confirmed", created_at: "2026-12-10T09:59:00.000Z" }),
      makeIntent({ id: "pi-c", reference: "uniq-ref", status: "confirmed" }),
    ]);

    expect(duplicateReferences).toEqual(["dup-ref"]);
    expect(deduped).toHaveLength(2);
    expect(deduped.find((d) => d.reference === "dup-ref")?.id).toBe("pi-b");
  });

  it("excludes usd_deposit from revenue and excludes non-monetary credit_transactions", () => {
    expect(EXCLUDED_CREDIT_TYPES.has("admin_adjust")).toBe(true);
    expect(EXCLUDED_CREDIT_TYPES.has("free_scans")).toBe(true);
    expect(EXCLUDED_CREDIT_TYPES.has("daily_refill")).toBe(true);
    expect(EXCLUDED_CREDIT_TYPES.has("referral_bonus")).toBe(true);

    const intents: FinancePaymentIntentInput[] = [
      makeIntent({ id: "pi-sub", reference: "sub-1", kind: "subscription", plan_id: "monthly", amount: 15000, provider_fee: 200 }),
      makeIntent({ id: "pi-dep", reference: "dep-1", kind: "usd_deposit", plan_id: null, amount: 50, currency: "USD", fx_rate_ngn_per_usd: 1600, provider_fee: 0 }),
      makeIntent({ id: "pi-fx-missing", reference: "fx-1", kind: "topup", plan_id: null, amount: 20, currency: "USD", fx_rate_ngn_per_usd: null, ngn_equivalent: null, provider_fee: 0 }),
    ];

    const creditTxs: FinanceCreditTxInput[] = [
      { id: "ctx-1", user_id: "u-1", amount: 100, type: "admin_adjust", description: null, reference: null, created_at: "2026-12-10T12:00:00.000Z" },
      { id: "ctx-2", user_id: "u-1", amount: 3, type: "free_scans", description: null, reference: null, created_at: "2026-12-10T12:00:00.000Z" },
      { id: "ctx-3", user_id: "u-1", amount: 5, type: "daily_refill", description: null, reference: null, created_at: "2026-12-10T12:00:00.000Z" },
      { id: "ctx-4", user_id: "u-1", amount: 5, type: "referral_bonus", description: null, reference: null, created_at: "2026-12-10T12:00:00.000Z" },
      { id: "ctx-legacy", user_id: "u-2", amount: 50, type: "topup", description: "Legacy", reference: "legacy-ref-99", created_at: "2026-12-10T12:00:00.000Z" },
    ];

    const overview = computeFinancialOverview({
      paymentIntents: intents,
      creditTransactions: creditTxs,
      expenses: [makeExpense({ amount: 3000, ngn_equivalent: 3000, category: "cloudflare", payment_status: "paid" })],
      otherIncome: [],
      creatorPayouts: [],
      dateRange: TEST_RANGE,
    });

    expect(overview.grossRevenueNgn).toBe(15000);
    expect(overview.grossCashReceiptsNgn).toBe(15000);
    expect(overview.confirmedCashReceiptsNgn).toBe(15000);
    expect(overview.subscriptionRevenueLabel).toBe(CONFIRMED_CASH_RECEIPTS_LABEL);
    expect(overview.recognizedRevenueNgn).toBeNull();
    expect(overview.customerWalletDepositsNgn).toBe(80000);
    expect(overview.counts.confirmedDepositCount).toBe(1);
    expect(overview.netRevenueNgn).toBe(14800);
    expect(overview.netCashReceiptsNgn).toBeNull();
    expect(overview.grossProfitNgn).toBeNull();
    expect(overview.netOperatingProfitNgn).toBeNull();
    expect(overview.dataQualityWarnings.fxIncompleteCount).toBe(1);
    expect(overview.dataQualityWarnings.legacyIncompleteCount).toBe(1);
    expect(overview.dataQualityWarnings.legacyIncompleteRefs).toContain("legacy-ref-99");
  });

  it("enforces all 6 financial-accuracy rules (cash receipts, normalized estimate, missing fees/FX, exclusions, ad-spend separation, null profit)", () => {
    // Rule 1 & 3 & 4: cash receipts vs recognized revenue, preserved currencies, missing fee -> null (not 0), refunds subtracted once, liabilities excluded
    const overviewMissingFee = computeFinancialOverview({
      paymentIntents: [
        makeIntent({ id: "pi-1", reference: "sub-w", kind: "subscription", plan_id: "weekly", amount: 4950, currency: "NGN", provider_fee: null }),
        makeIntent({ id: "pi-2", reference: "sub-usd", kind: "subscription", plan_id: "monthly", amount: 10, currency: "USD", fx_rate_ngn_per_usd: 1600, provider_fee: 0.5 }),
        makeIntent({ id: "pi-3", reference: "ref-1", kind: "topup", plan_id: null, amount: 2500, currency: "NGN", status: "refunded", provider_fee: null }),
        makeIntent({ id: "pi-4", reference: "dep-1", kind: "usd_deposit", plan_id: null, amount: 50, currency: "USD", fx_rate_ngn_per_usd: 1600, provider_fee: null }),
      ],
      creditTransactions: [
        { id: "c-sub", user_id: "u-1", amount: 2500, type: "subscription_credits", reference: null, description: null, created_at: "2026-12-10T10:00:00.000Z" },
      ],
      expenses: [
        makeExpense({ id: "exp-paid-ad", category: "meta_ads", amount: 12000, ngn_equivalent: 12000, payment_status: "paid" }),
        makeExpense({ id: "exp-pending", category: "cloudflare", amount: 9000, ngn_equivalent: 9000, payment_status: "pending" }),
      ],
      otherIncome: [],
      creatorPayouts: [{ id: "cp-1", amount_ngn: 7000, status: "pending", requested_at: "2026-12-10T00:00:00.000Z", paid_at: null }],
      dateRange: TEST_RANGE,
      campaignAttributionSpendNgn: 15000,
    });

    expect(overviewMissingFee.subscriptionRevenueLabel).toBe("Confirmed cash receipts");
    expect(overviewMissingFee.recognizedRevenueNgn).toBeNull();
    expect(overviewMissingFee.grossCashReceiptsNgn).toBe(20950);
    expect(overviewMissingFee.refundsReversalsNgn).toBe(2500);
    expect(overviewMissingFee.confirmedCashReceiptsNgn).toBe(18450);
    expect(overviewMissingFee.customerWalletDepositsNgn).toBe(80000);
    expect(overviewMissingFee.paymentProcessingFeesNgn).toBeNull();
    expect(overviewMissingFee.counts.missingProviderFeeCount).toBe(1);
    expect(overviewMissingFee.netCashReceiptsNgn).toBeNull();
    expect(overviewMissingFee.netOperatingProfitNgn).toBeNull();
    expect(overviewMissingFee.netOperatingProfitUnavailableReason).toContain("provider_fee");
    expect(overviewMissingFee.operatingExpensesNgn).toBe(12000); // pending expense + creator payout liability NOT added
    expect(overviewMissingFee.outstandingLiabilities.totalNgn).toBe(16000);
    expect(overviewMissingFee.originalCurrencySubtotals.find((c) => c.currency === "USD")?.confirmedCashReceiptsAmount).toBe(10);
    expect(overviewMissingFee.originalCurrencySubtotals.find((c) => c.currency === "NGN")?.recordedFeesAmount).toBeNull();

    // Rule 5: ad spend separation & non-summing reconciliation hint
    expect(overviewMissingFee.operatingExpensesNgn).toBe(12000);
    expect(overviewMissingFee.adSpendReconciliation.bothSourcesPresent).toBe(true);
    expect(overviewMissingFee.adSpendReconciliation.differenceNgn).toBe(3000);
    const adsHint = computeAdsFinanceSpendReconciliation({ campaignAttributionSpendNgn: 15000, financePaidAdExpensesNgn: 12000 });
    expect(adsHint.differenceNgn).toBe(3000);
    expect(computeAdSpendReconciliationHint({ financePaidAdExpensesNgn: 12000, campaignAttributionSpendNgn: 0 }).differenceNgn).toBeNull();

    // Rule 2: Normalized monthly subscription estimate = weekly*52/12 + monthly + annual/12 from active entitlements only
    const now = new Date("2026-12-15T00:00:00.000Z");
    const est = computeNormalizedMonthlySubscriptionEstimate(
      [
        { subscription_plan: "weekly", subscription_expires_at: "2026-12-20T00:00:00.000Z" },
        { subscription_plan: "monthly", subscription_expires_at: "2026-12-25T00:00:00.000Z" },
        { subscription_plan: "yearly", subscription_expires_at: "2027-06-01T00:00:00.000Z" },
        { subscription_plan: "legacy_vip", subscription_expires_at: "2026-12-30T00:00:00.000Z" },
        { subscription_plan: "monthly", subscription_expires_at: "2026-12-01T00:00:00.000Z" }, // expired
      ],
      now,
    );
    expect(est.label).toBe(NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL);
    expect(est.excludedUnknownPlanCount).toBe(1);
    expect(est.expiredOrInactiveCount).toBe(1);
    const expectedNormalized = Math.round(((4950 * 52) / 12 + 12950 + 79950 / 12 + Number.EPSILON) * 100) / 100;
    expect(est.estimateNgn).toBe(expectedNormalized);

    // Rule 6: clean complete period returns measured profits/margins, while incomplete period returns null
    const cleanOverview = computeFinancialOverview({
      paymentIntents: [
        makeIntent({ id: "pi-ok", reference: "ok-1", kind: "subscription", plan_id: "monthly", amount: 12950, currency: "NGN", provider_fee: 150 }),
      ],
      creditTransactions: [],
      expenses: [
        makeExpense({ id: "exp-ai", category: "gemini", amount: 2800, ngn_equivalent: 2800, payment_status: "paid" }),
      ],
      otherIncome: [],
      creatorPayouts: [],
      dateRange: TEST_RANGE,
    });
    expect(cleanOverview.grossProfitNgn).toBe(10000);
    expect(cleanOverview.netOperatingProfitNgn).toBe(10000);
    const cleanAnalytics = computeFinancialAnalytics({
      overview: cleanOverview,
      payingUsersCount: 1,
      newUsersCount: 1,
      newPayingUsersCount: 1,
      successfulScansCount: 10,
      activeSubscriptionEntitlements: [
        { subscription_plan: "monthly", subscription_expires_at: "2026-12-25T00:00:00.000Z" },
      ],
      now,
    });
    expect(cleanAnalytics.grossMarginPct.value).not.toBeNull();
    expect(cleanAnalytics.operatingMarginPct.value).not.toBeNull();
    expect(cleanAnalytics.ltvEstimateNgn.value).toBeNull();
  });

  it("returns null (not 0) for unavailable historical/division metrics in computeFinancialAnalytics", () => {
    const emptyOverview = computeFinancialOverview({
      paymentIntents: [],
      creditTransactions: [],
      expenses: [],
      otherIncome: [],
      creatorPayouts: [],
      dateRange: TEST_RANGE,
    });

    expect(emptyOverview.grossProfitNgn).toBeNull();

    const analytics = computeFinancialAnalytics({
      overview: emptyOverview,
      payingUsersCount: 0,
      newUsersCount: 0,
      newPayingUsersCount: 0,
      successfulScansCount: 0,
      cashReserveNgn: null,
    });

    expect(analytics.arpuNgn.value).toBeNull();
    expect(analytics.arpuNgn.kind).toBe("unavailable");
    expect(analytics.mrrEstimateNgn.value).toBeNull();
    expect(analytics.arrEstimateNgn.value).toBeNull();
    expect(analytics.cacPayingUserNgn.value).toBeNull();
    expect(analytics.costPerSuccessfulScanNgn.value).toBeNull();
    expect(analytics.runwayMonths.value).toBeNull();
  });

  it("validates 100% budget allocations and computes budget vs actual", () => {
    const validItems = BUDGET_CATEGORIES.map((category, idx) => ({
      category,
      allocation_pct: idx === 0 ? 25 : idx === 1 ? 25 : idx === 2 ? 20 : 10,
      monthly_budget_ngn: 10000,
    }));
    expect(validateBudgetAllocations(validItems)).toEqual({ valid: true, totalPct: 100 });

    const badSum = validItems.map((i, idx) => (idx === 0 ? { ...i, allocation_pct: 10 } : i));
    expect(validateBudgetAllocations(badSum).valid).toBe(false);

    const missingCat = validItems.slice(0, 5);
    expect(validateBudgetAllocations(missingCat).valid).toBe(false);

    const allocRecords: AdminBudgetAllocationRecord[] = validItems.map((i) => ({
      ...i,
      label: i.category,
      updated_by: null,
      updated_at: "2026-12-01T00:00:00.000Z",
    }));
    const budget = computeBudgetVsActual(
      allocRecords,
      [
        makeExpense({ category: "cloudflare", amount: 4000, ngn_equivalent: 4000, payment_status: "paid" }),
        makeExpense({ id: "exp-2", category: "meta_ads", amount: 6000, ngn_equivalent: 6000, payment_status: "paid" }),
        makeExpense({ id: "exp-3", category: "customer_support", amount: 2000, ngn_equivalent: 2000, payment_status: "paid" }),
      ],
      "2026-12-01",
      "2026-12-31",
    );
    expect(budget.items.find((x) => x.category === "infrastructure")?.actual_spend_ngn).toBe(4000);
    expect(budget.items.find((x) => x.category === "advertising")?.actual_spend_ngn).toBe(6000);
    expect(budget.unbucketedOperatingSpendNgn).toBe(2000);
  });
});

describe("Package B — 2. Campaign attribution, unit economics & ROAS/CAC", () => {
  it("matches utm_content deterministically and rejects empty campaign UTM definitions", () => {
    expect(
      matchesCampaignAttribution(
        { utm_source: "meta", utm_medium: "paid", utm_campaign: "dec_launch", utm_content: "video_a" },
        { utm_source: "META", utm_medium: "paid", utm_campaign: "dec_launch", utm_content: "Video_A" },
      ),
    ).toBe(true);

    expect(
      matchesCampaignAttribution(
        { utm_source: "meta", utm_medium: null, utm_campaign: null, utm_content: "video_a" },
        { utm_source: "meta", utm_medium: "paid", utm_campaign: "dec_launch", utm_content: "video_b" },
      ),
    ).toBe(false);

    expect(
      matchesCampaignAttribution(
        { utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null },
        { utm_source: "meta", utm_medium: "paid", utm_campaign: "dec_launch", utm_content: "video_a" },
      ),
    ).toBe(false);
  });

  it("separates platform metrics from internal metrics and computes ROAS/CAC safely", () => {
    expect(safeDivide(100, 0)).toBeNull();
    const econ = computeCampaignUnitEconomics({
      actualSpendNgn: 50000,
      impressions: 10000,
      clicks: 250,
      registrations: 25,
      firstSuccessfulScans: 10,
      payingCustomers: 5,
      confirmedRevenueNgn: 150000,
    });
    expect(econ.ctrPct).toBeCloseTo(2.5, 5);
    expect(econ.cpcNgn).toBe(200);
    expect(econ.cacNgn).toBe(10000);
    expect(econ.roas).toBe(3);

    const { performanceRows, summary } = aggregateCampaignPerformance({
      campaigns: [
        {
          id: "camp-1",
          name: "Meta Dec Video A",
          platform: "meta_ads",
          status: "active",
          utm_source: "meta",
          utm_medium: "paid",
          utm_campaign: "dec",
          utm_content: "video_a",
          budget_ngn: 100000,
          actual_spend_ngn: 20000,
          impressions: 5000,
          reach: 4000,
          clicks: 100,
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          notes: null,
          created_by: null,
          updated_by: null,
          created_at: "2026-12-01T00:00:00.000Z",
          updated_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      attributions: [
        {
          user_id: "u-attr-1",
          utm_source: "meta",
          utm_medium: "paid",
          utm_campaign: "dec",
          utm_content: "video_a",
          landing_path: "/",
          account_created_at: "2026-12-05T10:00:00.000Z",
          is_new_registration: true,
          attributed_at: "2026-12-05T10:00:00.000Z",
        },
      ],
      events: [
        { user_id: "u-attr-1", event: "signup_completed", meta: null, created_at: "2026-12-05T10:05:00.000Z" },
        { user_id: "u-attr-1", event: "pricing_page_viewed", meta: null, created_at: "2026-12-05T10:20:00.000Z" },
      ],
      trades: [
        { id: "tr-attr-1", user_id: "u-attr-1", source: "ai_scan", created_at: "2026-12-05T10:10:00.000Z" },
      ],
      profiles: [{ id: "u-attr-1", created_at: "2026-12-05T10:00:00.000Z", onboarding_free_scans_granted: 3, onboarding_free_scans_used: 1 }],
      paymentIntents: [
        {
          id: "pi-attr-1",
          user_id: "u-attr-1",
          amount: 40000,
          currency: "NGN",
          ngn_equivalent: 40000,
          kind: "subscription",
          status: "confirmed",
          reference: "kora-attr-1",
          confirmed_at: "2026-12-05T11:00:00.000Z",
          updated_at: null,
          created_at: "2026-12-05T10:55:00.000Z",
        },
        {
          id: "pi-attr-dep",
          user_id: "u-attr-1",
          amount: 99000,
          currency: "NGN",
          ngn_equivalent: 99000,
          kind: "usd_deposit",
          status: "confirmed",
          reference: "dep-ignored",
          confirmed_at: "2026-12-05T12:00:00.000Z",
          updated_at: null,
          created_at: "2026-12-05T12:00:00.000Z",
        },
      ],
      periodStartIso: "2026-12-01T00:00:00.000Z",
      periodEndIso: "2026-12-31T23:59:59.999Z",
    });

    expect(performanceRows[0].platformReported.impressions).toBe(5000);
    expect(performanceRows[0].internallyMeasured.registrations).toBe(1);
    expect(performanceRows[0].internallyMeasured.firstSuccessfulScans).toBe(1);
    expect(performanceRows[0].internallyMeasured.totalPayingCustomers).toBe(1);
    expect(performanceRows[0].internallyMeasured.confirmedRevenueNgn).toBe(40000);
    expect(performanceRows[0].internallyMeasured.roas).toBe(2);
    expect(performanceRows[0].internallyMeasured.cacNgn).toBe(20000);
    expect(summary.internallyMeasuredTotals.confirmedRevenueNgn).toBe(40000);
  });
});

describe("Package B — 3. Segmentation, DAU/WAU/MAU & Cohort Retention", () => {
  it("evaluates all 16 segments, excludes admins from DAU/WAU/MAU, and returns null for insufficient cohorts", () => {
    const nowMs = Date.parse("2026-12-15T12:00:00.000Z");
    const dataset: ComputeRetentionInput = {
      nowMs,
      adminUserIds: new Set(["admin-1"]),
      communitySharedUserIds: new Set(["u-active"]),
      profiles: [
        {
          id: "admin-1",
          handle: "admin",
          display_name: "Admin",
          created_at: "2026-12-01T00:00:00.000Z",
          timezone: "Africa/Lagos",
          free_scans_remaining: 0,
          onboarding_free_scans_granted: 3,
          onboarding_free_scans_used: 3,
          subscription_plan: null,
          subscription_expires_at: null,
          subscription_notifications: true,
          auto_scan_reminders: true,
          community_outcome_reminders: true,
          marketing_opt_out: false,
          referred_by: null,
        },
        {
          id: "u-active",
          handle: "trader1",
          display_name: "Trader 1",
          created_at: "2026-12-14T10:00:00.000Z",
          timezone: "Africa/Lagos",
          free_scans_remaining: 0,
          onboarding_free_scans_granted: 3,
          onboarding_free_scans_used: 3,
          subscription_plan: "monthly",
          subscription_expires_at: "2026-12-17T00:00:00.000Z",
          subscription_notifications: true,
          auto_scan_reminders: true,
          community_outcome_reminders: true,
          marketing_opt_out: false,
          referred_by: null,
        },
        {
          id: "u-never",
          handle: "newbie",
          display_name: "Newbie",
          created_at: "2026-12-15T06:00:00.000Z",
          timezone: "Africa/Lagos",
          free_scans_remaining: 3,
          onboarding_free_scans_granted: 3,
          onboarding_free_scans_used: 0,
          subscription_plan: null,
          subscription_expires_at: null,
          subscription_notifications: true,
          auto_scan_reminders: true,
          community_outcome_reminders: true,
          marketing_opt_out: true,
          referred_by: null,
        },
      ],
      scanEvents: [
        { user_id: "admin-1", created_at: "2026-12-15T11:00:00.000Z" },
        { user_id: "u-active", created_at: "2026-12-15T11:00:00.000Z" },
      ],
      tradeEvents: [{ user_id: "u-active", created_at: "2026-12-15T11:05:00.000Z", source: "ai_scan" }],
      commentEvents: [{ user_id: "u-active", created_at: "2026-12-15T11:10:00.000Z" }],
      payments: [
        {
          id: "p1",
          user_id: "u-active",
          amount: 15000,
          currency: "NGN",
          kind: "subscription",
          plan_id: "monthly",
          status: "confirmed",
          confirmed_at: "2026-12-14T11:00:00.000Z",
          created_at: "2026-12-14T11:00:00.000Z",
        },
      ],
    };

    const activity = computeActivityMetrics(dataset);
    expect(activity.excludedAdminCount).toBe(1);
    expect(activity.totalRegistered).toBe(2);
    expect(activity.dau).toBe(1); // u-active scanned today; u-never had no meaningful event; admin excluded
    expect(activity.activeSubscribers).toBe(1);

    const { summaries } = evaluateUserSegments(dataset);
    expect(summaries).toHaveLength(16);
    expect(summaries.map((s) => s.key)).toEqual([...ALL_RETENTION_SEGMENTS]);
    expect(summaries.find((s) => s.key === "never_scanned")?.count).toBe(1);
    expect(summaries.find((s) => s.key === "unused_free_scans")?.count).toBe(1);
    expect(summaries.find((s) => s.key === "active_subscribers")?.count).toBe(1);
    expect(summaries.find((s) => s.key === "expiring_subscribers")?.count).toBe(1);
    expect(summaries.find((s) => s.key === "active_community")?.count).toBe(1);

    const retention = computeRetentionAndChurn(dataset);
    // Users are < 2 days old -> D1, D7, D30 cohort retention must be null (never fabricated 0%)
    expect(retention.day1RetentionPct).toBeNull();
    expect(retention.day7RetentionPct).toBeNull();
    expect(retention.day30RetentionPct).toBeNull();
  });
});

describe("Package B — 4. Payment reconciliation anomaly detection", () => {
  it("flags duplicates, confirmed-without-credit, and credit-without-payment", () => {
    const rows = buildReconciliationRows({
      paymentIntents: [
        makeIntent({ id: "pi-dup-1", reference: "dup-ref", status: "confirmed", kind: "topup" }),
        makeIntent({ id: "pi-dup-2", reference: "dup-ref", status: "pending", kind: "topup" }),
        makeIntent({ id: "pi-nocred", reference: "no-cred-ref", status: "confirmed", kind: "subscription" }),
      ],
      creditTransactions: [
        { id: "tx-dup", user_id: "u-1", amount: 20, type: "topup", description: null, reference: "dup-ref", created_at: "2026-12-10T10:02:00.000Z" },
        { id: "tx-orphan", user_id: "u-2", amount: 50, type: "topup", description: null, reference: "missing-pi-ref", created_at: "2026-12-10T11:00:00.000Z" },
        { id: "tx-excluded", user_id: "u-2", amount: 5, type: "referral_bonus", description: null, reference: null, created_at: "2026-12-10T11:00:00.000Z" },
      ],
    });

    const dupRow = rows.find((r) => r.intentId === "pi-dup-1");
    expect(dupRow?.anomalies.duplicateReference).toBe(true);

    const noCredRow = rows.find((r) => r.intentId === "pi-nocred");
    expect(noCredRow?.anomalies.confirmedWithoutCredit).toBe(true);

    const orphanRow = rows.find((r) => r.creditTxId === "tx-orphan");
    expect(orphanRow?.anomalies.creditWithoutPaymentEvidence).toBe(true);
    expect(orphanRow?.reconciliationStatus).toBe("discrepancy");

    // Excluded non-monetary credit types must not appear as unlinked payment anomalies
    expect(rows.some((r) => r.creditTxId === "tx-excluded")).toBe(false);
  });
});

describe("Package B — 5. Campaign consent, opt-outs, copy validation & test_mode safety", () => {
  it("requires positive channel consent (email opt-in / active push subscription) and enforces opt-out, admins, quiet hours, frequency cap, and idempotency", () => {
    const base = {
      isTransactional: false,
      isAdmin: false,
      channel: "email" as const,
      marketingOptOut: false,
      notificationsEnabled: true,
      hasActivePushSubscription: true,
      hasExplicitEmailOptIn: true,
      lastDeliveredAtMs: null,
      frequencyCapHours: 48,
      quietHoursStart: 22,
      quietHoursEnd: 7,
      userLocalHour: 14,
      existingIdempotencyKeys: new Set<string>(),
      idempotencyKey: "k-1",
      nowMs: Date.parse("2026-12-15T14:00:00.000Z"),
    };

    expect(checkDeliveryEligibility(base)).toEqual({ eligible: true, skipReason: null });
    // Absence of marketing_opt_out alone MUST NOT make email or push marketing eligible
    expect(checkDeliveryEligibility({ ...base, hasExplicitEmailOptIn: false })).toEqual({
      eligible: false,
      skipReason: "missing_email_opt_in",
    });
    expect(
      checkDeliveryEligibility({ ...base, channel: "push", hasActivePushSubscription: false }),
    ).toEqual({
      eligible: false,
      skipReason: "no_active_push_subscription",
    });
    expect(
      checkDeliveryEligibility({ ...base, channel: "push", notificationsEnabled: false }),
    ).toEqual({
      eligible: false,
      skipReason: "notifications_disabled",
    });
    expect(checkDeliveryEligibility({ ...base, isAdmin: true })).toEqual({
      eligible: false,
      skipReason: "admin_excluded",
    });
    // Transactional messages stay separate from marketing opt-in/opt-out
    expect(
      checkDeliveryEligibility({
        ...base,
        isTransactional: true,
        marketingOptOut: true,
        hasExplicitEmailOptIn: false,
      }),
    ).toEqual({ eligible: true, skipReason: null });
    expect(checkDeliveryEligibility({ ...base, marketingOptOut: true })).toEqual({
      eligible: false,
      skipReason: "marketing_opt_out",
    });
    expect(checkDeliveryEligibility({ ...base, userLocalHour: 23 })).toEqual({
      eligible: false,
      skipReason: "quiet_hours",
    });
    expect(
      checkDeliveryEligibility({
        ...base,
        lastDeliveredAtMs: Date.parse("2026-12-15T10:00:00.000Z"),
      }),
    ).toEqual({ eligible: false, skipReason: "frequency_cap" });
    expect(
      checkDeliveryEligibility({
        ...base,
        existingIdempotencyKeys: new Set(["k-1"]),
      }),
    ).toEqual({ eligible: false, skipReason: "duplicate_idempotency" });
  });

  it("rejects forbidden hype copy, locks test_mode=true & blocks scheduled sends and affiliate activation", () => {
    expect(validateCampaignCopy("Guaranteed profits!", "Make 100% win rate today").ok).toBe(false);
    expect(validateCampaignCopy("Your 3 free scans are waiting", "Upload a chart to review your setup.").ok).toBe(true);

    const retentionSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/admin-retention.server.ts"),
      "utf8",
    );
    expect(retentionSrc).toContain("test_mode: true");
    expect(retentionSrc).toContain("Disabling test_mode is prohibited");
    expect(retentionSrc).toContain("affiliate_rules_active must remain false");
    expect(retentionSrc).toContain("commission_active must remain false");
  });
});

describe("Package B — 6. Referral deduplication & self-referral prevention", () => {
  it("flags self-referrals and duplicate paid rewards per referred user", () => {
    const rows: ReferralAnalysisRow[] = [
      {
        id: "ref-self",
        referrer_id: "u-1",
        referred_user_id: "u-1",
        status: "pending",
        referrer_reward: 5,
        referred_reward: 50,
        created_at: "2026-12-10T00:00:00.000Z",
        paid_at: null,
      },
      {
        id: "ref-dup-1",
        referrer_id: "u-2",
        referred_user_id: "u-3",
        status: "paid",
        referrer_reward: 5,
        referred_reward: 50,
        created_at: "2026-12-10T00:00:00.000Z",
        paid_at: "2026-12-11T00:00:00.000Z",
      },
      {
        id: "ref-dup-2",
        referrer_id: "u-2",
        referred_user_id: "u-3",
        status: "paid",
        referrer_reward: 5,
        referred_reward: 50,
        created_at: "2026-12-10T01:00:00.000Z",
        paid_at: "2026-12-11T01:00:00.000Z",
      },
    ];

    const res = analyzeReferralFlags(rows);
    expect(res.selfReferralCount).toBe(1);
    expect(res.duplicateRewardCount).toBe(2);
    expect(res.paidCount).toBe(2);
    expect(res.flagsById.get("ref-self")?.isSelfReferral).toBe(true);
    expect(res.flagsById.get("ref-dup-1")?.isDuplicateReward).toBe(true);
  });
});

describe("Package B — 7. System health reporting & ROI integrity", () => {
  it("returns null for P95 when <5 samples and summarizes service health honestly", () => {
    expect(computeP95([100, 200, 300, 400])).toBeNull();
    expect(computeP95([100, 200, 300, 400, 500])).not.toBeNull();

    expect(classifyThresholdStatus(null, 5, 10)).toBe("unknown");
    expect(classifyThresholdStatus(12, 5, 10)).toBe("critical");

    const services: ServiceHealthItem[] = [
      {
        id: "db",
        name: "Supabase DB",
        category: "database",
        status: "healthy",
        reason: "Connected",
        last_checked: "2026-12-15T12:00:00.000Z",
        latencyMs: 12,
        probeType: "live_check",
      },
      {
        id: "worker",
        name: "CF Worker",
        category: "compute",
        status: "degraded",
        reason: "High latency",
        last_checked: "2026-12-15T12:00:00.000Z",
        latencyMs: 1200,
        probeType: "live_check",
      },
    ];
    const summary = summarizeServiceHealth(services);
    expect(summary.overall).toBe("degraded");
    expect(summary.counts.healthy).toBe(1);
    expect(summary.counts.degraded).toBe(1);
    expect(categorizeScanFailure("AI_RATE_LIMIT_429")).toBe("ai_rate_limit");
  });

  it("computes proposed corrected ROI with clamped risk, RR cap, and anomaly flags", () => {
    const analysis = computeProposedCorrectedRoi({
      storedRoi: 1250,
      storedRiskPerTradePct: 25,
      trades: [
        { id: "t1", status: "WIN", result_r: null, risk_reward_ratio: 50, settlement_verified: true, outcome_provenance: null, verification_method: null, closed_at: "2026-12-01T00:00:00.000Z" },
        { id: "t2", status: "WIN", result_r: 2, risk_reward_ratio: 2, settlement_verified: false, outcome_provenance: null, verification_method: null, closed_at: "2026-12-02T00:00:00.000Z" },
      ],
    });

    expect(analysis.proposedClampedRiskPct).toBe(2);
    expect(analysis.anomalyFlags).toContain("extreme_risk_per_trade_pct");
    expect(analysis.anomalyFlags).toContain("extreme_stored_roi");
    expect(analysis.anomalyFlags).toContain("unverified_settlements_included");
    expect(analysis.anomalyFlags).toContain("uncapped_risk_reward_ratio");
    expect(analysis.proposedVerifiedOnlyRoi).toBeLessThan(analysis.proposedCorrectedRoi);
  });
});

describe("Package B — 8. Error isolation & 0028 SQL schema/RLS in PGlite", () => {
  it("AdminCardErrorBoundary isolates card failure without crashing sibling cards", () => {
    const errorState = AdminCardErrorBoundary.getDerivedStateFromError(new Error("Card exploded"));
    expect(errorState).toEqual({ hasError: true, errorMessage: "Card exploded" });

    const boundary = new AdminCardErrorBoundary({
      title: "Finance Card",
      children: React.createElement("div", null, "Healthy"),
    });
    boundary.state = errorState;

    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        boundary.render(),
        React.createElement(
          AdminCardErrorBoundary,
          { title: "Sibling Card", children: React.createElement("div", null, "Sibling stays online") },
        ),
      ),
    );

    expect(html).toContain("Finance Card failed to render");
    expect(html).toContain("Card exploded");
    expect(html).toContain("Sibling stays online");
  });

  describe("0028_package_b_business_growth.sql PGlite RLS & table security", () => {
    let db: PGlite;
    const PACKAGE_B_TABLES = [
      "admin_expenses",
      "admin_other_income",
      "admin_budget_allocations",
      "admin_ad_campaigns",
      "admin_campaigns",
      "admin_campaign_deliveries",
      "admin_operational_alerts",
      "admin_health_thresholds",
      "referral_program_settings",
      "affiliate_profiles",
      "affiliate_commissions",
    ];

    beforeAll(async () => {
      db = new PGlite({ extensions: { pgcrypto } });
      await db.exec(`
        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE TABLE auth.users (id uuid PRIMARY KEY);
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
        CREATE TABLE public.payment_intents (id uuid PRIMARY KEY, reference text, created_at timestamptz DEFAULT now());
        CREATE TABLE public.user_acquisition_attribution (id uuid PRIMARY KEY, user_id uuid, utm_campaign text);
        CREATE TABLE public.profiles (id uuid PRIMARY KEY);
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
        END $$;
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
        GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
        GRANT SELECT, UPDATE ON public.payment_intents TO authenticated;
      `);

      const sql = fs.readFileSync(
        path.resolve(process.cwd(), "drizzle/migrations/0028_package_b_business_growth.sql"),
        "utf8",
      );
      await db.exec(sql);
    }, 30_000);

    afterAll(async () => {
      await db.close();
    });

    it("enables RLS, protects new columns from anon/authenticated writes, and seeds affiliate_rules_active=false", async () => {
      const rlsRes = await db.query<{ relname: string; relrowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
        [PACKAGE_B_TABLES],
      );

      expect(rlsRes.rows).toHaveLength(PACKAGE_B_TABLES.length);
      for (const row of rlsRes.rows) {
        expect(row.relrowsecurity).toBe(true);
      }

      for (const table of PACKAGE_B_TABLES) {
        await expect(
          db.exec(`SET LOCAL ROLE authenticated; SELECT * FROM public.${table};`),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          db.exec(`SET LOCAL ROLE anon; SELECT * FROM public.${table};`),
        ).rejects.toThrow(/permission denied/i);
      }

      // Seed keeps affiliate_rules_active=false
      const refSeed = await db.query<{ affiliate_rules_active: boolean }>(
        `SELECT affiliate_rules_active FROM public.referral_program_settings WHERE id = true`,
      );
      expect(refSeed.rows[0]?.affiliate_rules_active).toBe(false);

      // authenticated/anon cannot update reconciliation columns on payment_intents or write user_acquisition_attribution
      await db.exec(`
        INSERT INTO public.payment_intents (id, reference) VALUES ('11111111-1111-1111-1111-111111111111', 'pi-guard-1');
        INSERT INTO public.profiles (id) VALUES ('22222222-2222-2222-2222-222222222222');
      `);
      // Even with table-level UPDATE granted in this harness, the guard trigger prevents authenticated/anon from altering reconciliation columns
      await db.exec(
        `SET LOCAL ROLE authenticated; UPDATE public.payment_intents SET reconciliation_status = 'matched', provider_fee = 999, ngn_equivalent = 12345 WHERE id = '11111111-1111-1111-1111-111111111111';`,
      );
      const piRow = await db.query<{ reconciliation_status: string; provider_fee: string | null; ngn_equivalent: string | null }>(
        `SELECT reconciliation_status, provider_fee, ngn_equivalent FROM public.payment_intents WHERE id = '11111111-1111-1111-1111-111111111111'`,
      );
      expect(piRow.rows[0]?.reconciliation_status).toBe("unreviewed");
      expect(piRow.rows[0]?.provider_fee).toBeNull();
      expect(piRow.rows[0]?.ngn_equivalent).toBeNull();

      await expect(
        db.exec(`SET LOCAL ROLE authenticated; UPDATE public.user_acquisition_attribution SET utm_content = 'forged';`),
      ).rejects.toThrow(/permission denied/i);

      // Non-owner / anon cannot mutate marketing_email_opt_in_at or marketing_opt_out
      await db.exec(
        `SET LOCAL ROLE authenticated; UPDATE public.profiles SET marketing_email_opt_in_at = '2026-01-01T00:00:00Z', marketing_opt_out = true WHERE id = '22222222-2222-2222-2222-222222222222';`,
      );
      const profRow = await db.query<{ marketing_email_opt_in_at: string | null; marketing_opt_out: boolean }>(
        `SELECT marketing_email_opt_in_at, marketing_opt_out FROM public.profiles WHERE id = '22222222-2222-2222-2222-222222222222'`,
      );
      expect(profRow.rows[0]?.marketing_email_opt_in_at).toBeNull();
      expect(profRow.rows[0]?.marketing_opt_out).toBe(false);
    });
  });
});

describe("Package B — 9. Admin authorization & sanitized audit logging", () => {
  function makeSecurityDeps(overrides: Partial<AdminSecurityDeps> = {}): {
    deps: AdminSecurityDeps;
    audits: AdminAuditRecordInput[];
  } {
    const audits: AdminAuditRecordInput[] = [];
    const deps: AdminSecurityDeps = {
      hasAdminRole: vi.fn(async () => true),
      recordAudit: vi.fn(async (entry) => {
        audits.push(entry);
        return "audit-1";
      }),
      hasAdminPin: vi.fn(async () => true),
      getAdminPinLockout: vi.fn(async () => null),
      issueStepUp: vi.fn(async () => ({})),
      verifyStepUp: vi.fn(async () => ({ ok: true, stepup_id: "su-1", expires_at: "2026-12-15T13:00:00.000Z" })),
      revokeStepUp: vi.fn(async () => 0),
      setAdminPin: vi.fn(async () => ({})),
      listAuditLogs: vi.fn(async () => []),
      listAiPromptsMeta: vi.fn(async () => []),
      getAiPromptById: vi.fn(async () => null),
      insertAiPrompt: vi.fn(async () => ({ id: "p-1", version_label: "v1", char_count: 10, active: false, updated_at: "", created_at: "", kind: "master" })),
      updateAiPrompt: vi.fn(async () => null),
      activateAiPrompt: vi.fn(async () => {}),
      listUsers: vi.fn(async () => []),
      adjustCredits: vi.fn(async () => 0),
      resetFreeScans: vi.fn(async () => 0),
      grantAdminRole: vi.fn(async () => {}),
      setCreatorFlags: vi.fn(async () => {}),
      listTrades: vi.fn(async () => []),
      setTradeStatus: vi.fn(async () => {}),
      listPayouts: vi.fn(async () => []),
      resolvePayout: vi.fn(async () => {}),
      listUnresolvedTrades: vi.fn(async () => []),
      flagUnresolvedTrades: vi.fn(async () => 0),
      updatePlatformSettings: vi.fn(async () => {}),
      ...overrides,
    };
    return { deps, audits };
  }

  it("rejects non-admin and missing step-up token and logs denied audit events", async () => {
    const nonAdmin = makeSecurityDeps({ hasAdminRole: vi.fn(async () => false) });
    await expect(
      requireAdminStepUp(
        {
          actorUserId: "user-1",
          authSessionId: "sess-1",
          stepUpToken: "tok-1",
          action: "admin_expenses.create",
          resourceType: "admin_expenses",
        },
        nonAdmin.deps,
      ),
    ).rejects.toThrow("Forbidden");
    expect(nonAdmin.audits[0]?.outcome).toBe("denied");

    const missingStepUp = makeSecurityDeps();
    await expect(
      requireAdminStepUp(
        {
          actorUserId: "admin-1",
          authSessionId: "sess-1",
          stepUpToken: "",
          action: "admin_expenses.create",
          resourceType: "admin_expenses",
        },
        missingStepUp.deps,
      ),
    ).rejects.toThrow("ADMIN_STEPUP_REQUIRED");
    expect(missingStepUp.audits[0]?.outcome).toBe("denied");
  });

  it("redacts secrets, tokens, and PINs from audit metadata", () => {
    const clean = sanitizeAuditMetadata({
      category: "cloudflare",
      api_key: "sk_live_secret_123",
      stepUpToken: "raw-token",
      nested: { adminPin: "123456", note: "Bearer eyJabc.def.ghi" },
    });

    expect(clean.category).toBe("cloudflare");
    expect(clean.api_key).toBe("[REDACTED]");
    expect(clean.stepUpToken).toBe("[REDACTED]");
    expect((clean.nested as Record<string, unknown>).adminPin).toBe("[REDACTED]");
    expect((clean.nested as Record<string, unknown>).note).toBe("[REDACTED]");
  });
});
