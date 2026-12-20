import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, FlaskConical, Loader2, MailCheck, ShieldAlert, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { OfficialInboxPanel } from "@/components/admin/OfficialInboxPanel";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
} from "@/components/admin/AdminUiShared";
import {
  approveCampaignDraft,
  cancelCampaignAdmin,
  createLiveOfficialCampaign,
  listCampaignsAdmin,
  previewCampaignAudience,
  saveCampaignDraft,
  simulateTestDelivery,
  type CampaignAudienceKey,
  type CampaignChannel,
  type CampaignKind,
  type CampaignStatus,
  type CampaignTemplateDef,
} from "@/lib/admin-retention.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

type EngagementTab = "builder" | "campaigns" | "deliveries" | "official_inbox";

const SEGMENT_OPTIONS: Array<{ key: CampaignAudienceKey; label: string }> = [
  { key: "all_eligible", label: "All Eligible Customers" },
  { key: "newly_registered", label: "Newly Registered (<=7d)" },
  { key: "never_scanned", label: "Never Scanned" },
  { key: "unused_free_scans", label: "Unused Free Scans" },
  { key: "partial_free_scans", label: "Partial Free Scans" },
  { key: "completed_free_scans", label: "Completed Free Scans" },
  { key: "never_purchased", label: "Never Purchased" },
  { key: "active_subscribers", label: "Active Subscribers" },
  { key: "expiring_subscribers", label: "Expiring Subscribers (<=7d)" },
  { key: "expired_subscribers", label: "Expired Subscribers" },
  { key: "former_paying", label: "Former Paying" },
  { key: "repeat_buyers", label: "Repeat Buyers" },
  { key: "inactive_7d", label: "Inactive 7d+" },
  { key: "inactive_14d", label: "Inactive 14d+" },
  { key: "inactive_30d", label: "Inactive 30d+" },
  { key: "inactive_60d", label: "Inactive 60d+" },
  { key: "active_community", label: "Active Community (30d)" },
];

const REACTIVATION_SEGMENT_SET = new Set<CampaignAudienceKey>([
  "never_scanned",
  "unused_free_scans",
  "partial_free_scans",
  "never_purchased",
  "expired_subscribers",
  "former_paying",
  "inactive_7d",
  "inactive_14d",
  "inactive_30d",
  "inactive_60d",
]);

const NON_TRANSACTIONAL_TEMPLATE_SET = new Set<string>([
  "welcome_back",
  "complete_first_scan",
  "use_remaining_free_scans",
  "discover_improved_analysis",
  "explore_academy",
  "return_expired_subscription",
  "discover_community_features",
  "first_scan_guidance",
  "free_scan_reminders",
  "educational_recommendations",
  "inactive_user_nudge",
  "weekly_performance_summary",
  "monthly_activity_summary",
  "daily_market_briefing",
  "csat_feedback",
]);

