/**
 * Server-only Financial Management Center (Workstream A) and
 * Payment Reconciliation Center (Workstream D).
 *
 * Pure deterministic calculation helpers are exported for direct unit testing.
 * All database reads/writes enforce `requireAdminStepUp` and `recordAdminAuditServer`.
 */

import { SUBSCRIPTION_PLANS, type PlanId } from "@/lib/payments/packs";
import {
  recordAdminAuditServer,
  requireAdminStepUp,
} from "@/lib/admin-security.server";

/* -------------------------------------------------------------------------- */
/*  Constants & Types                                                         */
/* -------------------------------------------------------------------------- */

export const FINANCE_PERIODS = [
  "today",
  "yesterday",
  "weekly",
  "monthly",
  "yearly",
  "custom",
] as const;
export type FinancePeriod = (typeof FINANCE_PERIODS)[number];

export const EXPENSE_CATEGORIES = [
  "cloudflare",
  "supabase",
  "gemini",
  "resend",
  "domain_infrastructure",
  "meta_ads",
  "google_youtube_ads",
  "other_marketing",
  "payment_processing",
  "dev_tools",
  "antigravity_ai_credits",
  "customer_support",
  "staff_contractors",
  "creator_payouts",
  "other_operating",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  cloudflare: "Cloudflare",
  supabase: "Supabase",
  gemini: "Gemini AI",
  resend: "Resend Email",
  domain_infrastructure: "Domain & Infrastructure",
  meta_ads: "Meta Ads",
  google_youtube_ads: "Google / YouTube Ads",
  other_marketing: "Other Marketing",
  payment_processing: "Payment Processing",
  dev_tools: "Dev Tools",
  antigravity_ai_credits: "Antigravity AI Credits",
  customer_support: "Customer Support",
  staff_contractors: "Staff & Contractors",
  creator_payouts: "Creator Payouts",
  other_operating: "Other Operating",
};

export const EXPENSE_PAYMENT_STATUSES = [
  "paid",
  "pending",
  "overdue",
  "void",
] as const;
export type ExpensePaymentStatus = (typeof EXPENSE_PAYMENT_STATUSES)[number];

export const OTHER_INCOME_CATEGORIES = [
  "advertising",
  "other_approved",
] as const;
export type OtherIncomeCategory = (typeof OTHER_INCOME_CATEGORIES)[number];

export const BUDGET_CATEGORIES = [
  "infrastructure",
  "advertising",
  "product_development",
  "emergency_reserves",
  "owner_distributions",
  "taxes_obligations",
] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

export const BUDGET_CATEGORY_LABELS: Record<BudgetCategory, string> = {
  infrastructure: "Infrastructure & Hosting",
  advertising: "Advertising & Growth",
  product_development: "Product Development",
  emergency_reserves: "Emergency Reserves",
  owner_distributions: "Owner Distributions",
  taxes_obligations: "Taxes & Obligations",
};

export const RECONCILIATION_STATUSES = [
  "unreviewed",
  "matched",
  "discrepancy",
  "resolved",
  "ignored",
] as const;
export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];

/**
 * Non-monetary credit ledger types that MUST NEVER be converted into
 * monetary revenue.
 */
export const EXCLUDED_CREDIT_TYPES = new Set<string>([
  "admin_adjust",
  "free_scans",
  "daily_refill",
  "referral_bonus",
  "referral_credit",
  "subscription_credits",
  "subscription_refill",
  "scan",
  "social_task",
  "trade_unlock",
]);

export const CONFIRMED_CASH_RECEIPTS_LABEL = "Confirmed cash receipts";

export const NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL =
  "Normalized monthly subscription estimate — plans are one-off manual purchases, not automatic recurring billing";

export const AD_SPEND_SEPARATION_NOTE =
  "Finance operating expenses come strictly from admin_expenses. Growth admin_ad_campaigns.actual_spend_ngn is campaign-attribution spend only and is NEVER added to Finance totals.";

/** Direct COGS expense categories used for Gross Profit when known. */
const DIRECT_COST_EXPENSE_CATEGORIES = new Set<ExpenseCategory>([
  "gemini",
  "antigravity_ai_credits",
  "cloudflare",
  "supabase",
  "resend",
  "payment_processing",
]);

/** Direct AI cost categories used for Cost per Successful Scan. */
const AI_COST_CATEGORIES = new Set<ExpenseCategory>([
  "gemini",
  "antigravity_ai_credits",
]);

/** Marketing spend categories used for CAC. */
const MARKETING_COST_CATEGORIES = new Set<ExpenseCategory>([
  "meta_ads",
  "google_youtube_ads",
  "other_marketing",
]);

const EXPENSE_TO_BUDGET_BUCKET: Record<ExpenseCategory, BudgetCategory> = {
  cloudflare: "infrastructure",
  supabase: "infrastructure",
  resend: "infrastructure",
  domain_infrastructure: "infrastructure",
  meta_ads: "advertising",
  google_youtube_ads: "advertising",
  other_marketing: "advertising",
  gemini: "product_development",
  dev_tools: "product_development",
  antigravity_ai_credits: "product_development",
  payment_processing: "other_operating" as never, // handled below
  customer_support: "other_operating" as never,
  staff_contractors: "other_operating" as never,
  creator_payouts: "other_operating" as never,
  other_operating: "other_operating" as never,
};

function mapExpenseCategoryToBudgetBucket(
  category: ExpenseCategory,
): BudgetCategory | null {
  if (
    category === "cloudflare" ||
    category === "supabase" ||
    category === "resend" ||
    category === "domain_infrastructure"
  ) {
    return "infrastructure";
  }
  if (
    category === "meta_ads" ||
    category === "google_youtube_ads" ||
    category === "other_marketing"
  ) {
    return "advertising";
  }
  if (
    category === "gemini" ||
    category === "dev_tools" ||
    category === "antigravity_ai_credits"
  ) {
    return "product_development";
  }
  void EXPENSE_TO_BUDGET_BUCKET;
  return null;
}

/* -------------------------------------------------------------------------- */
/*  Input & Output Record Types                                               */
/* -------------------------------------------------------------------------- */

export interface FinancePaymentIntentInput {
  id: string;
  reference: string;
  user_id: string;
  provider: string;
  kind: string;
  plan_id: string | null;
  credits: number | null;
  amount: number;
  currency: string;
  status: string;
  provider_status: string | null;
  provider_fee?: number | null;
  net_amount?: number | null;
  fx_rate_ngn_per_usd?: number | null;
  ngn_equivalent?: number | null;
  reconciliation_status?: string | null;
  reconciliation_note?: string | null;
  reconciled_at?: string | null;
  reconciled_by?: string | null;
  confirmed_at: string | null;
  created_at: string;
}

export interface FinanceCreditTxInput {
  id: string;
  user_id: string;
  amount: number;
  type: string;
  credit_source_type?: string | null;
  reference: string | null;
  description: string | null;
  created_at: string;
}

