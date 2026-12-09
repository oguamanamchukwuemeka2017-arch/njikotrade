import { useRef, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, ShieldCheck, Upload, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { markPendingTriggered } from "@/lib/pending.functions";
import { prepareChartImage } from "@/lib/image-prep";
import { uploadChartImage } from "@/lib/chart-storage";
import { useSession } from "@/lib/session";
import type { FeedTrade } from "@/lib/feed";

/**
 * Creator-only: promoting a pending card to live moves money-adjacent state
 * (viewers already paid), so it takes the same screenshot-verification path as
 * win settlement. Self-reporting stays possible but is labelled on the card.
 */
export function MarkTriggeredControls({ trade }: { trade: FeedTrade }) {
  const qc = useQueryClient();
  const session = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: async ({ file, selfReported }: { file?: File; selfReported?: boolean }) => {
      let image_base64: string | undefined;
      let image_mime: string | undefined;
      let proof_path: string | undefined;
      if (file) {
        const prepared = await prepareChartImage(file);
        image_base64 = prepared.base64;
        image_mime = prepared.mime;
        if (session?.user.id) {
          proof_path =
            (await uploadChartImage(session.user.id, prepared.base64, prepared.mime)) ?? undefined;
        }
      }
      const res = await markPendingTriggered({
        data: { trade_id: trade.id, image_base64, image_mime, proof_path, self_reported: selfReported },
      });
      if (!res.ok) throw new Error(res.reason);
      return res;
    },
    onSuccess: (res) => {
      setError(null);
      setOpen(false);
      toast.success(
        res.verified
          ? "Fill verified — card is now live."
          : "Marked as live — shown to viewers as self-reported.",
      );
      qc.invalidateQueries({ queryKey: ["feed"] });
      qc.invalidateQueries({ queryKey: ["profile"] });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Could not update this setup";
      setError(msg);
      toast.error(msg);
    },
  });

  const busy = mut.isPending;

  return (
    <>
      <Button variant="secondary" className="mt-3 w-full" onClick={() => { setError(null); setOpen(true); }}>
        <Zap className="h-3.5 w-3.5" />
        Price hit my entry — mark as live
      </Button>

      <Dialog open={open} onOpenChange={(v) => !v && !busy && setOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Verify the fill</DialogTitle>
            <DialogDescription>
              Upload a screenshot of the open position on {trade.pair} at your order price. NjikoAI
              checks the pair, direction and fill price before this counts as confirmed.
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
              if (file) mut.mutate({ file });
            }}
          />
          <Button variant="hero" className="w-full" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {busy ? "Verifying screenshot…" : "Upload fill screenshot"}
          </Button>
          <Button
            variant="ghost"
            className="w-full text-xs"
            disabled={busy}
            onClick={() => mut.mutate({ selfReported: true })}
          >
            Mark as live without proof (shown as self-reported)
          </Button>
          {error && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive">
              {error}
            </p>
          )}
          <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <ShieldCheck className="h-3 w-3" /> Unverified triggers are labelled publicly on the card.
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
