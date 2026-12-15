import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Download,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
  type AdminSubNavItem,
} from "@/components/admin/AdminUiShared";
import {
  commitHistoricalPaymentReconciliation,
  createAdminExpense,
  createAdminOtherIncome,
  exportAdminFinanceCsv,
  getAdminBudgetAllocations,
  getAdminFinanceOverview,
  listAdminExpenses,
  listAdminOtherIncome,
  listPaymentReconciliation,
  previewHistoricalPaymentReconciliation,
  saveAdminBudgetAllocations,
  updateAdminExpense,
  updateAdminOtherIncome,
  updatePaymentReconciliation,
  verifyKorapayChargeReadOnly,
  type AdminExpenseRecord,
  type AdminOtherIncomeRecord,
  type BudgetCategory,
  type ExpenseCategory,
  type ExpensePaymentStatus,
  type FinancePeriod,
  type FinanceTimezone,
  type HistoricalReconciliationPreviewItem,
  type MetricConfidence,
  type OtherIncomeCategory,
  type ReconciliationRow,
  type ReconciliationStatus,
} from "@/lib/admin-finance.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { cn } from "@/lib/utils";

type FinanceTabId =
  | "overview"
  | "expenses"
  | "other-income"
  | "budgets"
  | "analytics"
  | "reconciliation"
  | "reports";

const FINANCE_TABS: readonly AdminSubNavItem<FinanceTabId>[] = [
  { id: "overview", label: "Overview" },
  { id: "expenses", label: "Expenses" },
  { id: "other-income", label: "Other Income" },
  { id: "budgets", label: "Budgets" },
  { id: "analytics", label: "Analytics" },
  { id: "reconciliation", label: "Reconciliation" },
  { id: "reports", label: "Reports & CSV" },
];

const PERIOD_OPTIONS: Array<{ id: FinancePeriod; label: string }> = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "yearly", label: "Yearly" },
  { id: "custom", label: "Custom" },
];

const EXPENSE_CATEGORIES_UI: Array<{ value: ExpenseCategory; label: string }> = [
  { value: "cloudflare", label: "Cloudflare" },
  { value: "supabase", label: "Supabase" },
  { value: "gemini", label: "Gemini AI" },
  { value: "resend", label: "Resend Email" },
  { value: "domain_infrastructure", label: "Domain & Infrastructure" },
  { value: "meta_ads", label: "Meta Ads" },
  { value: "google_youtube_ads", label: "Google / YouTube Ads" },
  { value: "other_marketing", label: "Other Marketing" },
  { value: "payment_processing", label: "Payment Processing" },
  { value: "dev_tools", label: "Dev Tools" },
  { value: "antigravity_ai_credits", label: "Antigravity AI Credits" },
  { value: "customer_support", label: "Customer Support" },
  { value: "staff_contractors", label: "Staff & Contractors" },
  { value: "creator_payouts", label: "Creator Payouts" },
  { value: "other_operating", label: "Other Operating" },
];

const EXPENSE_STATUSES_UI: ExpensePaymentStatus[] = [
  "paid",
  "pending",
  "overdue",
  "void",
];

const BUDGET_CATEGORIES_UI: Array<{ category: BudgetCategory; label: string }> = [
  { category: "infrastructure", label: "Infrastructure & Hosting" },
  { category: "advertising", label: "Advertising & Growth" },
  { category: "product_development", label: "Product Development" },
  { category: "emergency_reserves", label: "Emergency Reserves" },
  { category: "owner_distributions", label: "Owner Distributions" },
  { category: "taxes_obligations", label: "Taxes & Obligations" },
];

const RECON_STATUSES_UI: ReconciliationStatus[] = [
  "unreviewed",
  "matched",
  "discrepancy",
  "resolved",
  "ignored",
];

