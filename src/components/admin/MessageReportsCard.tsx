import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Flag, Loader2, Lock, ShieldAlert, ShieldOff, X } from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { adminSetCreatorFlags } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import type { DmParticipantProfile, DmReportCategory, DmReportStatus } from "@/lib/dm";
import {
  adminGetDmReportEvidence,
  adminListDmReports,
  adminResolveDmReport,
} from "@/lib/dm.functions";
import type { AdminDmReportListItem } from "@/lib/dm.server";
import { cn } from "@/lib/utils";

const CATEGORY_LABEL: Record<DmReportCategory, string> = {
  spam: "Spam",
  scam_fraud: "Scam / Fraud",
  harassment: "Harassment",
  impersonation: "Impersonation",
  other: "Other",
};

const STATUS_BADGE: Record<DmReportStatus, { label: string; cls: string }> = {
  pending: {
    label: "Pending",
    cls: "border-warning/40 bg-warning/10 text-warning",
  },
  reviewing: {
    label: "Reviewing",
    cls: "border-primary/40 bg-primary/10 text-primary",
  },
  resolved_action: {
    label: "Resolved · Action",
    cls: "border-success/40 bg-success/10 text-success",
  },
  dismissed: {
    label: "Dismissed",
    cls: "border-border/60 bg-secondary text-muted-foreground",
  },
};

type EvidenceResponse = {
  report: {
    id: string;
    reporter_id: string;
    reported_user_id: string;
    thread_id: string;
    message_id: string | null;
    category: DmReportCategory;
    details: string | null;
    message_excerpt: string | null;
    status: DmReportStatus;
    created_at: string;
  };
  context_messages: Array<{
    id: string;
    sender_id: string;
    body: string;
    referenced_trade_id: string | null;
    created_at: string;
  }>;
  participant_profiles?: Record<string, DmParticipantProfile>;
};

