import { clearPendingPayment, savePendingPayment } from "@/lib/pending-payment";
import { track } from "@/lib/track";
import { useEffect, useState } from "react";
import { Loader2, Zap } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { initTopup } from "@/lib/payments.functions";
import { MICRO_PACK, formatNaira } from "@/lib/payments/packs";
import { registerTopUpHost, type TopUpRequest } from "@/lib/topup-sheet";

/** Zero-credit paywall: instant micro top-up without leaving the flow. */
export function TopUpSheet() {
  const [req, setReq] = useState<TopUpRequest | null>(null);
  const initFn = useServerFn(initTopup);
  const qc = useQueryClient();

  useEffect(() => {
    registerTopUpHost((r) => setReq(r));
    return () => registerTopUpHost(null);
  }, []);

  const pay = useMutation({
    mutationFn: async () => {
      track("checkout_initiated", { credits: MICRO_PACK.credits, source: "topup_sheet" });
      return initFn({ data: { credits: MICRO_PACK.credits } });
    },
    onSuccess: (res) => {
      if (res.alreadyConfirmed) {
        clearPendingPayment("topup");
        void qc.invalidateQueries({ queryKey: ["profile", "me"] });
        void qc.invalidateQueries({ queryKey: ["credit_transactions"] });
        toast.success(res.credits ? `Top-up confirmed · +${res.credits} CR` : "Payment confirmed!");
        setReq(null);
        return;
      }
      if (res.authorization_url) {
        savePendingPayment(res.reference, "topup");
        window.location.href = res.authorization_url;
      }
    },
    onError: (e) => {
      track("purchase_failed", { stage: "init" });
      toast.error(e instanceof Error ? e.message : "Checkout failed");
    },
  });

  return (
    <Sheet open={!!req} onOpenChange={(o) => !o && setReq(null)}>
      <SheetContent side="bottom" className="rounded-t-3xl border-border/60">
        <SheetHeader className="text-left">
          <SheetTitle>Out of credits</SheetTitle>
          <SheetDescription>
            {req?.reason ??
              (req?.needed
                ? `You need ${req.needed} CR to continue.`
                : "Recharge instantly and pick up right where you left off.")}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 rounded-2xl border border-primary/50 bg-card p-4">
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-primary">
            <Zap className="h-3 w-3" /> {MICRO_PACK.tag} pack
          </div>
          <div className="mt-1 flex items-end justify-between">
            <div>
              <div className="text-3xl font-black tabular-nums">
                {MICRO_PACK.credits.toLocaleString()}
              </div>
              <div className="text-[11px] text-muted-foreground">credits</div>
            </div>
            <div className="text-xl font-bold">{formatNaira(MICRO_PACK.naira)}</div>
          </div>
        </div>

        <Button
          className="mt-4 w-full"
          disabled={pay.isPending}
          onClick={() => pay.mutate()}
        >
          {pay.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Pay with Korapay
        </Button>
        <button
          className="mt-2 w-full py-2 text-xs text-muted-foreground"
          onClick={() => setReq(null)}
        >
          Not now
        </button>
      </SheetContent>
    </Sheet>
  );
}
