import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { History, Lock, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { BackupRecoveryCard } from "@/components/admin/BackupRecoveryCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  adminListUsers,
  getAdminStepUpStatus,
  grantAdminRole,
  listAdminAuditLogs,
  type AdminAuditLogEntry,
  type AdminAuditOutcome,
} from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { cn } from "@/lib/utils";

type AdminUserLookupRow = {
  id: string;
  handle: string;
  display_name: string | null;
};

function outcomeBadgeClass(outcome: AdminAuditOutcome): string {
  if (outcome === "success") {
    return "border-success/40 bg-success/10 text-success";
  }
  if (outcome === "denied") {
    return "border-warning/40 bg-warning/10 text-warning";
  }
  return "border-destructive/40 bg-destructive/10 text-destructive";
}

function formatAuditMetadata(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata || Object.keys(metadata).length === 0) return null;
  try {
    return JSON.stringify(metadata);
  } catch {
    return null;
  }
}

/**
 * Security & Settings section (`ADMIN_SECTIONS` -> `security`):
 * - Relocates `grant_admin_role` (`Make admin`) into a dedicated security view with ADM-2B confirmation.
 * - Documents the server-enforced 6-digit Admin PIN step-up authorization (`AdminPinGate`).
 * - Displays recent read-only `admin_audit_logs` entries.
 */
export function SecuritySettingsSection() {
  const { token, handleStepUpError } = useAdminStepUp();
  const [search, setSearch] = useState("");
  const [pendingTarget, setPendingTarget] = useState<{ id: string; handle: string } | null>(null);
  const inFlightRef = useRef(false);

  const usersQ = useQuery({
    queryKey: ["admin", "security-user-lookup", search, token],
    queryFn: async () => {
      try {
        const data = await adminListUsers({
          data: {
            stepUpToken: token ?? undefined,
            search: search.trim() || undefined,
            limit: 20,
          },
        });
        return (data as AdminUserLookupRow[]) ?? [];
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const stepUpStatusQ = useQuery({
    queryKey: ["admin", "pin-configured"],
    queryFn: () => getAdminStepUpStatus({ data: undefined }),
  });

  const auditLogsQ = useQuery({
    queryKey: ["admin", "audit-logs", token],
    queryFn: async () => {
      try {
        const data = await listAdminAuditLogs({
          data: {
            stepUpToken: token ?? undefined,
            limit: 30,
          },
        });
        return (data as AdminAuditLogEntry[]) ?? [];
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const makeAdmin = useMutation({
    mutationFn: async (userId: string) => {
      await grantAdminRole({
        data: {
          stepUpToken: token ?? undefined,
          userId,
        },
      });
    },
    onSuccess: () => toast.success("Admin role granted"),
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not grant admin role");
    },
    onSettled: () => {
      inFlightRef.current = false;
      setPendingTarget(null);
    },
  });

  const confirmGrant = () => {
    if (!pendingTarget || inFlightRef.current || makeAdmin.isPending) return;
    inFlightRef.current = true;
    makeAdmin.mutate(pendingTarget.id);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-bold">
          <ShieldCheck className="h-4 w-4 text-primary" /> Administrator grant controls
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          Grant the admin role by searching for an existing user handle. Requires explicit confirmation, an active
          server-verified step-up token, and is authorized server-side by <code className="font-mono">grant_admin_role</code>.
        </div>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user by @handle…"
            className="h-9 rounded-xl bg-background pl-9"
          />
        </div>

        <div className="mt-3 space-y-2">
          {usersQ.isLoading && <div className="text-xs text-muted-foreground">Loading accounts…</div>}
          {!usersQ.isLoading && (usersQ.data?.length ?? 0) === 0 && (
            <div className="text-xs text-muted-foreground">No matching users.</div>
          )}
          {(usersQ.data ?? []).map((u) => (
            <div
              key={u.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-bold">@{u.handle}</div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {u.display_name ?? "—"} · <span className="font-mono">{u.id}</span>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 rounded-full text-[11px]"
                disabled={makeAdmin.isPending}
                onClick={() => !makeAdmin.isPending && setPendingTarget({ id: u.id, handle: u.handle })}
              >
                Make admin
              </Button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Lock className="h-4 w-4 text-primary" /> Admin PIN &amp; step-up authorization
        </div>
        <div className="mt-2 space-y-2 text-[11px] leading-relaxed text-muted-foreground">
          <div>
            Status:{" "}
            <span className="font-semibold text-foreground">
              {stepUpStatusQ.isLoading
                ? "Checking…"
                : stepUpStatusQ.data?.hasPin
                  ? "6-digit Admin PIN configured"
                  : "Not set yet"}
            </span>
          </div>
          <p>
            Admin mutations and sensitive configuration reads require a{" "}
            <span className="font-semibold text-foreground">server-enforced expiring step-up authorization</span>{" "}
            (15-minute TTL) bound to your authenticated session and verified via{" "}
            <code className="font-mono">admin_stepup_sessions</code>. Step-up tokens are held strictly in memory
            with no <code className="font-mono">sessionStorage</code> trust, and failed PIN attempts are rate-limited
            with temporary lockout.
          </p>
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-bold">
          <History className="h-4 w-4 text-primary" /> Admin audit history
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          Read-only log of recent privileged admin actions, step-up events, and sanitized metadata.
        </div>

        <div className="mt-3 space-y-2">
          {auditLogsQ.isLoading && <div className="text-xs text-muted-foreground">Loading audit history…</div>}
          {!auditLogsQ.isLoading && (auditLogsQ.data?.length ?? 0) === 0 && (
            <div className="text-xs text-muted-foreground">No audit entries recorded yet.</div>
          )}
          {(auditLogsQ.data ?? []).map((entry) => {
            const metaText = formatAuditMetadata(entry.metadata);
            return (
              <div
                key={entry.id}
                className="rounded-xl border border-border/60 bg-background/40 px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] font-bold text-foreground">
                      {entry.action}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {entry.resource_type}
                      {entry.resource_id ? ` · ${entry.resource_id}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase",
                        outcomeBadgeClass(entry.outcome),
                      )}
                    >
                      {entry.outcome}
                    </span>
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      {new Date(entry.created_at).toLocaleString()}
                    </span>
                  </div>
                </div>
                {metaText && (
                  <div className="mt-1.5 truncate rounded-lg bg-background/70 px-2 py-1 font-mono text-[10px] text-muted-foreground">
                    {metaText}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <AdminActionConfirmDialog
        open={pendingTarget !== null}
        onOpenChange={(open) => {
          if (!open && !inFlightRef.current && !makeAdmin.isPending) setPendingTarget(null);
        }}
        title="Grant admin role?"
        targetLabel={pendingTarget ? `@${pendingTarget.handle} (${pendingTarget.id})` : undefined}
        actionDescription="Grants full admin privileges to this account via grant_admin_role."
        confirmLabel="Grant admin role"
        destructive
        pending={makeAdmin.isPending}
        onConfirm={confirmGrant}
      />

      <BackupRecoveryCard />
    </div>
  );
}
