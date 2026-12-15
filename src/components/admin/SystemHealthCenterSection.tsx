import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Cpu,
  Database,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { BackupRecoveryCard } from "@/components/admin/BackupRecoveryCard";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
  type AdminStatusTone,
} from "@/components/admin/AdminUiShared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { previewStorageLifecycle } from "@/lib/storage-lifecycle.functions";
import {
  createOperationalAlert,
  getSystemHealthSnapshot,
  transitionOperationalAlert,
  updateHealthThreshold,
  type HealthThresholdRow,
  type OperationalAlertRow,
  type ServiceHealthStatus,
  type SystemHealthSnapshot,
  type ThresholdStatus,
} from "@/lib/admin-health-roi.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

type HealthTab = "services" | "scanner" | "infra" | "storage-dr" | "alerts";

function serviceTone(status: ServiceHealthStatus): AdminStatusTone {
  switch (status) {
    case "healthy":
      return "success";
    case "degraded":
      return "warning";
    case "unavailable":
      return "danger";
    case "not_configured":
    case "disabled":
    case "unknown":
    default:
      return "neutral";
  }
}

function thresholdTone(status: ThresholdStatus): AdminStatusTone {
  switch (status) {
    case "healthy":
      return "success";
    case "warning":
      return "warning";
    case "critical":
      return "danger";
    default:
      return "neutral";
  }
}

function formatMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "Insufficient samples";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function SystemHealthCenterSection() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [tab, setTab] = useState<HealthTab>("services");
  const [windowDays, setWindowDays] = useState<number>(14);
  const [runLiveProbes, setRunLiveProbes] = useState(false);

  const healthQ = useQuery({
    queryKey: ["admin", "system-health", windowDays, runLiveProbes, token],
    queryFn: async () => {
      try {
        return await getSystemHealthSnapshot({
          data: {
            stepUpToken: token ?? undefined,
            windowDays,
            runLiveProbes,
          },
        });
      } catch (err) {
        handleStepUpError(err);
        throw err;
      }
    },
    refetchInterval: 60_000,
  });

  const data: SystemHealthSnapshot | undefined =
    healthQ.data && !Array.isArray(healthQ.data) ? healthQ.data : undefined;
  const openAlertsCount = (data?.alerts ?? []).filter((a) => a.status === "open").length;

  return (
    <AdminCardErrorBoundary title="System Health Center">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card p-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-bold">System Health Center</h2>
              {data && (
                <AdminStatusBadge
                  status={data.overallStatus.replace(/_/g, " ")}
                  tone={serviceTone(data.overallStatus)}
                />
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Honest service telemetry, AI scanner reliability, infrastructure usage, and deduplicated operational alerts.
              {data ? ` Last checked ${new Date(data.generatedAt).toLocaleString()}.` : ""}
            </p>
            {data?.overallStatusReason && (
              <p className="text-[11px] font-medium text-amber-400">
                Status reason: {data.overallStatusReason}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={windowDays}
              onChange={(e) => setWindowDays(Number(e.target.value))}
              aria-label="Scanner window days"
              className="h-8 rounded-lg border border-border/60 bg-background px-2 text-[11px]"
            >
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
              <option value={30}>30 days</option>
            </select>

            <Button
              size="sm"
              variant="outline"
              disabled={healthQ.isFetching}
              onClick={() => {
                setRunLiveProbes(true);
                void qc.invalidateQueries({ queryKey: ["admin", "system-health"] });
              }}
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${healthQ.isFetching ? "animate-spin" : ""}`} />
              {runLiveProbes && healthQ.isFetching ? "Probing…" : "Run Live Probes"}
            </Button>
          </div>
        </div>

        {data?.migrationNotices?.length ? (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-[11px] text-amber-200">
            {data.migrationNotices.join(" ")}
          </div>
        ) : null}

        {healthQ.isError && (
          <AdminQueryErrorBanner
            title="Failed to load System Health snapshot"
            message={healthQ.error instanceof Error ? healthQ.error.message : "Unknown error"}
            onRetry={() => void healthQ.refetch()}
            retrying={healthQ.isFetching}
          />
        )}

        <AdminSubNav<HealthTab>
          activeId={tab}
          onSelect={setTab}
          ariaLabel="System Health Center tabs"
          items={[
            { id: "services", label: "Services", badge: data ? data.services.length : undefined },
            { id: "scanner", label: "AI Scanner", badge: data ? data.scanner.totalJobs : undefined },
            { id: "infra", label: "Infra & Costs" },
            { id: "storage-dr", label: "Storage, Queues & DR" },
            { id: "alerts", label: "Operational Alerts", badge: openAlertsCount || undefined },
          ]}
        />

        {healthQ.isLoading && !data ? (
          <div className="flex h-28 items-center justify-center rounded-2xl border border-border/60 bg-card text-xs text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Checking services and scanner telemetry…
          </div>
        ) : data ? (
          <>
            {tab === "services" && (
              <AdminCardErrorBoundary title="Service Monitoring">
                <ServicesTab data={data} />
              </AdminCardErrorBoundary>
            )}
            {tab === "scanner" && (
              <AdminCardErrorBoundary title="AI Scanner Monitoring">
                <ScannerTab data={data} />
              </AdminCardErrorBoundary>
            )}
            {tab === "infra" && (
              <AdminCardErrorBoundary title="Infrastructure & Thresholds">
                <InfraTab data={data} />
              </AdminCardErrorBoundary>
            )}
            {tab === "storage-dr" && (
              <AdminCardErrorBoundary title="Storage, Queues & Disaster Recovery">
                <StorageDrTab />
              </AdminCardErrorBoundary>
            )}
            {tab === "alerts" && (
              <AdminCardErrorBoundary title="Operational Alerts">
                <AlertsTab alerts={data.alerts} />
              </AdminCardErrorBoundary>
            )}
          </>
        ) : null}
      </div>
    </AdminCardErrorBoundary>
  );
}

function StorageDrTab() {
  const { token, handleStepUpError } = useAdminStepUp();
  const [cutoffDays, setCutoffDays] = useState(30);
  const dryRunMut = useMutation({
    mutationFn: async () =>
      previewStorageLifecycle({
        data: { stepUpToken: token ?? undefined, cutoffDays },
      }),
    onError: (err) => {
      if (handleStepUpError(err)) return;
      toast.error(err instanceof Error ? err.message : "Storage dry-run failed");
    },
  });

  const dryData = dryRunMut.data;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold">Chart Independence &amp; Reference-Verified Storage Dry Run</div>
            <p className="text-[11px] text-muted-foreground">
              Dry-run only — never deletes production objects or modifies trades.image_url or proof screenshots.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              min={7}
              max={365}
              value={cutoffDays}
              onChange={(e) => setCutoffDays(Number(e.target.value) || 30)}
              aria-label="Orphan cleanup cutoff days"
              className="h-8 w-20 text-xs"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={dryRunMut.isPending}
              onClick={() => dryRunMut.mutate()}
            >
              {dryRunMut.isPending ? "Scanning…" : "Run Storage Dry-Run"}
            </Button>
          </div>
        </div>

        {dryData && (
          <div className="space-y-3 rounded-xl border border-border/60 bg-background/40 p-3 text-xs">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <div className="text-[10px] text-muted-foreground">Referenced Paths</div>
                <div className="font-bold tabular-nums">{dryData.migrationSummary.uniqueReferencedPaths}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">Live Bucket Sample</div>
                <div className="font-bold tabular-nums">{dryData.migrationSummary.liveChartBucketObjectsSampled}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">Protected / Orphan Cand.</div>
                <div className="font-bold tabular-nums">
                  {dryData.cleanupSummary.protectedCount} / {dryData.cleanupSummary.candidateCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">Deleted (Locked)</div>
                <div className="font-bold tabular-nums">{dryData.cleanupSummary.deletedCount}</div>
              </div>
            </div>
            <div className="text-[11px] text-muted-foreground">
              R2 Status: {dryData.targetReadiness.r2Configured ? "Configured" : `Missing ${dryData.targetReadiness.missingEnv.join(", ")}`}
            </div>
            <ul className="list-disc space-y-0.5 pl-4 text-[10px] text-muted-foreground">
              {dryData.targetReadiness.recommendedRetentionPolicy.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <BackupRecoveryCard />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  E1: Service Monitoring Tab                                                */
/* -------------------------------------------------------------------------- */

function ServicesTab({ data }: { data: SystemHealthSnapshot }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {data.services.map((svc) => (
        <div key={svc.id} className="rounded-2xl border border-border/60 bg-card p-3.5 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold">{svc.name}</div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {svc.category} · {svc.probeType.replace(/_/g, " ")}
                {svc.latencyMs !== null ? ` · ${svc.latencyMs}ms` : ""}
              </div>
            </div>
            <AdminStatusBadge status={svc.status.replace(/_/g, " ")} tone={serviceTone(svc.status)} />
          </div>
          <p className="text-[11px] text-muted-foreground break-words">{svc.reason}</p>
          <div className="text-[10px] text-muted-foreground/80">
            Checked: {new Date(svc.last_checked).toLocaleString()}
          </div>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  E2: AI Scanner Monitoring Tab                                             */
/* -------------------------------------------------------------------------- */

function ScannerTab({ data }: { data: SystemHealthSnapshot }) {
  const s = data.scanner;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricBox label={`Total Jobs (${s.windowDays}d)`} value={s.totalJobs.toLocaleString()} />
        <MetricBox label="Succeeded" value={s.successfulJobs.toLocaleString()} />
        <MetricBox
          label="Failed / Timed Out"
          value={`${s.failedJobs} / ${s.timedOutJobs}`}
          sub={s.failureRatePct !== null ? `${s.failureRatePct}% failure rate` : "No finished jobs"}
        />
        <MetricBox
          label="Stale / Stuck"
          value={s.staleOrStuckJobs.toLocaleString()}
          sub={`${s.queuedJobs} queued · ${s.runningJobs} running`}
        />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricBox
          label="Avg Execution Duration"
          value={formatMs(s.avgDurationMs)}
          sub={`${s.durationSampleCount} clean samples${s.excludedOutlierDurationCount > 0 ? ` · ${s.excludedOutlierDurationCount} outlier(s) excluded` : ""}`}
        />
        <MetricBox
          label="Median / P95 Exec"
          value={`${formatMs(s.medianDurationMs)} / ${formatMs(s.p95DurationMs)}`}
          sub={s.p95DurationMs === null ? "P95 requires >= 5 clean samples" : "Reconciled >15m outliers excluded"}
        />
        <MetricBox
          label="Queue Delay / E2E Avg"
          value={formatMs(s.queueDelayMsAvg)}
          sub={`E2E avg: ${formatMs(s.endToEndDurationMsAvg)} (${s.queueDelaySampleCount} queue samples)`}
        />
        <MetricBox
          label="Credit Refunds"
          value={`${s.creditRefunds.totalRefundedCredits} cr`}
          sub={`${s.creditRefunds.refundedChargesCount} charge(s) · ${s.creditRefunds.freeScansRestored} free scan(s)`}
        />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-bold">
            <Cpu className="h-3.5 w-3.5 text-primary" />
            Duplicate Prevention & Reconciliation
          </div>
          <div className="space-y-1 text-[11px] text-muted-foreground">
            <div>Jobs with idempotency key: <span className="font-semibold text-foreground">{s.duplicatePrevention.jobsWithIdempotencyKey}</span></div>
            <div>Charges with idempotency key: <span className="font-semibold text-foreground">{s.duplicatePrevention.chargesWithIdempotencyKey}</span></div>
            <div>Analysis cache entries: <span className="font-semibold text-foreground">{s.duplicatePrevention.analysisCacheEntries}</span></div>
            <div>
              Stale job reconcile logs: <span className="font-semibold text-foreground">{s.reconcileLogsCount}</span>
              {s.lastReconcileAt ? ` (last ${new Date(s.lastReconcileAt).toLocaleString()})` : ""}
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-bold">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
            Failure Categories
          </div>
          {s.failureCategories.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">No failed or timed-out scan jobs in this window.</p>
          ) : (
            <div className="space-y-1">
              {s.failureCategories.map((c) => (
                <div key={c.category} className="flex items-center justify-between text-[11px]">
                  <span className="font-mono text-muted-foreground">{c.category}</span>
                  <span className="font-bold tabular-nums">{c.count}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
        <div className="flex items-center gap-2 text-xs font-bold">
          <Activity className="h-3.5 w-3.5 text-primary" />
          Daily Scanner Trend ({s.windowDays}d)
        </div>
        {s.trendBuckets.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">No scan job trend data in this window.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1.5">Date</th>
                  <th>Total</th>
                  <th>Succeeded</th>
                  <th>Failed</th>
                  <th>Timed Out</th>
                  <th>Stale</th>
                  <th>Avg Duration</th>
                </tr>
              </thead>
              <tbody>
                {s.trendBuckets.map((b) => (
                  <tr key={b.date} className="border-t border-border/60">
                    <td className="py-1.5 font-mono">{b.date}</td>
                    <td>{b.total}</td>
                    <td className="text-emerald-500">{b.succeeded}</td>
                    <td className="text-destructive">{b.failed}</td>
                    <td>{b.timedOut}</td>
                    <td>{b.staleOrStuck}</td>
                    <td>{b.avgDurationMs !== null ? formatMs(b.avgDurationMs) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  E3: Infrastructure & Thresholds Tab                                       */
/* -------------------------------------------------------------------------- */

function InfraTab({ data }: { data: SystemHealthSnapshot }) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const infra = data.infrastructure;
  const [editingThreshold, setEditingThreshold] = useState<HealthThresholdRow | null>(null);
  const [warnInput, setWarnInput] = useState("");
  const [critInput, setCritInput] = useState("");
  const [confirmSave, setConfirmSave] = useState(false);

  const saveThreshold = useMutation({
    mutationFn: async () => {
      if (!editingThreshold) return;
      await updateHealthThreshold({
        data: {
          stepUpToken: token ?? undefined,
          key: editingThreshold.key,
          warningValue: Number(warnInput),
          criticalValue: Number(critInput),
        },
      });
    },
    onSuccess: () => {
      toast.success("Health threshold updated");
      setConfirmSave(false);
      setEditingThreshold(null);
      void qc.invalidateQueries({ queryKey: ["admin", "system-health"] });
    },
    onError: (err) => {
      setConfirmSave(false);
      if (handleStepUpError(err)) return;
      toast.error(err instanceof Error ? err.message : "Failed to update threshold");
    },
  });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold">
            <Database className="h-3.5 w-3.5 text-primary" />
            Storage & Chart Objects
          </div>
          <div className="text-[11px] text-muted-foreground space-y-1">
            <div>Buckets: {infra.storage.bucketsAvailable ? infra.storage.bucketNames.join(", ") || "None" : "Unavailable"}</div>
            <div>Trades w/ chart image: <span className="font-semibold text-foreground">{infra.storage.totalTradesWithImage}</span></div>
            <div>Shared feed setups: <span className="font-semibold text-foreground">{infra.storage.sharedTradesCount}</span></div>
            <div>Active job uploads: <span className="font-semibold text-foreground">{infra.storage.activeJobUploadsCount}</span></div>
            <div className="text-[10px] text-muted-foreground/80">{infra.storage.totalBytesNote}</div>
          </div>
        </div>

        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold">
            <Bell className="h-3.5 w-3.5 text-primary" />
            Push & Scheduled Jobs
          </div>
          <div className="text-[11px] text-muted-foreground space-y-1">
            <div>
              Push devices: <span className="font-semibold text-foreground">{infra.pushSubscriptions.total}</span>
              {` (${infra.pushSubscriptions.healthyCount} ok, ${infra.pushSubscriptions.failingCount} failing)`}
            </div>
            <div>
              Subscription notifications: {infra.scheduledJobs.subscriptionNotifications.sent} sent /{" "}
              {infra.scheduledJobs.subscriptionNotifications.pending} pending /{" "}
              {infra.scheduledJobs.subscriptionNotifications.failed} failed
            </div>
            <div>
              Scan alerts: {infra.scheduledJobs.scanAlerts.sent} sent /{" "}
              {infra.scheduledJobs.scanAlerts.pending} pending /{" "}
              {infra.scheduledJobs.scanAlerts.failed} failed
            </div>
            <div>
              Opted-in profiles: {infra.scheduledJobs.profilesWithOutcomeReminders} outcome reminders ·{" "}
              {infra.scheduledJobs.profilesWithSubNotifications} sub notifications
            </div>
            {infra.nativePush && (
              <div className="mt-2 border-t border-border/40 pt-2 space-y-1">
                <div className="flex items-center justify-between gap-2 font-semibold text-foreground">
                  <span>Native Android FCM</span>
                  <AdminStatusBadge
                    status={infra.nativePush.fcmConfigured ? "configured" : "pending credentials"}
                    tone={infra.nativePush.fcmConfigured ? "success" : "warning"}
                  />
                </div>
                <div>
                  Project: <span className="font-mono">{infra.nativePush.projectId ?? "Not configured"}</span>
                  {infra.nativePush.clientEmailMasked ? ` · ${infra.nativePush.clientEmailMasked}` : ""}
                </div>
                <div>
                  Devices: {infra.nativePush.registeredDevices} ({infra.nativePush.activeTokens} active /{" "}
                  {infra.nativePush.invalidTokens} inactive)
                </div>
                <div>
                  Deliveries: {infra.nativePush.deliverySuccessTotal} ok · {infra.nativePush.deliveryFailureTotal} failed
                  {infra.nativePush.lastDeliveredAt
                    ? ` · Last: ${new Date(infra.nativePush.lastDeliveredAt).toLocaleString()}`
                    : ""}
                </div>
                {(infra.nativePush.configError || infra.nativePush.missingSecrets.length > 0) && (
                  <div className="text-[10px] text-amber-400">
                    {infra.nativePush.configError ??
                      `Missing server secrets: ${infra.nativePush.missingSecrets.join(", ")}`}
                  </div>
                )}
                {infra.nativePush.recentErrors.length > 0 && (
                  <div className="text-[10px] text-destructive">
                    Latest error: {infra.nativePush.recentErrors[0].tokenMasked} ({infra.nativePush.recentErrors[0].error})
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-1.5">
          <div className="text-xs font-bold">Infrastructure Cost &amp; Usage Rollup</div>
          {!infra.infraExpenses.available ? (
            <p className="text-[11px] text-muted-foreground">
              admin_expenses table unavailable until Package B migration is applied.
            </p>
          ) : (
            <div className="text-[11px] text-muted-foreground space-y-1">
              <div>Total logged: <span className="font-bold text-foreground">₦{infra.infraExpenses.totalNgn.toLocaleString()}</span></div>
              <div>Paid: ₦{infra.infraExpenses.paidNgn.toLocaleString()} · Pending/Overdue: ₦{infra.infraExpenses.pendingOrOverdueNgn.toLocaleString()}</div>
              <div>Entries: {infra.infraExpenses.entryCount}</div>
              {infra.infraExpenses.byCategory.length > 0 && (
                <div className="mt-1.5 space-y-0.5 border-t border-border/40 pt-1.5">
                  {infra.infraExpenses.byCategory.slice(0, 5).map((cat) => (
                    <div key={cat.category} className="flex items-center justify-between text-[10px]">
                      <span className="font-mono">{cat.category} ({cat.count})</span>
                      <span className="font-semibold text-foreground tabular-nums">₦{cat.totalNgn.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="text-[10px] text-muted-foreground/80">
                Uses admin_expenses only; marketing ad spend is kept separate to avoid double-counting.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Honest unavailable telemetry */}
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
        <div className="text-xs font-bold">Unavailable External Telemetry</div>
        <div className="grid gap-2 md:grid-cols-3">
          {infra.unavailableTelemetry.map((u) => (
            <div key={u.metric} className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold">{u.metric}</span>
                <AdminStatusBadge status="unavailable" tone="neutral" />
              </div>
              <p className="text-[10px] text-muted-foreground">{u.reason}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Editable warning/critical thresholds */}
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="text-xs font-bold">Health Thresholds</div>
        {data.thresholdEvaluations.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            No thresholds loaded (apply 0028_package_b_business_growth.sql to seed defaults).
          </p>
        ) : (
          <div className="space-y-2">
            {data.thresholdEvaluations.map((ev) => {
              const row = data.thresholds.find((t) => t.key === ev.key)!;
              const isEditing = editingThreshold?.key === ev.key;
              return (
                <div
                  key={ev.key}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3 text-[11px]"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{ev.label}</span>
                      <AdminStatusBadge status={ev.status} tone={thresholdTone(ev.status)} />
                    </div>
                    <div className="text-muted-foreground">
                      Current:{" "}
                      <span className="font-semibold text-foreground">
                        {ev.currentValue !== null ? `${ev.currentValue} ${ev.unit}` : "Unavailable"}
                      </span>{" "}
                      · Warn &gt;= {ev.warningValue} {ev.unit} · Critical &gt;= {ev.criticalValue} {ev.unit}
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        value={warnInput}
                        onChange={(e) => setWarnInput(e.target.value)}
                        className="h-8 w-24 text-xs"
                        placeholder="Warn"
                      />
                      <Input
                        type="number"
                        value={critInput}
                        onChange={(e) => setCritInput(e.target.value)}
                        className="h-8 w-24 text-xs"
                        placeholder="Critical"
                      />
                      <Button size="sm" onClick={() => setConfirmSave(true)}>
                        Save
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingThreshold(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditingThreshold(row);
                        setWarnInput(String(row.warning_value));
                        setCritInput(String(row.critical_value));
                      }}
                    >
                      Edit
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <AdminActionConfirmDialog
        open={confirmSave}
        onOpenChange={setConfirmSave}
        title="Update health threshold"
        targetLabel={editingThreshold?.label}
        actionDescription={`Set warning threshold to ${warnInput} and critical threshold to ${critInput} (${editingThreshold?.unit ?? ""}).`}
        confirmLabel="Save threshold"
        pending={saveThreshold.isPending}
        onConfirm={() => saveThreshold.mutate()}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  E4: Operational Alerts Tab                                                */
/* -------------------------------------------------------------------------- */

function AlertsTab({ alerts }: { alerts: OperationalAlertRow[] }) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "acknowledged" | "resolved">("open");
  const [severity, setSeverity] = useState<"info" | "warning" | "critical">("warning");
  const [source, setSource] = useState("manual_ops");
  const [alertKey, setAlertKey] = useState("");
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");

  const [pendingTransition, setPendingTransition] = useState<{
    alert: OperationalAlertRow;
    status: "acknowledged" | "resolved";
  } | null>(null);
  const [resolutionNote, setResolutionNote] = useState("");

  const createMut = useMutation({
    mutationFn: async () => {
      return createOperationalAlert({
        data: {
          stepUpToken: token ?? undefined,
          severity,
          source,
          alertKey,
          title,
          detail: detail || null,
        },
      });
    },
    onSuccess: (res) => {
      toast.success(res.deduplicated ? "Open alert already exists (deduplicated)" : "Operational alert created");
      setAlertKey("");
      setTitle("");
      setDetail("");
      void qc.invalidateQueries({ queryKey: ["admin", "system-health"] });
    },
    onError: (err) => {
      if (handleStepUpError(err)) return;
      toast.error(err instanceof Error ? err.message : "Failed to create alert");
    },
  });

  const transitionMut = useMutation({
    mutationFn: async () => {
      if (!pendingTransition) return;
      await transitionOperationalAlert({
        data: {
          stepUpToken: token ?? undefined,
          id: pendingTransition.alert.id,
          status: pendingTransition.status,
          resolutionNote: resolutionNote || null,
        },
      });
    },
    onSuccess: () => {
      toast.success(`Alert marked ${pendingTransition?.status}`);
      setPendingTransition(null);
      setResolutionNote("");
      void qc.invalidateQueries({ queryKey: ["admin", "system-health"] });
    },
    onError: (err) => {
      if (handleStepUpError(err)) return;
      toast.error(err instanceof Error ? err.message : "Failed to update alert");
    },
  });

  const filtered = alerts.filter((a) => statusFilter === "all" || a.status === statusFilter);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold">
          <Plus className="h-3.5 w-3.5 text-primary" />
          Log Operational Alert (Deduplicated on Open Key)
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <select
            value={severity}
            onChange={(e) => setSeverity(e.target.value as "info" | "warning" | "critical")}
            className="h-9 rounded-lg border border-border/60 bg-background px-2 text-xs"
            aria-label="Alert severity"
          >
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </select>
          <Input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="Source (e.g. scanner, korapay)"
            className="h-9 text-xs"
          />
          <Input
            value={alertKey}
            onChange={(e) => setAlertKey(e.target.value)}
            placeholder="Dedupe alert_key (e.g. scanner:stale_backlog)"
            className="h-9 text-xs"
          />
        </div>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Alert title"
          className="h-9 text-xs"
        />
        <Input
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder="Optional detail or operator context"
          className="h-9 text-xs"
        />
        <Button
          size="sm"
          disabled={!alertKey.trim() || !title.trim() || createMut.isPending}
          onClick={() => createMut.mutate()}
        >
          {createMut.isPending ? "Creating…" : "Create Alert"}
        </Button>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold">
            <ShieldAlert className="h-3.5 w-3.5 text-primary" />
            Operational Alerts ({filtered.length})
          </div>
          <div className="flex gap-1.5">
            {(["open", "acknowledged", "resolved", "all"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-full border px-2.5 py-1 text-[10px] font-bold capitalize ${
                  statusFilter === st
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/60 text-muted-foreground"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            No alerts in this view.
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((a) => (
              <div key={a.id} className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <AdminStatusBadge
                        status={a.severity}
                        tone={a.severity === "critical" ? "danger" : a.severity === "warning" ? "warning" : "info"}
                      />
                      <AdminStatusBadge status={a.status} />
                      <span className="text-xs font-bold">{a.title}</span>
                    </div>
                    <div className="text-[10px] font-mono text-muted-foreground">
                      {a.source} · key: {a.alert_key} · {new Date(a.created_at).toLocaleString()}
                    </div>
                    {a.detail && <p className="text-[11px] text-muted-foreground">{a.detail}</p>}
                    {a.resolution_note && (
                      <p className="text-[10px] text-muted-foreground">Note: {a.resolution_note}</p>
                    )}
                  </div>

                  {a.status !== "resolved" && (
                    <div className="flex shrink-0 gap-1.5">
                      {a.status === "open" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setResolutionNote("");
                            setPendingTransition({ alert: a, status: "acknowledged" });
                          }}
                        >
                          Acknowledge
                        </Button>
                      )}
                      <Button
                        size="sm"
                        onClick={() => {
                          setResolutionNote("");
                          setPendingTransition({ alert: a, status: "resolved" });
                        }}
                      >
                        Resolve
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <AdminActionConfirmDialog
        open={Boolean(pendingTransition)}
        onOpenChange={(open) => !open && setPendingTransition(null)}
        title={pendingTransition?.status === "resolved" ? "Resolve operational alert" : "Acknowledge operational alert"}
        targetLabel={pendingTransition?.alert.title}
        actionDescription={`Transition alert "${pendingTransition?.alert.alert_key ?? ""}" to ${pendingTransition?.status ?? ""}.`}
        confirmLabel={pendingTransition?.status === "resolved" ? "Resolve" : "Acknowledge"}
        pending={transitionMut.isPending}
        onConfirm={() => transitionMut.mutate()}
      >
        <Input
          value={resolutionNote}
          onChange={(e) => setResolutionNote(e.target.value)}
          placeholder="Optional resolution / acknowledgement note"
          className="h-8 text-xs"
        />
      </AdminActionConfirmDialog>
    </div>
  );
}

function MetricBox({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-3.5">
      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-1 text-base font-black tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-[10px] text-muted-foreground">{sub}</div>}
    </div>
  );
}
