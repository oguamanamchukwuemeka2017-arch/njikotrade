import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { QRCodeSVG } from "qrcode.react";
import { Copy, Loader2, RefreshCw, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { createBlockBeeSubscription, getBlockBeeStatus } from "@/lib/blockbee.functions";
import { SUBSCRIPTION_PLANS, type PlanId } from "@/lib/payments/packs";
import { trackMetaInitiateCheckout, trackMetaPurchase } from "@/lib/meta-pixel";
import { trackOnce } from "@/lib/track";
import { useSession } from "@/lib/session";

/** Direct BEP-20 USDT payment (BlockBee) — same flow for every plan. */
export function CryptoSubscriptionCheckout({ planId, onClose }: { planId: PlanId | null; onClose: () => void }) {
  const session = useSession();
  const createFn = useServerFn(createBlockBeeSubscription);
  const statusFn = useServerFn(getBlockBeeStatus);
  const qc = useQueryClient();
  const create = useMutation({ mutationFn: (plan: PlanId) => createFn({ data: { plan } }) });
  const started = useRef<PlanId | null>(null);
  useEffect(() => {
    if (!planId) { started.current = null; create.reset(); return; }
    if (started.current === planId) return;
    started.current = planId;
    create.mutate(planId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId]);
  const deposit = create.data;
  const plan = planId ? SUBSCRIPTION_PLANS[planId] : null;
  const status = useQuery({
    queryKey: ["blockbee-status", deposit?.reference],
    queryFn: () => statusFn({ data: { reference: deposit!.reference } }),
    enabled: Boolean(planId && deposit),
    refetchInterval: (q) => (q.state.data?.activated ? false : 8_000),
    retry: false,
  });
  const activated = Boolean(status.data?.activated);
  useEffect(() => {
    if (!deposit?.reference || !plan) return;
    trackOnce(session?.user?.id, "checkout_initiated", deposit.reference, {
      plan: plan.id,
      source: "subscription",
      currency: "USDT",
    });
    trackMetaInitiateCheckout({
      reference: deposit.reference,
      planId: plan.id,
      currency: "USDT",
      amount: plan.usd,
    });
  }, [session?.user?.id, deposit?.reference, plan]);
  useEffect(() => {
    if (!activated || !deposit) return;
    trackOnce(session?.user?.id, "purchase_completed", deposit.reference, {
      reference: deposit.reference,
      source: "subscription",
      currency: "USDT",
    });
    if (plan) {
      trackMetaPurchase({
        reference: deposit.reference,
        planId: plan.id,
        planName: plan.name,
        currency: "USDT",
        amount: plan.usd,
      });
    }
    void qc.invalidateQueries({ queryKey: ["profile", "me"] });
    void qc.invalidateQueries({ queryKey: ["credit_transactions"] });
  }, [activated, deposit, plan, qc]);
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); toast.success("Copied"); }
    catch { toast.error("Couldn't copy. Select and copy the value instead."); }
  };
  return (
    <Dialog open={Boolean(planId)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-lg p-5">
        <DialogHeader className="pr-6">
          <DialogTitle>{plan?.name} · Pay with USDT</DialogTitle>
          <DialogDescription>{plan?.usd.toFixed(2)} USDT · BEP-20 (BNB Smart Chain)</DialogDescription>
        </DialogHeader>
        {create.isPending && <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" />Generating your BEP-20 deposit address…</div>}
        {create.error && <div role="alert" className="space-y-3 text-sm"><p className="text-destructive">{create.error instanceof Error ? create.error.message : "Couldn't create the payment."}</p><Button variant="outline" onClick={() => planId && create.mutate(planId)}><RefreshCw className="mr-2 h-4 w-4" />Retry</Button></div>}
        {deposit && <>
          <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
            <div className="min-w-0"><div className="text-xs text-muted-foreground">Exact amount to send</div><div className="break-all text-2xl font-bold tabular-nums">{deposit.amount} <span className="text-sm">USDT</span></div></div>
            <Button variant="ghost" size="icon" aria-label="Copy USDT amount" onClick={() => copy(deposit.amount)}><Copy className="h-4 w-4" /></Button>
          </div>
          {!activated && <div className="flex justify-center rounded-md bg-foreground p-4"><QRCodeSVG value={deposit.address} size={180} bgColor="transparent" fgColor="var(--background)" title="USDT deposit address QR code" /></div>}
          <div><div className="mb-1 text-xs font-semibold">{deposit.network} deposit address</div><div className="flex items-start gap-2 rounded-md border border-border p-3"><code className="min-w-0 flex-1 select-all break-all text-xs">{deposit.address}</code><Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label="Copy deposit address" onClick={() => copy(deposit.address)}><Copy className="h-4 w-4" /></Button></div></div>
          <p className="text-xs text-muted-foreground">Send only USDT on BEP-20 (BNB Smart Chain) to this address. Send the full amount after any withdrawal fees — your plan activates automatically after on-chain confirmation.</p>
          <div role="status" className="flex items-center gap-2 text-sm font-semibold">{activated ? <CheckCircle2 className="h-4 w-4 text-primary" /> : <Loader2 className="h-4 w-4 animate-spin" />}{activated ? "Subscription activated · wallet updated" : "Awaiting payment confirmation"}</div>
          {status.error && <p role="alert" className="text-xs text-destructive">Unable to refresh payment status. Your payment can still confirm automatically.</p>}
          <Button variant={activated ? "hero" : "outline"} onClick={() => (activated ? onClose() : void status.refetch())} disabled={status.isFetching}>{activated ? "Done" : "Refresh payment status"}</Button>
        </>}
      </DialogContent>
    </Dialog>
  );
}
