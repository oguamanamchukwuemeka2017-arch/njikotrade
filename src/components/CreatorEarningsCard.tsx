import { useState } from "react";
import { Banknote, Loader2, Lock, Clock } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useMyProfile, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const MIN_PAYOUT_NGN = 1000;

type Payout = {
  id: string;
  amount_ngn: number;
  status: string;
  payout_details: string;
  admin_note: string | null;
  requested_at: string;
  paid_at: string | null;
};

/** Friendly wording for the errors the payout RPC can raise. */
const PAYOUT_ERRORS: Record<string, string> = {
  payouts_not_enabled: "Payouts aren't enabled on your account yet.",
  insufficient_balance: "That's more than your available earnings.",
  payout_already_pending: "You already have a withdrawal waiting for review.",
  minimum_payout_1000: `Minimum withdrawal is ₦${MIN_PAYOUT_NGN.toLocaleString()}.`,
  payout_details_required: "Add the account details we should pay into.",
};

export function useMyPayouts() {
  const session = useSession();
  return useQuery({
    queryKey: ["creator_payouts", session?.user.id],
    enabled: !!session,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("creator_payouts")
        .select("id,amount_ngn,status,payout_details,admin_note,requested_at,paid_at")
        .order("requested_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data ?? []) as Payout[];
    },
  });
}

/** Creator earnings balance + manual withdrawal request flow. */
export function CreatorEarningsCard({ className }: { className?: string }) {
  const qc = useQueryClient();
  const { data: profile } = useMyProfile();
  const payoutsQ = useMyPayouts();
  const [amount, setAmount] = useState("");
  const [details, setDetails] = useState("");
  const [open, setOpen] = useState(false);

  const available = Number(profile?.cash_ngn ?? 0);
  const lifetime = Number((profile as { creator_earnings_ngn?: number } | undefined)?.creator_earnings_ngn ?? 0);
  const approved = (profile as { payout_approved?: boolean } | undefined)?.payout_approved === true;
  const pending = (payoutsQ.data ?? []).find((p) => p.status === "pending");

  const request = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("request_payout", {
        _amount_ngn: Math.round(Number(amount) || 0),
        _details: details.trim(),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Withdrawal requested — pending review");
      setAmount("");
      setDetails("");
      setOpen(false);
      qc.invalidateQueries({ queryKey: ["creator_payouts"] });
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "";
      const key = Object.keys(PAYOUT_ERRORS).find((k) => msg.includes(k));
      toast.error(key ? PAYOUT_ERRORS[key] : "Could not request the withdrawal");
    },
  });

  const valid = Number(amount) >= MIN_PAYOUT_NGN && Number(amount) <= available && details.trim().length >= 6;

  return (
    <div className={cn("rounded-2xl border border-border/60 bg-card p-4", className)}>
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
        <Banknote className="h-3.5 w-3.5" /> Creator earnings
      </div>
      <div className="mt-1 flex items-end justify-between gap-2">
        <div className="text-2xl font-black tabular-nums">₦{available.toLocaleString()}</div>
        {approved ? (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-bold text-success">
            Payouts enabled
          </span>
        ) : (
          <span className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">
            <Lock className="h-3 w-3" /> Payouts pending approval
          </span>
        )}
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        Earned ₦{lifetime.toLocaleString()} in total. You only earn when someone unlocks your signal with
        credits they bought — free, trial and referral credits never pay out.
      </p>

      {pending ? (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] font-bold text-warning">
          <Clock className="h-3.5 w-3.5" />
          Withdrawal requested — pending review · ₦{pending.amount_ngn.toLocaleString()}
        </div>
      ) : approved ? (
        open ? (
          <div className="mt-3 space-y-2">
            <Input
              inputMode="numeric"
              placeholder={`Amount in ₦ (min ${MIN_PAYOUT_NGN.toLocaleString()})`}
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))}
            />
            <Input
              placeholder="Bank name, account number, account name"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={200}
            />
            <div className="flex gap-2">
              <Button
                variant="hero"
                size="sm"
                className="flex-1 rounded-full"
                disabled={!valid || request.isPending}
                onClick={() => request.mutate()}
              >
                {request.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Request withdrawal
              </Button>
              <Button variant="ghost" size="sm" className="rounded-full" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="neon"
            size="sm"
            className="mt-3 w-full rounded-full"
            disabled={available < MIN_PAYOUT_NGN}
            onClick={() => setOpen(true)}
          >
            {available < MIN_PAYOUT_NGN
              ? `Withdraw at ₦${MIN_PAYOUT_NGN.toLocaleString()}`
              : "Withdraw"}
          </Button>
        )
      ) : (
        <p className="mt-3 text-[11px] text-muted-foreground">
          An admin reviews and enables payouts before your first withdrawal.
        </p>
      )}

      {(payoutsQ.data ?? []).length > 0 && (
        <div className="mt-3 divide-y divide-border/60 rounded-xl border border-border/60">
          {(payoutsQ.data ?? []).map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3 p-2.5">
              <div className="min-w-0">
                <div className="text-[12px] font-bold tabular-nums">₦{p.amount_ngn.toLocaleString()}</div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {new Date(p.paid_at ?? p.requested_at).toLocaleDateString()}
                  {p.admin_note ? ` · ${p.admin_note}` : ""}
                </div>
              </div>
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold capitalize",
                  p.status === "paid"
                    ? "bg-success/15 text-success"
                    : p.status === "rejected"
                      ? "bg-destructive/15 text-destructive"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {p.status === "pending" ? "Pending review" : p.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
