import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type {
  ActiveSubscriptionEntitlementInput,
  AdminBudgetAllocationRecord,
  AdminExpenseRecord,
  AdminOtherIncomeRecord,
  AdSpendReconciliationHint,
  AnalyticsMetric,
  BudgetCategory,
  BudgetOverviewResult,
  BudgetVsActualItem,
  ExpenseCategory,
  ExpensePaymentStatus,
  FinanceDateRange,
  FinancePeriod,
  FinanceTimezone,
  FinancialAnalyticsSummary,
  FinancialOverviewSummary,
  HistoricalPaymentReconRecord,
  HistoricalReconciliationPreviewItem,
  MetricConfidence,
  NormalizedMonthlySubscriptionEstimate,
  OriginalCurrencySubtotal,
  OtherIncomeCategory,
  ReconciliationRow,
  ReconciliationStatus,
} from "@/lib/admin-finance.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const StepUpInputSchema = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const FinancePeriodEnum = z.enum([
  "today",
  "yesterday",
  "weekly",
  "monthly",
  "yearly",
  "custom",
]);

const ExpenseCategoryEnum = z.enum([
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
]);

const ExpenseStatusEnum = z.enum(["paid", "pending", "overdue", "void"]);

const OtherIncomeCategoryEnum = z.enum(["advertising", "other_approved"]);

const BudgetCategoryEnum = z.enum([
  "infrastructure",
  "advertising",
  "product_development",
  "emergency_reserves",
  "owner_distributions",
  "taxes_obligations",
]);

const ReconciliationStatusEnum = z.enum([
  "unreviewed",
  "matched",
  "discrepancy",
  "resolved",
  "ignored",
]);

const FinanceTimezoneEnum = z.enum(["UTC", "Africa/Lagos"]);

const OverviewInputSchema = StepUpInputSchema.extend({
  period: FinancePeriodEnum.default("monthly"),
  customStart: z.string().max(10).nullable().optional(),
  customEnd: z.string().max(10).nullable().optional(),
  timezone: FinanceTimezoneEnum.optional(),
});

const ListExpensesSchema = StepUpInputSchema.extend({
  category: ExpenseCategoryEnum.or(z.literal("all")).optional(),
  paymentStatus: ExpenseStatusEnum.or(z.literal("all")).optional(),
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

const CreateExpenseSchema = StepUpInputSchema.extend({
  amount: z.number().min(0).max(1_000_000_000),
  currency: z.string().min(2).max(10),
  fxRateToNgn: z.number().positive().max(1_000_000).nullable().optional(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  category: ExpenseCategoryEnum,
  provider: z.string().max(120).nullable().optional(),
  reference: z.string().max(160).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  paymentStatus: ExpenseStatusEnum,
});

const UpdateExpenseSchema = CreateExpenseSchema.extend({
  id: z.string().uuid(),
});

const ListOtherIncomeSchema = StepUpInputSchema.extend({
  category: OtherIncomeCategoryEnum.or(z.literal("all")).optional(),
  verifiedOnly: z.boolean().optional(),
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

const CreateOtherIncomeSchema = StepUpInputSchema.extend({
  amount: z.number().min(0).max(1_000_000_000),
  currency: z.string().min(2).max(10),
  fxRateToNgn: z.number().positive().max(1_000_000).nullable().optional(),
  incomeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  category: OtherIncomeCategoryEnum,
  source: z.string().max(120).nullable().optional(),
  reference: z.string().max(160).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  verified: z.boolean(),
});

const UpdateOtherIncomeSchema = CreateOtherIncomeSchema.extend({
  id: z.string().uuid(),
});

const SaveBudgetAllocationsSchema = StepUpInputSchema.extend({
  items: z
    .array(
      z.object({
        category: BudgetCategoryEnum,
        allocation_pct: z.number().min(0).max(100),
        monthly_budget_ngn: z.number().min(0).max(1_000_000_000),
      }),
    )
    .length(6),
});

const ListReconciliationSchema = StepUpInputSchema.extend({
  provider: z.string().max(60).optional(),
  kind: z.string().max(40).optional(),
  status: z.string().max(40).optional(),
  reconciliationStatus: ReconciliationStatusEnum.or(z.literal("all")).optional(),
  startDate: z.string().max(10).nullable().optional(),
  endDate: z.string().max(10).nullable().optional(),
  anomaliesOnly: z.boolean().optional(),
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

const UpdateReconciliationSchema = StepUpInputSchema.extend({
  intentId: z.string().uuid(),
  reconciliationStatus: ReconciliationStatusEnum,
  reconciliationNote: z.string().max(500).nullable().optional(),
});

export const getAdminFinanceOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => OverviewInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { getAdminFinanceOverviewServer } = await import("@/lib/admin-finance.server");
    return getAdminFinanceOverviewServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      period: data.period,
      customStart: data.customStart,
      customEnd: data.customEnd,
      timezone: data.timezone,
    });
  });

export const listAdminExpenses = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListExpensesSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { listAdminExpensesServer } = await import("@/lib/admin-finance.server");
    return listAdminExpensesServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      category: data.category,
      paymentStatus: data.paymentStatus,
      page: data.page,
      pageSize: data.pageSize,
    });
  });

