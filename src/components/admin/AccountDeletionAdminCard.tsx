import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Lock, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { AdminQueryErrorBanner, AdminStatusBadge } from "@/components/admin/AdminUiShared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  adminFulfillManualAccountDeletion,
  adminListAccountDeletionJobs,
  adminRecoverAccountDeletion,
} from "@/lib/account-deletion.functions";
import type {
  AccountDeletionJobAdminSummary,
  AccountRetentionGateStatus,
} from "@/lib/account-deletion.server";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { cn } from "@/lib/utils";

type DeletionJobStatusFilter =
  | "all"
  | "failed_recoverable"
  | "storage_cleanup"
  | "auth_cleanup"
  | "deleting"
  | "completed";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jobBadgeTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "completed") return "success";
  if (status === "failed_recoverable") return "danger";
  if (status === "storage_cleanup" || status === "auth_cleanup" || status === "deleting") {
    return "warning";
  }
  return "neutral";
}

export function AccountDeletionAdminCard() {
  const { token, handleStepUpError } = useAdminStepUp();
  const qc = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<DeletionJobStatusFilter>("all");
  const [targetUserId, setTargetUserId] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [confirmRecoverJob, setConfirmRecoverJob] = useState<AccountDeletionJobAdminSummary | null>(
    null,
  );
  const [confirmManualOpen, setConfirmManualOpen] = useState(false);

  const jobsQ = useQuery({
    queryKey: ["admin", "account-deletion-jobs", statusFilter, token],
    enabled: Boolean(token),
    queryFn: async () => {
      try {
        return await adminListAccountDeletionJobs({
          data: {
            stepUpToken: token!,
            ...(statusFilter === "all" ? {} : { status: statusFilter }),
          },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const recoverM = useMutation({
    mutationFn: async (userId: string) => {
      if (!token) throw new Error("Admin step-up PIN required");
      return adminRecoverAccountDeletion({
        data: { stepUpToken: token, targetUserId: userId },
      });
    },
    onSuccess: (res) => {
      setConfirmRecoverJob(null);
      if (!res.ok) {
        toast.error(res.reason || "Recovery failed");
        return;
      }
      toast.success(`Recovered deletion job (${res.deletedAccountRef})`);
      void qc.invalidateQueries({ queryKey: ["admin", "account-deletion-jobs"] });
    },
    onError: (err) => {
      handleStepUpError(err);
      toast.error(err instanceof Error ? err.message : "Could not recover deletion job");
    },
  });

  const manualM = useMutation({
    mutationFn: async () => {
      if (!token) throw new Error("Admin step-up PIN required");
      return adminFulfillManualAccountDeletion({
        data: {
          stepUpToken: token,
          targetUserId: targetUserId.trim(),
          reason: manualReason.trim(),
        },
      });
    },
    onSuccess: (res) => {
      setConfirmManualOpen(false);
      if (!res.ok) {
        toast.error(res.reason || "Manual deletion rejected");
        return;
      }
      setTargetUserId("");
      setManualReason("");
      toast.success(`Manual deletion completed (${res.deletedAccountRef})`);
      void qc.invalidateQueries({ queryKey: ["admin", "account-deletion-jobs"] });
    },
    onError: (err) => {
      handleStepUpError(err);
      toast.error(err instanceof Error ? err.message : "Could not fulfill manual deletion");
    },
  });

  const gates: AccountRetentionGateStatus | undefined = jobsQ.data?.gates;
  const jobs: AccountDeletionJobAdminSummary[] = jobsQ.data?.jobs ?? [];
  const manualEnabled = Boolean(gates?.manualDeletionEnabled);
  const selfServiceEnabled = Boolean(gates?.selfServiceEnabled);
  const validTargetUuid = UUID_REGEX.test(targetUserId.trim());
  const validReason = manualReason.trim().length >= 5;

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-black tracking-tight">
              Account Deletion, Retention &amp; Recovery
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            PIN step-up protected view for retention configuration status, failed deletion recovery, and verified support@njikotrade.com manual requests.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!token || jobsQ.isFetching}
          onClick={() => void jobsQ.refetch()}
          className="gap-1.5 text-xs"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", jobsQ.isFetching && "animate-spin")} />
          Refresh
        </Button>
      </div>

      {!token && (
        <div className="rounded-xl border border-border/60 bg-muted/40 p-3 text-xs text-muted-foreground">
          Verify your 6-digit Admin PIN above to inspect account deletion jobs and retention gates.
        </div>
      )}

      {jobsQ.isError && (
        <AdminQueryErrorBanner
          message={jobsQ.error instanceof Error ? jobsQ.error.message : "Could not load deletion jobs."}
          onRetry={() => void jobsQ.refetch()}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Self-Service Gate</div>
          <div className="mt-1 flex items-center gap-1.5 font-bold">
            <AdminStatusBadge
              status={selfServiceEnabled ? "enabled" : "disabled"}
              label={selfServiceEnabled ? "Enabled" : "Disabled (Fail-Closed)"}
              tone={selfServiceEnabled ? "warning" : "neutral"}
            />
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            Env: {gates?.selfServiceEnvEnabled ? "true" : "unset"} · DB:{" "}
            {gates?.dbDeletionEnabled ? "true" : "false"}
          </div>
        </div>

        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Manual Support Gate</div>
          <div className="mt-1 flex items-center gap-1.5 font-bold">
            <AdminStatusBadge
              status={manualEnabled ? "enabled" : "disabled"}
              label={manualEnabled ? "Enabled" : "Disabled (Fail-Closed)"}
              tone={manualEnabled ? "warning" : "neutral"}
            />
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            Env: {gates?.manualEnvEnabled ? "true" : "unset"} · DB:{" "}
            {gates?.dbManualDeletionEnabled ? "true" : "false"}
          </div>
        </div>

        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Retention Durations</div>
          <div className="mt-1 font-bold">
            {gates?.accountingRetentionDays || gates?.abuseEvidenceRetentionDays
              ? "Configured"
              : "Unset (NULL — Awaiting Approval)"}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            Acct: {gates?.accountingRetentionDays ?? "NULL"} · Abuse:{" "}
            {gates?.abuseEvidenceRetentionDays ?? "NULL"}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-border/60 bg-background/40 p-3 text-[11px] space-y-1">
        <div className="flex items-center gap-1.5 font-bold text-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary" /> Proposed Retention Policy (Requires Owner Sign-Off)
        </div>
        <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
          <li>
            <strong>Accounting &amp; Tax Records:</strong> Provisional 7 years (2555 days) aligned with NTAA 2025 assessment-year rules &amp; CAMA 2020 ss.374–375; indefinitely extended whenever <code>legal_hold = true</code>.
          </li>
          <li>
            <strong>Resolved / Dismissed Abuse Evidence:</strong> Provisional 365 days unless <code>legal_hold = true</code>. Pending/reviewing abuse reports keep <code>retention_until = NULL</code>.
          </li>
          <li>
            <strong>Unsettled Payouts &amp; Commissions:</strong> Preserved with <code>retention_until = NULL</code> while status is pending/approved, detached via opaque <code>deleted_account_ref</code>.
          </li>
          <li>
            <strong>Personal PII, Active Sessions, Tokens &amp; Unshared Scans:</strong> Scrubbed immediately upon verified deletion; remaining DM participants retain anonymized conversation history.
          </li>
        </ul>
      </div>

      <div className="space-y-2 rounded-xl border border-border/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold">Verified Manual Deletion Request (support@njikotrade.com)</div>
          {!manualEnabled && (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground">
              <Lock className="h-3 w-3" /> Disabled until owner enables manual gate
            </span>
          )}
        </div>
        {!manualEnabled && (
          <p className="text-[11px] text-muted-foreground">
            Both <code>ACCOUNT_MANUAL_DELETION_ENABLED</code> and database{" "}
            <code>manual_deletion_enabled</code> are disabled. Fulfilling manual requests stays blocked until explicitly authorized.
          </p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <Input
            value={targetUserId}
            onChange={(e) => setTargetUserId(e.target.value)}
            placeholder="Target user UUID"
            disabled={!manualEnabled || manualM.isPending}
            aria-label="Target user UUID for manual deletion"
          />
          <Input
            value={manualReason}
            onChange={(e) => setManualReason(e.target.value)}
            placeholder="Verified support@njikotrade.com ticket / reason"
            disabled={!manualEnabled || manualM.isPending}
            aria-label="Verified manual deletion reason"
          />
        </div>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={!token || !manualEnabled || !validTargetUuid || !validReason || manualM.isPending}
          onClick={() => setConfirmManualOpen(true)}
        >
          {manualM.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
          {manualEnabled ? "Fulfill Verified Manual Deletion" : "Manual Deletion Locked"}
        </Button>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold">Deletion Workflow Jobs &amp; Recovery Queue ({jobs.length})</div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["all", "All"],
                ["failed_recoverable", "Failed Recoverable"],
                ["storage_cleanup", "Storage Cleanup"],
                ["auth_cleanup", "Auth Cleanup"],
                ["completed", "Completed"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setStatusFilter(id)}
                className={cn(
                  "rounded-lg border px-2 py-1 text-[10px] font-semibold transition",
                  statusFilter === id
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border/60 text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {jobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 p-4 text-center text-xs text-muted-foreground">
            {jobsQ.isLoading ? "Loading deletion jobs…" : "No account deletion jobs match this filter."}
          </div>
        ) : (
          <div className="space-y-2">
            {jobs.map((job) => (
              <div
                key={job.user_id}
                className="rounded-xl border border-border/60 bg-background/50 p-3 text-xs space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] font-bold truncate">{job.user_id}</div>
                    <div className="text-[10px] text-muted-foreground font-mono truncate">
                      Ref: {job.deleted_account_ref} · Attempts: {job.attempt_count}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <AdminStatusBadge status={job.status} tone={jobBadgeTone(job.status)} />
                    {job.status !== "completed" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={recoverM.isPending}
                        onClick={() => setConfirmRecoverJob(job)}
                      >
                        Recover Cleanup
                      </Button>
                    )}
                  </div>
                </div>
                {job.last_error && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-[11px] text-destructive">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{job.last_error}</span>
                  </div>
                )}
                {job.status === "completed" && job.completed_at && (
                  <div className="flex items-center gap-1 text-[10px] text-success">
                    <CheckCircle2 className="h-3 w-3" /> Completed {new Date(job.completed_at).toLocaleString()}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <AdminActionConfirmDialog
        open={Boolean(confirmRecoverJob)}
        onOpenChange={(open) => {
          if (!open) setConfirmRecoverJob(null);
        }}
        title="Recover Account Deletion Job"
        targetLabel={confirmRecoverJob?.deleted_account_ref}
        actionDescription={
          confirmRecoverJob
            ? `Retry remaining storage object removal and auth user deletion for ${confirmRecoverJob.user_id}. Financial records and preserved DM history remain untouched.`
            : ""
        }
        confirmLabel="Recover Cleanup"
        pending={recoverM.isPending}
        onConfirm={() => {
          if (confirmRecoverJob) recoverM.mutate(confirmRecoverJob.user_id);
        }}
      />

      <AdminActionConfirmDialog
        open={confirmManualOpen}
        onOpenChange={setConfirmManualOpen}
        title="Confirm Verified Manual Deletion"
        targetLabel={targetUserId.trim()}
        actionDescription={`Scrub personal profile data, revoke active sessions and push tokens, remove unshared scans, and permanently delete Auth user ${targetUserId.trim()}. Financial ledgers, unsettled payouts/commissions, and anonymized DM thread history remain preserved. Reason: "${manualReason.trim()}"`}
        confirmLabel="Fulfill Deletion"
        destructive
        pending={manualM.isPending}
        onConfirm={() => manualM.mutate()}
      />
    </div>
  );
}
