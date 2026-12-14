import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { adminListUnresolvedTrades, flagUnresolvedTradesAdmin } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

export type UnresolvedTradeRow = {
  id: string;
  handle: string;
  pair: string;
  timeframe: string;
  trade_type: string;
  created_at: string;
  resolution_deadline_at: string | null;
  unresolved_at: string | null;
};

/**
 * Read-only list of unresolved community trades (`Community` section).
 * Does NOT run `flag_unresolved_trades()` automatically on render; admins can
 * invoke an explicit sweep via confirmation when needed.
 */
export function UnresolvedTradesCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [confirmSweep, setConfirmSweep] = useState(false);

  const unresolvedQ = useQuery({
    queryKey: ["admin", "unresolved", token],
    queryFn: async () => {
      try {
        const data = await adminListUnresolvedTrades({
          data: { stepUpToken: token ?? undefined },
        });
        return (data as UnresolvedTradeRow[]) ?? [];
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const runSweep = useMutation({
    mutationFn: async () => {
      const count = await flagUnresolvedTradesAdmin({
        data: { stepUpToken: token ?? undefined },
      });
      return Number(count ?? 0);
    },
    onSuccess: (count) => {
      setConfirmSweep(false);
      toast.success(
        count > 0
          ? `Flagged ${count} overdue trade${count === 1 ? "" : "s"} as unresolved`
          : "No newly overdue trades to flag",
      );
      void qc.invalidateQueries({ queryKey: ["admin", "unresolved"] });
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: (e: unknown) => {
      setConfirmSweep(false);
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Sweep failed");
    },
  });

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-bold">
          <AlertTriangle className="h-4 w-4 text-warning" /> Unresolved trades
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-7 rounded-full text-[11px]"
          disabled={runSweep.isPending}
          onClick={() => setConfirmSweep(true)}
        >
          {runSweep.isPending ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          Run sweep
        </Button>
      </div>
      <div className="mt-1 text-[11px] text-muted-foreground">
        Past their review deadline with no Win / Loss / BE reported. Opening this view is read-only and does
        not mutate records automatically.
      </div>
      <div className="mt-3 space-y-2">
        {unresolvedQ.isLoading && (
          <div className="flex h-12 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}
        {unresolvedQ.data?.length === 0 && (
          <div className="text-[11px] text-muted-foreground">Nothing unresolved right now.</div>
        )}
        {(unresolvedQ.data ?? []).map((t) => (
          <div
            key={t.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3"
          >
            <div className="min-w-0">
              <div className="truncate text-[12px] font-bold">
                {t.pair} · {t.timeframe}
              </div>
              <div className="truncate text-[10px] text-muted-foreground">
                @{t.handle} · posted {new Date(t.created_at).toLocaleString()}
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold text-warning">
              Unresolved
            </span>
          </div>
        ))}
      </div>

      <AdminActionConfirmDialog
        open={confirmSweep}
        onOpenChange={setConfirmSweep}
        title="Run unresolved trade sweep?"
        targetLabel="Overdue unsettled trades"
        actionDescription="Flags settled-deadline-expired trades without a reported outcome as Unresolved and updates profile unresolved counters."
        confirmLabel="Run sweep"
        pending={runSweep.isPending}
        onConfirm={() => runSweep.mutate()}
      />
    </div>
  );
}
