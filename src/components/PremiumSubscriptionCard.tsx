import { clearPendingPayment, savePendingPayment, type PaymentIntentSummary } from "@/lib/pending-payment";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePaymentFlags } from "@/lib/payment-flags";
import { Check, Crown, Loader2, Zap } from "lucide-react";
import { toast } from "sonner";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { initSubscription } from "@/lib/payments.functions";
import { PLAN_LIST, formatPlanPrice, getPlanSavings, type Currency, type PlanId } from "@/lib/payments/packs";
import { trackMetaInitiateCheckout, trackMetaPurchase } from "@/lib/meta-pixel";
import { describeSubscriptionState } from "@/lib/scan-entitlement";
import { track } from "@/lib/track";
import { cn } from "@/lib/utils";

const BENEFITS = [
  "Daily CR Allowance (Spent first before permanent Wallet CR)",
  "Resets daily at 00:00 UTC (no stacking or rollover)",
  "Fast Trade Journal Verification",
  "Priority Server Response Queue",
  "Direct Access to All Scanning Frameworks",
];

const FOOTER: Record<Currency, string> = {
  NGN: "Paid once per period via Korapay — no automatic renewal.",
  USD: "Secure top-ups via Paystack (USD) — no automatic renewal.",
  USDT: "Paid directly in USDT on BEP-20 (BNB Smart Chain) — your plan activates after on-chain confirmation.",
};