export interface AdminExpenseRecord {
  id: string;
  amount: number;
  currency: string;
  fx_rate_to_ngn: number | null;
  ngn_equivalent: number | null;
  expense_date: string;
  category: ExpenseCategory;
  provider: string | null;
  reference: string | null;
  description: string | null;
  payment_status: ExpensePaymentStatus;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminOtherIncomeRecord {
  id: string;
  amount: number;
  currency: string;
  fx_rate_to_ngn: number | null;
  ngn_equivalent: number | null;
  income_date: string;
  category: OtherIncomeCategory;
  source: string | null;
  reference: string | null;
  description: string | null;
  verified: boolean;
  created_by: string | null;
  created_at: string;
}

export interface AdminBudgetAllocationRecord {
  category: BudgetCategory;
  label: string;
  allocation_pct: number;
  monthly_budget_ngn: number;
  updated_by: string | null;
  updated_at: string;
}

export interface FinanceCreatorPayoutInput {
  id: string;
  amount_ngn: number;
  status: string;
  requested_at: string;
  paid_at: string | null;
}

export interface ActiveSubscriptionEntitlementInput {
  user_id?: string;
  subscription_plan: string | null;
  subscription_expires_at: string | null;
}

export interface NormalizedMonthlySubscriptionEstimate {
  label: string;
  estimateNgn: number | null;
  annualizedEstimateNgn: number | null;
  activeWeeklyCount: number;
  activeMonthlyCount: number;
  activeYearlyCount: number;
  excludedUnknownPlanCount: number;
  expiredOrInactiveCount: number;
  note: string;
}

export interface AdSpendReconciliationHint {
  financePaidAdExpensesNgn: number;
  campaignAttributionSpendNgn: number;
  differenceNgn: number | null;
  bothSourcesPresent: boolean;
  note: string;
}

export interface OriginalCurrencySubtotal {
  currency: string;
  confirmedCashReceiptsAmount: number;
  customerDepositsAmount: number;
  refundsReversalsAmount: number;
  recordedFeesAmount: number | null;
  missingFeeCount: number;
}

export type FinanceTimezone = "UTC" | "Africa/Lagos";

export interface FinanceDateRange {
  period: FinancePeriod;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  startIso: string;
  endIso: string;
  days: number;
  timezone?: FinanceTimezone;
}

export interface HistoricalPaymentReconRecord {
  id: string;
  source_table: "credit_transactions" | "payment_intents" | "manual_ledger";
  source_record_id: string;
  reference: string;
  user_id: string | null;
  provider: string;
  payment_kind: string;
  gross_amount: number;
  currency: string;
  provider_fee: number | null;
  net_amount: number | null;
  fx_rate_ngn_per_usd: number | null;
  ngn_equivalent: number | null;
  evidence_source: string;
  verification_status: "pending_review" | "verified" | "mismatch" | "ignored";
  note: string | null;
  reconciled_at: string | null;
  reconciled_by: string | null;
}

export interface LegacyCreditEvidenceResult {
  hasExplicitEvidence: boolean;
  grossAmountNgn: number | null;
  currency: "NGN" | null;
  provider: "korapay" | "paystack" | "blockbee" | "nowpayments" | "unknown";
  paymentKind: "subscription" | "topup";
  planId: PlanId | null;
  evidenceSource: "description_explicit_amount" | "none";
}

export interface HistoricalReconciliationPreviewItem {
  sourceTable: "credit_transactions";
  sourceRecordId: string;
  reference: string;
  userId: string;
  provider: string;
  paymentKind: "subscription" | "topup";
  planId: PlanId | null;
  creditsGranted: number;
  description: string | null;
  explicitGrossNgn: number | null;
  currency: string | null;
  evidenceSource: "description_explicit_amount" | "admin_historical_recon" | "missing_evidence";
  existingStatus: "pending_review" | "verified" | "mismatch" | "ignored" | null;
  createdAt: string;
}

export interface FinancialOverviewSummary {
  dateRange: FinanceDateRange;
  subscriptionRevenueLabel: string;
  subscriptionCashReceipts: {
    weeklyNgn: number;
    monthlyNgn: number;
    yearlyNgn: number;
    unknownPlanNgn: number;
    totalNgn: number;
  };
  /** Alias preserved for backwards-compatibility; represents confirmed subscription cash receipts (NOT service-period recognized revenue). */
  subscriptionRevenue: {
    weeklyNgn: number;
    monthlyNgn: number;
    yearlyNgn: number;
    unknownPlanNgn: number;
    totalNgn: number;
  };
  creditTopupCashReceiptsNgn: number;
  creditTopupRevenueNgn: number;
  verifiedAdvertisingIncomeNgn: number;
  otherApprovedIncomeNgn: number;
  unverifiedOtherIncomeNgn: number;
  refundsReversalsNgn: number;
  /** Null when any confirmed cash-receipt payment intent has missing/unrecorded provider_fee. Never reported as 0 when unrecorded. */
  paymentProcessingFeesNgn: number | null;
  recordedPaymentProcessingFeesNgn: number;
  grossCashReceiptsNgn: number;
  grossRevenueNgn: number;
  /** Net cash receipts after refunds & recorded fees; null if fees are unrecorded or period has incomplete legacy/FX rows. */
  netCashReceiptsNgn: number | null;
  netRevenueNgn: number;
  operatingExpensesNgn: number;
  expenseBreakdownByCategory: Record<ExpenseCategory, number>;
  grossProfitNgn: number | null;
  grossProfitUnavailableReason: string | null;
  netOperatingProfitNgn: number | null;
  netOperatingProfitUnavailableReason: string | null;
  confirmedCashReceiptsNgn: number;
  cashCollectedNgn: number;
  receiptsSourceBreakdown?: {
    paymentIntentsNgn: number;
    legacyDescriptionNgn: number;
    historicalReconNgn: number;
    verifiedOtherIncomeNgn: number;
    legacyDescriptionCount: number;
  };
  /** Always null: no reliable service-period revenue recognition schedule exists. */
  recognizedRevenueNgn: number | null;
  recognizedRevenueUnavailableReason: string;
  customerWalletDepositsNgn: number;
  originalCurrencySubtotals: OriginalCurrencySubtotal[];
  adSpendReconciliation: AdSpendReconciliationHint;
  outstandingLiabilities: {
    creatorPayoutsPendingNgn: number;
    pendingAndOverdueExpensesNgn: number;
    totalNgn: number;
  };
  counts: {
    confirmedSubscriptionCount: number;
    confirmedTopupCount: number;
    confirmedDepositCount: number;
    refundOrReversalCount: number;
    paidExpenseCount: number;
    verifiedOtherIncomeCount: number;
    missingProviderFeeCount: number;
  };
  dataQualityWarnings: {
    duplicateReferences: string[];
    legacyIncompleteCount: number;
    legacyIncompleteRefs: string[];
    fxIncompleteCount: number;
    missingProviderFeeCount: number;
    unverifiedOtherIncomeCount: number;
  };
}

export type MetricConfidence = "measured" | "estimated" | "unavailable";

export interface AnalyticsMetric {
  value: number | null;
  kind: MetricConfidence;
  note: string;
}

export interface FinancialAnalyticsSummary {
  arpuNgn: AnalyticsMetric;
  normalizedMonthlySubscriptionEstimate: NormalizedMonthlySubscriptionEstimate;
  mrrEstimateNgn: AnalyticsMetric;
  arrEstimateNgn: AnalyticsMetric;
  subscriptionCashReceiptsNgn: AnalyticsMetric;
  costPerSuccessfulScanNgn: AnalyticsMetric;
  cacFreeUserNgn: AnalyticsMetric;
  cacPayingUserNgn: AnalyticsMetric;
  grossMarginPct: AnalyticsMetric;
  operatingMarginPct: AnalyticsMetric;
  ltvEstimateNgn: AnalyticsMetric;
  runwayMonths: AnalyticsMetric;
  breakEvenRevenueNgn: AnalyticsMetric;
}

export interface BudgetVsActualItem {
  category: BudgetCategory;
  label: string;
  allocation_pct: number;
  monthly_budget_ngn: number;
  actual_spend_ngn: number;
  remaining_ngn: number;
  utilization_pct: number | null;
}

export interface BudgetOverviewResult {
  planningOnly: true;
  planningNotice: string;
  totalAllocationPct: number;
  allocationValid: boolean;
  items: BudgetVsActualItem[];
  unbucketedOperatingSpendNgn: number;
}

export interface ReconciliationRow {
  rowKey: string;
  intentId: string | null;
  creditTxId: string | null;
  reference: string;
  userId: string;
  provider: string;
  kind: string;
  status: string;
  providerStatus: string | null;
  amount: number | null;
  currency: string | null;
  ngnEquivalent: number | null;
  credits: number | null;
  reconciliationStatus: ReconciliationStatus;
  reconciliationNote: string | null;
  reconciledAt: string | null;
  reconciledBy: string | null;
  createdAt: string;
  confirmedAt: string | null;
  anomalies: {
    duplicateReference: boolean;
    confirmedWithoutCredit: boolean;
    creditWithoutPaymentEvidence: boolean;
    fxIncomplete: boolean;
  };
}

/* -------------------------------------------------------------------------- */
/*  Pure Deterministic Calculation Helpers                                    */
/* -------------------------------------------------------------------------- */

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseIsoDateStrict(dateStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function parseExplicitLegacyCreditTxEvidence(
  tx: Pick<FinanceCreditTxInput, "type" | "description" | "reference">,
): LegacyCreditEvidenceResult {
  const txType = (tx.type ?? "").trim().toLowerCase();
  const paymentKind: "subscription" | "topup" =
    txType === "subscription" ? "subscription" : "topup";
  const desc = (tx.description ?? "").trim();
  const ref = (tx.reference ?? "").trim().toLowerCase();

  let provider: LegacyCreditEvidenceResult["provider"] = "unknown";
  if (/korapay/i.test(desc) || ref.startsWith("ntsub_") || ref.startsWith("nt_")) {
    provider = "korapay";
  } else if (/paystack/i.test(desc)) {
    provider = "paystack";
  } else if (/blockbee/i.test(desc)) {
    provider = "blockbee";
  } else if (/nowpayments/i.test(desc)) {
    provider = "nowpayments";
  }

  let planId: PlanId | null = null;
  if (paymentKind === "subscription") {
    if (/\bweekly\b/i.test(desc)) planId = "weekly";
    else if (/\bmonthly\b/i.test(desc)) planId = "monthly";
    else if (/\byearly\b|\bannual\b/i.test(desc)) planId = "yearly";
  }

  // Strictly extract explicit monetary amounts printed in description (₦1000, ₦3,950, NGN 9950).
  // Never infer monetary value from credit quantity (tx.amount).
  const match = desc.match(/(?:₦|NGN\s*)([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
  if (!match) {
    return {
      hasExplicitEvidence: false,
      grossAmountNgn: null,
      currency: null,
      provider,
      paymentKind,
      planId,
      evidenceSource: "none",
    };
  }

  const numeric = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return {
      hasExplicitEvidence: false,
      grossAmountNgn: null,
      currency: null,
      provider,
      paymentKind,
      planId,
      evidenceSource: "none",
    };
  }

  return {
    hasExplicitEvidence: true,
    grossAmountNgn: round2(numeric),
    currency: "NGN",
    provider,
    paymentKind,
    planId,
    evidenceSource: "description_explicit_amount",
  };
}

export function resolveFinanceDateRange(
  period: FinancePeriod,
  customStart?: string | null,
  customEnd?: string | null,
  now: Date = new Date(),
  timezone: FinanceTimezone = "UTC",
): FinanceDateRange {
  // Africa/Lagos (WAT) is UTC+1 year-round with no DST.
  const offsetMs = timezone === "Africa/Lagos" ? 60 * 60 * 1000 : 0;
  const shiftedNow = new Date(now.getTime() + offsetMs);
  const todayLocal = new Date(
    Date.UTC(
      shiftedNow.getUTCFullYear(),
      shiftedNow.getUTCMonth(),
      shiftedNow.getUTCDate(),
    ),
  );

  let start = new Date(todayLocal);
  let end = new Date(todayLocal);

  switch (period) {
    case "today":
      break;
    case "yesterday":
      start.setUTCDate(start.getUTCDate() - 1);
      end.setUTCDate(end.getUTCDate() - 1);
      break;
    case "weekly":
      start.setUTCDate(start.getUTCDate() - 6);
      break;
    case "monthly":
      start.setUTCDate(start.getUTCDate() - 29);
      break;
    case "yearly":
      start.setUTCDate(start.getUTCDate() - 364);
      break;
    case "custom": {
      const parsedStart = customStart ? parseIsoDateStrict(customStart) : null;
      const parsedEnd = customEnd ? parseIsoDateStrict(customEnd) : null;
      if (!parsedStart || !parsedEnd) {
        throw new Error("Custom date range requires valid YYYY-MM-DD start and end dates.");
      }
      if (parsedStart.getTime() > parsedEnd.getTime()) {
        throw new Error("Custom start date must be on or before end date.");
      }
      start = parsedStart;
      end = parsedEnd;
      break;
    }
  }

  const startDate = toIsoDate(start);
  const endDate = toIsoDate(end);
  const days = Math.max(
    1,
    Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1,
  );
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`) - offsetMs;
  const endMs = Date.parse(`${endDate}T23:59:59.999Z`) - offsetMs;

  return {
    period,
    startDate,
    endDate,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    days,
    timezone,
  };
}

export function computeNgnEquivalent(
  amount: number,
  currency: string,
  fxRateToNgn?: number | null,
  explicitNgnEquivalent?: number | null,
): { ngnEquivalent: number | null; fxIncomplete: boolean } {
  if (!Number.isFinite(amount) || amount < 0) {
    return { ngnEquivalent: null, fxIncomplete: true };
  }
  const upper = (currency || "NGN").trim().toUpperCase();
  if (upper === "NGN") {
    return { ngnEquivalent: round2(amount), fxIncomplete: false };
  }
  if (
    explicitNgnEquivalent != null &&
    Number.isFinite(explicitNgnEquivalent) &&
    explicitNgnEquivalent >= 0
  ) {
    return { ngnEquivalent: round2(explicitNgnEquivalent), fxIncomplete: false };
  }
  if (fxRateToNgn != null && Number.isFinite(fxRateToNgn) && fxRateToNgn > 0) {
    return { ngnEquivalent: round2(amount * fxRateToNgn), fxIncomplete: false };
  }
  return { ngnEquivalent: null, fxIncomplete: true };
}

function isIsoWithinRange(iso: string | null | undefined, range: FinanceDateRange): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  return ms >= Date.parse(range.startIso) && ms <= Date.parse(range.endIso);
}

function isDateWithinRange(dateStr: string | null | undefined, range: FinanceDateRange): boolean {
  if (!dateStr) return false;
  const clean = dateStr.slice(0, 10);
  return clean >= range.startDate && clean <= range.endDate;
}

function emptyExpenseBreakdown(): Record<ExpenseCategory, number> {
  const out = {} as Record<ExpenseCategory, number>;
  for (const cat of EXPENSE_CATEGORIES) {
    out[cat] = 0;
  }
  return out;
}

const STATUS_PRIORITY: Record<string, number> = {
  confirmed: 5,
  confirming: 4,
  pending: 3,
  reversed: 2,
  refunded: 2,
  failed: 1,
  expired: 0,
};

export function deduplicatePaymentIntents(
  intents: FinancePaymentIntentInput[],
): {
  deduped: FinancePaymentIntentInput[];
  duplicateReferences: string[];
} {
  const byRef = new Map<string, FinancePaymentIntentInput[]>();
  for (const intent of intents) {
    const key = (intent.reference || intent.id).trim();
    const list = byRef.get(key) ?? [];
    list.push(intent);
    byRef.set(key, list);
  }

  const deduped: FinancePaymentIntentInput[] = [];
  const duplicateReferences: string[] = [];

  for (const [ref, group] of byRef.entries()) {
    if (group.length > 1) {
      duplicateReferences.push(ref);
    }
    const sorted = [...group].sort((a, b) => {
      const pa = STATUS_PRIORITY[a.status.toLowerCase()] ?? -1;
      const pb = STATUS_PRIORITY[b.status.toLowerCase()] ?? -1;
      if (pb !== pa) return pb - pa;
      return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
    deduped.push(sorted[0]);
  }

  return { deduped, duplicateReferences };
}

export function computeNormalizedMonthlySubscriptionEstimate(
  entitlements: ActiveSubscriptionEntitlementInput[],
  now: Date = new Date(),
): NormalizedMonthlySubscriptionEstimate {
  const nowMs = now.getTime();
  let activeWeeklyCount = 0;
  let activeMonthlyCount = 0;
  let activeYearlyCount = 0;
  let excludedUnknownPlanCount = 0;
  let expiredOrInactiveCount = 0;

  for (const row of entitlements) {
    const rawPlan = (row.subscription_plan ?? "").trim().toLowerCase();
    const expIso = row.subscription_expires_at;
    const expMs = expIso ? Date.parse(expIso) : Number.NaN;
    if (!rawPlan || !Number.isFinite(expMs) || expMs <= nowMs) {
      expiredOrInactiveCount += 1;
      continue;
    }

    if (rawPlan === "weekly" && SUBSCRIPTION_PLANS.weekly?.naira > 0) {
      activeWeeklyCount += 1;
    } else if (rawPlan === "monthly" && SUBSCRIPTION_PLANS.monthly?.naira > 0) {
      activeMonthlyCount += 1;
    } else if (rawPlan === "yearly" && SUBSCRIPTION_PLANS.yearly?.naira > 0) {
      activeYearlyCount += 1;
    } else {
      excludedUnknownPlanCount += 1;
    }
  }

  const totalKnownActive = activeWeeklyCount + activeMonthlyCount + activeYearlyCount;
  if (totalKnownActive === 0) {
    return {
      label: NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL,
      estimateNgn: null,
      annualizedEstimateNgn: null,
      activeWeeklyCount,
      activeMonthlyCount,
      activeYearlyCount,
      excludedUnknownPlanCount,
      expiredOrInactiveCount,
      note:
        excludedUnknownPlanCount > 0
          ? `No known-price active subscription entitlements (${excludedUnknownPlanCount} entitlement(s) with unknown plan price excluded).`
          : "No active subscription entitlements (subscription_expires_at > now()).",
    };
  }

  const weeklyValue = activeWeeklyCount * SUBSCRIPTION_PLANS.weekly.naira;
  const monthlyValue = activeMonthlyCount * SUBSCRIPTION_PLANS.monthly.naira;
  const annualValue = activeYearlyCount * SUBSCRIPTION_PLANS.yearly.naira;

  const estimateNgn = round2((weeklyValue * 52) / 12 + monthlyValue + annualValue / 12);
  const annualizedEstimateNgn = round2(estimateNgn * 12);
  const exclusionSuffix =
    excludedUnknownPlanCount > 0
      ? `; ${excludedUnknownPlanCount} entitlement(s) with unknown plan price excluded`
      : "";

  return {
    label: NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL,
    estimateNgn,
    annualizedEstimateNgn,
    activeWeeklyCount,
    activeMonthlyCount,
    activeYearlyCount,
    excludedUnknownPlanCount,
    expiredOrInactiveCount,
    note: `${NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL} (weekly × 52 ÷ 12 + monthly + annual ÷ 12 across ${totalKnownActive} active entitlement(s)${exclusionSuffix}).`,
  };
}

export function computeAdSpendReconciliationHint(input: {
  financePaidAdExpensesNgn: number;
  campaignAttributionSpendNgn?: number | null;
}): AdSpendReconciliationHint {
  const financeSpend = round2(Math.max(0, Number(input.financePaidAdExpensesNgn ?? 0) || 0));
  const campaignSpend = round2(Math.max(0, Number(input.campaignAttributionSpendNgn ?? 0) || 0));
  const bothSourcesPresent = financeSpend > 0 && campaignSpend > 0;
  const differenceNgn = bothSourcesPresent ? round2(campaignSpend - financeSpend) : null;

  let note = AD_SPEND_SEPARATION_NOTE;
  if (bothSourcesPresent && differenceNgn !== null) {
    note = `${AD_SPEND_SEPARATION_NOTE} Reconciliation hint: campaign attribution spend (₦${campaignSpend.toLocaleString()}) minus Finance meta_ads/google_youtube_ads expenses (₦${financeSpend.toLocaleString()}) = ₦${differenceNgn.toLocaleString()} (shown for comparison only, never summed).`;
  }

  return {
    financePaidAdExpensesNgn: financeSpend,
    campaignAttributionSpendNgn: campaignSpend,
    differenceNgn,
    bothSourcesPresent,
    note,
  };
}

export function computeFinancialOverview(input: {
  paymentIntents: FinancePaymentIntentInput[];
  creditTransactions: FinanceCreditTxInput[];
  expenses: AdminExpenseRecord[];
  otherIncome: AdminOtherIncomeRecord[];
  creatorPayouts: FinanceCreatorPayoutInput[];
  dateRange: FinanceDateRange;
  campaignAttributionSpendNgn?: number | null;
  historicalReconciliations?: HistoricalPaymentReconRecord[];
}): FinancialOverviewSummary {
  const { deduped, duplicateReferences } = deduplicatePaymentIntents(input.paymentIntents);

  const intentByRef = new Map<string, FinancePaymentIntentInput>();
  for (const intent of deduped) {
    intentByRef.set((intent.reference || intent.id).trim(), intent);
  }

  let weeklyNgn = 0;
  let monthlyNgn = 0;
  let yearlyNgn = 0;
  let unknownPlanNgn = 0;
  let creditTopupCashReceiptsNgn = 0;
  let refundsReversalsNgn = 0;
  let recordedPaymentProcessingFeesNgn = 0;
  let missingProviderFeeCount = 0;
  let customerWalletDepositsNgn = 0;
  let confirmedSubscriptionCount = 0;
  let confirmedTopupCount = 0;
  let confirmedDepositCount = 0;
  let refundOrReversalCount = 0;
  let fxIncompleteCount = 0;

  const currencyMap = new Map<
    string,
    {
      confirmedCashReceiptsAmount: number;
      customerDepositsAmount: number;
      refundsReversalsAmount: number;
      recordedFeesAmount: number;
      missingFeeCount: number;
    }
  >();

  const ensureCurrencyBucket = (rawCur: string) => {
    const cur = (rawCur || "NGN").trim().toUpperCase();
    let bucket = currencyMap.get(cur);
    if (!bucket) {
      bucket = {
        confirmedCashReceiptsAmount: 0,
        customerDepositsAmount: 0,
        refundsReversalsAmount: 0,
        recordedFeesAmount: 0,
        missingFeeCount: 0,
      };
      currencyMap.set(cur, bucket);
    }
    return bucket;
  };

  for (const intent of deduped) {
    const effectiveTs = intent.confirmed_at || intent.created_at;
    if (!isIsoWithinRange(effectiveTs, input.dateRange)) continue;

    const status = intent.status.toLowerCase();
    const kind = intent.kind.toLowerCase();
    const rawAmount = Number(intent.amount ?? 0);
    const curBucket = ensureCurrencyBucket(intent.currency);

    const { ngnEquivalent, fxIncomplete } = computeNgnEquivalent(
      rawAmount,
      intent.currency,
      intent.fx_rate_ngn_per_usd,
      intent.ngn_equivalent,
    );

    if (status === "refunded" || status === "reversed") {
      refundOrReversalCount += 1;
      // Wallet deposit refunds/reversals reduce deposits, not cash-receipts revenue; non-deposit refunds subtract once.
      if (kind !== "usd_deposit") {
        if (Number.isFinite(rawAmount) && rawAmount >= 0) {
          curBucket.refundsReversalsAmount = round2(curBucket.refundsReversalsAmount + rawAmount);
        }
        if (fxIncomplete || ngnEquivalent == null) {
          fxIncompleteCount += 1;
        } else {
          refundsReversalsNgn = round2(refundsReversalsNgn + ngnEquivalent);
        }
      }
      continue;
    }

    if (status !== "confirmed") continue;

    // Strict exclusion: usd_deposit is customer wallet deposit, NEVER summed into cash receipts or revenue.
    if (kind === "usd_deposit") {
      confirmedDepositCount += 1;
      if (Number.isFinite(rawAmount) && rawAmount >= 0) {
        curBucket.customerDepositsAmount = round2(curBucket.customerDepositsAmount + rawAmount);
      }
      if (fxIncomplete || ngnEquivalent == null) {
        fxIncompleteCount += 1;
      } else {
        customerWalletDepositsNgn = round2(customerWalletDepositsNgn + ngnEquivalent);
      }
      continue;
    }

    const isCashReceiptKind = kind === "subscription" || kind === "topup";
    if (!isCashReceiptKind) continue;

    if (Number.isFinite(rawAmount) && rawAmount >= 0) {
      curBucket.confirmedCashReceiptsAmount = round2(
        curBucket.confirmedCashReceiptsAmount + rawAmount,
      );
    }

    // Provider fees: never invent 0 when missing/null.
    if (intent.provider_fee == null || !Number.isFinite(Number(intent.provider_fee))) {
      missingProviderFeeCount += 1;
      curBucket.missingFeeCount += 1;
    } else {
      const feeNum = Number(intent.provider_fee);
      if (feeNum >= 0) {
        curBucket.recordedFeesAmount = round2(curBucket.recordedFeesAmount + feeNum);
        const feeConv = computeNgnEquivalent(
          feeNum,
          intent.currency,
          intent.fx_rate_ngn_per_usd,
          null,
        );
        if (feeConv.ngnEquivalent != null) {
          recordedPaymentProcessingFeesNgn = round2(
            recordedPaymentProcessingFeesNgn + feeConv.ngnEquivalent,
          );
        } else if (feeNum > 0) {
          fxIncompleteCount += 1;
        }
      } else {
        missingProviderFeeCount += 1;
        curBucket.missingFeeCount += 1;
      }
    }

    if (fxIncomplete || ngnEquivalent == null) {
      fxIncompleteCount += 1;
      continue;
    }

    if (kind === "subscription") {
      confirmedSubscriptionCount += 1;
      const planId = (intent.plan_id ?? "").toLowerCase() as PlanId;
      if (planId === "weekly") {
        weeklyNgn = round2(weeklyNgn + ngnEquivalent);
      } else if (planId === "monthly") {
        monthlyNgn = round2(monthlyNgn + ngnEquivalent);
      } else if (planId === "yearly") {
        yearlyNgn = round2(yearlyNgn + ngnEquivalent);
      } else {
        unknownPlanNgn = round2(unknownPlanNgn + ngnEquivalent);
      }
      continue;
    }

    if (kind === "topup") {
      confirmedTopupCount += 1;
      creditTopupCashReceiptsNgn = round2(creditTopupCashReceiptsNgn + ngnEquivalent);
    }
  }

  // Legacy credit_transactions pre-payment_intents: extract ONLY explicit monetary descriptions (₦/NGN)
  // or committed admin_historical_payment_reconciliation overrides; NEVER infer cash from credit quantities.
  const reconByCreditTxId = new Map<string, HistoricalPaymentReconRecord>();
  for (const r of input.historicalReconciliations ?? []) {
    if (r.source_table === "credit_transactions" && r.verification_status === "verified") {
      reconByCreditTxId.set(r.source_record_id, r);
    }
  }

  const paymentIntentsReceiptsNgn = round2(
    weeklyNgn + monthlyNgn + yearlyNgn + unknownPlanNgn + creditTopupCashReceiptsNgn,
  );
  let legacyDescriptionNgn = 0;
  let legacyDescriptionCount = 0;
  let historicalReconNgn = 0;
  const legacyIncompleteRefs: string[] = [];
  const seenLegacyRefs = new Set<string>();

  for (const tx of input.creditTransactions) {
    if (!isIsoWithinRange(tx.created_at, input.dateRange)) continue;
    const txType = tx.type.toLowerCase();
    if (EXCLUDED_CREDIT_TYPES.has(txType)) continue;
    if (txType !== "topup" && txType !== "subscription" && txType !== "usd_deposit") {
      continue;
    }
    const ref = (tx.reference ?? "").trim();
    if (ref && intentByRef.has(ref)) continue;

    // usd_deposit without payment_intents never belongs in cash receipts and still marks incomplete.
    if (txType === "usd_deposit") {
      legacyIncompleteRefs.push(ref || tx.id);
      continue;
    }

    const dedupKey = ref || tx.id;
    if (seenLegacyRefs.has(dedupKey)) continue;

    const reconOverride = reconByCreditTxId.get(tx.id);
    if (reconOverride) {
      const reconConv = computeNgnEquivalent(
        Number(reconOverride.gross_amount ?? 0),
        reconOverride.currency,
        reconOverride.fx_rate_ngn_per_usd,
        reconOverride.ngn_equivalent,
      );
      if (reconConv.fxIncomplete || reconConv.ngnEquivalent == null) {
        fxIncompleteCount += 1;
        continue;
      }
      seenLegacyRefs.add(dedupKey);
      historicalReconNgn = round2(historicalReconNgn + reconConv.ngnEquivalent);
      const parsed = parseExplicitLegacyCreditTxEvidence(tx);
      if (reconOverride.provider_fee != null && Number.isFinite(Number(reconOverride.provider_fee))) {
        recordedPaymentProcessingFeesNgn = round2(
          recordedPaymentProcessingFeesNgn + Number(reconOverride.provider_fee),
        );
      } else {
        missingProviderFeeCount += 1;
      }
      if (txType === "subscription") {
        confirmedSubscriptionCount += 1;
        if (parsed.planId === "weekly") weeklyNgn = round2(weeklyNgn + reconConv.ngnEquivalent);
        else if (parsed.planId === "monthly") monthlyNgn = round2(monthlyNgn + reconConv.ngnEquivalent);
        else if (parsed.planId === "yearly") yearlyNgn = round2(yearlyNgn + reconConv.ngnEquivalent);
        else unknownPlanNgn = round2(unknownPlanNgn + reconConv.ngnEquivalent);
      } else {
        confirmedTopupCount += 1;
        creditTopupCashReceiptsNgn = round2(creditTopupCashReceiptsNgn + reconConv.ngnEquivalent);
      }
      continue;
    }

    const evidence = parseExplicitLegacyCreditTxEvidence(tx);
    if (evidence.hasExplicitEvidence && evidence.grossAmountNgn != null) {
      seenLegacyRefs.add(dedupKey);
      legacyDescriptionCount += 1;
      legacyDescriptionNgn = round2(legacyDescriptionNgn + evidence.grossAmountNgn);
      const curBucket = ensureCurrencyBucket("NGN");
      curBucket.confirmedCashReceiptsAmount = round2(
        curBucket.confirmedCashReceiptsAmount + evidence.grossAmountNgn,
      );
      // Historical credit_transactions lack provider_fee unless reconciled.
      curBucket.missingFeeCount += 1;
      missingProviderFeeCount += 1;

      if (evidence.paymentKind === "subscription") {
        confirmedSubscriptionCount += 1;
        if (evidence.planId === "weekly") weeklyNgn = round2(weeklyNgn + evidence.grossAmountNgn);
        else if (evidence.planId === "monthly") monthlyNgn = round2(monthlyNgn + evidence.grossAmountNgn);
        else if (evidence.planId === "yearly") yearlyNgn = round2(yearlyNgn + evidence.grossAmountNgn);
        else unknownPlanNgn = round2(unknownPlanNgn + evidence.grossAmountNgn);
      } else {
        confirmedTopupCount += 1;
        creditTopupCashReceiptsNgn = round2(creditTopupCashReceiptsNgn + evidence.grossAmountNgn);
      }
      continue;
    }

    legacyIncompleteRefs.push(ref || tx.id);
  }

  // Other Income
  let verifiedAdvertisingIncomeNgn = 0;
  let otherApprovedIncomeNgn = 0;
  let unverifiedOtherIncomeNgn = 0;
  let verifiedOtherIncomeCount = 0;
  let unverifiedOtherIncomeCount = 0;

  for (const inc of input.otherIncome) {
    if (!isDateWithinRange(inc.income_date, input.dateRange)) continue;
    const conv = computeNgnEquivalent(
      Number(inc.amount ?? 0),
      inc.currency,
      inc.fx_rate_to_ngn,
      inc.ngn_equivalent,
    );
    if (conv.fxIncomplete || conv.ngnEquivalent == null) {
      fxIncompleteCount += 1;
      continue;
    }
    if (!inc.verified) {
      unverifiedOtherIncomeCount += 1;
      unverifiedOtherIncomeNgn = round2(unverifiedOtherIncomeNgn + conv.ngnEquivalent);
      continue;
    }
    verifiedOtherIncomeCount += 1;
    if (inc.category === "advertising") {
      verifiedAdvertisingIncomeNgn = round2(
        verifiedAdvertisingIncomeNgn + conv.ngnEquivalent,
      );
    } else {
      otherApprovedIncomeNgn = round2(otherApprovedIncomeNgn + conv.ngnEquivalent);
    }
  }

  // Operating Expenses (paid in range, strictly from admin_expenses ONLY) & Pending/Overdue Expense Liabilities
  const expenseBreakdownByCategory = emptyExpenseBreakdown();
  let operatingExpensesNgn = 0;
  let directExpenseCostsNgn = 0;
  let paidExpenseCount = 0;
  let pendingAndOverdueExpensesNgn = 0;

  for (const exp of input.expenses) {
    if (exp.payment_status === "void") continue;

    const conv = computeNgnEquivalent(
      Number(exp.amount ?? 0),
      exp.currency,
      exp.fx_rate_to_ngn,
      exp.ngn_equivalent,
    );

    if (exp.payment_status === "pending" || exp.payment_status === "overdue") {
      if (conv.ngnEquivalent != null) {
        pendingAndOverdueExpensesNgn = round2(
          pendingAndOverdueExpensesNgn + conv.ngnEquivalent,
        );
      } else {
        fxIncompleteCount += 1;
      }
      continue;
    }

    if (!isDateWithinRange(exp.expense_date, input.dateRange)) continue;

    if (conv.fxIncomplete || conv.ngnEquivalent == null) {
      fxIncompleteCount += 1;
      continue;
    }

    paidExpenseCount += 1;
    operatingExpensesNgn = round2(operatingExpensesNgn + conv.ngnEquivalent);
    expenseBreakdownByCategory[exp.category] = round2(
      (expenseBreakdownByCategory[exp.category] ?? 0) + conv.ngnEquivalent,
    );
    if (DIRECT_COST_EXPENSE_CATEGORIES.has(exp.category)) {
      directExpenseCostsNgn = round2(directExpenseCostsNgn + conv.ngnEquivalent);
    }
  }

  // Outstanding creator payout liabilities (NEVER added to revenue or operating expenses)
  let creatorPayoutsPendingNgn = 0;
  for (const payout of input.creatorPayouts) {
    if (payout.status.toLowerCase() === "pending") {
      creatorPayoutsPendingNgn = round2(
        creatorPayoutsPendingNgn + Number(payout.amount_ngn ?? 0),
      );
    }
  }

  const subscriptionTotalNgn = round2(
    weeklyNgn + monthlyNgn + yearlyNgn + unknownPlanNgn,
  );
  // Gross cash receipts excludes customerWalletDepositsNgn and non-monetary credit grants.
  const grossCashReceiptsNgn = round2(
    subscriptionTotalNgn +
      creditTopupCashReceiptsNgn +
      verifiedAdvertisingIncomeNgn +
      otherApprovedIncomeNgn,
  );

  // Refunds/reversals subtracted once.
  const confirmedCashReceiptsNgn = round2(grossCashReceiptsNgn - refundsReversalsNgn);

  // Missing provider fees -> reported as null ("not recorded"), never fabricated as 0.
  const paymentProcessingFeesNgn: number | null =
    missingProviderFeeCount > 0 ? null : recordedPaymentProcessingFeesNgn;

  const hasIncompleteRows =
    legacyIncompleteRefs.length > 0 || fxIncompleteCount > 0;

  const netCashReceiptsNgn: number | null =
    paymentProcessingFeesNgn != null && !hasIncompleteRows
      ? round2(confirmedCashReceiptsNgn - paymentProcessingFeesNgn)
      : null;

  // Backwards-compatible netRevenueNgn numeric field uses recorded fees, while profit metrics strictly guard on completeness.
  const netRevenueNgn = round2(
    confirmedCashReceiptsNgn - recordedPaymentProcessingFeesNgn,
  );

  // Rule 6: Profit metrics MUST return null with a reason when required inputs (expenses, revenue amounts, fees, legacy/FX completeness) are missing.
  let grossProfitNgn: number | null = null;
  let grossProfitUnavailableReason: string | null = null;

  if (legacyIncompleteRefs.length > 0) {
    grossProfitUnavailableReason = `${legacyIncompleteRefs.length} legacy credit row(s) in period lack monetary payment_intents evidence.`;
  } else if (fxIncompleteCount > 0) {
    grossProfitUnavailableReason = `${fxIncompleteCount} foreign-currency row(s) in period are missing FX rate / NGN equivalent.`;
  } else if (missingProviderFeeCount > 0) {
    grossProfitUnavailableReason = `${missingProviderFeeCount} confirmed payment(s) do not have provider_fee recorded.`;
  } else if (grossCashReceiptsNgn <= 0) {
    grossProfitUnavailableReason = "No confirmed cash receipts recorded in period.";
  } else if (directExpenseCostsNgn <= 0) {
    grossProfitUnavailableReason = "Direct cost expenses (COGS) are not recorded for this period.";
  } else {
    grossProfitNgn = round2(
      confirmedCashReceiptsNgn -
        (paymentProcessingFeesNgn ?? 0) -
        directExpenseCostsNgn,
    );
  }

  let netOperatingProfitNgn: number | null = null;
  let netOperatingProfitUnavailableReason: string | null = null;

  if (legacyIncompleteRefs.length > 0) {
    netOperatingProfitUnavailableReason = `${legacyIncompleteRefs.length} legacy credit row(s) in period lack monetary payment_intents evidence.`;
  } else if (fxIncompleteCount > 0) {
    netOperatingProfitUnavailableReason = `${fxIncompleteCount} foreign-currency row(s) in period are missing FX rate / NGN equivalent.`;
  } else if (missingProviderFeeCount > 0) {
    netOperatingProfitUnavailableReason = `${missingProviderFeeCount} confirmed payment(s) do not have provider_fee recorded.`;
  } else if (paidExpenseCount === 0) {
    netOperatingProfitUnavailableReason = "No paid operating expenses recorded for this period.";
  } else if (grossCashReceiptsNgn <= 0 && refundOrReversalCount === 0) {
    netOperatingProfitUnavailableReason = "No confirmed cash receipts recorded for this period.";
  } else {
    netOperatingProfitNgn = round2(
      confirmedCashReceiptsNgn -
        (paymentProcessingFeesNgn ?? 0) -
        operatingExpensesNgn,
    );
  }

  const originalCurrencySubtotals: OriginalCurrencySubtotal[] = Array.from(
    currencyMap.entries(),
  )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, b]) => ({
      currency,
      confirmedCashReceiptsAmount: b.confirmedCashReceiptsAmount,
      customerDepositsAmount: b.customerDepositsAmount,
      refundsReversalsAmount: b.refundsReversalsAmount,
      recordedFeesAmount: b.missingFeeCount > 0 ? null : b.recordedFeesAmount,
      missingFeeCount: b.missingFeeCount,
    }));

  const financePaidAdExpensesNgn = round2(
    (expenseBreakdownByCategory.meta_ads ?? 0) +
      (expenseBreakdownByCategory.google_youtube_ads ?? 0),
  );
  const adSpendReconciliation = computeAdSpendReconciliationHint({
    financePaidAdExpensesNgn,
    campaignAttributionSpendNgn: input.campaignAttributionSpendNgn,
  });

  const subscriptionBreakdown = {
    weeklyNgn,
    monthlyNgn,
    yearlyNgn,
    unknownPlanNgn,
    totalNgn: subscriptionTotalNgn,
  };

  return {
    dateRange: input.dateRange,
    subscriptionRevenueLabel: CONFIRMED_CASH_RECEIPTS_LABEL,
    subscriptionCashReceipts: subscriptionBreakdown,
    subscriptionRevenue: subscriptionBreakdown,
    creditTopupCashReceiptsNgn,
    creditTopupRevenueNgn: creditTopupCashReceiptsNgn,
    verifiedAdvertisingIncomeNgn,
    otherApprovedIncomeNgn,
    unverifiedOtherIncomeNgn,
    refundsReversalsNgn,
    paymentProcessingFeesNgn,
    recordedPaymentProcessingFeesNgn,
    grossCashReceiptsNgn,
    grossRevenueNgn: grossCashReceiptsNgn,
    netCashReceiptsNgn,
    netRevenueNgn,
    operatingExpensesNgn,
    expenseBreakdownByCategory,
    grossProfitNgn,
    grossProfitUnavailableReason,
    netOperatingProfitNgn,
    netOperatingProfitUnavailableReason,
    confirmedCashReceiptsNgn,
    cashCollectedNgn: confirmedCashReceiptsNgn,
    receiptsSourceBreakdown: {
      paymentIntentsNgn: paymentIntentsReceiptsNgn,
      legacyDescriptionNgn,
      historicalReconNgn,
      verifiedOtherIncomeNgn: round2(verifiedAdvertisingIncomeNgn + otherApprovedIncomeNgn),
      legacyDescriptionCount,
    },
    recognizedRevenueNgn: null,
    recognizedRevenueUnavailableReason:
      "Service-period deferred revenue recognition schedule is not tracked; report Confirmed cash receipts instead.",
    customerWalletDepositsNgn,
    originalCurrencySubtotals,
    adSpendReconciliation,
    outstandingLiabilities: {
      creatorPayoutsPendingNgn,
      pendingAndOverdueExpensesNgn,
      totalNgn: round2(creatorPayoutsPendingNgn + pendingAndOverdueExpensesNgn),
    },
    counts: {
      confirmedSubscriptionCount,
      confirmedTopupCount,
      confirmedDepositCount,
      refundOrReversalCount,
      paidExpenseCount,
      verifiedOtherIncomeCount,
      missingProviderFeeCount,
    },
    dataQualityWarnings: {
      duplicateReferences,
      legacyIncompleteCount: legacyIncompleteRefs.length,
      legacyIncompleteRefs: legacyIncompleteRefs.slice(0, 25),
      fxIncompleteCount,
      missingProviderFeeCount,
      unverifiedOtherIncomeCount,
    },
  };
}

export function validateBudgetAllocations(
  items: Array<{
    category: BudgetCategory;
    allocation_pct: number;
    monthly_budget_ngn: number;
  }>,
): { valid: boolean; totalPct: number; error?: string } {
  const seen = new Set<BudgetCategory>();
  let totalPct = 0;

  for (const item of items) {
    if (!BUDGET_CATEGORIES.includes(item.category)) {
      return { valid: false, totalPct, error: `Unknown budget category: ${item.category}` };
    }
    if (seen.has(item.category)) {
      return { valid: false, totalPct, error: `Duplicate budget category: ${item.category}` };
    }
    seen.add(item.category);
    if (!Number.isFinite(item.allocation_pct) || item.allocation_pct < 0 || item.allocation_pct > 100) {
      return { valid: false, totalPct, error: `Invalid allocation percentage for ${item.category}` };
    }
    if (!Number.isFinite(item.monthly_budget_ngn) || item.monthly_budget_ngn < 0) {
      return { valid: false, totalPct, error: `Invalid monthly budget for ${item.category}` };
    }
    totalPct = round2(totalPct + item.allocation_pct);
  }

  if (seen.size !== BUDGET_CATEGORIES.length) {
    return {
      valid: false,
      totalPct,
      error: `All ${BUDGET_CATEGORIES.length} budget categories must be provided.`,
    };
  }

  if (Math.abs(totalPct - 100) > 0.01) {
    return {
      valid: false,
      totalPct,
      error: `Allocation percentages must sum to 100% (currently ${totalPct.toFixed(2)}%).`,
    };
  }

  return { valid: true, totalPct };
}

export function computeBudgetVsActual(
  allocations: AdminBudgetAllocationRecord[],
  expenses: AdminExpenseRecord[],
  monthStartDate: string,
  monthEndDate: string,
): BudgetOverviewResult {
  const spendByBucket = new Map<BudgetCategory, number>();
  for (const cat of BUDGET_CATEGORIES) {
    spendByBucket.set(cat, 0);
  }
  let unbucketedOperatingSpendNgn = 0;

  for (const exp of expenses) {
    if (exp.payment_status !== "paid") continue;
    const d = exp.expense_date.slice(0, 10);
    if (d < monthStartDate || d > monthEndDate) continue;
    const conv = computeNgnEquivalent(
      Number(exp.amount ?? 0),
      exp.currency,
      exp.fx_rate_to_ngn,
      exp.ngn_equivalent,
    );
    if (conv.ngnEquivalent == null) continue;
    const bucket = mapExpenseCategoryToBudgetBucket(exp.category);
    if (bucket) {
      spendByBucket.set(bucket, round2((spendByBucket.get(bucket) ?? 0) + conv.ngnEquivalent));
    } else {
      unbucketedOperatingSpendNgn = round2(
        unbucketedOperatingSpendNgn + conv.ngnEquivalent,
      );
    }
  }

  const byCat = new Map(allocations.map((a) => [a.category, a]));
  let totalAllocationPct = 0;
  const items: BudgetVsActualItem[] = BUDGET_CATEGORIES.map((cat) => {
    const rec = byCat.get(cat);
    const allocation_pct = Number(rec?.allocation_pct ?? 0);
    const monthly_budget_ngn = Number(rec?.monthly_budget_ngn ?? 0);
    const actual_spend_ngn = spendByBucket.get(cat) ?? 0;
    totalAllocationPct = round2(totalAllocationPct + allocation_pct);
    return {
      category: cat,
      label: rec?.label ?? BUDGET_CATEGORY_LABELS[cat],
      allocation_pct,
      monthly_budget_ngn,
      actual_spend_ngn,
      remaining_ngn: round2(monthly_budget_ngn - actual_spend_ngn),
      utilization_pct:
        monthly_budget_ngn > 0
          ? round2((actual_spend_ngn / monthly_budget_ngn) * 100)
          : null,
    };
  });

  return {
    planningOnly: true,
    planningNotice:
      "Planning-only budget allocations. Saving targets does NOT trigger automatic transfers or payouts.",
    totalAllocationPct,
    allocationValid: Math.abs(totalAllocationPct - 100) <= 0.01,
    items,
    unbucketedOperatingSpendNgn,
  };
}

export function computeFinancialAnalytics(input: {
  overview: FinancialOverviewSummary;
  payingUsersCount: number;
  newUsersCount: number;
  newPayingUsersCount: number;
  successfulScansCount: number;
  activeSubscriptionEntitlements?: ActiveSubscriptionEntitlementInput[] | null;
  activeMonthlySubscribersCount?: number | null;
  activeWeeklySubscribersCount?: number | null;
  activeYearlySubscribersCount?: number | null;
  cashReserveNgn?: number | null;
  now?: Date;
}): FinancialAnalyticsSummary {
  const { overview } = input;
  const days = Math.max(1, overview.dateRange.days);
  const w = overview.dataQualityWarnings;
  const hasIncompletePeriodRows =
    w.legacyIncompleteCount > 0 || w.fxIncompleteCount > 0;
  const incompletePeriodReason =
    w.legacyIncompleteCount > 0
      ? `Period contains ${w.legacyIncompleteCount} incomplete legacy credit row(s) without monetary payment_intents evidence.`
      : w.fxIncompleteCount > 0
        ? `Period contains ${w.fxIncompleteCount} foreign-currency row(s) missing FX rate / NGN equivalent.`
        : null;

  const arpuNgn: AnalyticsMetric = hasIncompletePeriodRows
    ? {
        value: null,
        kind: "unavailable",
        note: incompletePeriodReason ?? "Incomplete period data",
      }
    : overview.netCashReceiptsNgn == null
      ? {
          value: null,
          kind: "unavailable",
          note: `${w.missingProviderFeeCount} confirmed payment(s) missing recorded provider_fee`,
        }
      : input.payingUsersCount > 0 && overview.grossCashReceiptsNgn > 0
        ? {
            value: round2(overview.netCashReceiptsNgn / input.payingUsersCount),
            kind: "measured",
            note: `Net confirmed cash receipts divided by ${input.payingUsersCount} paying users in period`,
          }
        : {
            value: null,
            kind: "unavailable",
            note: "No confirmed paying users in selected period",
          };

  // Rule 2: Normalized monthly subscription estimate = weekly * 52 / 12 + monthly + annual / 12
  // strictly from active entitlements (profiles.subscription_plan with subscription_expires_at > now()).
  let normalizedEstimate: NormalizedMonthlySubscriptionEstimate;
  if (input.activeSubscriptionEntitlements != null) {
    normalizedEstimate = computeNormalizedMonthlySubscriptionEstimate(
      input.activeSubscriptionEntitlements,
      input.now ?? new Date(),
    );
  } else if (
    input.activeMonthlySubscribersCount != null ||
    input.activeWeeklySubscribersCount != null ||
    input.activeYearlySubscribersCount != null
  ) {
    const synthetic: ActiveSubscriptionEntitlementInput[] = [];
    const futureIso = new Date((input.now ?? new Date()).getTime() + 86_400_000).toISOString();
    for (let i = 0; i < (input.activeWeeklySubscribersCount ?? 0); i++) {
      synthetic.push({ subscription_plan: "weekly", subscription_expires_at: futureIso });
    }
    for (let i = 0; i < (input.activeMonthlySubscribersCount ?? 0); i++) {
      synthetic.push({ subscription_plan: "monthly", subscription_expires_at: futureIso });
    }
    for (let i = 0; i < (input.activeYearlySubscribersCount ?? 0); i++) {
      synthetic.push({ subscription_plan: "yearly", subscription_expires_at: futureIso });
    }
    normalizedEstimate = computeNormalizedMonthlySubscriptionEstimate(
      synthetic,
      input.now ?? new Date(),
    );
  } else {
    normalizedEstimate = {
      label: NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL,
      estimateNgn: null,
      annualizedEstimateNgn: null,
      activeWeeklyCount: 0,
      activeMonthlyCount: 0,
      activeYearlyCount: 0,
      excludedUnknownPlanCount: 0,
      expiredOrInactiveCount: 0,
      note: "Active subscription entitlements not provided (estimates require active profiles.subscription_plan with subscription_expires_at > now()).",
    };
  }

  const mrrEstimateNgn: AnalyticsMetric =
    normalizedEstimate.estimateNgn != null
      ? {
          value: normalizedEstimate.estimateNgn,
          kind: "estimated",
          note: normalizedEstimate.note,
        }
      : {
          value: null,
          kind: "unavailable",
          note: normalizedEstimate.note,
        };

  const arrEstimateNgn: AnalyticsMetric =
    normalizedEstimate.annualizedEstimateNgn != null
      ? {
          value: normalizedEstimate.annualizedEstimateNgn,
          kind: "estimated",
          note: `12 × (${NORMALIZED_MONTHLY_SUBSCRIPTION_ESTIMATE_LABEL})`,
        }
      : {
          value: null,
          kind: "unavailable",
          note: "Unavailable without active subscription entitlements",
        };

  const subscriptionCashReceiptsNgn: AnalyticsMetric = hasIncompletePeriodRows
    ? {
        value: null,
        kind: "unavailable",
        note: incompletePeriodReason ?? "Incomplete period cash-receipt rows",
      }
    : {
        value: overview.subscriptionCashReceipts.totalNgn,
        kind: "measured",
        note: `${CONFIRMED_CASH_RECEIPTS_LABEL} for subscriptions in selected period (not service-period recognized revenue)`,
      };

  let aiSpendNgn = 0;
  for (const cat of AI_COST_CATEGORIES) {
    aiSpendNgn = round2(aiSpendNgn + (overview.expenseBreakdownByCategory[cat] ?? 0));
  }
  const costPerSuccessfulScanNgn: AnalyticsMetric = hasIncompletePeriodRows
    ? {
        value: null,
        kind: "unavailable",
        note: incompletePeriodReason ?? "Incomplete period data",
      }
    : input.successfulScansCount > 0 && aiSpendNgn > 0
      ? {
          value: round2(aiSpendNgn / input.successfulScansCount),
          kind: "measured",
          note: `Logged AI expenses (₦${aiSpendNgn.toLocaleString()}) / ${input.successfulScansCount} successful scans`,
        }
      : {
          value: null,
          kind: "unavailable",
          note:
            input.successfulScansCount <= 0
              ? "No successful scans in period"
              : "No Gemini / Antigravity AI expenses logged in period",
        };

  let marketingSpendNgn = 0;
  for (const cat of MARKETING_COST_CATEGORIES) {
    marketingSpendNgn = round2(
      marketingSpendNgn + (overview.expenseBreakdownByCategory[cat] ?? 0),
    );
  }

  const cacFreeUserNgn: AnalyticsMetric = hasIncompletePeriodRows
    ? {
        value: null,
        kind: "unavailable",
        note: incompletePeriodReason ?? "Incomplete period data",
      }
    : marketingSpendNgn > 0 && input.newUsersCount > 0
      ? {
          value: round2(marketingSpendNgn / input.newUsersCount),
          kind: "measured",
          note: `Finance admin_expenses marketing spend / ${input.newUsersCount} new signups`,
        }
      : {
          value: null,
          kind: "unavailable",
          note:
            marketingSpendNgn <= 0
              ? "No paid marketing expenses logged in admin_expenses for period"
              : "No new signups in period",
        };

  const cacPayingUserNgn: AnalyticsMetric = hasIncompletePeriodRows
    ? {
        value: null,
        kind: "unavailable",
        note: incompletePeriodReason ?? "Incomplete period data",
      }
    : marketingSpendNgn > 0 && input.newPayingUsersCount > 0
      ? {
          value: round2(marketingSpendNgn / input.newPayingUsersCount),
          kind: "measured",
          note: `Finance admin_expenses marketing spend / ${input.newPayingUsersCount} new paying users`,
        }
      : {
          value: null,
          kind: "unavailable",
          note:
            marketingSpendNgn <= 0
              ? "No paid marketing expenses logged in admin_expenses for period"
              : "No new paying users in period",
        };

  const grossMarginPct: AnalyticsMetric =
    overview.grossProfitNgn != null &&
    overview.netCashReceiptsNgn != null &&
    overview.netCashReceiptsNgn > 0
      ? {
          value: round2((overview.grossProfitNgn / overview.netCashReceiptsNgn) * 100),
          kind: "measured",
          note: "Gross profit / Net confirmed cash receipts",
        }
      : {
          value: null,
          kind: "unavailable",
          note:
            overview.grossProfitUnavailableReason ??
            "Net confirmed cash receipts or direct costs unavailable",
        };

  const operatingMarginPct: AnalyticsMetric =
    overview.netOperatingProfitNgn != null &&
    overview.netCashReceiptsNgn != null &&
    overview.netCashReceiptsNgn > 0
      ? {
          value: round2(
            (overview.netOperatingProfitNgn / overview.netCashReceiptsNgn) * 100,
          ),
          kind: "measured",
          note: "Net operating profit / Net confirmed cash receipts",
        }
      : {
          value: null,
          kind: "unavailable",
          note:
            overview.netOperatingProfitUnavailableReason ??
            "Net confirmed cash receipts or paid operating expenses unavailable",
        };

  // LTV requires churn/lifetime; mark unavailable rather than fabricating.
  const ltvEstimateNgn: AnalyticsMetric = {
    value: null,
    kind: "unavailable",
    note: "Requires measured cohort retention/churn curve and earned revenue schedule (not fabricated)",
  };

  let runwayMonths: AnalyticsMetric;
  if (hasIncompletePeriodRows) {
    runwayMonths = {
      value: null,
      kind: "unavailable",
      note: incompletePeriodReason ?? "Incomplete period data",
    };
  } else if (overview.netOperatingProfitNgn == null) {
    runwayMonths = {
      value: null,
      kind: "unavailable",
      note:
        overview.netOperatingProfitUnavailableReason ??
        "Net operating profit/burn unavailable for period",
    };
  } else {
    const monthlyBurnNgn =
      overview.netOperatingProfitNgn < 0
        ? round2(Math.abs(overview.netOperatingProfitNgn) * (30 / days))
        : 0;
    runwayMonths =
      input.cashReserveNgn != null && input.cashReserveNgn > 0 && monthlyBurnNgn > 0
        ? {
            value: round2(input.cashReserveNgn / monthlyBurnNgn),
            kind: "estimated",
            note: "Cash reserve / normalized 30-day net burn",
          }
        : {
            value: null,
            kind: "unavailable",
            note:
              input.cashReserveNgn == null || input.cashReserveNgn <= 0
                ? "Cash reserve balance not configured"
                : "Not burning cash in selected period",
          };
  }

  const breakEvenRevenueNgn: AnalyticsMetric = hasIncompletePeriodRows
    ? {
        value: null,
        kind: "unavailable",
        note: incompletePeriodReason ?? "Incomplete period data",
      }
    : overview.counts.missingProviderFeeCount > 0
      ? {
          value: null,
          kind: "unavailable",
          note: `${overview.counts.missingProviderFeeCount} confirmed payment(s) missing recorded provider_fee`,
        }
      : overview.counts.paidExpenseCount > 0 && overview.operatingExpensesNgn > 0
        ? {
            value: round2(
              overview.operatingExpensesNgn + overview.recordedPaymentProcessingFeesNgn,
            ),
            kind: "estimated",
            note: "Minimum confirmed cash receipts required to cover paid operating expenses and recorded processing fees",
          }
        : {
            value: null,
            kind: "unavailable",
            note: "No paid operating expenses logged in period",
          };

  return {
    arpuNgn,
    normalizedMonthlySubscriptionEstimate: normalizedEstimate,
    mrrEstimateNgn,
    arrEstimateNgn,
    subscriptionCashReceiptsNgn,
    costPerSuccessfulScanNgn,
    cacFreeUserNgn,
    cacPayingUserNgn,
    grossMarginPct,
    operatingMarginPct,
    ltvEstimateNgn,
    runwayMonths,
    breakEvenRevenueNgn,
  };
}

/* -------------------------------------------------------------------------- */
/*  Workstream D: Pure Reconciliation Builder                                 */
/* -------------------------------------------------------------------------- */

export function buildReconciliationRows(input: {
  paymentIntents: FinancePaymentIntentInput[];
  creditTransactions: FinanceCreditTxInput[];
}): ReconciliationRow[] {
  const intentRefCounts = new Map<string, number>();
  for (const intent of input.paymentIntents) {
    const ref = (intent.reference || intent.id).trim();
    intentRefCounts.set(ref, (intentRefCounts.get(ref) ?? 0) + 1);
  }

  const txByRef = new Map<string, FinanceCreditTxInput[]>();
  const orphanTxs: FinanceCreditTxInput[] = [];

  for (const tx of input.creditTransactions) {
    const txType = tx.type.toLowerCase();
    if (EXCLUDED_CREDIT_TYPES.has(txType)) continue;
    const ref = (tx.reference ?? "").trim();
    if (!ref) {
      orphanTxs.push(tx);
      continue;
    }
    const list = txByRef.get(ref) ?? [];
    list.push(tx);
    txByRef.set(ref, list);
  }

  const matchedRefs = new Set<string>();
  const rows: ReconciliationRow[] = [];

  for (const intent of input.paymentIntents) {
    const ref = (intent.reference || intent.id).trim();
    const matchingTxs = txByRef.get(ref) ?? [];
    if (matchingTxs.length > 0) matchedRefs.add(ref);

    const primaryTx = matchingTxs[0] ?? null;
    const status = intent.status.toLowerCase();
    const kind = intent.kind.toLowerCase();
    const conv = computeNgnEquivalent(
      Number(intent.amount ?? 0),
      intent.currency,
      intent.fx_rate_ngn_per_usd,
      intent.ngn_equivalent,
    );

    const duplicateReference =
      (intentRefCounts.get(ref) ?? 0) > 1 || matchingTxs.length > 1;
    const confirmedWithoutCredit =
      status === "confirmed" &&
      (kind === "topup" || kind === "subscription" || kind === "usd_deposit") &&
      matchingTxs.length === 0;

    const reconStatus = (
      RECONCILIATION_STATUSES.includes(
        (intent.reconciliation_status ?? "unreviewed") as ReconciliationStatus,
      )
        ? intent.reconciliation_status
        : "unreviewed"
    ) as ReconciliationStatus;

    rows.push({
      rowKey: `intent:${intent.id}`,
      intentId: intent.id,
      creditTxId: primaryTx?.id ?? null,
      reference: ref,
      userId: intent.user_id,
      provider: intent.provider,
      kind: intent.kind,
      status: intent.status,
      providerStatus: intent.provider_status,
      amount: Number(intent.amount ?? 0),
      currency: intent.currency,
      ngnEquivalent: conv.ngnEquivalent,
      credits: intent.credits ?? primaryTx?.amount ?? null,
      reconciliationStatus: reconStatus,
      reconciliationNote: intent.reconciliation_note ?? null,
      reconciledAt: intent.reconciled_at ?? null,
      reconciledBy: intent.reconciled_by ?? null,
      createdAt: intent.created_at,
      confirmedAt: intent.confirmed_at,
      anomalies: {
        duplicateReference,
        confirmedWithoutCredit,
        creditWithoutPaymentEvidence: false,
        fxIncomplete: conv.fxIncomplete,
      },
    });
  }

  // Entitlements / credit_transactions without matching payment_intent evidence
  for (const [ref, txs] of txByRef.entries()) {
    if (matchedRefs.has(ref)) continue;
    for (const tx of txs) {
      rows.push({
        rowKey: `credit:${tx.id}`,
        intentId: null,
        creditTxId: tx.id,
        reference: ref,
        userId: tx.user_id,
        provider: "legacy_or_unlinked",
        kind: tx.type,
        status: "entitled_only",
        providerStatus: null,
        amount: null,
        currency: null,
        ngnEquivalent: null,
        credits: tx.amount,
        reconciliationStatus: "discrepancy",
        reconciliationNote: "Credit transaction has no matching payment_intents row",
        reconciledAt: null,
        reconciledBy: null,
        createdAt: tx.created_at,
        confirmedAt: null,
        anomalies: {
          duplicateReference: txs.length > 1,
          confirmedWithoutCredit: false,
          creditWithoutPaymentEvidence: true,
          fxIncomplete: true,
        },
      });
    }
  }

  for (const tx of orphanTxs) {
    rows.push({
      rowKey: `credit:${tx.id}`,
      intentId: null,
      creditTxId: tx.id,
      reference: `(no-ref:${tx.id.slice(0, 8)})`,
      userId: tx.user_id,
      provider: "legacy_or_unlinked",
      kind: tx.type,
      status: "entitled_only",
      providerStatus: null,
      amount: null,
      currency: null,
      ngnEquivalent: null,
      credits: tx.amount,
      reconciliationStatus: "discrepancy",
      reconciliationNote: "Credit transaction missing payment reference",
      reconciledAt: null,
      reconciledBy: null,
      createdAt: tx.created_at,
      confirmedAt: null,
      anomalies: {
        duplicateReference: false,
        confirmedWithoutCredit: false,
        creditWithoutPaymentEvidence: true,
        fxIncomplete: true,
      },
    });
  }

  rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return rows;
}

/* -------------------------------------------------------------------------- */
/*  CSV Export Helper                                                         */
/* -------------------------------------------------------------------------- */

function csvEscape(val: unknown): string {
  const s = val == null ? "" : String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildFinanceCsvExport(input: {
  overview: FinancialOverviewSummary;
  expenses: AdminExpenseRecord[];
  otherIncome: AdminOtherIncomeRecord[];
  paymentIntents: FinancePaymentIntentInput[];
}): string {
  const lines: string[] = [];
  lines.push("SECTION,DATE,CATEGORY_OR_KIND,PROVIDER_OR_SOURCE,REFERENCE,STATUS,ORIGINAL_AMOUNT,ORIGINAL_CURRENCY,FX_RATE_TO_NGN,NGN_EQUIVALENT,NOTES");

  lines.push(
    [
      "SUMMARY",
      `${input.overview.dateRange.startDate}..${input.overview.dateRange.endDate}`,
      "confirmed_cash_receipts_gross",
      "all",
      "",
      "computed",
      input.overview.grossCashReceiptsNgn.toFixed(2),
      "NGN",
      "1",
      input.overview.grossCashReceiptsNgn.toFixed(2),
      "Confirmed cash receipts (excludes usd_deposit and non-monetary credits; NOT service-period recognized revenue)",
    ]
      .map(csvEscape)
      .join(","),
  );
  lines.push(
    [
      "SUMMARY",
      `${input.overview.dateRange.startDate}..${input.overview.dateRange.endDate}`,
      "confirmed_cash_receipts_net",
      "all",
      "",
      "computed",
      input.overview.netCashReceiptsNgn != null
        ? input.overview.netCashReceiptsNgn.toFixed(2)
        : "UNAVAILABLE",
      "NGN",
      "1",
      input.overview.netCashReceiptsNgn != null
        ? input.overview.netCashReceiptsNgn.toFixed(2)
        : "UNAVAILABLE",
      "Confirmed cash receipts minus refunds/reversals and recorded processing fees (UNAVAILABLE if fees or FX/legacy rows missing)",
    ]
      .map(csvEscape)
      .join(","),
  );
  lines.push(
    [
      "SUMMARY",
      `${input.overview.dateRange.startDate}..${input.overview.dateRange.endDate}`,
      "payment_processing_fees",
      "all",
      "",
      "computed",
      input.overview.paymentProcessingFeesNgn != null
        ? input.overview.paymentProcessingFeesNgn.toFixed(2)
        : "NOT_RECORDED",
      "NGN",
      "1",
      input.overview.paymentProcessingFeesNgn != null
        ? input.overview.paymentProcessingFeesNgn.toFixed(2)
        : "NOT_RECORDED",
      input.overview.paymentProcessingFeesNgn != null
        ? "Recorded provider processing fees"
        : `${input.overview.counts.missingProviderFeeCount} payment(s) missing recorded provider_fee`,
    ]
      .map(csvEscape)
      .join(","),
  );
  lines.push(
    [
      "SUMMARY",
      `${input.overview.dateRange.startDate}..${input.overview.dateRange.endDate}`,
      "customer_wallet_deposits",
      "all",
      "",
      "excluded_from_cash_receipts",
      input.overview.customerWalletDepositsNgn.toFixed(2),
      "NGN",
      "1",
      input.overview.customerWalletDepositsNgn.toFixed(2),
      "Customer wallet deposits (usd_deposit) — never summed into revenue or cash receipts",
    ]
      .map(csvEscape)
      .join(","),
  );
  lines.push(
    [
      "SUMMARY",
      `${input.overview.dateRange.startDate}..${input.overview.dateRange.endDate}`,
      "operating_expenses",
      "admin_expenses_only",
      "",
      "paid",
      input.overview.operatingExpensesNgn.toFixed(2),
      "NGN",
      "1",
      input.overview.operatingExpensesNgn.toFixed(2),
      "Paid expenses from admin_expenses only (excludes admin_ad_campaigns attribution spend and unpaid liabilities)",
    ]
      .map(csvEscape)
      .join(","),
  );

  for (const intent of input.paymentIntents) {
    const conv = computeNgnEquivalent(
      Number(intent.amount ?? 0),
      intent.currency,
      intent.fx_rate_ngn_per_usd,
      intent.ngn_equivalent,
    );
    lines.push(
      [
        "PAYMENT_INTENT",
        (intent.confirmed_at || intent.created_at).slice(0, 10),
        intent.kind,
        intent.provider,
        intent.reference,
        intent.status,
        intent.amount,
        intent.currency,
        intent.fx_rate_ngn_per_usd ?? (intent.currency === "NGN" ? 1 : ""),
        conv.ngnEquivalent ?? "UNAVAILABLE",
        intent.kind === "usd_deposit" ? "Customer wallet deposit (excluded from revenue)" : "",
      ]
        .map(csvEscape)
        .join(","),
    );
  }

  for (const exp of input.expenses) {
    const conv = computeNgnEquivalent(
      Number(exp.amount ?? 0),
      exp.currency,
      exp.fx_rate_to_ngn,
      exp.ngn_equivalent,
    );
    lines.push(
      [
        "EXPENSE",
        exp.expense_date,
        exp.category,
        exp.provider ?? "",
        exp.reference ?? "",
        exp.payment_status,
        exp.amount,
        exp.currency,
        exp.fx_rate_to_ngn ?? (exp.currency === "NGN" ? 1 : ""),
        conv.ngnEquivalent ?? "UNAVAILABLE",
        exp.description ?? "",
      ]
        .map(csvEscape)
        .join(","),
    );
  }

  for (const inc of input.otherIncome) {
    const conv = computeNgnEquivalent(
      Number(inc.amount ?? 0),
      inc.currency,
      inc.fx_rate_to_ngn,
      inc.ngn_equivalent,
    );
    lines.push(
      [
        "OTHER_INCOME",
        inc.income_date,
        inc.category,
        inc.source ?? "",
        inc.reference ?? "",
        inc.verified ? "verified" : "unverified",
        inc.amount,
        inc.currency,
        inc.fx_rate_to_ngn ?? (inc.currency === "NGN" ? 1 : ""),
        conv.ngnEquivalent ?? "UNAVAILABLE",
        inc.description ?? "",
      ]
        .map(csvEscape)
        .join(","),
    );
  }

  const w = input.overview.dataQualityWarnings;
  if (
    w.duplicateReferences.length > 0 ||
    w.legacyIncompleteCount > 0 ||
    w.fxIncompleteCount > 0 ||
    w.missingProviderFeeCount > 0
  ) {
    lines.push(
      [
        "DATA_QUALITY_WARNING",
        input.overview.dateRange.endDate,
        "warnings",
        "system",
        "",
        "warning",
        "",
        "NGN",
        "",
        "",
        `duplicates=${w.duplicateReferences.length}; legacy_incomplete=${w.legacyIncompleteCount}; fx_incomplete=${w.fxIncompleteCount}; missing_fees=${w.missingProviderFeeCount}`,
      ]
        .map(csvEscape)
        .join(","),
    );
  }

  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/*  Supabase Data Loaders & Audited Server Handlers                           */
/* -------------------------------------------------------------------------- */

export interface AdminActorContext {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getAdminClient(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return supabaseAdmin as any;
}

async function fetchPagedRows<T>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildQuery: (from: number, to: number) => Promise<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  maxRows = 10000,
): Promise<T[]> {
  const all: T[] = [];
  let offset = 0;
  while (offset < maxRows) {
    const { data, error } = await buildQuery(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    all.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

export async function getAdminFinanceOverviewServer(
  input: AdminActorContext & {
    period: FinancePeriod;
    customStart?: string | null;
    customEnd?: string | null;
    timezone?: FinanceTimezone;
  },
): Promise<{
  overview: FinancialOverviewSummary;
  analytics: FinancialAnalyticsSummary;
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_finance.overview.read",
    resourceType: "admin_finance",
  });

  const dateRange = resolveFinanceDateRange(
    input.period,
    input.customStart,
    input.customEnd,
    new Date(),
    input.timezone ?? "UTC",
  );
  const admin = await getAdminClient();

  const now = new Date();
  const nowIso = now.toISOString();

  const [
    paymentIntents,
    creditTransactions,
    expenses,
    otherIncome,
    creatorPayouts,
    scansCountRes,
    newUsersCountRes,
    activeEntitlements,
    adCampaignsRows,
  ] = await Promise.all([
    fetchPagedRows<FinancePaymentIntentInput>((from, to) =>
      admin
        .from("payment_intents")
        .select(
          "id,reference,user_id,provider,kind,plan_id,credits,amount,currency,status,provider_status,provider_fee,net_amount,fx_rate_ngn_per_usd,ngn_equivalent,reconciliation_status,reconciliation_note,reconciled_at,reconciled_by,confirmed_at,created_at",
        )
        .or(
          `and(created_at.gte.${dateRange.startIso},created_at.lte.${dateRange.endIso}),and(confirmed_at.gte.${dateRange.startIso},confirmed_at.lte.${dateRange.endIso})`,
        )
        .order("created_at", { ascending: false })
        .range(from, to),
    ),
    fetchPagedRows<FinanceCreditTxInput>((from, to) =>
      admin
        .from("credit_transactions")
        .select("id,user_id,amount,type,credit_source_type,reference,description,created_at")
        .gte("created_at", dateRange.startIso)
        .lte("created_at", dateRange.endIso)
        .order("created_at", { ascending: false })
        .range(from, to),
    ),
    fetchPagedRows<AdminExpenseRecord>((from, to) =>
      admin
        .from("admin_expenses")
        .select("*")
        .order("expense_date", { ascending: false })
        .range(from, to),
    ),
    fetchPagedRows<AdminOtherIncomeRecord>((from, to) =>
      admin
        .from("admin_other_income")
        .select("*")
        .gte("income_date", dateRange.startDate)
        .lte("income_date", dateRange.endDate)
        .order("income_date", { ascending: false })
        .range(from, to),
    ),
    fetchPagedRows<FinanceCreatorPayoutInput>((from, to) =>
      admin
        .from("creator_payouts")
        .select("id,amount_ngn,status,requested_at,paid_at")
        .eq("status", "pending")
        .range(from, to),
    ),
    admin
      .from("credit_transactions")
      .select("id", { count: "exact", head: true })
      .eq("type", "scan")
      .gte("created_at", dateRange.startIso)
      .lte("created_at", dateRange.endIso),
    admin
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .gte("created_at", dateRange.startIso)
      .lte("created_at", dateRange.endIso),
    fetchPagedRows<ActiveSubscriptionEntitlementInput>((from, to) =>
      admin
        .from("profiles")
        .select("id,subscription_plan,subscription_expires_at")
        .not("subscription_plan", "is", null)
        .gt("subscription_expires_at", nowIso)
        .range(from, to),
    ),
    fetchPagedRows<{
      actual_spend_ngn: number | null;
      start_date: string | null;
      end_date: string | null;
      created_at: string;
    }>((from, to) =>
      admin
        .from("admin_ad_campaigns")
        .select("actual_spend_ngn,start_date,end_date,created_at")
        .range(from, to),
    ),
  ]);

  let campaignAttributionSpendNgn = 0;
  for (const camp of adCampaignsRows) {
    const spend = Number(camp.actual_spend_ngn ?? 0) || 0;
    if (spend <= 0) continue;
    const campStart = camp.start_date?.slice(0, 10) ?? camp.created_at.slice(0, 10);
    const campEnd = camp.end_date?.slice(0, 10) ?? dateRange.endDate;
    if (campStart <= dateRange.endDate && campEnd >= dateRange.startDate) {
      campaignAttributionSpendNgn = round2(campaignAttributionSpendNgn + spend);
    }
  }

  const histReconRes = await (admin as any)
    .from("admin_historical_payment_reconciliation")
    .select("*")
    .limit(2000);
  const historicalReconciliations = histReconRes.error
    ? []
    : ((histReconRes.data ?? []) as HistoricalPaymentReconRecord[]);

  const overview = computeFinancialOverview({
    paymentIntents,
    creditTransactions,
    expenses,
    otherIncome,
    creatorPayouts,
    dateRange,
    campaignAttributionSpendNgn,
    historicalReconciliations,
  });

  const payingUsers = new Set<string>();
  const intentRefsSet = new Set(paymentIntents.map((p) => (p.reference || p.id).trim()));
  for (const intent of paymentIntents) {
    if (
      intent.status.toLowerCase() === "confirmed" &&
      intent.kind.toLowerCase() !== "usd_deposit"
    ) {
      payingUsers.add(intent.user_id);
    }
  }
  for (const tx of creditTransactions) {
    const t = tx.type.toLowerCase();
    if (t !== "topup" && t !== "subscription") continue;
    const ref = (tx.reference ?? "").trim();
    if (ref && intentRefsSet.has(ref)) continue;
    if (parseExplicitLegacyCreditTxEvidence(tx).hasExplicitEvidence) {
      payingUsers.add(tx.user_id);
    }
  }

  const analytics = computeFinancialAnalytics({
    overview,
    payingUsersCount: payingUsers.size,
    newUsersCount: Number(newUsersCountRes?.count ?? 0),
    newPayingUsersCount: payingUsers.size,
    successfulScansCount: Number(scansCountRes?.count ?? 0),
    activeSubscriptionEntitlements: activeEntitlements,
    now,
  });

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_finance.overview.read",
    resourceType: "admin_finance",
    outcome: "success",
    metadata: {
      period: input.period,
      start_date: dateRange.startDate,
      end_date: dateRange.endDate,
    },
  });

  return { overview, analytics };
}

export async function listAdminExpensesServer(
  input: AdminActorContext & {
    category?: ExpenseCategory | "all";
    paymentStatus?: ExpensePaymentStatus | "all";
    page?: number;
    pageSize?: number;
  },
): Promise<{ rows: AdminExpenseRecord[]; totalCount: number; page: number; pageSize: number }> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_expenses.list",
    resourceType: "admin_expenses",
  });

  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.trunc(input.pageSize ?? 25)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const admin = await getAdminClient();
  let q = admin
    .from("admin_expenses")
    .select("*", { count: "exact" })
    .order("expense_date", { ascending: false })
    .order("created_at", { ascending: false })
    .range(from, to);

  if (input.category && input.category !== "all") {
    q = q.eq("category", input.category);
  }
  if (input.paymentStatus && input.paymentStatus !== "all") {
    q = q.eq("payment_status", input.paymentStatus);
  }

  const { data, error, count } = await q;
  if (error) throw new Error(error.message);

  return {
    rows: (data ?? []) as AdminExpenseRecord[],
    totalCount: Number(count ?? 0),
    page,
    pageSize,
  };
}

export async function createAdminExpenseServer(
  input: AdminActorContext & {
    amount: number;
    currency: string;
    fxRateToNgn?: number | null;
    expenseDate: string;
    category: ExpenseCategory;
    provider?: string | null;
    reference?: string | null;
    description?: string | null;
    paymentStatus: ExpensePaymentStatus;
  },
): Promise<AdminExpenseRecord> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_expenses.create",
    resourceType: "admin_expenses",
  });

  const currency = input.currency.trim().toUpperCase();
  const fxRateToNgn = currency === "NGN" ? 1 : input.fxRateToNgn ?? null;
  const { ngnEquivalent } = computeNgnEquivalent(input.amount, currency, fxRateToNgn, null);

  const admin = await getAdminClient();
  const { data, error } = await admin
    .from("admin_expenses")
    .insert({
      amount: round2(input.amount),
      currency,
      fx_rate_to_ngn: fxRateToNgn,
      ngn_equivalent: ngnEquivalent,
      expense_date: input.expenseDate,
      category: input.category,
      provider: input.provider?.trim() || null,
      reference: input.reference?.trim() || null,
      description: input.description?.trim() || null,
      payment_status: input.paymentStatus,
      created_by: input.actorUserId,
      updated_by: input.actorUserId,
    })
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_expenses.create",
    resourceType: "admin_expenses",
    resourceId: data.id,
    outcome: "success",
    metadata: {
      category: input.category,
      amount: input.amount,
      currency,
      ngn_equivalent: ngnEquivalent,
      payment_status: input.paymentStatus,
    },
  });

  return data as AdminExpenseRecord;
}

export async function updateAdminExpenseServer(
  input: AdminActorContext & {
    id: string;
    amount: number;
    currency: string;
    fxRateToNgn?: number | null;
    expenseDate: string;
    category: ExpenseCategory;
    provider?: string | null;
    reference?: string | null;
    description?: string | null;
    paymentStatus: ExpensePaymentStatus;
  },
): Promise<AdminExpenseRecord> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_expenses.update",
    resourceType: "admin_expenses",
    resourceId: input.id,
  });

  const admin = await getAdminClient();
  const { data: before, error: fetchErr } = await admin
    .from("admin_expenses")
    .select("*")
    .eq("id", input.id)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!before) throw new Error("Expense record not found");

  const currency = input.currency.trim().toUpperCase();
  const fxRateToNgn = currency === "NGN" ? 1 : input.fxRateToNgn ?? null;
  const { ngnEquivalent } = computeNgnEquivalent(input.amount, currency, fxRateToNgn, null);

  const { data: updated, error } = await admin
    .from("admin_expenses")
    .update({
      amount: round2(input.amount),
      currency,
      fx_rate_to_ngn: fxRateToNgn,
      ngn_equivalent: ngnEquivalent,
      expense_date: input.expenseDate,
      category: input.category,
      provider: input.provider?.trim() || null,
      reference: input.reference?.trim() || null,
      description: input.description?.trim() || null,
      payment_status: input.paymentStatus,
      updated_by: input.actorUserId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.id)
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_expenses.update",
    resourceType: "admin_expenses",
    resourceId: input.id,
    outcome: "success",
    metadata: {
      before_status: before.payment_status,
      after_status: input.paymentStatus,
      before_amount: before.amount,
      after_amount: input.amount,
      category: input.category,
    },
  });

  return updated as AdminExpenseRecord;
}

export async function listAdminOtherIncomeServer(
  input: AdminActorContext & {
    category?: OtherIncomeCategory | "all";
    verifiedOnly?: boolean;
    page?: number;
    pageSize?: number;
  },
): Promise<{ rows: AdminOtherIncomeRecord[]; totalCount: number; page: number; pageSize: number }> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_other_income.list",
    resourceType: "admin_other_income",
  });

  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.trunc(input.pageSize ?? 25)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const admin = await getAdminClient();
  let q = admin
    .from("admin_other_income")
    .select("*", { count: "exact" })
    .order("income_date", { ascending: false })
    .order("created_at", { ascending: false })
    .range(from, to);

  if (input.category && input.category !== "all") {
    q = q.eq("category", input.category);
  }
  if (input.verifiedOnly) {
    q = q.eq("verified", true);
  }

  const { data, error, count } = await q;
  if (error) throw new Error(error.message);

  return {
    rows: (data ?? []) as AdminOtherIncomeRecord[],
    totalCount: Number(count ?? 0),
    page,
    pageSize,
  };
}

export async function createAdminOtherIncomeServer(
  input: AdminActorContext & {
    amount: number;
    currency: string;
    fxRateToNgn?: number | null;
    incomeDate: string;
    category: OtherIncomeCategory;
    source?: string | null;
    reference?: string | null;
    description?: string | null;
    verified: boolean;
  },
): Promise<AdminOtherIncomeRecord> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_other_income.create",
    resourceType: "admin_other_income",
  });

  const currency = input.currency.trim().toUpperCase();
  const fxRateToNgn = currency === "NGN" ? 1 : input.fxRateToNgn ?? null;
  const { ngnEquivalent } = computeNgnEquivalent(input.amount, currency, fxRateToNgn, null);

  const admin = await getAdminClient();
  const { data, error } = await admin
    .from("admin_other_income")
    .insert({
      amount: round2(input.amount),
      currency,
      fx_rate_to_ngn: fxRateToNgn,
      ngn_equivalent: ngnEquivalent,
      income_date: input.incomeDate,
      category: input.category,
      source: input.source?.trim() || null,
      reference: input.reference?.trim() || null,
      description: input.description?.trim() || null,
      verified: Boolean(input.verified),
      created_by: input.actorUserId,
    })
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_other_income.create",
    resourceType: "admin_other_income",
    resourceId: data.id,
    outcome: "success",
    metadata: {
      category: input.category,
      amount: input.amount,
      currency,
      verified: input.verified,
    },
  });

  return data as AdminOtherIncomeRecord;
}

export async function updateAdminOtherIncomeServer(
  input: AdminActorContext & {
    id: string;
    amount: number;
    currency: string;
    fxRateToNgn?: number | null;
    incomeDate: string;
    category: OtherIncomeCategory;
    source?: string | null;
    reference?: string | null;
    description?: string | null;
    verified: boolean;
  },
): Promise<AdminOtherIncomeRecord> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_other_income.update",
    resourceType: "admin_other_income",
    resourceId: input.id,
  });

  const currency = input.currency.trim().toUpperCase();
  const fxRateToNgn = currency === "NGN" ? 1 : input.fxRateToNgn ?? null;
  const { ngnEquivalent } = computeNgnEquivalent(input.amount, currency, fxRateToNgn, null);

  const admin = await getAdminClient();
  const { data, error } = await admin
    .from("admin_other_income")
    .update({
      amount: round2(input.amount),
      currency,
      fx_rate_to_ngn: fxRateToNgn,
      ngn_equivalent: ngnEquivalent,
      income_date: input.incomeDate,
      category: input.category,
      source: input.source?.trim() || null,
      reference: input.reference?.trim() || null,
      description: input.description?.trim() || null,
      verified: Boolean(input.verified),
    })
    .eq("id", input.id)
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_other_income.update",
    resourceType: "admin_other_income",
    resourceId: input.id,
    outcome: "success",
    metadata: {
      category: input.category,
      verified: input.verified,
      amount: input.amount,
    },
  });

  return data as AdminOtherIncomeRecord;
}

export async function getAdminBudgetAllocationsServer(
  input: AdminActorContext,
): Promise<BudgetOverviewResult> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_budget.read",
    resourceType: "admin_budget_allocations",
  });

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  const startDate = toIsoDate(monthStart);
  const endDate = toIsoDate(monthEnd);

  const admin = await getAdminClient();
  const [allocRes, expenses] = await Promise.all([
    admin.from("admin_budget_allocations").select("*"),
    fetchPagedRows<AdminExpenseRecord>((from, to) =>
      admin
        .from("admin_expenses")
        .select("*")
        .gte("expense_date", startDate)
        .lte("expense_date", endDate)
        .eq("payment_status", "paid")
        .range(from, to),
    ),
  ]);

  if (allocRes.error) throw new Error(allocRes.error.message);

  return computeBudgetVsActual(
    (allocRes.data ?? []) as AdminBudgetAllocationRecord[],
    expenses,
    startDate,
    endDate,
  );
}

export async function saveAdminBudgetAllocationsServer(
  input: AdminActorContext & {
    items: Array<{
      category: BudgetCategory;
      allocation_pct: number;
      monthly_budget_ngn: number;
    }>;
  },
): Promise<BudgetOverviewResult> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_budget.save",
    resourceType: "admin_budget_allocations",
  });

  const validation = validateBudgetAllocations(input.items);
  if (!validation.valid) {
    throw new Error(validation.error ?? "Invalid budget allocations");
  }

  const admin = await getAdminClient();
  const nowIso = new Date().toISOString();
  const rows = input.items.map((item) => ({
    category: item.category,
    label: BUDGET_CATEGORY_LABELS[item.category],
    allocation_pct: round2(item.allocation_pct),
    monthly_budget_ngn: round2(item.monthly_budget_ngn),
    updated_by: input.actorUserId,
    updated_at: nowIso,
  }));

  const { error } = await admin
    .from("admin_budget_allocations")
    .upsert(rows, { onConflict: "category" });

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_budget.save",
    resourceType: "admin_budget_allocations",
    outcome: "success",
    metadata: {
      total_pct: validation.totalPct,
      planning_only: true,
    },
  });

  return getAdminBudgetAllocationsServer(input);
}

export async function exportAdminFinanceCsvServer(
  input: AdminActorContext & {
    period: FinancePeriod;
    customStart?: string | null;
    customEnd?: string | null;
    timezone?: FinanceTimezone;
  },
): Promise<{ csv: string; filename: string }> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_finance.export_csv",
    resourceType: "admin_finance",
  });

  const dateRange = resolveFinanceDateRange(
    input.period,
    input.customStart,
    input.customEnd,
    new Date(),
    input.timezone ?? "UTC",
  );
  const admin = await getAdminClient();

  const [paymentIntents, creditTransactions, expenses, otherIncome, creatorPayouts] =
    await Promise.all([
      fetchPagedRows<FinancePaymentIntentInput>((from, to) =>
        admin
          .from("payment_intents")
          .select(
            "id,reference,user_id,provider,kind,plan_id,credits,amount,currency,status,provider_status,provider_fee,net_amount,fx_rate_ngn_per_usd,ngn_equivalent,reconciliation_status,reconciliation_note,reconciled_at,reconciled_by,confirmed_at,created_at",
          )
          .or(
            `and(created_at.gte.${dateRange.startIso},created_at.lte.${dateRange.endIso}),and(confirmed_at.gte.${dateRange.startIso},confirmed_at.lte.${dateRange.endIso})`,
          )
          .order("created_at", { ascending: false })
          .range(from, to),
      ),
      fetchPagedRows<FinanceCreditTxInput>((from, to) =>
        admin
          .from("credit_transactions")
          .select("id,user_id,amount,type,credit_source_type,reference,description,created_at")
          .gte("created_at", dateRange.startIso)
          .lte("created_at", dateRange.endIso)
          .order("created_at", { ascending: false })
          .range(from, to),
      ),
      fetchPagedRows<AdminExpenseRecord>((from, to) =>
        admin
          .from("admin_expenses")
          .select("*")
          .gte("expense_date", dateRange.startDate)
          .lte("expense_date", dateRange.endDate)
          .order("expense_date", { ascending: false })
          .range(from, to),
      ),
      fetchPagedRows<AdminOtherIncomeRecord>((from, to) =>
        admin
          .from("admin_other_income")
          .select("*")
          .gte("income_date", dateRange.startDate)
          .lte("income_date", dateRange.endDate)
          .order("income_date", { ascending: false })
          .range(from, to),
      ),
      fetchPagedRows<FinanceCreatorPayoutInput>((from, to) =>
        admin
          .from("creator_payouts")
          .select("id,amount_ngn,status,requested_at,paid_at")
          .eq("status", "pending")
          .range(from, to),
      ),
    ]);

  const overview = computeFinancialOverview({
    paymentIntents,
    creditTransactions,
    expenses,
    otherIncome,
    creatorPayouts,
    dateRange,
  });

  const csv = buildFinanceCsvExport({
    overview,
    expenses,
    otherIncome,
    paymentIntents,
  });

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_finance.export_csv",
    resourceType: "admin_finance",
    outcome: "success",
    metadata: {
      period: input.period,
      start_date: dateRange.startDate,
      end_date: dateRange.endDate,
      rows_intents: paymentIntents.length,
      rows_expenses: expenses.length,
    },
  });

  return {
    csv,
    filename: `njikotrade-finance-${dateRange.startDate}-to-${dateRange.endDate}.csv`,
  };
}

/* -------------------------------------------------------------------------- */
/*  Workstream D: Payment Reconciliation Server Handlers                      */
/* -------------------------------------------------------------------------- */

export async function listPaymentReconciliationServer(
  input: AdminActorContext & {
    provider?: string | "all";
    kind?: string | "all";
    status?: string | "all";
    reconciliationStatus?: ReconciliationStatus | "all";
    startDate?: string | null;
    endDate?: string | null;
    anomaliesOnly?: boolean;
    page?: number;
    pageSize?: number;
  },
): Promise<{
  rows: ReconciliationRow[];
  totalCount: number;
  page: number;
  pageSize: number;
  summary: {
    duplicateRefCount: number;
    confirmedWithoutCreditCount: number;
    creditWithoutPaymentCount: number;
  };
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_reconciliation.list",
    resourceType: "payment_intents",
  });

  const range =
    input.startDate && input.endDate
      ? resolveFinanceDateRange("custom", input.startDate, input.endDate)
      : resolveFinanceDateRange("monthly");

  const admin = await getAdminClient();
  const [paymentIntents, creditTransactions] = await Promise.all([
    fetchPagedRows<FinancePaymentIntentInput>((from, to) =>
      admin
        .from("payment_intents")
        .select(
          "id,reference,user_id,provider,kind,plan_id,credits,amount,currency,status,provider_status,provider_fee,net_amount,fx_rate_ngn_per_usd,ngn_equivalent,reconciliation_status,reconciliation_note,reconciled_at,reconciled_by,confirmed_at,created_at",
        )
        .gte("created_at", range.startIso)
        .lte("created_at", range.endIso)
        .order("created_at", { ascending: false })
        .range(from, to),
    ),
    fetchPagedRows<FinanceCreditTxInput>((from, to) =>
      admin
        .from("credit_transactions")
        .select("id,user_id,amount,type,credit_source_type,reference,description,created_at")
        .gte("created_at", range.startIso)
        .lte("created_at", range.endIso)
        .order("created_at", { ascending: false })
        .range(from, to),
    ),
  ]);

  let rows = buildReconciliationRows({ paymentIntents, creditTransactions });

  const summary = {
    duplicateRefCount: rows.filter((r) => r.anomalies.duplicateReference).length,
    confirmedWithoutCreditCount: rows.filter((r) => r.anomalies.confirmedWithoutCredit).length,
    creditWithoutPaymentCount: rows.filter((r) => r.anomalies.creditWithoutPaymentEvidence).length,
  };

  if (input.provider && input.provider !== "all") {
    const target = input.provider.toLowerCase();
    rows = rows.filter((r) => r.provider.toLowerCase() === target);
  }
  if (input.kind && input.kind !== "all") {
    const target = input.kind.toLowerCase();
    rows = rows.filter((r) => r.kind.toLowerCase() === target);
  }
  if (input.status && input.status !== "all") {
    const target = input.status.toLowerCase();
    rows = rows.filter((r) => r.status.toLowerCase() === target);
  }
  if (input.reconciliationStatus && input.reconciliationStatus !== "all") {
    rows = rows.filter((r) => r.reconciliationStatus === input.reconciliationStatus);
  }
  if (input.anomaliesOnly) {
    rows = rows.filter(
      (r) =>
        r.anomalies.duplicateReference ||
        r.anomalies.confirmedWithoutCredit ||
        r.anomalies.creditWithoutPaymentEvidence,
    );
  }

  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.trunc(input.pageSize ?? 25)));
  const totalCount = rows.length;
  const start = (page - 1) * pageSize;
  const paged = rows.slice(start, start + pageSize);

  return {
    rows: paged,
    totalCount,
    page,
    pageSize,
    summary,
  };
}

/**
 * Controlled reconciliation status/note update ONLY.
 * NEVER auto-credits, auto-refunds, or mutates `payment_intents.status`.
 */
export async function updatePaymentReconciliationServer(
  input: AdminActorContext & {
    intentId: string;
    reconciliationStatus: ReconciliationStatus;
    reconciliationNote?: string | null;
  },
): Promise<{ ok: true; intentId: string; reconciliationStatus: ReconciliationStatus }> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_reconciliation.update",
    resourceType: "payment_intents",
    resourceId: input.intentId,
  });

  const admin = await getAdminClient();
  const { data: existing, error: fetchErr } = await admin
    .from("payment_intents")
    .select("id,reference,status,reconciliation_status")
    .eq("id", input.intentId)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!existing) throw new Error("Payment intent not found");

  const nowIso = new Date().toISOString();
  const { error } = await admin
    .from("payment_intents")
    .update({
      reconciliation_status: input.reconciliationStatus,
      reconciliation_note: input.reconciliationNote?.trim() || null,
      reconciled_at: nowIso,
      reconciled_by: input.actorUserId,
    })
    .eq("id", input.intentId);

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_reconciliation.update",
    resourceType: "payment_intents",
    resourceId: input.intentId,
    outcome: "success",
    metadata: {
      reference: existing.reference,
      before_status: existing.reconciliation_status ?? "unreviewed",
      after_status: input.reconciliationStatus,
    },
  });

  return {
    ok: true,
    intentId: input.intentId,
    reconciliationStatus: input.reconciliationStatus,
  };
}

export function previewHistoricalPaymentReconciliation(input: {
  creditTransactions: FinanceCreditTxInput[];
  paymentIntents: FinancePaymentIntentInput[];
  existingReconciliations?: HistoricalPaymentReconRecord[];
}): HistoricalReconciliationPreviewItem[] {
  const intentRefs = new Set(
    input.paymentIntents.map((p) => (p.reference || p.id).trim()).filter(Boolean),
  );
  const reconById = new Map(
    (input.existingReconciliations ?? [])
      .filter((r) => r.source_table === "credit_transactions")
      .map((r) => [r.source_record_id, r]),
  );

  const items: HistoricalReconciliationPreviewItem[] = [];
  for (const tx of input.creditTransactions) {
    const txType = tx.type.toLowerCase();
    if (EXCLUDED_CREDIT_TYPES.has(txType)) continue;
    if (txType !== "topup" && txType !== "subscription") continue;
    const ref = (tx.reference ?? "").trim();
    if (ref && intentRefs.has(ref)) continue;

    const evidence = parseExplicitLegacyCreditTxEvidence(tx);
    const existing = reconById.get(tx.id) ?? null;

    items.push({
      sourceTable: "credit_transactions",
      sourceRecordId: tx.id,
      reference: ref || `(no-ref:${tx.id.slice(0, 8)})`,
      userId: tx.user_id,
      provider: existing?.provider ?? evidence.provider,
      paymentKind: evidence.paymentKind,
      planId: evidence.planId,
      creditsGranted: Number(tx.amount ?? 0),
      description: tx.description,
      explicitGrossNgn: existing ? Number(existing.gross_amount) : evidence.grossAmountNgn,
      currency: existing?.currency ?? evidence.currency,
      evidenceSource: existing
        ? "admin_historical_recon"
        : evidence.hasExplicitEvidence
          ? "description_explicit_amount"
          : "missing_evidence",
      existingStatus: existing?.verification_status ?? null,
      createdAt: tx.created_at,
    });
  }
  return items;
}

export async function previewHistoricalPaymentReconciliationServer(
  input: AdminActorContext & { startDate?: string | null; endDate?: string | null },
): Promise<{ items: HistoricalReconciliationPreviewItem[]; migrationReady: boolean }> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_reconciliation.historical_preview",
    resourceType: "admin_historical_payment_reconciliation",
  });

  const admin = await getAdminClient();
  const range =
    input.startDate && input.endDate
      ? resolveFinanceDateRange("custom", input.startDate, input.endDate)
      : null;

  const [paymentIntents, creditTransactions, existingRes] = await Promise.all([
    fetchPagedRows<FinancePaymentIntentInput>((from, to) =>
      admin
        .from("payment_intents")
        .select(
          "id,reference,user_id,provider,kind,plan_id,credits,amount,currency,status,provider_status,provider_fee,net_amount,fx_rate_ngn_per_usd,ngn_equivalent,reconciliation_status,reconciliation_note,reconciled_at,reconciled_by,confirmed_at,created_at",
        )
        .range(from, to),
    ),
    fetchPagedRows<FinanceCreditTxInput>((from, to) => {
      let q = admin
        .from("credit_transactions")
        .select("id,user_id,amount,type,credit_source_type,reference,description,created_at")
        .in("type", ["topup", "subscription"])
        .order("created_at", { ascending: false });
      if (range) q = q.gte("created_at", range.startIso).lte("created_at", range.endIso);
      return q.range(from, to);
    }),
    (admin as any)
      .from("admin_historical_payment_reconciliation")
      .select("*")
      .limit(2000),
  ]);

  const migrationReady = !existingRes.error;
  const existingReconciliations = (existingRes.data ?? []) as HistoricalPaymentReconRecord[];

  const items = previewHistoricalPaymentReconciliation({
    creditTransactions,
    paymentIntents,
    existingReconciliations,
  });

  return { items, migrationReady };
}

export async function commitHistoricalPaymentReconciliationServer(
  input: AdminActorContext & {
    entries: Array<{
      sourceRecordId: string;
      reference: string;
      userId: string;
      provider: string;
      paymentKind: "subscription" | "topup";
      grossAmount: number;
      currency: string;
      verificationStatus: "pending_review" | "verified" | "mismatch" | "ignored";
      note?: string | null;
    }>;
  },
): Promise<{ ok: true; upsertedCount: number }> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_reconciliation.historical_commit",
    resourceType: "admin_historical_payment_reconciliation",
  });

  const admin = await getAdminClient();
  const nowIso = new Date().toISOString();

  const rows = input.entries.map((e) => ({
    source_table: "credit_transactions",
    source_record_id: e.sourceRecordId,
    reference: e.reference,
    user_id: e.userId,
    provider: e.provider,
    payment_kind: e.paymentKind,
    gross_amount: round2(e.grossAmount),
    currency: (e.currency || "NGN").toUpperCase(),
    ngn_equivalent: (e.currency || "NGN").toUpperCase() === "NGN" ? round2(e.grossAmount) : null,
    evidence_source: "description_explicit_amount",
    verification_status: e.verificationStatus,
    note: e.note?.trim() || null,
    reconciled_by: input.actorUserId,
    reconciled_at: nowIso,
    updated_at: nowIso,
  }));

  if (rows.length > 0) {
    const { error } = await (admin as any)
      .from("admin_historical_payment_reconciliation")
      .upsert(rows, { onConflict: "source_table,source_record_id" });
    if (error) throw new Error(error.message);
  }

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_reconciliation.historical_commit",
    resourceType: "admin_historical_payment_reconciliation",
    outcome: "success",
    metadata: { upserted_count: rows.length },
  });

  return { ok: true, upsertedCount: rows.length };
}

export async function verifyKorapayChargeReadOnlyServer(
  input: AdminActorContext & { reference: string },
): Promise<{
  reference: string;
  status: string;
  rawStatus: string;
  amount: number | null;
  currency: string | null;
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_reconciliation.korapay_readonly_verify",
    resourceType: "korapay_charge",
    resourceId: input.reference,
  });

  const cleanRef = input.reference.trim();
  if (!cleanRef) throw new Error("Payment reference is required.");
  const { korapayProvider } = await import("@/lib/payments/adapters/korapay.server");
  const res = await korapayProvider.getTransactionStatus(cleanRef);

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_reconciliation.korapay_readonly_verify",
    resourceType: "korapay_charge",
    resourceId: cleanRef,
    outcome: "success",
    metadata: { status: res.status, amount: res.amount, currency: res.currency ?? null },
  });

  return {
    reference: res.reference || cleanRef,
    status: res.status,
    rawStatus: res.rawStatus,
    amount: res.amount,
    currency: res.currency ?? null,
  };
}
