import { useQuery } from "@tanstack/react-query";
import { DatabaseBackup, HardDrive, Loader2, ShieldCheck } from "lucide-react";
import { AdminStatusBadge } from "@/components/admin/AdminUiShared";
import { getScanDurabilityAndDrOverview } from "@/lib/storage-lifecycle.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

export function BackupRecoveryCard() {
  const { token, handleStepUpError } = useAdminStepUp();

  const q = useQuery({
    queryKey: ["admin", "backup-dr-overview", token],
    queryFn: async () => {
      try {
        return await getScanDurabilityAndDrOverview({
          data: { stepUpToken: token ?? undefined },
        });
      } catch (err) {
        handleStepUpError(err);
        throw err;
      }
    },
    staleTime: 60_000,
  });

  if (q.isLoading) {
    return (
      <div className="flex h-24 items-center justify-center rounded-2xl border border-border/60 bg-card text-xs text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Loading Backup &amp; Disaster Recovery inventory…
      </div>
    );
  }

  const payload =
    q.data && !Array.isArray(q.data) && "backupDr" in q.data && "durability" in q.data
      ? q.data
      : null;
  if (!payload) return null;
  const { durability, backupDr } = payload;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DatabaseBackup className="h-4 w-4 text-primary" />
            <h3 className="text-xs font-bold">Backup &amp; Disaster Recovery Readiness (Sanitized)</h3>
          </div>
          <AdminStatusBadge status="read-only manifest" tone="info" />
        </div>
        <p className="text-[11px] text-muted-foreground">{backupDr.planLimitationsNote}</p>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {Object.entries(backupDr.tableCountsSanitized).map(([tbl, cnt]) => (
            <div key={tbl} className="rounded-xl border border-border/60 bg-background/40 p-2.5">
              <div className="truncate font-mono text-[10px] text-muted-foreground">{tbl}</div>
              <div className="mt-0.5 text-sm font-black tabular-nums">{cnt.toLocaleString()}</div>
            </div>
          ))}
        </div>

        <div className="space-y-2 pt-1">
          {backupDr.storesInventory.map((item) => (
            <div key={item.store} className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold break-words">{item.store}</div>
                <AdminStatusBadge status={`RPO ${item.estimatedRpo}`} tone="neutral" />
              </div>
              <div className="text-[11px] text-muted-foreground">{item.currentBackupMechanism}</div>
              <div className="text-[10px] text-foreground/80">
                <strong>RTO:</strong> {item.estimatedRto} · <strong>Runbook:</strong> {item.restoreRunbookStep}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
        <div className="flex items-center gap-2 text-xs font-bold">
          <HardDrive className="h-3.5 w-3.5 text-primary" />
          Durable Background AI Scan &amp; Cloudflare Queues Estimate
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[11px]">
          <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
            <div className="text-[10px] text-muted-foreground">14d Scans / Done</div>
            <div className="font-bold tabular-nums">
              {durability.recent14dJobs} / {durability.recent14dDone}
            </div>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
            <div className="text-[10px] text-muted-foreground">Result-Protected Refunds</div>
            <div className="font-bold tabular-nums">{durability.savedResultRefundGuards}</div>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
            <div className="text-[10px] text-muted-foreground">Projected Monthly Ops</div>
            <div className="font-bold tabular-nums">
              {durability.costEstimateForCurrentVolume.estimatedQueueOperations.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
            <div className="text-[10px] text-muted-foreground">CF Queues Est. Cost</div>
            <div className="font-bold tabular-nums">
              ${durability.costEstimateForCurrentVolume.totalEstimatedUsd.toFixed(2)}/mo
            </div>
          </div>
        </div>
        <ul className="list-disc space-y-0.5 pl-4 text-[10px] text-muted-foreground">
          {durability.costEstimateForCurrentVolume.prerequisites.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-bold">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          Pre-Release &amp; Restore Verification Checklist
        </div>
        <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted-foreground">
          {backupDr.restoreChecklist.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