function EngagementCenterInner() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [tab, setTab] = useState<EngagementTab>("builder");

  const [kind, setKind] = useState<CampaignKind>("reactivation");
  const [templateKey, setTemplateKey] = useState("welcome_back");
  const [name, setName] = useState("Welcome back");
  const [channel, setChannel] = useState<CampaignChannel>("official_dm");
  const [segmentKey, setSegmentKey] = useState<CampaignAudienceKey>("inactive_14d");
  const [subject, setSubject] = useState("Your NjikoTrade journal is ready when you are");
  const [body, setBody] = useState(
    "Hi {{handle}}, your chart journal and past setups are waiting whenever you return to review your trading plan.",
  );
  const [status, setStatus] = useState<CampaignStatus>("draft");
  const [isTransactional, setIsTransactional] = useState(false);
  const [frequencyCapHours, setFrequencyCapHours] = useState(72);
  const [quietHoursStart, setQuietHoursStart] = useState(22);
  const [quietHoursEnd, setQuietHoursEnd] = useState(7);

  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);

  const reactivationLocked =
    kind === "reactivation" ||
    REACTIVATION_SEGMENT_SET.has(segmentKey) ||
    NON_TRANSACTIONAL_TEMPLATE_SET.has(templateKey);
  const effectiveTransactional = reactivationLocked ? false : isTransactional;

  const listQ = useQuery({
    queryKey: ["admin", "campaigns", token],
    queryFn: async () => {
      try {
        return await listCampaignsAdmin({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const previewM = useMutation({
    mutationFn: async () => {
      return previewCampaignAudience({
        data: {
          stepUpToken: token ?? undefined,
          segmentKey,
          channel,
          isTransactional: effectiveTransactional,
          frequencyCapHours,
          quietHoursStart,
          quietHoursEnd,
        },
      });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to preview audience");
    },
  });

  const saveDraftM = useMutation({
    mutationFn: async () => {
      return saveCampaignDraft({
        data: {
          stepUpToken: token ?? undefined,
          kind,
          templateKey,
          name,
          channel,
          segmentKey,
          subject: subject || null,
          body,
          status: status === "scheduled" ? "draft" : status,
          isTransactional: effectiveTransactional,
          testMode: true,
          scheduledFor: null,
          frequencyCapHours,
          quietHoursStart,
          quietHoursEnd,
        },
      });
    },
    onSuccess: (saved) => {
      toast.success(`Saved test-mode ${saved.status} campaign: ${saved.name}`);
      qc.invalidateQueries({ queryKey: ["admin", "campaigns"] });
      setTab("campaigns");
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to save campaign draft");
    },
  });

  const saveLiveOfficialM = useMutation({
    mutationFn: async () => {
      return createLiveOfficialCampaign({
        data: {
          stepUpToken: token ?? undefined,
          kind,
          templateKey,
          name,
          segmentKey,
          subject: subject || null,
          body,
          isTransactional: effectiveTransactional,
          frequencyCapHours,
          quietHoursStart,
          quietHoursEnd,
        },
      });
    },
    onSuccess: (saved) => {
      toast.success(
        `Created live official campaign "${saved.name}" (batch cap 25, 0 sent yet). Review stats & send manually in Official Inbox & Stats.`,
      );
      qc.invalidateQueries({ queryKey: ["admin", "campaigns"] });
      qc.invalidateQueries({ queryKey: ["admin", "official-inbox"] });
      setTab("official_inbox");
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to create live official campaign");
    },
  });

  const simulateM = useMutation({
    mutationFn: async (campaignId: string) => {
      return simulateTestDelivery({
        data: { stepUpToken: token ?? undefined, campaignId },
      });
    },
    onSuccess: (res) => {
      toast.success(`Test-mode simulation logged: ${res.created} queued (sim), ${res.skipped} skipped`);
      qc.invalidateQueries({ queryKey: ["admin", "campaigns"] });
      setTab("deliveries");
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Simulation failed");
    },
  });

  const cancelM = useMutation({
    mutationFn: async (campaignId: string) => {
      await cancelCampaignAdmin({
        data: { stepUpToken: token ?? undefined, campaignId },
      });
    },
    onSuccess: () => {
      toast.success("Campaign cancelled and queued test deliveries cleared");
      setCancelTargetId(null);
      qc.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to cancel campaign");
    },
  });

  const approveM = useMutation({
    mutationFn: async (input: { campaignId: string; approvalStatus: "approved" | "rejected" }) =>
      approveCampaignDraft({
        data: {
          stepUpToken: token ?? undefined,
          campaignId: input.campaignId,
          approvalStatus: input.approvalStatus,
        },
      }),
    onSuccess: (res) => {
      toast.success(`Campaign ${res.approvalStatus} (test_mode stays locked until release)`);
      qc.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to update approval");
    },
  });

  const applyTemplate = (tpl: CampaignTemplateDef) => {
    setKind(tpl.kind);
    setTemplateKey(tpl.key);
    setName(tpl.name);
    setChannel(tpl.defaultChannel);
    setSegmentKey(tpl.defaultSegment);
    setIsTransactional(tpl.isTransactional);
    setSubject(tpl.subject);
    setBody(tpl.body);
    toast.info(`Loaded template: ${tpl.name}`);
  };

  const listData = listQ.data && !Array.isArray(listQ.data) ? listQ.data : undefined;

  const templates =
    kind === "reactivation"
      ? (listData?.reactivationTemplates ?? [])
      : (listData?.engagementTemplates ?? []);

  const deliveries = listData?.deliveries ?? [];
  const failedCount = deliveries.filter((d) => d.status === "failed").length;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-black tracking-tight">Reactivation &amp; Engagement Center</h2>
        <p className="text-xs text-muted-foreground">
          Template-driven lifecycle drafts, dry-run eligibility checks, frequency caps, quiet hours, and delivery history.
        </p>
      </div>

      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 font-bold text-amber-400">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          Draft &amp; Test-Mode Foundation Only — External Sends Disabled
        </div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          Campaigns are locked to <span className="font-mono font-semibold">test_mode = true</span>. No real emails or pushes are sent and no production schedules are activated.
          Guaranteed profits, misleading urgency, and fabricated market data are blocked.
        </p>
      </div>

      <AdminSubNav
        activeId={tab}
        onSelect={setTab}
        ariaLabel="Engagement center tabs"
        items={[
          { id: "builder", label: "Templates & Draft Builder" },
          { id: "campaigns", label: "Saved Campaigns", badge: listData?.campaigns?.length ?? 0 },
          { id: "deliveries", label: "Deliveries & Failures", badge: failedCount > 0 ? failedCount : deliveries.length },
          { id: "official_inbox", label: "Official Inbox & Stats" },
        ]}
      />

      {listQ.error && (
        <AdminQueryErrorBanner
          message={listQ.error instanceof Error ? listQ.error.message : "Failed to load campaigns"}
          onRetry={() => listQ.refetch()}
        />
      )}

      {tab === "builder" && (
        <AdminCardErrorBoundary title="Campaign Draft Builder">
          <div className="grid gap-4 lg:grid-cols-5">
            <div className="space-y-3 rounded-2xl border border-border/60 bg-card p-4 lg:col-span-2">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "reactivation" ? "default" : "outline"}
                  onClick={() => setKind("reactivation")}
                  className="flex-1 text-xs"
                >
                  Reactivation ({listData?.reactivationTemplates?.length ?? 7})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "engagement" ? "default" : "outline"}
                  onClick={() => setKind("engagement")}
                  className="flex-1 text-xs"
                >
                  Engagement ({listData?.engagementTemplates?.length ?? 10})
                </Button>
              </div>

              <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
                {templates.map((tpl) => (
                  <button
                    key={tpl.key}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className={`w-full rounded-xl border p-2.5 text-left transition-colors ${
                      templateKey === tpl.key
                        ? "border-primary bg-primary/10"
                        : "border-border/60 bg-background/40 hover:border-primary/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">{tpl.name}</span>
                      <AdminStatusBadge
                        status={tpl.isTransactional ? "info" : "neutral"}
                        label={tpl.isTransactional ? "Transactional" : "Marketing"}
                      />
                    </div>
                    <p className="mt-1 text-[10px] text-muted-foreground">{tpl.notes}</p>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3 rounded-2xl border border-border/60 bg-card p-4 lg:col-span-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Campaign Name</label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 h-8 text-xs" />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Channel</label>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as CampaignChannel)}
                    className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="official_dm">Official Messages Inbox (@njikotrade_official)</option>
                    <option value="email">Email</option>
                    <option value="push">Push Notification</option>
                    <option value="in_app">In-App Banner</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Target Segment</label>
                  <select
                    value={segmentKey}
                    onChange={(e) => setSegmentKey(e.target.value as CampaignAudienceKey)}
                    className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    {SEGMENT_OPTIONS.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Draft Status</label>
                  <select
                    value={status === "scheduled" ? "draft" : status}
                    onChange={(e) => setStatus(e.target.value as CampaignStatus)}
                    className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="draft">Draft (Test Mode)</option>
                    <option value="paused">Paused (Test Mode)</option>
                  </select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-4">
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Freq Cap (hrs)</label>
                  <Input
                    type="number"
                    min={0}
                    max={720}
                    value={frequencyCapHours}
                    onChange={(e) => setFrequencyCapHours(Number(e.target.value) || 0)}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Quiet Start (hr)</label>
                  <Input
                    type="number"
                    min={0}
                    max={23}
                    value={quietHoursStart}
                    onChange={(e) => setQuietHoursStart(Number(e.target.value) || 0)}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">Quiet End (hr)</label>
                  <Input
                    type="number"
                    min={0}
                    max={23}
                    value={quietHoursEnd}
                    onChange={(e) => setQuietHoursEnd(Number(e.target.value) || 0)}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={effectiveTransactional}
                      disabled={reactivationLocked}
                      onChange={(e) => setIsTransactional(e.target.checked)}
                    />
                    Essential Transactional
                  </label>
                </div>
              </div>
              {reactivationLocked && (
                <p className="text-[11px] text-amber-300">
                  Reactivation &amp; engagement-nudge campaigns cannot be marked essential transactional; opt-outs, muted channels, and consent checks always apply.
                </p>
              )}

              <div>
                <label className="text-[11px] font-semibold text-muted-foreground">Subject</label>
                <Input value={subject} onChange={(e) => setSubject(e.target.value)} className="mt-1 h-8 text-xs" />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-muted-foreground">Body</label>
                <Textarea
                  rows={4}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  className="mt-1 text-xs"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={previewM.isPending}
                  onClick={() => previewM.mutate()}
                  className="gap-1.5 text-xs"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {previewM.isPending ? "Checking…" : "Dry-Run Audience Preview"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={saveDraftM.isPending}
                  onClick={() => saveDraftM.mutate()}
                  className="gap-1.5 text-xs"
                >
                  <MailCheck className="h-3.5 w-3.5" />
                  {saveDraftM.isPending ? "Saving…" : "Save Test-Mode Draft"}
                </Button>
                {channel === "official_dm" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={saveLiveOfficialM.isPending}
                    onClick={() => saveLiveOfficialM.mutate()}
                    className="gap-1.5 text-xs"
                  >
                    <MailCheck className="h-3.5 w-3.5" />
                    {saveLiveOfficialM.isPending
                      ? "Creating…"
                      : "Create Live Official Campaign (Batch-Gated)"}
                  </Button>
                )}
              </div>
              {channel === "official_dm" && (
                <p className="text-[11px] text-muted-foreground">
                  Creating a live official campaign saves it in draft state with <span className="font-mono">0</span> messages sent and a mandatory initial batch cap of 25 customers. Dispatch manually from Official Inbox &amp; Stats.
                </p>
              )}

              {previewM.data && (
                <div className="space-y-2 rounded-xl border border-border/60 bg-background/50 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                    <span>Dry-Run Eligibility Result</span>
                    <span className="tabular-nums">
                      Eligible: {previewM.data.eligibleCount} / {previewM.data.totalMatched} (Skipped:{" "}
                      {previewM.data.skippedCount})
                    </span>
                  </div>
                  {Object.keys(previewM.data.skipReasons).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(previewM.data.skipReasons).map(([reason, cnt]) => (
                        <AdminStatusBadge key={reason} status="warning" label={`${reason}: ${cnt}`} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </AdminCardErrorBoundary>
      )}

      {tab === "campaigns" && (
        <AdminCardErrorBoundary title="Saved Campaigns">
          <div className="space-y-2 rounded-2xl border border-border/60 bg-card p-4">
            {listQ.isLoading && (
              <div className="flex h-20 items-center justify-center text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            )}
            {(listData?.campaigns ?? []).map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold">{c.name}</span>
                    <AdminStatusBadge status={c.status} />
                    <AdminStatusBadge status="info" label={c.test_mode ? "Test Mode" : "Live"} />
                    <AdminStatusBadge
                      status={c.is_transactional ? "info" : "neutral"}
                      label={c.is_transactional ? "Transactional" : "Marketing"}
                    />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {c.kind} · {c.channel} · segment <span className="font-mono">{c.segment_key}</span> · est. audience{" "}
                    {c.estimated_audience} · cap {c.frequency_cap_hours}h · quiet {c.quiet_hours_start}:00–{c.quiet_hours_end}:00
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {c.test_mode ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={c.status === "cancelled" || approveM.isPending}
                        onClick={() => approveM.mutate({ campaignId: c.id, approvalStatus: "approved" })}
                        className="gap-1 text-xs"
                      >
                        Approve Draft
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={c.status === "cancelled" || simulateM.isPending}
                        onClick={() => simulateM.mutate(c.id)}
                        className="gap-1 text-xs"
                      >
                        <FlaskConical className="h-3.5 w-3.5" />
                        Simulate Test
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setTab("official_inbox")}
                      className="gap-1 text-xs"
                    >
                      Manage Live Batch
                    </Button>
                  )}
                  {c.status !== "cancelled" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCancelTargetId(c.id)}
                      className="gap-1 text-xs text-destructive hover:text-destructive"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {(listData?.campaigns?.length ?? 0) === 0 && !listQ.isLoading && (
              <div className="py-6 text-center text-xs text-muted-foreground">
                No saved campaign drafts yet. Use the Templates &amp; Draft Builder tab to create one.
              </div>
            )}
          </div>
        </AdminCardErrorBoundary>
      )}

      {tab === "deliveries" && (
        <AdminCardErrorBoundary title="Delivery History & Failure Reporting">
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border/60 bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-semibold">Created</th>
                  <th className="px-3 py-2 font-semibold">Channel</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 font-semibold">Skip Reason / Error</th>
                  <th className="px-3 py-2 font-semibold">Idempotency Key</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {deliveries.map((d) => (
                  <tr key={d.id} className="hover:bg-muted/20">
                    <td className="px-3 py-2 text-muted-foreground">
                      {new Date(d.created_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2">{d.channel}</td>
                    <td className="px-3 py-2">
                      <AdminStatusBadge status={d.status} />
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {d.error_detail ?? d.skip_reason ?? "—"}
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px] text-muted-foreground">
                      {d.idempotency_key ?? "—"}
                    </td>
                  </tr>
                ))}
                {deliveries.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">
                      No delivery records yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </AdminCardErrorBoundary>
      )}

      {tab === "official_inbox" && (
        <AdminCardErrorBoundary title="Official NjikoTrade Messaging & Inbox">
          <OfficialInboxPanel />
        </AdminCardErrorBoundary>
      )}

      <AdminActionConfirmDialog
        open={Boolean(cancelTargetId)}
        onOpenChange={(open) => !open && setCancelTargetId(null)}
        title="Cancel Campaign"
        targetLabel={cancelTargetId ?? undefined}
        actionDescription="Marks this campaign as cancelled and cancels any queued test-mode deliveries."
        confirmLabel="Cancel Campaign"
        destructive
        pending={cancelM.isPending}
        onConfirm={() => {
          if (cancelTargetId) cancelM.mutate(cancelTargetId);
        }}
      />
    </div>
  );
}

export function EngagementCenterSection() {
  return (
    <AdminCardErrorBoundary title="Reactivation & Engagement Center">
      <EngagementCenterInner />
    </AdminCardErrorBoundary>
  );
}