function formatNgn(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "Unavailable";
  return `₦${value.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgoIsoDate(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function confidenceTone(kind: MetricConfidence): "success" | "info" | "warning" {
  if (kind === "measured") return "success";
  if (kind === "estimated") return "info";
  return "warning";
}

export function FinanceCenterSection() {
  const [activeTab, setActiveTab] = useState<FinanceTabId>("overview");
  const [period, setPeriod] = useState<FinancePeriod>("monthly");
  const [timezone, setTimezone] = useState<FinanceTimezone>("Africa/Lagos");
  const [customStart, setCustomStart] = useState<string>(() => daysAgoIsoDate(29));
  const [customEnd, setCustomEnd] = useState<string>(() => todayIsoDate());

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black">Financial Management & Reconciliation</h2>
          <p className="text-[11px] text-muted-foreground">
            NGN-primary ledger, expense & income tracking, planning budgets, and payment reconciliation.
          </p>
        </div>
      </div>

      <AdminSubNav
        items={FINANCE_TABS}
        activeId={activeTab}
        onSelect={setActiveTab}
        ariaLabel="Finance center sections"
      />

      {(activeTab === "overview" || activeTab === "analytics" || activeTab === "reports") && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border/60 bg-card p-3">
          <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Period:
          </span>
          {PERIOD_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setPeriod(opt.id)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
                period === opt.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/60 bg-background/40 text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
          {period === "custom" && (
            <div className="flex flex-wrap items-center gap-2 pl-2">
              <Input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="h-8 w-36 text-xs"
              />
              <span className="text-xs text-muted-foreground">to</span>
              <Input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="h-8 w-36 text-xs"
              />
            </div>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase text-muted-foreground">TZ:</span>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value as FinanceTimezone)}
              aria-label="Finance date range timezone"
              className="h-7 rounded-md border border-border/60 bg-background px-2 text-[11px] font-semibold text-foreground"
            >
              <option value="Africa/Lagos">WAT (Africa/Lagos)</option>
              <option value="UTC">UTC</option>
            </select>
          </div>
        </div>
      )}

      {activeTab === "overview" && (
        <AdminCardErrorBoundary title="Financial Overview">
          <OverviewTab period={period} customStart={customStart} customEnd={customEnd} timezone={timezone} />
        </AdminCardErrorBoundary>
      )}

      {activeTab === "expenses" && (
        <AdminCardErrorBoundary title="Expenses Ledger">
          <ExpensesTab />
        </AdminCardErrorBoundary>
      )}

      {activeTab === "other-income" && (
        <AdminCardErrorBoundary title="Other Income Ledger">
          <OtherIncomeTab />
        </AdminCardErrorBoundary>
      )}

      {activeTab === "budgets" && (
        <AdminCardErrorBoundary title="Business Budgeting">
          <BudgetsTab />
        </AdminCardErrorBoundary>
      )}

      {activeTab === "analytics" && (
        <AdminCardErrorBoundary title="Financial Analytics">
          <AnalyticsTab period={period} customStart={customStart} customEnd={customEnd} timezone={timezone} />
        </AdminCardErrorBoundary>
      )}

      {activeTab === "reconciliation" && (
        <AdminCardErrorBoundary title="Payment Reconciliation">
          <ReconciliationTab />
        </AdminCardErrorBoundary>
      )}

      {activeTab === "reports" && (
        <AdminCardErrorBoundary title="Reports & CSV Export">
          <ReportsTab period={period} customStart={customStart} customEnd={customEnd} timezone={timezone} />
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Overview Tab                                                              */
/* -------------------------------------------------------------------------- */

function useFinanceOverviewQuery(
  period: FinancePeriod,
  customStart: string,
  customEnd: string,
  timezone: FinanceTimezone = "UTC",
) {
  const { token, handleStepUpError } = useAdminStepUp();
  return useQuery({
    queryKey: ["admin", "finance", "overview", period, customStart, customEnd, timezone, token],
    queryFn: async () => {
      try {
        return await getAdminFinanceOverview({
          data: {
            stepUpToken: token ?? undefined,
            period,
            customStart: period === "custom" ? customStart : undefined,
            customEnd: period === "custom" ? customEnd : undefined,
            timezone,
          },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
}

function OverviewTab({
  period,
  customStart,
  customEnd,
  timezone,
}: {
  period: FinancePeriod;
  customStart: string;
  customEnd: string;
  timezone: FinanceTimezone;
}) {
  const q = useFinanceOverviewQuery(period, customStart, customEnd, timezone);

  if (q.isLoading) {
    return (
      <div className="flex h-32 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (q.isError || !q.data || Array.isArray(q.data)) {
    return (
      <AdminQueryErrorBanner
        message={q.error instanceof Error ? q.error.message : "Failed to load financial overview"}
        onRetry={() => q.refetch()}
        retrying={q.isFetching}
      />
    );
  }

  const { overview } = q.data;
  const w = overview.dataQualityWarnings;
  const hasWarnings =
    w.duplicateReferences.length > 0 ||
    w.legacyIncompleteCount > 0 ||
    w.fxIncompleteCount > 0 ||
    w.missingProviderFeeCount > 0 ||
    w.unverifiedOtherIncomeCount > 0;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-primary/30 bg-primary/5 p-3.5 text-xs space-y-1">
        <div className="font-bold text-foreground">
          Accounting Basis &amp; Ad-Spend Separation Notice
        </div>
        <p className="text-[11px] text-muted-foreground">
          Subscription &amp; top-up inflows are reported strictly as <strong>Confirmed cash receipts</strong> (service-period deferred revenue recognition is not tracked). Customer wallet deposits (<code className="font-mono">usd_deposit</code>), non-monetary credit grants, and unpaid liabilities are never summed into cash receipts or operating expenses.
        </p>
        <p className="text-[11px] text-muted-foreground">
          {overview.adSpendReconciliation.note}
        </p>
        {overview.receiptsSourceBreakdown && (
          <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-foreground/90">
            <span>
              <strong>payment_intents:</strong> {formatNgn(overview.receiptsSourceBreakdown.paymentIntentsNgn)}
            </span>
            <span>
              <strong>Legacy verified descriptions ({overview.receiptsSourceBreakdown.legacyDescriptionCount}):</strong>{" "}
              {formatNgn(overview.receiptsSourceBreakdown.legacyDescriptionNgn)}
            </span>
            {overview.receiptsSourceBreakdown.historicalReconNgn > 0 && (
              <span>
                <strong>Admin historical ledger:</strong>{" "}
                {formatNgn(overview.receiptsSourceBreakdown.historicalReconNgn)}
              </span>
            )}
            <span>
              <strong>Verified other income:</strong>{" "}
              {formatNgn(overview.receiptsSourceBreakdown.verifiedOtherIncomeNgn)}
            </span>
          </div>
        )}
      </div>

      {hasWarnings && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs">
          <div className="flex items-center gap-2 font-bold text-amber-500">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Data-quality notices ({overview.dateRange.startDate} to {overview.dateRange.endDate})
          </div>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[11px] text-muted-foreground">
            {w.duplicateReferences.length > 0 && (
              <li>
                {w.duplicateReferences.length} duplicate payment reference(s) deduplicated by canonical reference.
              </li>
            )}
            {w.legacyIncompleteCount > 0 && (
              <li>
                {w.legacyIncompleteCount} legacy credit transaction(s) lack reliable payment_intents monetary evidence and are marked incomplete (never fabricated).
              </li>
            )}
            {w.fxIncompleteCount > 0 && (
              <li>
                {w.fxIncompleteCount} foreign-currency row(s) missing NGN equivalent / FX rate were excluded from NGN totals.
              </li>
            )}
            {w.missingProviderFeeCount > 0 && (
              <li>
                {w.missingProviderFeeCount} confirmed payment(s) have no provider processing fee recorded (reported as &ldquo;Not recorded&rdquo;, never assumed 0).
              </li>
            )}
            {w.unverifiedOtherIncomeCount > 0 && (
              <li>
                {w.unverifiedOtherIncomeCount} unverified other-income row(s) ({formatNgn(overview.unverifiedOtherIncomeNgn)}) excluded from confirmed cash receipts.
              </li>
            )}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Confirmed Cash Receipts (Gross)"
          value={formatNgn(overview.grossCashReceiptsNgn)}
          sub="Subs + Top-ups + Verified Other (not earned rev)"
        />
        <KpiCard
          label="Net Confirmed Cash Receipts"
          value={overview.netCashReceiptsNgn != null ? formatNgn(overview.netCashReceiptsNgn) : "Unavailable"}
          sub={
            overview.paymentProcessingFeesNgn == null
              ? "Provider fees not recorded on all payments"
              : "After refunds & recorded processing fees"
          }
        />
        <KpiCard
          label="Operating Expenses (admin_expenses)"
          value={formatNgn(overview.operatingExpensesNgn)}
          sub={`${overview.counts.paidExpenseCount} paid expense(s) · excludes Growth ad table`}
        />
        <KpiCard
          label="Net Operating Profit"
          value={formatNgn(overview.netOperatingProfitNgn)}
          sub={
            overview.netOperatingProfitNgn != null
              ? `Gross profit: ${formatNgn(overview.grossProfitNgn)}`
              : (overview.netOperatingProfitUnavailableReason ?? "Required inputs incomplete")
          }
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
          <div className="text-sm font-bold">Confirmed Cash Receipts Breakdown</div>
          <RowStat label="Weekly Subscriptions (Confirmed cash receipts)" value={formatNgn(overview.subscriptionCashReceipts.weeklyNgn)} />
          <RowStat label="Monthly Subscriptions (Confirmed cash receipts)" value={formatNgn(overview.subscriptionCashReceipts.monthlyNgn)} />
          <RowStat label="Yearly Subscriptions (Confirmed cash receipts)" value={formatNgn(overview.subscriptionCashReceipts.yearlyNgn)} />
          {overview.subscriptionCashReceipts.unknownPlanNgn > 0 && (
            <RowStat label="Other Subscriptions (Confirmed cash receipts)" value={formatNgn(overview.subscriptionCashReceipts.unknownPlanNgn)} />
          )}
          <RowStat label="Credit Top-ups (Confirmed cash receipts)" value={formatNgn(overview.creditTopupCashReceiptsNgn)} />
          <RowStat label="Verified Advertising Income" value={formatNgn(overview.verifiedAdvertisingIncomeNgn)} />
          <RowStat label="Other Approved Income" value={formatNgn(overview.otherApprovedIncomeNgn)} />
          <div className="border-t border-border/60 pt-2">
            <RowStat label="Refunds / Reversals (subtracted once)" value={`-${formatNgn(overview.refundsReversalsNgn)}`} />
            <RowStat
              label="Payment Processing Fees"
              value={
                overview.paymentProcessingFeesNgn != null
                  ? `-${formatNgn(overview.paymentProcessingFeesNgn)}`
                  : "Not recorded"
              }
              hint={
                overview.paymentProcessingFeesNgn == null
                  ? `${overview.counts.missingProviderFeeCount} payment(s) missing fee record`
                  : undefined
              }
            />
          </div>
        </div>

        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
          <div className="text-sm font-bold">Cash Receipts, Service Recognition, Deposits &amp; Liabilities</div>
          <RowStat label="Confirmed cash receipts (after refunds)" value={formatNgn(overview.confirmedCashReceiptsNgn)} />
          <RowStat
            label="Recognized / Earned Subscription Revenue"
            value="Unavailable"
            hint={overview.recognizedRevenueUnavailableReason}
          />
          <RowStat
            label="Customer Wallet Deposits (usd_deposit)"
            value={formatNgn(overview.customerWalletDepositsNgn)}
            hint="Distinct customer deposit line — never summed into cash receipts or revenue"
          />
          <div className="border-t border-border/60 pt-2">
            <RowStat
              label="Pending Creator Payouts (Liability)"
              value={formatNgn(overview.outstandingLiabilities.creatorPayoutsPendingNgn)}
            />
            <RowStat
              label="Pending / Overdue Expenses (Liability)"
              value={formatNgn(overview.outstandingLiabilities.pendingAndOverdueExpensesNgn)}
            />
            <RowStat
              label="Total Outstanding Liabilities"
              value={formatNgn(overview.outstandingLiabilities.totalNgn)}
              hint="Never added to revenue or paid operating expenses"
              bold
            />
          </div>
        </div>
      </div>

      {overview.originalCurrencySubtotals.length > 0 && (
        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
          <div className="text-sm font-bold">Preserved Original-Currency Subtotals</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {overview.originalCurrencySubtotals.map((c) => (
              <div key={c.currency} className="rounded-xl border border-border/60 bg-background/40 p-3 text-xs space-y-1">
                <div className="font-black">{c.currency}</div>
                <div className="text-[11px] text-muted-foreground">
                  Confirmed cash receipts: <span className="font-semibold text-foreground">{c.confirmedCashReceiptsAmount.toLocaleString()} {c.currency}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Customer deposits: <span className="font-semibold text-foreground">{c.customerDepositsAmount.toLocaleString()} {c.currency}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Refunds/reversals: <span className="font-semibold text-foreground">{c.refundsReversalsAmount.toLocaleString()} {c.currency}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Provider fees:{" "}
                  <span className="font-semibold text-foreground">
                    {c.recordedFeesAmount != null
                      ? `${c.recordedFeesAmount.toLocaleString()} ${c.currency}`
                      : `Not recorded (${c.missingFeeCount} missing)`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Expenses Tab                                                              */
/* -------------------------------------------------------------------------- */

function ExpensesTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [categoryFilter, setCategoryFilter] = useState<ExpenseCategory | "all">("all");
  const [statusFilter, setStatusFilter] = useState<ExpensePaymentStatus | "all">("all");
  const [page, setPage] = useState(1);

  const [editing, setEditing] = useState<AdminExpenseRecord | null>(null);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("NGN");
  const [fxRate, setFxRate] = useState("");
  const [expenseDate, setExpenseDate] = useState(() => todayIsoDate());
  const [category, setCategory] = useState<ExpenseCategory>("cloudflare");
  const [provider, setProvider] = useState("");
  const [reference, setReference] = useState("");
  const [description, setDescription] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<ExpensePaymentStatus>("paid");
  const [confirmOpen, setConfirmOpen] = useState(false);

  const q = useQuery({
    queryKey: ["admin", "finance", "expenses", categoryFilter, statusFilter, page, token],
    queryFn: async () => {
      try {
        return await listAdminExpenses({
          data: {
            stepUpToken: token ?? undefined,
            category: categoryFilter,
            paymentStatus: statusFilter,
            page,
            pageSize: 20,
          },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const resetForm = () => {
    setEditing(null);
    setAmount("");
    setCurrency("NGN");
    setFxRate("");
    setExpenseDate(todayIsoDate());
    setCategory("cloudflare");
    setProvider("");
    setReference("");
    setDescription("");
    setPaymentStatus("paid");
  };

  const startEdit = (row: AdminExpenseRecord) => {
    setEditing(row);
    setAmount(String(row.amount));
    setCurrency(row.currency);
    setFxRate(row.fx_rate_to_ngn != null ? String(row.fx_rate_to_ngn) : "");
    setExpenseDate(row.expense_date.slice(0, 10));
    setCategory(row.category);
    setProvider(row.provider ?? "");
    setReference(row.reference ?? "");
    setDescription(row.description ?? "");
    setPaymentStatus(row.payment_status);
  };

  const saveMut = useMutation({
    mutationFn: async () => {
      const parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
        throw new Error("Enter a valid non-negative amount.");
      }
      const upperCur = currency.trim().toUpperCase();
      const parsedFx = upperCur === "NGN" ? 1 : fxRate.trim() ? Number(fxRate) : null;
      if (upperCur !== "NGN" && (parsedFx == null || !Number.isFinite(parsedFx) || parsedFx <= 0)) {
        throw new Error("Foreign currency expenses require a valid FX rate to NGN.");
      }

      if (editing) {
        return updateAdminExpense({
          data: {
            stepUpToken: token ?? undefined,
            id: editing.id,
            amount: parsedAmount,
            currency: upperCur,
            fxRateToNgn: parsedFx,
            expenseDate,
            category,
            provider: provider || null,
            reference: reference || null,
            description: description || null,
            paymentStatus,
          },
        });
      }
      return createAdminExpense({
        data: {
          stepUpToken: token ?? undefined,
          amount: parsedAmount,
          currency: upperCur,
          fxRateToNgn: parsedFx,
          expenseDate,
          category,
          provider: provider || null,
          reference: reference || null,
          description: description || null,
          paymentStatus,
        },
      });
    },
    onSuccess: () => {
      toast.success(editing ? "Expense updated & audited" : "Expense recorded");
      setConfirmOpen(false);
      resetForm();
      qc.invalidateQueries({ queryKey: ["admin", "finance"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to save expense");
    },
  });

  const previewNgn = useMemo(() => {
    const a = Number(amount);
    if (!Number.isFinite(a) || a < 0) return null;
    if (currency.trim().toUpperCase() === "NGN") return a;
    const fx = Number(fxRate);
    if (!Number.isFinite(fx) || fx <= 0) return null;
    return a * fx;
  }, [amount, currency, fxRate]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-primary/30 bg-primary/5 p-3.5 text-xs">
        <div className="font-bold text-foreground">Single Operating-Expense Ledger (No Double Counting)</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          Finance operating expenses come strictly from <code className="font-mono">admin_expenses</code>. Growth <code className="font-mono">admin_ad_campaigns.actual_spend_ngn</code> is campaign-attribution spend only and is never summed into Finance totals.
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold">
            {editing ? "Edit Expense (Audited)" : "Record Operating Expense"}
          </div>
          {editing && (
            <Button size="sm" variant="outline" onClick={resetForm}>
              Cancel edit
            </Button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
          >
            {EXPENSE_CATEGORIES_UI.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <Input
            type="number"
            step="0.01"
            placeholder="Amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="h-9 text-xs"
          />
          <div className="flex gap-2">
            <Input
              placeholder="Currency (NGN/USD)"
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              className="h-9 w-24 text-xs"
            />
            {currency.trim().toUpperCase() !== "NGN" && (
              <Input
                type="number"
                step="0.01"
                placeholder="FX to NGN"
                value={fxRate}
                onChange={(e) => setFxRate(e.target.value)}
                className="h-9 flex-1 text-xs"
              />
            )}
          </div>
          <Input
            type="date"
            value={expenseDate}
            onChange={(e) => setExpenseDate(e.target.value)}
            className="h-9 text-xs"
          />
          <Input
            placeholder="Provider (e.g. Cloudflare)"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="h-9 text-xs"
          />
          <Input
            placeholder="Invoice / Ref"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="h-9 text-xs"
          />
          <Input
            placeholder="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="h-9 text-xs"
          />
          <select
            value={paymentStatus}
            onChange={(e) => setPaymentStatus(e.target.value as ExpensePaymentStatus)}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
          >
            {EXPENSE_STATUSES_UI.map((s) => (
              <option key={s} value={s}>
                {s.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="text-[11px] text-muted-foreground">
            NGN Equivalent:{" "}
            <span className="font-bold text-foreground">
              {previewNgn != null ? formatNgn(previewNgn) : "Enter amount & FX rate"}
            </span>
          </div>
          <Button
            size="sm"
            disabled={saveMut.isPending}
            onClick={() => {
              if (editing) {
                setConfirmOpen(true);
              } else {
                saveMut.mutate();
              }
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            {editing ? "Save Expense Edit" : "Add Expense"}
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold">Expense History</div>
          <div className="flex flex-wrap gap-2">
            <select
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as ExpenseCategory | "all");
                setPage(1);
              }}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="all">All categories</option>
              {EXPENSE_CATEGORIES_UI.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as ExpensePaymentStatus | "all");
                setPage(1);
              }}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="all">All statuses</option>
              {EXPENSE_STATUSES_UI.map((s) => (
                <option key={s} value={s}>
                  {s.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
        </div>

        {q.isLoading && (
          <div className="flex h-20 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}
        {q.isError && (
          <AdminQueryErrorBanner
            message={q.error instanceof Error ? q.error.message : "Failed to load expenses"}
            onRetry={() => q.refetch()}
          />
        )}
        {q.data && q.data.rows.length === 0 && (
          <div className="text-xs text-muted-foreground">No expense records match these filters.</div>
        )}
        {q.data && q.data.rows.length > 0 && (
          <div className="space-y-2">
            {q.data.rows.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold">{row.category.replace(/_/g, " ")}</span>
                    <AdminStatusBadge status={row.payment_status} />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {row.expense_date} · {row.provider || "No provider"}
                    {row.reference ? ` · Ref: ${row.reference}` : ""}
                  </div>
                  {row.description && (
                    <div className="text-[11px] text-muted-foreground">{row.description}</div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="font-black tabular-nums">
                      {formatNgn(row.ngn_equivalent)}
                    </div>
                    {row.currency !== "NGN" && (
                      <div className="text-[10px] text-muted-foreground">
                        {row.amount} {row.currency} @ {row.fx_rate_to_ngn ?? "?"}
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => startEdit(row)}
                  >
                    <Pencil className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))}
            <PaginationBar
              page={q.data.page}
              pageSize={q.data.pageSize}
              totalCount={q.data.totalCount}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>

      <AdminActionConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm Expense Edit"
        targetLabel={editing?.id}
        actionDescription="This updates an existing expense record and logs the before/after change to the immutable admin audit log."
        confirmLabel="Save Edit"
        pending={saveMut.isPending}
        onConfirm={() => saveMut.mutate()}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Other Income Tab                                                          */
/* -------------------------------------------------------------------------- */

function OtherIncomeTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<AdminOtherIncomeRecord | null>(null);

  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("NGN");
  const [fxRate, setFxRate] = useState("");
  const [incomeDate, setIncomeDate] = useState(() => todayIsoDate());
  const [category, setCategory] = useState<OtherIncomeCategory>("advertising");
  const [source, setSource] = useState("");
  const [reference, setReference] = useState("");
  const [description, setDescription] = useState("");
  const [verified, setVerified] = useState(false);

  const q = useQuery({
    queryKey: ["admin", "finance", "other-income", page, token],
    queryFn: async () => {
      try {
        return await listAdminOtherIncome({
          data: { stepUpToken: token ?? undefined, page, pageSize: 20 },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const resetForm = () => {
    setEditing(null);
    setAmount("");
    setCurrency("NGN");
    setFxRate("");
    setIncomeDate(todayIsoDate());
    setCategory("advertising");
    setSource("");
    setReference("");
    setDescription("");
    setVerified(false);
  };

  const saveMut = useMutation({
    mutationFn: async () => {
      const parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
        throw new Error("Enter a valid non-negative amount.");
      }
      const upperCur = currency.trim().toUpperCase();
      const parsedFx = upperCur === "NGN" ? 1 : fxRate.trim() ? Number(fxRate) : null;
      if (upperCur !== "NGN" && (parsedFx == null || !Number.isFinite(parsedFx) || parsedFx <= 0)) {
        throw new Error("Foreign currency income requires a valid FX rate to NGN.");
      }

      if (editing) {
        return updateAdminOtherIncome({
          data: {
            stepUpToken: token ?? undefined,
            id: editing.id,
            amount: parsedAmount,
            currency: upperCur,
            fxRateToNgn: parsedFx,
            incomeDate,
            category,
            source: source || null,
            reference: reference || null,
            description: description || null,
            verified,
          },
        });
      }
      return createAdminOtherIncome({
        data: {
          stepUpToken: token ?? undefined,
          amount: parsedAmount,
          currency: upperCur,
          fxRateToNgn: parsedFx,
          incomeDate,
          category,
          source: source || null,
          reference: reference || null,
          description: description || null,
          verified,
        },
      });
    },
    onSuccess: () => {
      toast.success(editing ? "Other income updated" : "Other income recorded");
      resetForm();
      qc.invalidateQueries({ queryKey: ["admin", "finance"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to save other income");
    },
  });

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold">
            {editing ? "Edit Other Income" : "Record Advertising / Other Approved Income"}
          </div>
          {editing && (
            <Button size="sm" variant="outline" onClick={resetForm}>
              Cancel edit
            </Button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as OtherIncomeCategory)}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
          >
            <option value="advertising">Advertising Income</option>
            <option value="other_approved">Other Approved Income</option>
          </select>
          <Input
            type="number"
            step="0.01"
            placeholder="Amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="h-9 text-xs"
          />
          <div className="flex gap-2">
            <Input
              placeholder="Currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              className="h-9 w-24 text-xs"
            />
            {currency.trim().toUpperCase() !== "NGN" && (
              <Input
                type="number"
                step="0.01"
                placeholder="FX to NGN"
                value={fxRate}
                onChange={(e) => setFxRate(e.target.value)}
                className="h-9 flex-1 text-xs"
              />
            )}
          </div>
          <Input
            type="date"
            value={incomeDate}
            onChange={(e) => setIncomeDate(e.target.value)}
            className="h-9 text-xs"
          />
          <Input
            placeholder="Source (e.g. Adsterra, Monetag)"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="h-9 text-xs"
          />
          <Input
            placeholder="Reference"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="h-9 text-xs"
          />
          <Input
            placeholder="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="h-9 text-xs"
          />
          <label className="flex items-center gap-2 text-xs font-semibold">
            <Switch checked={verified} onCheckedChange={setVerified} />
            Verified (counts in revenue)
          </label>
        </div>
        <div className="flex justify-end">
          <Button size="sm" disabled={saveMut.isPending} onClick={() => saveMut.mutate()}>
            <Plus className="h-3.5 w-3.5" />
            {editing ? "Save Income Edit" : "Add Income"}
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="text-sm font-bold">Other Income Ledger</div>
        {q.isLoading && (
          <div className="flex h-20 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}
        {q.isError && (
          <AdminQueryErrorBanner
            message={q.error instanceof Error ? q.error.message : "Failed to load other income"}
            onRetry={() => q.refetch()}
          />
        )}
        {q.data && q.data.rows.length === 0 && (
          <div className="text-xs text-muted-foreground">No other income entries yet.</div>
        )}
        {q.data && q.data.rows.length > 0 && (
          <div className="space-y-2">
            {q.data.rows.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold">{row.category.replace(/_/g, " ")}</span>
                    <AdminStatusBadge status={row.verified ? "verified" : "unreviewed"} />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {row.income_date} · {row.source || "No source"}
                    {row.reference ? ` · Ref: ${row.reference}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="font-black tabular-nums">{formatNgn(row.ngn_equivalent)}</div>
                    {row.currency !== "NGN" && (
                      <div className="text-[10px] text-muted-foreground">
                        {row.amount} {row.currency} @ {row.fx_rate_to_ngn ?? "?"}
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => {
                      setEditing(row);
                      setAmount(String(row.amount));
                      setCurrency(row.currency);
                      setFxRate(row.fx_rate_to_ngn != null ? String(row.fx_rate_to_ngn) : "");
                      setIncomeDate(row.income_date.slice(0, 10));
                      setCategory(row.category);
                      setSource(row.source ?? "");
                      setReference(row.reference ?? "");
                      setDescription(row.description ?? "");
                      setVerified(row.verified);
                    }}
                  >
                    <Pencil className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))}
            <PaginationBar
              page={q.data.page}
              pageSize={q.data.pageSize}
              totalCount={q.data.totalCount}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Budgets Tab                                                               */
