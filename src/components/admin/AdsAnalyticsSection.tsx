import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Archive,
  BarChart3,
  CheckCircle2,
  Edit3,
  Info,
  Loader2,
  Megaphone,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
  type AdminSubNavItem,
} from "@/components/admin/AdminUiShared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createAdCampaign,
  deleteAdCampaign,
  getAdsDashboard,
  updateAdCampaign,
  type AdCampaignInput,
  type AdCampaignRecord,
  type AdCampaignStatus,
  type AdPlatform,
  type AdsReportingPeriod,
  type CampaignPerformanceRow,
} from "@/lib/admin-ads.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { cn } from "@/lib/utils";

type AdsSubTab = "performance" | "campaigns" | "integrations";

const PLATFORMS: readonly AdPlatform[] = [
  "Facebook",
  "Instagram",
  "Combined Meta",
  "Google",
  "YouTube",
  "TikTok",
  "Influencers",
  "Affiliate",
  "Organic",
  "Other",
];

const STATUSES: readonly AdCampaignStatus[] = [
  "draft",
  "active",
  "paused",
  "completed",
  "archived",
];

const PERIODS: { id: AdsReportingPeriod; label: string }[] = [
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "90d", label: "90d" },
  { id: "all", label: "All time" },
];

type CampaignFormState = {
  name: string;
  platform: AdPlatform;
  status: AdCampaignStatus;
  startDate: string;
  endDate: string;
  budgetNgn: string;
  actualSpendNgn: string;
  impressions: string;
  reach: string;
  clicks: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  notes: string;
};

const EMPTY_FORM: CampaignFormState = {
  name: "",
  platform: "Facebook",
  status: "draft",
  startDate: "",
  endDate: "",
  budgetNgn: "0",
  actualSpendNgn: "0",
  impressions: "0",
  reach: "0",
  clicks: "0",
  utmSource: "",
  utmMedium: "",
  utmCampaign: "",
  utmContent: "",
  notes: "",
};

function recordToForm(c: AdCampaignRecord): CampaignFormState {
  const platform = PLATFORMS.includes(c.platform as AdPlatform)
    ? (c.platform as AdPlatform)
    : "Other";
  return {
    name: c.name,
    platform,
    status: c.status,
    startDate: c.start_date ?? "",
    endDate: c.end_date ?? "",
    budgetNgn: String(c.budget_ngn ?? 0),
    actualSpendNgn: String(c.actual_spend_ngn ?? 0),
    impressions: String(c.impressions ?? 0),
    reach: String(c.reach ?? 0),
    clicks: String(c.clicks ?? 0),
    utmSource: c.utm_source ?? "",
    utmMedium: c.utm_medium ?? "",
    utmCampaign: c.utm_campaign ?? "",
    utmContent: c.utm_content ?? "",
    notes: c.notes ?? "",
  };
}

function formToPayload(f: CampaignFormState): AdCampaignInput {
  return {
    name: f.name.trim(),
    platform: f.platform,
    status: f.status,
    startDate: f.startDate.trim() || null,
    endDate: f.endDate.trim() || null,
    budgetNgn: Math.max(0, Number(f.budgetNgn) || 0),
    actualSpendNgn: Math.max(0, Number(f.actualSpendNgn) || 0),
    impressions: Math.max(0, Math.floor(Number(f.impressions) || 0)),
    reach: Math.max(0, Math.floor(Number(f.reach) || 0)),
    clicks: Math.max(0, Math.floor(Number(f.clicks) || 0)),
    utmSource: f.utmSource.trim() || null,
    utmMedium: f.utmMedium.trim() || null,
    utmCampaign: f.utmCampaign.trim() || null,
    utmContent: f.utmContent.trim() || null,
    notes: f.notes.trim() || null,
  };
}