export const createAdminExpense = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateExpenseSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { createAdminExpenseServer } = await import("@/lib/admin-finance.server");
    return createAdminExpenseServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      amount: data.amount,
      currency: data.currency,
      fxRateToNgn: data.fxRateToNgn,
      expenseDate: data.expenseDate,
      category: data.category,
      provider: data.provider,
      reference: data.reference,
      description: data.description,
      paymentStatus: data.paymentStatus,
    });
  });

export const updateAdminExpense = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UpdateExpenseSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { updateAdminExpenseServer } = await import("@/lib/admin-finance.server");
    return updateAdminExpenseServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
      amount: data.amount,
      currency: data.currency,
      fxRateToNgn: data.fxRateToNgn,
      expenseDate: data.expenseDate,
      category: data.category,
      provider: data.provider,
      reference: data.reference,
      description: data.description,
      paymentStatus: data.paymentStatus,
    });
  });

export const listAdminOtherIncome = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListOtherIncomeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { listAdminOtherIncomeServer } = await import("@/lib/admin-finance.server");
    return listAdminOtherIncomeServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      category: data.category,
      verifiedOnly: data.verifiedOnly,
      page: data.page,
      pageSize: data.pageSize,
    });
  });

export const createAdminOtherIncome = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateOtherIncomeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { createAdminOtherIncomeServer } = await import("@/lib/admin-finance.server");
    return createAdminOtherIncomeServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      amount: data.amount,
      currency: data.currency,
      fxRateToNgn: data.fxRateToNgn,
      incomeDate: data.incomeDate,
      category: data.category,
      source: data.source,
      reference: data.reference,
      description: data.description,
      verified: data.verified,
    });
  });

export const updateAdminOtherIncome = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UpdateOtherIncomeSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { updateAdminOtherIncomeServer } = await import("@/lib/admin-finance.server");
    return updateAdminOtherIncomeServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
      amount: data.amount,
      currency: data.currency,
      fxRateToNgn: data.fxRateToNgn,
      incomeDate: data.incomeDate,
      category: data.category,
      source: data.source,
      reference: data.reference,
      description: data.description,
      verified: data.verified,
    });
  });

export const getAdminBudgetAllocations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { getAdminBudgetAllocationsServer } = await import("@/lib/admin-finance.server");
    return getAdminBudgetAllocationsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });

export const saveAdminBudgetAllocations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveBudgetAllocationsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveAdminBudgetAllocationsServer } = await import("@/lib/admin-finance.server");
    return saveAdminBudgetAllocationsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      items: data.items,
    });
  });

export const exportAdminFinanceCsv = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => OverviewInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { exportAdminFinanceCsvServer } = await import("@/lib/admin-finance.server");
    return exportAdminFinanceCsvServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      period: data.period,
      customStart: data.customStart,
      customEnd: data.customEnd,
      timezone: data.timezone,
    });
  });

export const listPaymentReconciliation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListReconciliationSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { listPaymentReconciliationServer } = await import("@/lib/admin-finance.server");
    return listPaymentReconciliationServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      provider: data.provider,
      kind: data.kind,
      status: data.status,
      reconciliationStatus: data.reconciliationStatus,
      startDate: data.startDate,
      endDate: data.endDate,
      anomaliesOnly: data.anomaliesOnly,
      page: data.page,
      pageSize: data.pageSize,
    });
  });

export const updatePaymentReconciliation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UpdateReconciliationSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { updatePaymentReconciliationServer } = await import("@/lib/admin-finance.server");
    return updatePaymentReconciliationServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      intentId: data.intentId,
      reconciliationStatus: data.reconciliationStatus,
      reconciliationNote: data.reconciliationNote,
    });
  });

const PreviewHistoricalReconSchema = StepUpInputSchema.extend({
  startDate: z.string().max(10).nullable().optional(),
  endDate: z.string().max(10).nullable().optional(),
});

const CommitHistoricalReconSchema = StepUpInputSchema.extend({
  entries: z
    .array(
      z.object({
        sourceRecordId: z.string().min(1).max(120),
        reference: z.string().min(1).max(160),
        userId: z.string().uuid(),
        provider: z.string().max(60),
        paymentKind: z.enum(["subscription", "topup"]),
        grossAmount: z.number().min(0).max(1_000_000_000),
        currency: z.string().min(3).max(8),
        verificationStatus: z.enum(["pending_review", "verified", "mismatch", "ignored"]),
        note: z.string().max(500).nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
});

const VerifyKorapayReadOnlySchema = StepUpInputSchema.extend({
  reference: z.string().min(2).max(160),
});

export const previewHistoricalPaymentReconciliation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PreviewHistoricalReconSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { previewHistoricalPaymentReconciliationServer } = await import(
      "@/lib/admin-finance.server"
    );
    return previewHistoricalPaymentReconciliationServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      startDate: data.startDate,
      endDate: data.endDate,
    });
  });

export const commitHistoricalPaymentReconciliation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CommitHistoricalReconSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { commitHistoricalPaymentReconciliationServer } = await import(
      "@/lib/admin-finance.server"
    );
    return commitHistoricalPaymentReconciliationServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      entries: data.entries,
    });
  });

export const verifyKorapayChargeReadOnly = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => VerifyKorapayReadOnlySchema.parse(d))
  .handler(async ({ data, context }) => {
    const { verifyKorapayChargeReadOnlyServer } = await import("@/lib/admin-finance.server");
    return verifyKorapayChargeReadOnlyServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      reference: data.reference,
    });
  });