export function MessageReportsCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [statusFilter, setStatusFilter] = useState<"all" | DmReportStatus>("pending");
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);
  const [evidenceByReport, setEvidenceByReport] = useState<Record<string, EvidenceResponse>>({});
  const [loadingEvidenceId, setLoadingEvidenceId] = useState<string | null>(null);
  const [noteByReport, setNoteByReport] = useState<Record<string, string>>({});
  const [pendingRestrict, setPendingRestrict] = useState<{
    userId: string;
    handle: string;
    reportId: string;
  } | null>(null);

  const reportsQ = useQuery({
    queryKey: ["admin", "dm-reports", statusFilter, token],
    queryFn: async () => {
      try {
        return (await adminListDmReports({
          data: {
            stepUpToken: token ?? undefined,
            status: statusFilter,
            limit: 50,
          },
        })) as AdminDmReportListItem[];
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const resolveMut = useMutation({
    mutationFn: async (vars: {
      reportId: string;
      status: "reviewing" | "resolved_action" | "dismissed";
      resolutionNote?: string;
    }) =>
      adminResolveDmReport({
        data: {
          stepUpToken: token ?? undefined,
          reportId: vars.reportId,
          status: vars.status,
          resolutionNote: vars.resolutionNote,
        },
      }),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: ["admin", "dm-reports"] });
      void qc.invalidateQueries({ queryKey: ["admin", "audit-logs"] });
      toast.success(`Report marked ${vars.status.replace("_", " ")}`);
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not update report status");
    },
  });

  const restrictCreatorMut = useMutation({
    mutationFn: async (userId: string) =>
      adminSetCreatorFlags({
        data: {
          stepUpToken: token ?? undefined,
          userId,
          creatorAccess: false,
        },
      }),
    onSuccess: () => {
      setPendingRestrict(null);
      void qc.invalidateQueries({ queryKey: ["admin", "dm-reports"] });
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      void qc.invalidateQueries({ queryKey: ["admin", "audit-logs"] });
      toast.success("Creator posting access revoked for reported account");
    },
    onError: (e: unknown) => {
      setPendingRestrict(null);
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not apply account restriction");
    },
  });

  const handleInspectEvidence = async (reportId: string) => {
    if (expandedReportId === reportId && evidenceByReport[reportId]) {
      setExpandedReportId(null);
      return;
    }
    setLoadingEvidenceId(reportId);
    try {
      const res = (await adminGetDmReportEvidence({
        data: {
          stepUpToken: token ?? undefined,
          reportId,
        },
      })) as EvidenceResponse | null;
      if (res && res.report) {
        setEvidenceByReport((prev) => ({ ...prev, [reportId]: res }));
        setExpandedReportId(reportId);
        void qc.invalidateQueries({ queryKey: ["admin", "audit-logs"] });
      }
    } catch (e) {
      if (!handleStepUpError(e)) {
        toast.error(e instanceof Error ? e.message : "Could not load report evidence");
      }
    } finally {
      setLoadingEvidenceId(null);
    }
  };

  const reports = reportsQ.data ?? [];

  return (
    <div className="space-y-3 rounded-2xl border border-border/60 bg-card p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-sm font-bold text-foreground">
            <Flag className="h-4 w-4 text-primary" />
            Community Safety · Message Reports
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Scoped strictly to submitted abuse reports. Every evidence read and resolution is PIN-gated and written to Admin Audit History.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
          <Lock className="h-3 w-3" />
          PIN Step-Up Audited
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter message reports">
        {(
          [
            { id: "pending", label: "Pending" },
            { id: "reviewing", label: "Reviewing" },
            { id: "resolved_action", label: "Resolved" },
            { id: "dismissed", label: "Dismissed" },
            { id: "all", label: "All" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={statusFilter === tab.id}
            onClick={() => setStatusFilter(tab.id)}
            className={cn(
              "rounded-full border px-3 py-1 text-[11px] font-semibold transition",
              statusFilter === tab.id
                ? "border-primary/60 bg-primary/15 text-primary"
                : "border-border/60 bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {reportsQ.isLoading && (
        <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading message reports…
        </div>
      )}

      {reportsQ.isError && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          {reportsQ.error instanceof Error
            ? reportsQ.error.message
            : "Unlock Admin PIN to inspect reported messages."}
        </div>
      )}

      {!reportsQ.isLoading && !reportsQ.isError && reports.length === 0 && (
        <div className="rounded-xl border border-border/50 bg-background/40 p-4 text-center text-xs text-muted-foreground">
          No message reports match the selected status filter.
        </div>
      )}

      <div className="space-y-3">
        {reports.map((rep) => {
          const badge = STATUS_BADGE[rep.status] ?? STATUS_BADGE.pending;
          const reporterLabel = rep.reporter_profile?.handle
            ? `@${rep.reporter_profile.handle}`
            : `${rep.reporter_id.slice(0, 8)}…`;
          const reportedLabel = rep.reported_profile?.handle
            ? `@${rep.reported_profile.handle}`
            : `${rep.reported_user_id.slice(0, 8)}…`;
          const evidence = evidenceByReport[rep.id];
          const isExpanded = expandedReportId === rep.id && Boolean(evidence);
          const noteValue = noteByReport[rep.id] ?? rep.resolution_note ?? "";

          return (
            <div
              key={rep.id}
              className="space-y-2.5 rounded-xl border border-border/60 bg-background/50 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] font-bold text-destructive">
                    {CATEGORY_LABEL[rep.category] ?? rep.category}
                  </span>
                  <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-bold", badge.cls)}>
                    {badge.label}
                  </span>
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {new Date(rep.created_at).toLocaleString()}
                </span>
              </div>

              <div className="grid gap-1 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-muted-foreground">Reported account: </span>
                  <span className="font-semibold text-foreground">{reportedLabel}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">Reporter: </span>
                  <span className="font-semibold text-foreground">{reporterLabel}</span>
                </div>
              </div>

              {rep.message_excerpt && (
                <div className="rounded-lg border border-border/50 bg-card p-2 text-xs">
                  <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Reported excerpt
                  </div>
                  <p className="whitespace-pre-wrap break-words text-foreground">{rep.message_excerpt}</p>
                </div>
              )}

              {rep.details && (
                <div className="text-[11px] text-muted-foreground">
                  <span className="font-semibold text-foreground">Reporter details: </span>
                  {rep.details}
                </div>
              )}

              {rep.reviewed_at && (
                <div className="text-[10px] text-muted-foreground">
                  Last reviewed {new Date(rep.reviewed_at).toLocaleString()}
                  {rep.resolution_note ? ` · "${rep.resolution_note}"` : ""}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingEvidenceId === rep.id}
                  onClick={() => void handleInspectEvidence(rep.id)}
                  className="h-8 gap-1 text-[11px]"
                >
                  {loadingEvidenceId === rep.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                  {isExpanded ? "Hide evidence" : "Inspect evidence"}
                </Button>

                {rep.reported_creator_access && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={restrictCreatorMut.isPending}
                    onClick={() =>
                      setPendingRestrict({
                        userId: rep.reported_user_id,
                        handle: reportedLabel,
                        reportId: rep.id,
                      })
                    }
                    className="h-8 gap-1 border-destructive/40 text-[11px] text-destructive hover:bg-destructive/10"
                  >
                    <ShieldOff className="h-3.5 w-3.5" />
                    Revoke creator posting
                  </Button>
                )}
              </div>

              {isExpanded && evidence && (
                <div className="space-y-2 rounded-xl border border-primary/30 bg-card p-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-primary">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Audited Context Window (up to 10 messages around report)
                  </div>
                  {evidence.context_messages.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      No additional messages recorded in this report context window.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {evidence.context_messages.map((m) => {
                        const senderProfile = evidence.participant_profiles?.[m.sender_id];
                        const who = senderProfile?.handle
                          ? `@${senderProfile.handle}`
                          : `${m.sender_id.slice(0, 8)}…`;
                        const isTargetMsg = m.id === evidence.report.message_id;
                        return (
                          <div
                            key={m.id}
                            className={cn(
                              "rounded-lg border px-2.5 py-1.5 text-xs",
                              isTargetMsg
                                ? "border-destructive/50 bg-destructive/10"
                                : "border-border/50 bg-background/60",
                            )}
                          >
                            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                              <span className="font-semibold text-foreground">
                                {who}
                                {isTargetMsg ? " · Reported message" : ""}
                              </span>
                              <span>{new Date(m.created_at).toLocaleString()}</span>
                            </div>
                            <p className="mt-0.5 whitespace-pre-wrap break-words text-foreground">
                              {m.body}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="space-y-2 border-t border-border/50 pt-2">
                    <Textarea
                      value={noteValue}
                      maxLength={500}
                      rows={2}
                      placeholder="Moderation note (max 500 characters)…"
                      aria-label={`Moderation note for report ${rep.id}`}
                      onChange={(e) =>
                        setNoteByReport((prev) => ({ ...prev, [rep.id]: e.target.value }))
                      }
                      className="text-xs"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={resolveMut.isPending}
                        onClick={() =>
                          resolveMut.mutate({
                            reportId: rep.id,
                            status: "reviewing",
                            resolutionNote: noteValue.trim() || undefined,
                          })
                        }
                        className="h-8 text-[11px]"
                      >
                        Mark Reviewing
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="hero"
                        disabled={resolveMut.isPending}
                        onClick={() =>
                          resolveMut.mutate({
                            reportId: rep.id,
                            status: "resolved_action",
                            resolutionNote: noteValue.trim() || undefined,
                          })
                        }
                        className="h-8 gap-1 text-[11px]"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Resolve · Action Taken
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={resolveMut.isPending}
                        onClick={() =>
                          resolveMut.mutate({
                            reportId: rep.id,
                            status: "dismissed",
                            resolutionNote: noteValue.trim() || undefined,
                          })
                        }
                        className="h-8 gap-1 text-[11px] text-muted-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                        Dismiss
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <AdminActionConfirmDialog
        open={Boolean(pendingRestrict)}
        onOpenChange={(open) => {
          if (!open) setPendingRestrict(null);
        }}
        title="Revoke creator posting access?"
        targetLabel={pendingRestrict?.handle}
        actionDescription={
          pendingRestrict
            ? `This revokes manual creator posting access for ${pendingRestrict.handle} using existing account restriction controls and logs the change in Admin Audit History.`
            : ""
        }
        confirmLabel="Revoke posting access"
        destructive
        pending={restrictCreatorMut.isPending}
        onConfirm={() => {
          if (pendingRestrict) restrictCreatorMut.mutate(pendingRestrict.userId);
        }}
      />
    </div>
  );
}
