import { useRef, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Minus, ShieldCheck, TrendingDown, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { settleTrade } from "@/lib/settlement.functions";
import { prepareChartImage } from "@/lib/image-prep";
import { uploadChartImage } from "@/lib/chart-storage";
import { useSession } from "@/lib/session";
import type { FeedTrade } from "@/lib/feed";
import { cn } from "@/lib/utils";

type Result = "WIN" | "LOSS" | "BE" | "VOID";

const CONFIRM_LABEL: Record<Result, string> = {
  WIN: "Win",
  LOSS: "Loss",
  BE: "Breakeven",
  VOID: "Void",
};

/** Creator-only settlement row shown on an unsettled shared trade. */
export function SettleTradeControls({ trade }: { trade: FeedTrade }) {
  const qc = useQueryClient();
  const session = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const [winOpen, setWinOpen] = useState(false);
  const [confirm, setConfirm] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: async ({ result, file }: { result: Result; file?: File }) => {
      let image_base64: string | undefined;
      let image_mime: string | undefined;
      let proof_path: string | undefined;
      if (result === "WIN") {
        if (!file) throw new Error("A profit screenshot is required.");
        const prepared = await prepareChartImage(file);
        image_base64 = prepared.base64;
        image_mime = prepared.mime;
        if (session?.user.id) {
          proof_path = (await uploadChartImage(session.user.id, prepared.base64, prepared.mime)) ?? undefined;
        }
      }
      const res = await settleTrade({
        data: { tradeId: trade.id, result, image_base64, image_mime, proof_path },
      });
      if (!res.ok) throw new Error(res.reason);
      return res;
    },
    onSuccess: async (res) => {
      setError(null);
      setWinOpen(false);
      setConfirm(null);
      toast.success(
        res.result === "WIN"
          ? "Win verified and settled — your stats are updated."
          : `Settled as ${CONFIRM_LABEL[res.result as Result]}.`,
      );
      // refetchType "all" so cached-but-inactive views (profile list, feed,
      // leaderboard) already hold the settled badge when the user switches tab.
      await Promise.all(
        [
          ["feed"],
          ["profile", "myTrades"],
          ["profile", "me"],
          ["profiles", "top"],
          ["leaderboard"],
        ].map((key) => qc.invalidateQueries({ queryKey: key, refetchType: "all" })),
      );
      // Stats tiles must be correct the instant the dialog closes, even though
      // queries default to refetchOnMount: false.
      await qc.refetchQueries({ queryKey: ["profile", "me"], type: "all" });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Settlement failed";
      setError(msg);
      toast.error(msg);
    },
  });

  const busy = mut.isPending;

  return (
    <div className="mt-3 rounded-xl border border-border/60 bg-background/50 p-3">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        Settle this trade
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        <SettleButton
          label="Win"
          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
          tone="border-success/50 bg-success/10 text-success"
          disabled={busy}
          onClick={() => { setError(null); setWinOpen(true); }}
        />
        <SettleButton
          label="Loss"
          icon={<TrendingDown className="h-3.5 w-3.5" />}
          tone="border-destructive/50 bg-destructive/10 text-destructive"
          disabled={busy}
          onClick={() => { setError(null); setConfirm("LOSS"); }}
        />
        <SettleButton
          label="BE"
          icon={<Minus className="h-3.5 w-3.5" />}
          tone="border-border bg-secondary text-secondary-foreground"
          disabled={busy}
          onClick={() => { setError(null); setConfirm("BE"); }}
        />
        <SettleButton
          label="Void"
          icon={<XCircle className="h-3.5 w-3.5" />}
          tone="border-warning/50 bg-warning/10 text-warning"
          disabled={busy}
          onClick={() => { setError(null); setConfirm("VOID"); }}
        />
      </div>
      <p className="mt-2 text-[10px] text-muted-foreground">
        Wins need a profit screenshot — only verified wins count toward your stats.
      </p>

      {/* Loss / BE / Void — single confirm, no proof */}
      <Dialog open={confirm !== null} onOpenChange={(v) => !v && setConfirm(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Settle as {confirm ? CONFIRM_LABEL[confirm] : ""}?</DialogTitle>
            <DialogDescription>
              {trade.pair} {trade.timeframe} · this updates your public stats and notifies everyone holding this setup.
            </DialogDescription>
          </DialogHeader>
          <Button
            variant="hero"
            className="w-full"
            disabled={busy}
            onClick={() => confirm && mut.mutate({ result: confirm })}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Confirm {confirm ? CONFIRM_LABEL[confirm] : ""}
          </Button>
        </DialogContent>
      </Dialog>

      {/* Win — screenshot verification */}
      <Dialog open={winOpen} onOpenChange={(v) => !v && setWinOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Verify your win</DialogTitle>
            <DialogDescription>
              Upload a screenshot showing the closed profit for {trade.pair}. NjikoAI checks the pair,
              direction and profit before the win counts.
            </DialogDescription>
          </DialogHeader>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) mut.mutate({ result: "WIN", file });
            }}
          />
          <Button variant="hero" className="w-full" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {busy ? "Verifying screenshot…" : "Upload profit screenshot"}
          </Button>
          {error && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive">
              {error}
            </p>
          )}
          <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <ShieldCheck className="h-3 w-3" /> Unverified wins are never added to your win rate.
          </p>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SettleButton({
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
        "flex min-h-10 items-center justify-center gap-1 rounded-lg border text-[11px] font-bold transition disabled:opacity-50",
        tone,
      )}
    >
      {icon}
      {label}
    </button>
  );
}
