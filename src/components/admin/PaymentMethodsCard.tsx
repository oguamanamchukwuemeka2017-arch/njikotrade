import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { savePaymentMethodFlags } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { PAYMENT_FLAGS_KEY, usePaymentFlags, type PaymentFlags } from "@/lib/payment-flags";

/** Admin: turn USD and USDT checkout on or off for everyone. */
export function PaymentMethodsCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const { data } = usePaymentFlags();
  const save = useMutation({
    mutationFn: async (patch: Partial<PaymentFlags>) => {
      await savePaymentMethodFlags({
        data: {
          stepUpToken: token ?? undefined,
          patch,
        },
      });
    },
    onSuccess: () => { toast.success("Payment methods updated"); void qc.invalidateQueries({ queryKey: PAYMENT_FLAGS_KEY }); },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not update payment methods");
    },
  });
  const rows: { key: keyof PaymentFlags; label: string; hint: string }[] = [
    { key: "usd_enabled", label: "USD Payment", hint: "Paystack card checkout in dollars" },
    { key: "usdt_enabled", label: "USDT Payment", hint: "Crypto checkout and USDT wallet deposits" },
  ];
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-sm font-bold">Payment methods</div>
      <div className="text-[11px] text-muted-foreground">Turned-off methods disappear from the Wallet right away. NGN is always on.</div>
      <div className="mt-3 space-y-3">
        {rows.map((r) => (
          <div key={r.key} className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[12px] font-semibold">{r.label}</div>
              <div className="text-[10px] text-muted-foreground">{r.hint}</div>
            </div>
            <Switch checked={data?.[r.key] ?? true} disabled={!data || save.isPending} aria-label={`Toggle ${r.label}`} onCheckedChange={(v) => save.mutate({ [r.key]: v })} />
          </div>
        ))}
      </div>
    </div>
  );
}