/* -------------------------------------------------------------------------- */

function BudgetsTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();

  const q = useQuery({
    queryKey: ["admin", "finance", "budgets", token],
    queryFn: async () => {
      try {
        return await getAdminBudgetAllocations({
          data: { stepUpToken: token ?? undefined },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [drafts, setDrafts] = useState<
    Record<BudgetCategory, { allocation_pct: string; monthly_budget_ngn: string }>
  >(() => {
    const init = {} as Record<
      BudgetCategory,
      { allocation_pct: string; monthly_budget_ngn: string }
    >;
    for (const c of BUDGET_CATEGORIES_UI) {
      init[c.category] = { allocation_pct: "0", monthly_budget_ngn: "0" };
    }
    return init;
  });

  useEffect(() => {
    if (!q.data) return;
    const next = {} as Record<
      BudgetCategory,
      { allocation_pct: string; monthly_budget_ngn: string }
    >;
    for (const item of q.data.items) {
      next[item.category] = {
        allocation_pct: String(item.allocation_pct),
        monthly_budget_ngn: String(item.monthly_budget_ngn),
      };
    }
    setDrafts(next);
  }, [q.data]);

  const totalPct = useMemo(() => {
    return BUDGET_CATEGORIES_UI.reduce((sum, c) => {
      const v = Number(drafts[c.category]?.allocation_pct ?? 0);
      return sum + (Number.isFinite(v) ? v : 0);
    }, 0);
  }, [drafts]);

  const pctValid = Math.abs(totalPct - 100) <= 0.01;

  const saveMut = useMutation({
    mutationFn: async () => {
      if (!pctValid) {
        throw new Error(`Allocation percentages must sum to 100% (currently ${totalPct.toFixed(2)}%).`);
      }
      return saveAdminBudgetAllocations({
        data: {
          stepUpToken: token ?? undefined,
          items: BUDGET_CATEGORIES_UI.map((c) => ({
            category: c.category,
            allocation_pct: Number(drafts[c.category]?.allocation_pct ?? 0),
            monthly_budget_ngn: Number(drafts[c.category]?.monthly_budget_ngn ?? 0),
          })),
        },
      });
    },
    onSuccess: () => {
      toast.success("Planning budget allocations saved");
      qc.invalidateQueries({ queryKey: ["admin", "finance", "budgets"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to save budget allocations");
    },
  });

  if (q.isLoading) {
    return (
      <div className="flex h-24 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }
  if (q.isError || !q.data) {
    return (
      <AdminQueryErrorBanner
        message={q.error instanceof Error ? q.error.message : "Failed to load budgets"}
        onRetry={() => q.refetch()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-primary/30 bg-primary/10 p-3.5 text-xs">
        <div className="font-bold text-primary">Planning-Only Budget Targets</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {q.data.planningNotice}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold">6-Category Allocation & Month-to-Date Spend</div>
          <div
            className={cn(
              "text-xs font-bold",
              pctValid ? "text-emerald-500" : "text-destructive",
            )}
          >
            Total: {totalPct.toFixed(2)}% {pctValid ? "(Valid)" : "(Must equal 100%)"}
          </div>
        </div>

        <div className="space-y-2.5">
          {q.data.items.map((item) => (
            <div
              key={item.category}
              className="grid grid-cols-1 gap-2 rounded-xl border border-border/60 bg-background/40 p-3 sm:grid-cols-12 sm:items-center"
            >
              <div className="sm:col-span-4">
                <div className="text-xs font-bold">{item.label}</div>
                <div className="text-[11px] text-muted-foreground">
                  Actual MTD: {formatNgn(item.actual_spend_ngn)}
                  {item.utilization_pct != null ? ` (${item.utilization_pct}%)` : ""}
                </div>
              </div>
              <div className="sm:col-span-3">
                <label className="text-[10px] text-muted-foreground">Allocation %</label>
                <Input
                  type="number"
                  step="0.5"
                  value={drafts[item.category]?.allocation_pct ?? "0"}
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [item.category]: {
                        ...prev[item.category],
                        allocation_pct: e.target.value,
                      },
                    }))
                  }
                  className="h-8 text-xs"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="text-[10px] text-muted-foreground">Monthly Budget (NGN)</label>
                <Input
                  type="number"
                  step="100"
                  value={drafts[item.category]?.monthly_budget_ngn ?? "0"}
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [item.category]: {
                        ...prev[item.category],
                        monthly_budget_ngn: e.target.value,
                      },
                    }))
                  }
                  className="h-8 text-xs"
                />
              </div>
              <div className="sm:col-span-2 text-right text-xs">
                <div className="text-[10px] text-muted-foreground">Remaining</div>
                <div className="font-bold tabular-nums">{formatNgn(item.remaining_ngn)}</div>
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="text-[11px] text-muted-foreground">
            Unbucketed operating spend MTD: {formatNgn(q.data.unbucketedOperatingSpendNgn)}
          </div>
          <Button
            size="sm"
            disabled={!pctValid || saveMut.isPending}
            onClick={() => saveMut.mutate()}
          >
            <Check className="h-3.5 w-3.5" />
            Save Planning Budgets
          </Button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Analytics Tab                                                             */
/* -------------------------------------------------------------------------- */

function AnalyticsTab({
  period,
  customStart,
  customEnd,
  timezone,
}: {
  period: FinancePeriod;
  customStart: string;
  customEnd: string;
  timezone: FinanceTimezone;
}) {
  const q = useFinanceOverviewQuery(period, customStart, customEnd, timezone);

  if (q.isLoading) {
    return (
      <div className="flex h-24 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }
  if (q.isError || !q.data || Array.isArray(q.data)) {
    return (
      <AdminQueryErrorBanner
        message={q.error instanceof Error ? q.error.message : "Failed to load analytics"}
        onRetry={() => q.refetch()}
      />
    );
  }

  const a = q.data.analytics;
  const cards: Array<{ title: string; metric: typeof a.arpuNgn; format: "ngn" | "pct" | "months" }> = [
    { title: "ARPU (Net Cash Receipts / Paying User)", metric: a.arpuNgn, format: "ngn" },
    {
      title: "Normalized monthly subscription estimate — plans are one-off manual purchases, not automatic recurring billing",
      metric: a.mrrEstimateNgn,
      format: "ngn",
    },
    {
      title: "Annualized Normalized Subscription Estimate (12×)",
      metric: a.arrEstimateNgn,
      format: "ngn",
    },
    { title: "Confirmed cash receipts (Subscriptions)", metric: a.subscriptionCashReceiptsNgn, format: "ngn" },
    { title: "Cost per Successful Scan", metric: a.costPerSuccessfulScanNgn, format: "ngn" },
    { title: "CAC (Free User)", metric: a.cacFreeUserNgn, format: "ngn" },
    { title: "CAC (Paying User)", metric: a.cacPayingUserNgn, format: "ngn" },
    { title: "Gross Margin", metric: a.grossMarginPct, format: "pct" },
    { title: "Operating Margin", metric: a.operatingMarginPct, format: "pct" },
    { title: "LTV Estimate", metric: a.ltvEstimateNgn, format: "ngn" },
    { title: "Runway", metric: a.runwayMonths, format: "months" },
    { title: "Break-Even Cash Receipts", metric: a.breakEvenRevenueNgn, format: "ngn" },
  ];

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {cards.map((c) => {
        const display =
          c.metric.value == null
            ? "Unavailable"
            : c.format === "ngn"
              ? formatNgn(c.metric.value)
              : c.format === "pct"
                ? `${c.metric.value.toFixed(2)}%`
                : `${c.metric.value.toFixed(1)} mo`;
        return (
          <div key={c.title} className="rounded-2xl border border-border/60 bg-card p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-muted-foreground">{c.title}</div>
              <AdminStatusBadge
                status={c.metric.kind}
                tone={confidenceTone(c.metric.kind)}
              />
            </div>
            <div className="text-lg font-black tabular-nums">{display}</div>
            <div className="text-[11px] text-muted-foreground">{c.metric.note}</div>
          </div>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Reconciliation Tab (Workstream D)                                         */
/* -------------------------------------------------------------------------- */

function ReconciliationTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();

  const [provider, setProvider] = useState("all");
  const [kind, setKind] = useState("all");
  const [status, setStatus] = useState("all");
  const [reconStatus, setReconStatus] = useState<ReconciliationStatus | "all">("all");
  const [startDate, setStartDate] = useState(() => daysAgoIsoDate(29));
  const [endDate, setEndDate] = useState(() => todayIsoDate());
  const [anomaliesOnly, setAnomaliesOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [selectedRow, setSelectedRow] = useState<ReconciliationRow | null>(null);
  const [newStatus, setNewStatus] = useState<ReconciliationStatus>("matched");
  const [note, setNote] = useState("");
  const [korapayRef, setKorapayRef] = useState("");
  const [korapayLookupResult, setKorapayLookupResult] = useState<string | null>(null);
  const [histPreview, setHistPreview] = useState<{
    items: HistoricalReconciliationPreviewItem[];
    migrationReady: boolean;
  } | null>(null);

  const histPreviewMut = useMutation({
    mutationFn: async () =>
      previewHistoricalPaymentReconciliation({
        data: { stepUpToken: token ?? undefined },
      }),
    onSuccess: (res) => setHistPreview(res),
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Historical preview failed");
    },
  });

  const histCommitMut = useMutation({
    mutationFn: async () => {
      const ready = (histPreview?.items ?? []).filter(
        (it) => it.explicitGrossNgn != null && it.explicitGrossNgn > 0,
      );
      if (ready.length === 0) throw new Error("No explicit-amount legacy entries to commit.");
      return commitHistoricalPaymentReconciliation({
        data: {
          stepUpToken: token ?? undefined,
          entries: ready.slice(0, 200).map((it) => ({
            sourceRecordId: it.sourceRecordId,
            reference: it.reference,
            userId: it.userId,
            provider: it.provider || "unknown",
            paymentKind: it.paymentKind,
            grossAmount: it.explicitGrossNgn as number,
            currency: it.currency || "NGN",
            verificationStatus: "verified" as const,
            note: "Committed from explicit checkout description evidence",
          })),
        },
      });
    },
    onSuccess: (res) => {
      toast.success(`Recorded ${res.upsertedCount} historical reconciliation row(s)`);
      void histPreviewMut.mutate();
      void qc.invalidateQueries({ queryKey: ["admin", "finance"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to save historical ledger");
    },
  });

  const korapayVerifyMut = useMutation({
    mutationFn: async () =>
      verifyKorapayChargeReadOnly({
        data: { stepUpToken: token ?? undefined, reference: korapayRef },
      }),
    onSuccess: (res) => {
      setKorapayLookupResult(
        `${res.reference}: ${res.status} (${res.rawStatus}) · ${res.amount ?? "?"} ${res.currency ?? ""}`,
      );
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Korapay read-only lookup failed");
    },
  });

  const q = useQuery({
    queryKey: [
      "admin",
      "finance",
      "reconciliation",
      provider,
      kind,
      status,
      reconStatus,
      startDate,
      endDate,
      anomaliesOnly,
      page,
      token,
    ],
    queryFn: async () => {
      try {
        return await listPaymentReconciliation({
          data: {
            stepUpToken: token ?? undefined,
            provider,
            kind,
            status,
            reconciliationStatus: reconStatus,
            startDate,
            endDate,
            anomaliesOnly,
            page,
            pageSize: 25,
          },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const updateMut = useMutation({
    mutationFn: async () => {
      if (!selectedRow?.intentId) {
        throw new Error("Only rows backed by a payment_intents record can be updated here.");
      }
      return updatePaymentReconciliation({
        data: {
          stepUpToken: token ?? undefined,
          intentId: selectedRow.intentId,
          reconciliationStatus: newStatus,
          reconciliationNote: note || null,
        },
      });
    },
    onSuccess: () => {
      toast.success("Reconciliation status updated (audited)");
      setSelectedRow(null);
      setNote("");
      qc.invalidateQueries({ queryKey: ["admin", "finance", "reconciliation"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to update reconciliation status");
    },
  });

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-bold">Payment Reconciliation Center</div>
            <div className="text-[11px] text-muted-foreground">
              Audit-only reconciliation across payment_intents and credit_transactions. Never auto-credits or auto-refunds.
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={cn("h-3.5 w-3.5", q.isFetching && "animate-spin")} />
            Refresh
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value);
              setPage(1);
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="all">All providers</option>
            <option value="korapay">Korapay</option>
            <option value="paystack">Paystack</option>
            <option value="blockbee">BlockBee</option>
            <option value="crypto">Crypto</option>
          </select>
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setPage(1);
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="all">All types</option>
            <option value="subscription">Subscription</option>
            <option value="topup">Top-up</option>
            <option value="usd_deposit">USD Deposit</option>
          </select>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="all">All payment statuses</option>
            <option value="confirmed">Confirmed</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
            <option value="expired">Expired</option>
            <option value="refunded">Refunded</option>
            <option value="reversed">Reversed</option>
          </select>
          <select
            value={reconStatus}
            onChange={(e) => {
              setReconStatus(e.target.value as ReconciliationStatus | "all");
              setPage(1);
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="all">All recon statuses</option>
            {RECON_STATUSES_UI.map((s) => (
              <option key={s} value={s}>
                {s.toUpperCase()}
              </option>
            ))}
          </select>
          <Input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="h-8 text-xs"
          />
          <Input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="h-8 text-xs"
          />
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-semibold">
          <Switch
            checked={anomaliesOnly}
            onCheckedChange={(v) => {
              setAnomaliesOnly(v);
              setPage(1);
            }}
          />
          Show anomalies only (duplicates, missing entitlements, missing payment evidence)
        </label>
      </div>

      {q.data && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <KpiCard label="Duplicate References" value={String(q.data.summary.duplicateRefCount)} sub="Across intents / ledger" />
          <KpiCard label="Confirmed Without Credit" value={String(q.data.summary.confirmedWithoutCreditCount)} sub="Needs manual review" />
          <KpiCard label="Credit Without Payment" value={String(q.data.summary.creditWithoutPaymentCount)} sub="Missing payment_intents" />
        </div>
      )}

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2.5">
        {q.isLoading && (
          <div className="flex h-24 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}
        {q.isError && (
          <AdminQueryErrorBanner
            message={q.error instanceof Error ? q.error.message : "Failed to load reconciliation"}
            onRetry={() => q.refetch()}
          />
        )}
        {q.data && q.data.rows.length === 0 && (
          <div className="text-xs text-muted-foreground">No matching reconciliation rows.</div>
        )}
        {q.data && q.data.rows.length > 0 && (
          <div className="space-y-2">
            {q.data.rows.map((row) => (
              <div
                key={row.rowKey}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-bold">{row.reference}</span>
                    <AdminStatusBadge status={row.status} />
                    <AdminStatusBadge status={row.reconciliationStatus} />
                    {row.anomalies.duplicateReference && (
                      <AdminStatusBadge status="duplicate_ref" tone="danger" />
                    )}
                    {row.anomalies.confirmedWithoutCredit && (
                      <AdminStatusBadge status="no_entitlement" tone="danger" />
                    )}
                    {row.anomalies.creditWithoutPaymentEvidence && (
                      <AdminStatusBadge status="no_payment_intent" tone="warning" />
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {row.provider} · {row.kind} · {new Date(row.createdAt).toLocaleString()}
                    {row.credits != null ? ` · ${row.credits} CR` : ""}
                  </div>
                  {row.reconciliationNote && (
                    <div className="text-[11px] text-muted-foreground">
                      Note: {row.reconciliationNote}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="font-black tabular-nums">
                      {row.ngnEquivalent != null
                        ? formatNgn(row.ngnEquivalent)
                        : row.amount != null
                          ? `${row.amount} ${row.currency ?? ""}`
                          : "—"}
                    </div>
                  </div>
                  {row.intentId && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      onClick={() => {
                        setSelectedRow(row);
                        setNewStatus(row.reconciliationStatus);
                        setNote(row.reconciliationNote ?? "");
                      }}
                    >
                      Review
                    </Button>
                  )}
                </div>
              </div>
            ))}
            <PaginationBar
              page={q.data.page}
              pageSize={q.data.pageSize}
              totalCount={q.data.totalCount}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>

      <AdminActionConfirmDialog
        open={Boolean(selectedRow)}
        onOpenChange={(open) => {
          if (!open) setSelectedRow(null);
        }}
        title="Update Reconciliation Status"
        targetLabel={selectedRow?.reference}
        actionDescription="Updates reconciliation review status and note only. Does NOT credit users, issue refunds, or alter payment_intents.status."
        confirmLabel="Save Review"
        pending={updateMut.isPending}
        onConfirm={() => updateMut.mutate()}
      >
        <div className="space-y-2 pt-2">
          <select
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value as ReconciliationStatus)}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
          >
            {RECON_STATUSES_UI.map((s) => (
              <option key={s} value={s}>
                {s.toUpperCase()}
              </option>
            ))}
          </select>
          <Input
            placeholder="Reconciliation note (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="h-8 text-xs text-foreground"
          />
        </div>
      </AdminActionConfirmDialog>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold">Historical Ledger Backfill &amp; Read-Only Korapay Lookup</div>
            <p className="text-[11px] text-muted-foreground">
              Preview legacy topup/subscription ledger rows with explicit checkout amounts or run a read-only Korapay charge check. Never modifies credit balances or triggers webhooks.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={histPreviewMut.isPending}
            onClick={() => histPreviewMut.mutate()}
          >
            {histPreviewMut.isPending ? "Scanning…" : "Preview Legacy Credit Ledger"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="Korapay reference (e.g. nt_... or ntsub_...)"
            value={korapayRef}
            onChange={(e) => setKorapayRef(e.target.value)}
            className="h-8 max-w-xs text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!korapayRef.trim() || korapayVerifyMut.isPending}
            onClick={() => korapayVerifyMut.mutate()}
          >
            {korapayVerifyMut.isPending ? "Checking…" : "Verify Korapay (Read-Only)"}
          </Button>
          {korapayLookupResult && (
            <span className="font-mono text-[11px] text-primary">{korapayLookupResult}</span>
          )}
        </div>

        {histPreview && (
          <div className="space-y-2 rounded-xl border border-border/60 bg-background/40 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-semibold">
                Found {histPreview.items.length} legacy order(s) without payment_intents (
                {histPreview.items.filter((i) => i.explicitGrossNgn != null).length} with explicit ₦ amount)
                {!histPreview.migrationReady ? " · Migration 0029 required to commit" : ""}
              </div>
              {histPreview.migrationReady &&
                histPreview.items.some((i) => i.explicitGrossNgn != null && i.existingStatus !== "verified") && (
                  <Button
                    size="sm"
                    disabled={histCommitMut.isPending}
                    onClick={() => histCommitMut.mutate()}
                  >
                    {histCommitMut.isPending ? "Saving…" : "Commit Verified Explicit Entries"}
                  </Button>
                )}
            </div>
            <div className="max-h-48 space-y-1 overflow-y-auto text-[11px]">
              {histPreview.items.slice(0, 25).map((item) => (
                <div
                  key={item.sourceRecordId}
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 py-1"
                >
                  <span className="truncate font-mono">{item.reference}</span>
                  <span className="text-muted-foreground">{item.description ?? item.paymentKind}</span>
                  <span className="font-bold tabular-nums">
                    {item.explicitGrossNgn != null ? formatNgn(item.explicitGrossNgn) : "No amount"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Reports & CSV Tab                                                         */
/* -------------------------------------------------------------------------- */

function ReportsTab({
  period,
  customStart,
  customEnd,
  timezone,
}: {
  period: FinancePeriod;
  customStart: string;
  customEnd: string;
  timezone: FinanceTimezone;
}) {
  const { token, handleStepUpError } = useAdminStepUp();

  const exportMut = useMutation({
    mutationFn: async () =>
      exportAdminFinanceCsv({
        data: {
          stepUpToken: token ?? undefined,
          period,
          customStart: period === "custom" ? customStart : undefined,
          customEnd: period === "custom" ? customEnd : undefined,
          timezone,
        },
      }),
    onSuccess: (res) => {
      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${res.filename}`);
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "CSV export failed");
    },
  });

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
      <div className="text-sm font-bold">Financial Report & CSV Export</div>
      <p className="text-xs text-muted-foreground">
        Exports NGN-primary summary rows, payment intents, expenses, and other income with original currency, explicit FX rate, and data-quality warnings.
      </p>
      <Button
        size="sm"
        disabled={exportMut.isPending}
        onClick={() => exportMut.mutate()}
      >
        <Download className="h-3.5 w-3.5" />
        {exportMut.isPending ? "Generating CSV…" : "Download Finance CSV"}
      </Button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Shared Small UI Helpers                                                   */
/* -------------------------------------------------------------------------- */

function KpiCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-1">
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="text-lg font-black tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}

function RowStat({
  label,
  value,
  hint,
  bold,
}: {
  label: string;
  value: string;
  hint?: string;
  bold?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-2 text-xs">
      <div>
        <div className={cn(bold ? "font-bold" : "text-muted-foreground")}>{label}</div>
        {hint && <div className="text-[10px] text-amber-500">{hint}</div>}
      </div>
      <div className={cn("tabular-nums", bold ? "font-black" : "font-semibold")}>{value}</div>
    </div>
  );
}

function PaginationBar({
  page,
  pageSize,
  totalCount,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  totalCount: number;
  onPageChange: (p: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  return (
    <div className="flex items-center justify-between pt-2 text-[11px] text-muted-foreground">
      <span>
        Page {page} of {totalPages} ({totalCount} total)
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-[11px]"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-[11px]"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