function formatNgn(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  return `₦${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  return Math.round(value).toLocaleString();
}

function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  return `${value.toFixed(2)}%`;
}

function formatRoas(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  return `${value.toFixed(2)}x`;
}

export function AdsAnalyticsSection() {
  const qc = useQueryClient();
  const { token: stepUpToken, handleStepUpError } = useAdminStepUp();

  const [subTab, setSubTab] = useState<AdsSubTab>("performance");
  const [period, setPeriod] = useState<AdsReportingPeriod>("all");
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Campaign CRUD state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CampaignFormState>(EMPTY_FORM);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "delete"; campaign: AdCampaignRecord }
    | { kind: "archive"; campaign: AdCampaignRecord }
    | null
  >(null);

  const dashboardQuery = useQuery({
    queryKey: ["admin", "ads-dashboard", period],
    staleTime: 60_000,
    queryFn: () => getAdsDashboard({ data: { period } }),
  });

  const handleMutationError = (err: unknown, fallback: string) => {
    if (handleStepUpError(err)) {
      toast.error("Admin PIN step-up required or expired. Verify your PIN in the admin header and retry.");
      return;
    }
    const msg = err instanceof Error ? err.message : fallback;
    toast.error(msg || fallback);
  };

  const createMutation = useMutation({
    mutationFn: (payload: AdCampaignInput) =>
      createAdCampaign({ data: { payload, stepUpToken: stepUpToken ?? undefined } }),
    onSuccess: () => {
      toast.success("Campaign created");
      setEditorOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      void qc.invalidateQueries({ queryKey: ["admin", "ads-dashboard"] });
    },
    onError: (err) => handleMutationError(err, "Could not create campaign"),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: AdCampaignInput }) =>
      updateAdCampaign({ data: { id, payload, stepUpToken: stepUpToken ?? undefined } }),
    onSuccess: () => {
      toast.success("Campaign updated");
      setEditorOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: ["admin", "ads-dashboard"] });
    },
    onError: (err) => handleMutationError(err, "Could not update campaign"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      deleteAdCampaign({ data: { id, stepUpToken: stepUpToken ?? undefined } }),
    onSuccess: () => {
      toast.success("Campaign deleted");
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: ["admin", "ads-dashboard"] });
    },
    onError: (err) => handleMutationError(err, "Could not delete campaign"),
  });

  const data = dashboardQuery.data && !Array.isArray(dashboardQuery.data) ? dashboardQuery.data : undefined;

  const filteredPerformanceRows = useMemo(() => {
    if (!data) return [];
    return data.performanceRows.filter((row) => {
      if (platformFilter !== "all" && row.campaign.platform !== platformFilter) return false;
      if (statusFilter !== "all" && row.campaign.status !== statusFilter) return false;
      return true;
    });
  }, [data, platformFilter, statusFilter]);

  const filteredCampaigns = useMemo(() => {
    if (!data) return [];
    return data.campaigns.filter((c) => {
      if (platformFilter !== "all" && c.platform !== platformFilter) return false;
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      return true;
    });
  }, [data, platformFilter, statusFilter]);

  const navItems: readonly AdminSubNavItem<AdsSubTab>[] = [
    { id: "performance", label: "Performance & Attribution" },
    { id: "campaigns", label: "Campaigns", badge: data?.campaigns.length ?? 0 },
    { id: "integrations", label: "Meta & Pixel Status" },
  ];

  const openNewCampaign = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setEditorOpen(true);
    setSubTab("campaigns");
  };

  const openEditCampaign = (c: AdCampaignRecord) => {
    setEditingId(c.id);
    setForm(recordToForm(c));
    setEditorOpen(true);
    setSubTab("campaigns");
  };

  const submitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error("Campaign name is required.");
      return;
    }
    const payload = formToPayload(form);
    if (editingId) {
      updateMutation.mutate({ id: editingId, payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const handleConfirmDialog = () => {
    if (!confirmAction) return;
    if (confirmAction.kind === "delete") {
      deleteMutation.mutate(confirmAction.campaign.id);
    } else if (confirmAction.kind === "archive") {
      const payload = formToPayload({
        ...recordToForm(confirmAction.campaign),
        status: "archived",
      });
      updateMutation.mutate({ id: confirmAction.campaign.id, payload });
    }
  };

  const isMutating =
    createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  return (
    <AdminCardErrorBoundary title="Advertising & Growth Analytics">
      <div className="space-y-4">
        {/* Header & SubNav */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-base font-bold">
              <Megaphone className="h-4 w-4 text-primary" />
              <span>Advertising &amp; Growth Analytics</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Manage paid &amp; organic campaigns, compare platform-reported spend vs internal UTM attribution, and inspect Meta Pixel status.
            </p>
          </div>
          <Button size="sm" onClick={openNewCampaign}>
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            New Campaign
          </Button>
        </div>

        <AdminSubNav
          items={navItems}
          activeId={subTab}
          onSelect={setSubTab}
          ariaLabel="Advertising and growth sub-navigation"
        />

        {dashboardQuery.isError && (
          <AdminQueryErrorBanner
            title="Unable to load advertising analytics"
            message={
              dashboardQuery.error instanceof Error
                ? dashboardQuery.error.message
                : "Failed to load advertising data"
            }
            onRetry={() => void dashboardQuery.refetch()}
            retrying={dashboardQuery.isFetching}
          />
        )}

        {dashboardQuery.isLoading ? (
          <div className="flex h-32 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : !data ? null : (
          <>
            {/* B3 Honest Connection Banner (visible on all sub-tabs) */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/60 bg-card px-4 py-2.5 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                {data.metaStatus.marketingApiConnected ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <Info className="h-4 w-4 shrink-0 text-amber-500" />
                )}
                <span className="font-medium text-foreground">{data.metaStatus.statusMessage}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <AdminStatusBadge
                  status={data.metaStatus.marketingApiConnected ? "active" : "paused"}
                  label={data.metaStatus.marketingApiConnected ? "API Connected" : "Manual Entry"}
                />
                <AdminStatusBadge
                  status="neutral"
                  label={`Pixel ${data.metaStatus.pixelId} · CAPI Off`}
                />
              </div>
            </div>

            {/* Shared Filters for Performance & Campaigns */}
            {subTab !== "integrations" && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/60 bg-card p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter by platform"
                    value={platformFilter}
                    onChange={(e) => setPlatformFilter(e.target.value)}
                    className="h-8 rounded-lg border border-border/60 bg-background px-2.5 text-xs text-foreground"
                  >
                    <option value="all">All platforms</option>
                    {PLATFORMS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter by status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="h-8 rounded-lg border border-border/60 bg-background px-2.5 text-xs text-foreground"
                  >
                    <option value="all">All statuses</option>
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                {subTab === "performance" && (
                  <div className="flex flex-wrap gap-1" role="group" aria-label="Reporting period">
                    {PERIODS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPeriod(p.id)}
                        className={cn(
                          "rounded-full border px-2.5 py-1 text-[10px] font-bold transition-colors",
                          period === p.id
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border/60 bg-background/60 text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 1: PERFORMANCE & ATTRIBUTION (B2) */}
            {subTab === "performance" && (
              <AdminCardErrorBoundary title="Campaign Performance">
                <div className="space-y-4">
                  {/* Methodological & Historical Independence Notice */}
                  <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3.5 text-[11px] text-muted-foreground">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                      <div className="space-y-1">
                        <div className="font-bold text-foreground">
                          Platform-reported vs. internally measured data (non-sequential historical counts)
                        </div>
                        <p>
                          <strong>Platform-reported</strong> metrics (spend, impressions, reach, clicks, CTR, CPC) are
                          manually entered from external ad managers. <strong>Internally measured</strong> metrics come
                          from first-touch UTM attribution (<code className="font-mono">user_acquisition_attribution</code>),{" "}
                          <code className="font-mono">app_events</code>, <code className="font-mono">trades</code>, and
                          confirmed <code className="font-mono">payment_intents</code>.
                        </p>
                        <p>
                          Independent historical event counts are <strong>not</strong> a guaranteed sequential funnel:
                          pricing views, checkout initiations, payment intents, and timestamped free-scan charges began
                          recording at different dates.
                        </p>
                        <p>
                          <strong>Finance ledger separation (no double counting):</strong>{" "}
                          {data.financeSpendReconciliation?.note ??
                            "admin_ad_campaigns.actual_spend_ngn is campaign-attribution spend only and is NEVER added to Finance operating expenses (which come strictly from admin_expenses)."}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Two Separated Summary Panels */}
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="rounded-2xl border border-border/60 bg-card p-4">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          Platform-Reported Totals (Manual Verified)
                        </div>
                        <AdminStatusBadge status="info" label="External" />
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        <StatTile label="Total Budget" value={formatNgn(data.summary.platformReportedTotals.budgetNgn)} />
                        <StatTile
                          label="Campaign Attribution Spend"
                          value={formatNgn(data.summary.platformReportedTotals.actualSpendNgn)}
                          sub="Attribution only · not added to Finance"
                        />
                        <StatTile label="Impressions" value={formatInt(data.summary.platformReportedTotals.impressions)} />
                        <StatTile label="Reach" value={formatInt(data.summary.platformReportedTotals.reach)} />
                        <StatTile label="Clicks" value={formatInt(data.summary.platformReportedTotals.clicks)} />
                        <StatTile
                          label="CTR / Avg CPC"
                          value={formatPct(data.summary.platformReportedTotals.ctrPct)}
                          sub={`CPC: ${formatNgn(data.summary.platformReportedTotals.cpcNgn)}`}
                        />
                      </div>
                    </div>

                    <div className="rounded-2xl border border-border/60 bg-card p-4">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          Internally Measured Totals (UTM-Attributed)
                        </div>
                        <AdminStatusBadge status="success" label="Internal DB" />
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        <StatTile
                          label="Confirmed Revenue"
                          value={formatNgn(data.summary.internallyMeasuredTotals.confirmedRevenueNgn)}
                          sub={`ROAS: ${formatRoas(data.summary.internallyMeasuredTotals.roas)}`}
                        />
                        <StatTile
                          label="Paying Customers"
                          value={formatInt(data.summary.internallyMeasuredTotals.totalPayingCustomers)}
                          sub={`${data.summary.internallyMeasuredTotals.firstTimePayingCustomers} 1st · ${data.summary.internallyMeasuredTotals.repeatBuyers} repeat`}
                        />
                        <StatTile
                          label="Blended CAC"
                          value={formatNgn(data.summary.internallyMeasuredTotals.cacNgn)}
                        />
                        <StatTile
                          label="Registrations"
                          value={formatInt(data.summary.internallyMeasuredTotals.registrations)}
                          sub={`Cost/Reg: ${formatNgn(data.summary.internallyMeasuredTotals.costPerRegistrationNgn)}`}
                        />
                        <StatTile
                          label="1st AI Scans"
                          value={formatInt(data.summary.internallyMeasuredTotals.firstSuccessfulScans)}
                          sub={`Cost/Scan: ${formatNgn(data.summary.internallyMeasuredTotals.costPerFirstScanNgn)}`}
                        />
                        <StatTile
                          label="Pricing / Checkout"
                          value={`${formatInt(data.summary.internallyMeasuredTotals.pricingVisits)} / ${formatInt(data.summary.internallyMeasuredTotals.checkoutInitiations)}`}
                          sub={`Free 3-scan: ${formatInt(data.summary.internallyMeasuredTotals.freeScanCompletions)}`}
                        />
                      </div>
                      {data.summary.internallyMeasuredTotals.unpricedNonNgnPaymentsCount > 0 && (
                        <p className="mt-2 text-[10px] text-amber-500">
                          {data.summary.internallyMeasuredTotals.unpricedNonNgnPaymentsCount} confirmed non-NGN payment(s) lack{" "}
                          <code className="font-mono">ngn_equivalent</code> and are excluded from NGN revenue.
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Per-Campaign Breakdown */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-sm font-bold">
                        <BarChart3 className="h-4 w-4 text-primary" />
                        <span>Campaign Performance Breakdown ({filteredPerformanceRows.length})</span>
                      </div>
                    </div>

                    {filteredPerformanceRows.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-border/60 bg-card p-6 text-center text-xs text-muted-foreground">
                        No campaigns match the current filters. Create a campaign in the Campaigns tab to track spend and UTM attribution.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {filteredPerformanceRows.map((row) => (
                          <CampaignPerformanceCard key={row.campaign.id} row={row} />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Unattributed Internal Baseline */}
                  <div className="rounded-2xl border border-border/60 bg-card p-4">
                    <div className="text-xs font-bold">Unattributed / Non-Campaign Internal Activity</div>
                    <p className="text-[11px] text-muted-foreground">
                      Users and confirmed payments not matched to any defined campaign UTM tag in the selected period.
                    </p>
                    <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                      <StatTile label="Landing Visits" value={formatInt(data.summary.unattributedInternal.landingPageVisits)} />
                      <StatTile label="Registrations" value={formatInt(data.summary.unattributedInternal.registrations)} />
                      <StatTile label="1st AI Scans" value={formatInt(data.summary.unattributedInternal.firstSuccessfulScans)} />
                      <StatTile label="Pricing / Checkout" value={`${data.summary.unattributedInternal.pricingVisits} / ${data.summary.unattributedInternal.checkoutInitiations}`} />
                      <StatTile
                        label="1st / Repeat Buyers"
                        value={`${data.summary.unattributedInternal.firstTimePayingCustomers} / ${data.summary.unattributedInternal.repeatBuyers}`}
                      />
                      <StatTile
                        label="Confirmed Revenue"
                        value={formatNgn(data.summary.unattributedInternal.confirmedRevenueNgn)}
                      />
                    </div>
                  </div>
                </div>
              </AdminCardErrorBoundary>
            )}

            {/* TAB 2: CAMPAIGNS CRUD (B1) */}
            {subTab === "campaigns" && (
              <AdminCardErrorBoundary title="Campaign Management">
                <div className="space-y-4">
                  {editorOpen && (
                    <form
                      onSubmit={submitForm}
                      className="space-y-3 rounded-2xl border border-primary/40 bg-card p-4"
                    >
                      <div className="flex items-center justify-between">
                        <div className="text-sm font-bold">
                          {editingId ? "Edit Campaign" : "Create Campaign"}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditorOpen(false);
                            setEditingId(null);
                          }}
                        >
                          Cancel
                        </Button>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Campaign Name *</label>
                          <Input
                            required
                            value={form.name}
                            onChange={(e) => setForm({ ...form, name: e.target.value })}
                            placeholder="e.g. Lagos Traders IG Reel Q4"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Platform *</label>
                          <select
                            value={form.platform}
                            onChange={(e) => setForm({ ...form, platform: e.target.value as AdPlatform })}
                            className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                          >
                            {PLATFORMS.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Status *</label>
                          <select
                            value={form.status}
                            onChange={(e) => setForm({ ...form, status: e.target.value as AdCampaignStatus })}
                            className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                          >
                            {STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Start Date</label>
                          <Input
                            type="date"
                            value={form.startDate}
                            onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">End Date</label>
                          <Input
                            type="date"
                            value={form.endDate}
                            onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Budget (NGN)</label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={form.budgetNgn}
                            onChange={(e) => setForm({ ...form, budgetNgn: e.target.value })}
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">
                            Actual Spend (NGN — Manual Verified)
                          </label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={form.actualSpendNgn}
                            onChange={(e) => setForm({ ...form, actualSpendNgn: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Impressions (Platform)</label>
                          <Input
                            type="number"
                            min={0}
                            step="1"
                            value={form.impressions}
                            onChange={(e) => setForm({ ...form, impressions: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Reach (Platform)</label>
                          <Input
                            type="number"
                            min={0}
                            step="1"
                            value={form.reach}
                            onChange={(e) => setForm({ ...form, reach: e.target.value })}
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">Clicks (Platform)</label>
                          <Input
                            type="number"
                            min={0}
                            step="1"
                            value={form.clicks}
                            onChange={(e) => setForm({ ...form, clicks: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">UTM Source</label>
                          <Input
                            value={form.utmSource}
                            onChange={(e) => setForm({ ...form, utmSource: e.target.value })}
                            placeholder="e.g. instagram"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">UTM Medium</label>
                          <Input
                            value={form.utmMedium}
                            onChange={(e) => setForm({ ...form, utmMedium: e.target.value })}
                            placeholder="e.g. paid_social"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">UTM Campaign</label>
                          <Input
                            value={form.utmCampaign}
                            onChange={(e) => setForm({ ...form, utmCampaign: e.target.value })}
                            placeholder="e.g. lagos_q4"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold">UTM Content</label>
                          <Input
                            value={form.utmContent}
                            onChange={(e) => setForm({ ...form, utmContent: e.target.value })}
                            placeholder="e.g. reel_hook_a"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold">Notes</label>
                        <textarea
                          rows={2}
                          value={form.notes}
                          onChange={(e) => setForm({ ...form, notes: e.target.value })}
                          placeholder="Creative notes, billing invoice ref, or verification details..."
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
                        />
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        <Button type="submit" size="sm" disabled={isMutating}>
                          {isMutating && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                          {editingId ? "Save Changes" : "Create Campaign"}
                        </Button>
                      </div>
                    </form>
                  )}

                  {filteredCampaigns.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-border/60 bg-card p-6 text-center text-xs text-muted-foreground">
                      No campaigns found. Click <strong>New Campaign</strong> to add one.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {filteredCampaigns.map((c) => (
                        <div
                          key={c.id}
                          className="rounded-2xl border border-border/60 bg-card p-3.5 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-foreground">{c.name}</span>
                                <AdminStatusBadge status={c.status} />
                                <span className="rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 text-[10px] font-semibold">
                                  {c.platform}
                                </span>
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {c.start_date || "No start"} → {c.end_date || "Ongoing"} · Budget:{" "}
                                {formatNgn(c.budget_ngn)} · Actual Spend: {formatNgn(c.actual_spend_ngn)}
                              </div>
                              {(c.utm_source || c.utm_medium || c.utm_campaign || c.utm_content) && (
                                <div className="font-mono text-[10px] text-muted-foreground">
                                  UTM: {c.utm_source ?? "*"} / {c.utm_medium ?? "*"} / {c.utm_campaign ?? "*"} /{" "}
                                  {c.utm_content ?? "*"}
                                </div>
                              )}
                              {c.notes && (
                                <p className="text-[11px] text-muted-foreground/90">{c.notes}</p>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px]"
                                onClick={() => openEditCampaign(c)}
                              >
                                <Edit3 className="mr-1 h-3 w-3" />
                                Edit
                              </Button>
                              {c.status !== "archived" && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-[11px]"
                                  onClick={() => setConfirmAction({ kind: "archive", campaign: c })}
                                >
                                  <Archive className="mr-1 h-3 w-3" />
                                  Archive
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px] text-destructive hover:bg-destructive/10"
                                onClick={() => setConfirmAction({ kind: "delete", campaign: c })}
                              >
                                <Trash2 className="mr-1 h-3 w-3" />
                                Delete
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </AdminCardErrorBoundary>
            )}

            {/* TAB 3: META & PIXEL STATUS (B3) */}
            {subTab === "integrations" && (
              <AdminCardErrorBoundary title="Meta Integration & Pixel Status">
                <div className="space-y-4">
                  <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold">Meta Marketing API &amp; Pixel Integration</div>
                        <div className="text-[11px] text-muted-foreground">
                          {data.metaStatus.statusMessage}
                        </div>
                      </div>
                      <AdminStatusBadge
                        status={data.metaStatus.marketingApiConnected ? "active" : "warning"}
                        label={data.metaStatus.marketingApiConnected ? "Token Present" : "API Not Connected"}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <StatTile label="Meta Pixel ID" value={data.metaStatus.pixelId} />
                      <StatTile
                        label="Consent Gating"
                        value={data.metaStatus.consentRequired ? "Required" : "Off"}
                      />
                      <StatTile
                        label="Conversions API (CAPI)"
                        value={data.metaStatus.conversionsApiEnabled ? "Enabled" : "Disabled (Off)"}
                      />
                      <StatTile
                        label="autoConfig"
                        value={data.metaStatus.autoConfigDisabled ? "Disabled" : "Enabled"}
                      />
                      <StatTile
                        label="Advanced Matching"
                        value={data.metaStatus.advancedMatchingDisabled ? "Disabled" : "Enabled"}
                      />
                      <StatTile
                        label="Marketing API Token"
                        value={data.metaStatus.marketingApiConnected ? "Configured" : "Not Present"}
                      />
                    </div>

                    <div className="rounded-xl border border-border/60 bg-background/40 p-3 text-[11px] text-muted-foreground flex items-start gap-2">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <div>
                        No Meta Marketing API token is configured in the server environment (checked{" "}
                        <code className="font-mono">{data.metaStatus.checkedEnvKeys.join(", ")}</code>). Spend,
                        impressions, reach, and clicks remain manual verified entries, and CAPI remains off.
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2.5">
                    <div className="text-sm font-bold">Meta Pixel Event Compliance Mapping</div>
                    <div className="space-y-1.5">
                      {data.metaStatus.eventMappings.map((m) => (
                        <div
                          key={m.sourceEvent}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2 text-[11px]"
                        >
                          <div>
                            <span className="font-mono font-bold text-foreground">{m.metaEvent}</span>
                            <span className="ml-1.5 text-[10px] text-muted-foreground">← {m.sourceEvent}</span>
                            <div className="text-[10px] text-muted-foreground">{m.complianceNote}</div>
                          </div>
                          <AdminStatusBadge
                            status={m.metaPermitted ? "success" : "danger"}
                            label={m.metaPermitted ? (m.standard ? "Standard · Consent" : "Custom · Consent") : "Disabled"}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </AdminCardErrorBoundary>
            )}
          </>
        )}

        <AdminActionConfirmDialog
          open={confirmAction !== null}
          onOpenChange={(open) => {
            if (!open) setConfirmAction(null);
          }}
          title={confirmAction?.kind === "delete" ? "Delete ad campaign?" : "Archive ad campaign?"}
          targetLabel={confirmAction?.campaign.name}
          actionDescription={
            confirmAction?.kind === "delete"
              ? "This permanently removes the campaign record. User attribution rows in user_acquisition_attribution are preserved."
              : "Archiving marks the campaign inactive while retaining its historical spend and attribution reporting."
          }
          confirmLabel={confirmAction?.kind === "delete" ? "Delete permanently" : "Archive campaign"}
          destructive={confirmAction?.kind === "delete"}
          pending={isMutating}
          onConfirm={handleConfirmDialog}
        />
      </div>
    </AdminCardErrorBoundary>
  );
}

function CampaignPerformanceCard({ row }: { row: CampaignPerformanceRow }) {
  const { campaign, hasUtmTags, platformReported, internallyMeasured } = row;

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold">{campaign.name}</span>
          <AdminStatusBadge status={campaign.status} />
          <span className="rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 text-[10px] font-semibold">
            {campaign.platform}
          </span>
        </div>
        <div className="font-mono text-[10px] text-muted-foreground">
          {hasUtmTags
            ? `UTM: ${campaign.utm_source ?? "*"} / ${campaign.utm_medium ?? "*"} / ${campaign.utm_campaign ?? "*"} / ${campaign.utm_content ?? "*"}`
            : "No UTM tags configured — internal attribution disabled"}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {/* Platform-Reported */}
        <div className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-2">
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <span>Platform-Reported (Manual Verified)</span>
            <span>Spend: {formatNgn(platformReported.actualSpendNgn)}</span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <div>
              <div className="text-[10px] text-muted-foreground">Impressions</div>
              <div className="font-bold tabular-nums">{formatInt(platformReported.impressions)}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Reach</div>
              <div className="font-bold tabular-nums">{formatInt(platformReported.reach)}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Clicks</div>
              <div className="font-bold tabular-nums">{formatInt(platformReported.clicks)}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">CTR</div>
              <div className="font-bold tabular-nums">{formatPct(platformReported.ctrPct)}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">CPC</div>
              <div className="font-bold tabular-nums">{formatNgn(platformReported.cpcNgn)}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Budget</div>
              <div className="font-bold tabular-nums">{formatNgn(platformReported.budgetNgn)}</div>
            </div>
          </div>
        </div>

        {/* Internally Measured */}
        <div className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-2">
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <span>Internally Measured (UTM-Attributed)</span>
            <span>ROAS: {formatRoas(internallyMeasured.roas)}</span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <div>
              <div className="text-[10px] text-muted-foreground">Landing / Reg</div>
              <div className="font-bold tabular-nums">
                {formatInt(internallyMeasured.landingPageVisits)} / {formatInt(internallyMeasured.registrations)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">1st Scan / 3-Free</div>
              <div className="font-bold tabular-nums">
                {formatInt(internallyMeasured.firstSuccessfulScans)} / {formatInt(internallyMeasured.freeScanCompletions)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Pricing / Checkout</div>
              <div className="font-bold tabular-nums">
                {formatInt(internallyMeasured.pricingVisits)} / {formatInt(internallyMeasured.checkoutInitiations)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">1st / Repeat Buyers</div>
              <div className="font-bold tabular-nums">
                {formatInt(internallyMeasured.firstTimePayingCustomers)} / {formatInt(internallyMeasured.repeatBuyers)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Confirmed Rev</div>
              <div className="font-bold tabular-nums">{formatNgn(internallyMeasured.confirmedRevenueNgn)}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">CAC / Cost/Reg / Cost/Scan</div>
              <div className="font-bold tabular-nums text-[10px]">
                {formatNgn(internallyMeasured.cacNgn)} / {formatNgn(internallyMeasured.costPerRegistrationNgn)} /{" "}
                {formatNgn(internallyMeasured.costPerFirstScanNgn)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-border/60 bg-background/40 px-2.5 py-2">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-sm font-black tabular-nums">{value}</div>
      {sub && <div className="text-[9px] text-muted-foreground">{sub}</div>}
    </div>
  );
}
