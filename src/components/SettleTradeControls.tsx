import { useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, Loader2, Minus, Play, TrendingDown, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { reportTradeOutcome } from "@/lib/settlement.functions";
import { resolveTradeOutcomeDisplay, type FinalUserOutcome, type OutcomeReportAction } from "@/lib/trade-outcomes";
import type { FeedTrade } from "@/lib/feed";
import { cn } from "@/lib/utils";

const ACTION_LABEL: Record<OutcomeReportAction, string> = {
  OPEN: "Still running",
  IN_TRADE: "I'm already on the trade",
  WIN: "Win",
  LOSS: "Loss",
  BE: "Break-even",
  VOID: "Void / Cancelled",
};

/**
 * Creator-only outcome reporting controls rendered on unsettled trade posts.
 * Uses the authenticated `reportTradeOutcome` server function and preserves
 * verified leaderboard statistics isolation.
 */
export function SettleTradeControls({ trade }: { trade: FeedTrade }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<FinalUserOutcome | null>(null);
  const [note, setNote] = useState("");
  const display = resolveTradeOutcomeDisplay(trade);

  const mut = useMutation({
    mutationFn: async ({ action, outcomeNote }: { action: OutcomeReportAction; outcomeNote?: string }) => {
      const res = await reportTradeOutcome({
        data: {
          tradeId: trade.id,
          action,
          note: outcomeNote?.trim() || undefined,
        },
      });
      if (!res.ok) throw new Error(res.reason);
      return res;
    },
    onSuccess: async (res) => {
      setConfirm(null);
      setNote("");
      const label = res.user_outcome
        ? ACTION_LABEL[res.user_outcome]
        : ACTION_LABEL[res.execution_state];
      toast.success(
        res.user_outcome
          ? `Outcome recorded as ${label} (User-reported).`
          : res.execution_state === "IN_TRADE"
            ? "Marked as running — you're on this trade."
            : "Marked as still open — not entered yet.",
      );
      await Promise.all(
        [
          ["feed"],
          ["profile", "myTrades"],
          ["publicProfile", "trades"],
          ["profile", "me"],
        ].map((key) => qc.invalidateQueries({ queryKey: key, refetchType: "all" })),
      );
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Could not update trade outcome";
      toast.error(msg);
    },
  });

  if (display.isFinal) return null;

  const busy = mut.isPending;
  const isInTrade = display.executionState === "IN_TRADE";
  const isStillOpen = display.executionState === "OPEN";

  return (
    <div className="mt-3 rounded-xl border border-border/60 bg-background/50 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          Update trade outcome
        </span>
        <span className="text-[10px] font-semibold text-muted-foreground">
          {isInTrade ? "Status: Running (entered)" : "Status: Still open (not entered)"}
        </span>
      </div>

      {/* Execution-state controls: OPEN vs IN_TRADE */}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        <button
          type="button"
          disabled={busy || isInTrade}
          onClick={() => mut.mutate({ action: "OPEN" })}
          className={cn(
            "flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition disabled:opacity-50",
            isStillOpen
              ? "border-primary/50 bg-primary/10 text-primary"
              : "border-border/60 bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>STILL RUNNING</span>
          <span className="text-[9px] font-medium opacity-80">· not entered</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => mut.mutate({ action: "IN_TRADE" })}
          className={cn(
            "flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition disabled:opacity-50",
            isInTrade
              ? "border-primary bg-primary/15 text-primary"
              : "border-primary/40 bg-card text-foreground hover:border-primary/70",
          )}
        >
          <Play className="h-3.5 w-3.5 shrink-0" />
          <span>I&apos;M ALREADY ON THE TRADE</span>
        </button>
      </div>

      {/* Final user-reported outcome choices */}
      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <OutcomeButton
          label="WIN"
          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
          tone="border-success/50 bg-success/10 text-success"
          disabled={busy}
          onClick={() => setConfirm("WIN")}
        />
        <OutcomeButton
          label="LOSS"
          icon={<TrendingDown className="h-3.5 w-3.5" />}
          tone="border-destructive/50 bg-destructive/10 text-destructive"
          disabled={busy}
          onClick={() => setConfirm("LOSS")}
        />
        <OutcomeButton
          label="BREAK-EVEN"
          icon={<Minus className="h-3.5 w-3.5" />}
          tone="border-border bg-secondary text-secondary-foreground"
          disabled={busy}
          onClick={() => setConfirm("BE")}
        />
        <OutcomeButton
          label="VOID / CANCELLED"
          icon={<XCircle className="h-3.5 w-3.5" />}
          tone="border-warning/50 bg-warning/10 text-warning"
          disabled={busy}
          onClick={() => setConfirm("VOID")}
        />
      </div>
      <p className="mt-2 text-[10px] text-muted-foreground">
        Shown on your post and history as User-reported without altering verified leaderboard metrics.
      </p>

      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setConfirm(null);
            setNote("");
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Report as {confirm ? ACTION_LABEL[confirm] : ""}?</DialogTitle>
            <DialogDescription>
              {trade.pair} {trade.timeframe} · shown on this post as User-reported. Final outcomes
              cannot be overwritten afterward.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note (e.g. closed at TP1)"
            maxLength={300}
            className="h-10 rounded-xl border-border/60 bg-background text-xs"
          />
          <Button
            variant="hero"
            className="w-full"
            disabled={busy}
            onClick={() => confirm && mut.mutate({ action: confirm, outcomeNote: note })}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Confirm {confirm ? ACTION_LABEL[confirm] : ""}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OutcomeButton({
  label,
  icon,
  tone,
  disabled,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  tone: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex min-h-10 items-center justify-center gap-1 rounded-lg border px-2 text-[10px] font-bold transition disabled:opacity-50",
        tone,
      )}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