export function PremiumSubscriptionCard({
  className,
  activePlan,
  expiresAt,
  subscriptionCredits,
  subscriptionDailyCredits,
  nextRefillAt,
  currency,
  onCurrencyChange,
  onCryptoCheckout,
  pendingPayment,
  onPaymentUpdated,
}: {
  currency: Currency;
  onCurrencyChange: (c: Currency) => void;
  onCryptoCheckout: (plan: PlanId) => void;
  className?: string;
  activePlan?: string | null;
  expiresAt?: string | null;
  subscriptionCredits?: number;
  subscriptionDailyCredits?: number;
  nextRefillAt?: string | null;
  pendingPayment?: PaymentIntentSummary | null;
  onPaymentUpdated?: () => void;
}) {
  const [selected, setSelected] = useState<PlanId>("monthly");
  const plan = PLAN_LIST.find((p) => p.id === selected) ?? PLAN_LIST[0];
  const subscribeFn = useServerFn(initSubscription);
  const qc = useQueryClient();
  const { data: flags } = usePaymentFlags();
  const enabled = (["NGN", "USD", "USDT"] as const).filter((c) => c === "NGN" || (c === "USD" ? flags?.usd_enabled !== false : flags?.usdt_enabled !== false));
  useEffect(() => { if (flags && !enabled.includes(currency as never)) onCurrencyChange("NGN"); }, [flags, currency]); // eslint-disable-line react-hooks/exhaustive-deps
  const matchedActivePlan = PLAN_LIST.find((p) => p.name === activePlan);
  const subState = describeSubscriptionState(
    {
      subscription_plan: activePlan ?? null,
      subscription_expires_at: expiresAt ?? null,
      subscription_credits: subscriptionCredits ?? 0,
      subscription_daily_credits: subscriptionDailyCredits ?? 0,
      subscription_next_refill_at: nextRefillAt ?? null,
    },
    matchedActivePlan?.dailyCredits ?? 0,
  );
  const effectiveDailyLimit = subState.dailyAllowance;
  const selectedSavings = getPlanSavings(plan, currency);
  const hasBlockingPending = currency === "NGN" && !!pendingPayment && (pendingPayment.status === "pending" || pendingPayment.status === "confirming");

  const mut = useMutation({
    mutationFn: async () => {
      track("checkout_initiated", { plan: selected, source: "subscription", currency });
      return subscribeFn({ data: { plan: selected, currency } });
    },
    onSuccess: (res) => {
      if (res.alreadyConfirmed) {
        clearPendingPayment("subscription");
        if (res.plan && res.reference) {
          trackMetaPurchase({
            reference: res.reference,
            planId: selected,
            planName: res.plan,
            currency,
            amount: currency === "NGN" ? plan.naira : plan.usd,
          });
        }
        toast.success(`${res.plan ?? plan.name} confirmed & activated`);
        void qc.invalidateQueries({ queryKey: ["profile", "me"] });
        void qc.invalidateQueries({ queryKey: ["credit_transactions"] });
        onPaymentUpdated?.();
        return;
      }
      if (res.authorization_url) {
        if (res.reference) {
          trackMetaInitiateCheckout({
            reference: res.reference,
            planId: selected,
            currency,
            amount: currency === "NGN" ? plan.naira : plan.usd,
          });
        }
        savePendingPayment(res.reference, "subscription");
        window.location.href = res.authorization_url;
      }
    },
    onError: (e) => {
      track("purchase_failed", { stage: "init", plan: selected });
      toast.error(e instanceof Error ? e.message : "Subscription checkout failed");
      onPaymentUpdated?.();
    },
  });

  return (
    <div className={cn("rounded-2xl border border-border/60 bg-card p-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Crown className="h-4 w-4 text-primary" /> Premium Subscription
        </div>
        <div role="group" aria-label="Currency" className="flex rounded-full border border-border/60 p-0.5 text-[11px] font-bold">
          {enabled.map((c) => (
            <Button
              variant="ghost"
              key={c}
              onClick={() => onCurrencyChange(c)}
              aria-pressed={currency === c}
              className={cn(
                "h-auto rounded-full px-2.5 py-1 text-[11px] transition-colors",
                currency === c ? "bg-primary text-primary-foreground" : "text-muted-foreground",
              )}
            >
              {c === "NGN" ? "₦ NGN" : c === "USD" ? "$ USD" : "₮ USDT"}
            </Button>
          ))}
        </div>
      </div>
      {subState.status === "active" ? (
        <div className="mt-2 rounded-xl border border-primary/40 bg-primary/10 p-3 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-primary">{subState.planName} active</span>
            {effectiveDailyLimit > 0 && (
              <span className="font-bold tabular-nums text-foreground">
                {subState.remainingDailyCredits.toLocaleString()} / {effectiveDailyLimit.toLocaleString()} CR today
              </span>
            )}
          </div>
          <div className="mt-1 text-muted-foreground">
            {effectiveDailyLimit > 0
              ? `Resets to ${effectiveDailyLimit.toLocaleString()} CR daily at 00:00 UTC (01:00 WAT)`
              : "Resets daily at 00:00 UTC (01:00 WAT)"}
            {subState.hasNextRefillBeforeExpiry && subState.nextRefillLabel
              ? ` · next refill ${subState.nextRefillLabel}`
              : subState.endsBeforeNextRefill
                ? " · final day before expiry"
                : ""}
            {subState.expiresLabel ? ` · expires ${subState.expiresLabel}` : ""}
          </div>
        </div>
      ) : subState.status === "expired" ? (
        <div className="mt-2 rounded-xl border border-border/60 bg-muted/40 p-3 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-foreground">
              {subState.planName ? `${subState.planName} expired` : "Subscription expired"}
            </span>
            <span className="font-semibold tabular-nums text-muted-foreground">0 CR active</span>
          </div>
          <div className="mt-1 text-muted-foreground">
            {subState.expiresLabel ? `Ended ${subState.expiresLabel}. ` : ""}
            Daily refills stopped — your permanent Wallet CR remain unaffected.
          </div>
        </div>
      ) : (
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          Daily plan CR reset at 00:00 UTC (01:00 WAT) and are spent before your permanent Wallet CR.
        </div>
      )}

      <div role="group" aria-label="Subscription plans" className="mt-3 grid grid-cols-3 gap-2">
        {PLAN_LIST.map((p) => {
          const planSavings = getPlanSavings(p, currency);
          return (
            <Button
              variant="ghost"
              key={p.id}
              onClick={() => setSelected(p.id)}
              aria-pressed={selected === p.id}
              className={cn(
                "relative h-auto min-h-28 min-w-0 items-start justify-end whitespace-normal rounded-xl border p-2 text-left transition-colors flex-col",
                selected === p.id
                  ? "border-primary bg-primary/10 shadow-[var(--shadow-neon)]"
                  : "border-border/60 bg-card opacity-80 hover:opacity-100",
              )}
            >
              {p.badge && (
                <span className="mb-1 self-start rounded-full bg-primary/15 px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wide text-primary">
                  {p.badge}
                </span>
              )}
              <span className="text-xs font-bold">{p.name}</span>
              <span className="mt-0.5 text-[10px] font-bold leading-tight text-foreground">
                {formatPlanPrice(p, currency)}
              </span>
              <span className="mt-1 text-[10px] font-semibold text-primary">
                {p.dailyCredits.toLocaleString()} CR/day
              </span>
              {planSavings && (
                <span className="mt-1 text-[9px] font-bold text-success">
                  {planSavings.shortBadge}
                </span>
              )}
            </Button>
          );
        })}
      </div>

      <div className="mt-3 rounded-xl border border-border/60 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary">
            <Zap className="h-3 w-3" /> {plan.dailyCredits.toLocaleString()} CR DAILY
          </div>
          {selectedSavings && (
            <div className="inline-flex items-center rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-bold text-success">
              {selectedSavings.shortBadge}
            </div>
          )}
        </div>
        <div className="mt-2 text-sm font-black">
          {formatPlanPrice(plan, currency)}
        </div>
        {selectedSavings && (
          <div className="mt-0.5 text-[11px] font-semibold text-success">
            {selectedSavings.detailLabel}
          </div>
        )}
        <ul className="mt-2 space-y-1.5">
          {BENEFITS.map((b) => (
            <li key={b} className="flex items-start gap-2 text-[11px]">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" /> {b}
            </li>
          ))}
        </ul>
      </div>

        <Button variant="hero" size="lg" className="mt-3 w-full" disabled={mut.isPending || hasBlockingPending} onClick={() => {
          if (currency === "USDT") {
            track("checkout_initiated", { plan: selected, source: "subscription", currency });
            onCryptoCheckout(selected);
          } else mut.mutate();
        }}>
          {mut.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : hasBlockingPending ? (
            "Payment verification in progress…"
          ) : (
            "🚀 Subscribe Now"
          )}
        </Button>
      {hasBlockingPending && (
        <p className="mt-1.5 text-center text-[10px] font-semibold text-amber-400">
          Your existing transfer is still being verified — please do not pay again.
        </p>
      )}
      <p className="mt-2 text-center text-[10px] text-muted-foreground">
        {FOOTER[currency]}
      </p>
    </div>
  );
}
