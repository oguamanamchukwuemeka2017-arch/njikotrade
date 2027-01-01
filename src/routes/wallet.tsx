import {
  savePendingPayment,
  readAllPendingPayments,
  clearPendingPayment,
  isFinalFailure,
  describePaymentIntent,
  pendingVerificationLabel,
  type PaymentIntentSummary,
} from "@/lib/pending-payment";
import { trackMetaPurchase } from "@/lib/meta-pixel";
import { track, trackOnce } from "@/lib/track";
import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Zap, ArrowUpRight, ArrowDownLeft, Loader2, ShieldCheck, Info } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { CryptoSubscriptionCheckout } from "@/components/CryptoSubscriptionCheckout";
import { supabase } from "@/integrations/supabase/client";
import { useMyProfile, useSession } from "@/lib/session";
import { verifyTopup, reconcilePendingPayments, syncSubscriptionCredits } from "@/lib/payments.functions";
import { PLAN_LIST, type PlanId } from "@/lib/payments/packs";
import { describeSubscriptionState } from "@/lib/scan-entitlement";
import { MANAGEMENT_SCAN_FEE, TRADE_TYPE_COSTS, WAIT_REVIEW_FEE } from "@/lib/scan-shared";
import { useWalletCurrency } from "@/lib/currency";
import { ShareReferralButton } from "@/components/ShareReferralButton";
import { FollowEarnCard } from "@/components/FollowEarnCard";
import { CreatorEarningsCard } from "@/components/CreatorEarningsCard";
import { PremiumSubscriptionCard } from "@/components/PremiumSubscriptionCard";
import { useMyReferrals, REFERRED_REWARD, REFERRER_REWARD } from "@/lib/referral";
import { cn } from "@/lib/utils";
import { manualSignalEligibility } from "@/lib/creator-tier";

type WalletSearch = { ref?: string; yt?: string };

export const Route = createFileRoute("/wallet")({
  head: () => ({
    meta: [
      { title: "Wallet · NjikoTrade" },
      { name: "description", content: "Manage credits, top up, and track creator rewards on NjikoTrade." },
      { property: "og:title", content: "Wallet · NjikoTrade" },
      { property: "og:description", content: "Manage credits, top up, and track creator rewards on NjikoTrade." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>): WalletSearch => ({
    ...(typeof s.ref === "string" ? { ref: s.ref } : {}),
    ...(typeof s.yt === "string" ? { yt: s.yt } : {}),
  }),
  component: WalletPage,
});

function WalletPage() {
  const session = useSession();
  const navigate = useNavigate();
  const { data: profile, isLoading } = useMyProfile();
  const qc = useQueryClient();
  const { ref, yt } = useSearch({ from: "/wallet" });
  const referralsQ = useMyReferrals();
  const { currency, setCurrency } = useWalletCurrency();
  const [cryptoCheckout, setCryptoCheckout] = useState<PlanId | null>(null);

  const verifyFn = useServerFn(verifyTopup);
  const reconcileFn = useServerFn(reconcilePendingPayments);
  const syncSubFn = useServerFn(syncSubscriptionCredits);
  const syncedSubForRef = useRef<string | null>(null);
  const [intents, setIntents] = useState<PaymentIntentSummary[]>([]);
  const [dismissedRefs, setDismissedRefs] = useState<Record<string, boolean>>({});
  const [checkingPending, setCheckingPending] = useState(false);

  const txQ = useQuery({
    queryKey: ["credit_transactions", session?.user.id],
    enabled: !!session,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("credit_transactions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data ?? [];
    },
  });

  useEffect(() => {
    if (session) track("view_pricing");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user.id]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash !== "#subscription") return;
    const el = document.getElementById("subscription");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [profile?.id]);

  useEffect(() => {
    if (!session?.user.id || !profile) return;
    if (!(profile as any).subscription_plan && !(profile as any).subscription_expires_at) return;
    if (syncedSubForRef.current === session.user.id) return;
    syncedSubForRef.current = session.user.id;
    void syncSubFn({})
      .then((res) => {
        if (res?.refilled || res?.reason === "expired") {
          void qc.invalidateQueries({ queryKey: ["profile", "me"] });
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user.id, (profile as any)?.subscription_plan, (profile as any)?.subscription_expires_at]);

  // Server-backed payment recovery: runs automatically whenever the customer opens
  // Wallet (even hours later or with cleared localStorage) and also handles return ?ref= polling.
  const [verifying, setVerifying] = useState(false);
  const [verifyingRef, setVerifyingRef] = useState<string | null>(null);
  const [checkingRef, setCheckingRef] = useState<string | null>(null);
  const verifyMut = { isPending: verifying || checkingPending };
  const refreshWalletData = () => {
    void qc.invalidateQueries({ queryKey: ["profile", "me"] });
    void qc.invalidateQueries({ queryKey: ["credit_transactions"] });
  };

  const runReconcile = async (opts: { explicitRef?: string | null; bypassCooldown?: boolean; showToast?: boolean } = {}) => {
    if (!session) return null;
    setCheckingPending(true);
    setCheckingRef(opts.explicitRef ?? null);
    try {
      const res = await reconcileFn({
        data: {
          reference: opts.explicitRef ?? null,
          bypassCooldown: opts.bypassCooldown ?? false,
        },
      });
      const recentIntents = (res.recentIntents ?? []) as PaymentIntentSummary[];
      setIntents(recentIntents);
      for (const intent of recentIntents) {
        if (intent.status === "confirmed" || intent.status === "failed" || intent.status === "expired") {
          clearPendingPayment(intent.reference);
        }
      }
      if ((res.confirmedNow ?? []).length > 0) {
        for (const c of res.confirmedNow) {
          if (c.reference) {
            clearPendingPayment(c.reference);
            trackOnce(session.user.id, "purchase_completed", c.reference, {
              reference: c.reference,
              source: c.plan ? "subscription" : "topup",
              currency: c.currency,
            });
            if (c.plan) {
              if (typeof window !== "undefined" && (window.location.search || window.location.hash)) {
                try {
                  window.history.replaceState(null, "", window.location.pathname);
                } catch {
                  /* ignore */
                }
              }
              trackMetaPurchase({
                reference: c.reference,
                planName: c.plan,
                currency: c.currency,
                amount: c.amount,
              });
            }
          }
          toast.success(c.plan ? `${c.plan} activated` : c.credits ? `Top-up successful · +${c.credits} CR` : "Payment confirmed");
        }
        refreshWalletData();
      } else if (opts.showToast) {
        const stillPending = (res.activeIntents ?? []).length > 0;
        toast.message(
          res.transientError
            ? "Korapay check temporarily delayed — your payment is safe and we will retry automatically."
            : stillPending
              ? "Still awaiting bank confirmation from Korapay — please do not pay again."
              : "Payment status updated.",
        );
      }
      return res;
    } catch {
      if (opts.showToast) {
        toast.message("Could not reach Korapay right now — we will retry automatically.");
      }
      return null;
    } finally {
      setCheckingPending(false);
      setCheckingRef(null);
    }
  };

  useEffect(() => {
    if (!session) return;
    const initialHints = readAllPendingPayments();
    const explicitRef = ref || initialHints.subscription || initialHints.topup || null;
    if (ref) navigate({ to: "/wallet", search: {}, replace: true });

    let stopped = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    void runReconcile({ explicitRef, bypassCooldown: !!ref }).then((res) => {
      if (stopped) return;
      const remainingHints = readAllPendingPayments();
      const activeList = (res?.activeIntents ?? []) as PaymentIntentSummary[];
      const recentList = (res?.recentIntents ?? []) as PaymentIntentSummary[];
      const urlIntent = ref ? recentList.find((i) => i.reference === ref) : undefined;
      const urlSettled = Boolean(
        urlIntent && (urlIntent.status === "confirmed" || urlIntent.status === "failed" || urlIntent.status === "expired"),
      );
      const activeHintRef =
        (remainingHints.subscription && activeList.some((i) => i.reference === remainingHints.subscription)
          ? remainingHints.subscription
          : null) ??
        (remainingHints.topup && activeList.some((i) => i.reference === remainingHints.topup)
          ? remainingHints.topup
          : null) ??
        remainingHints.subscription ??
        remainingHints.topup;
      const targetRef =
        (ref && !urlSettled ? ref : null) ||
        activeHintRef ||
        (ref && !urlSettled ? activeList.find((i) => i.provider === "korapay")?.reference : null);
      if (!targetRef) return;
      if (!ref && !remainingHints.subscription && !remainingHints.topup) return; // Avoid background polling loop when user simply revisited hours later; banner + Check button stay visible.

      savePendingPayment(targetRef);
      const finish = () => {
        stopped = true;
        clearPendingPayment(targetRef);
        setVerifying(false);
        setVerifyingRef(null);
        void runReconcile({ bypassCooldown: false });
      };
      const tick = async () => {
        if (stopped) return;
        tries += 1;
        try {
          const v = await verifyFn({ data: { reference: targetRef } });
          if (stopped) return;
          if (v.credited) {
            trackOnce(session.user.id, "purchase_completed", targetRef, {
              reference: targetRef,
              credits: v.credits,
            });
            if (v.plan && targetRef) {
              if (typeof window !== "undefined" && (window.location.search || window.location.hash)) {
                try {
                  window.history.replaceState(null, "", window.location.pathname);
                } catch {
                  /* ignore */
                }
              }
              trackMetaPurchase({
                reference: targetRef,
                planName: v.plan,
                currency: v.currency,
                amount: v.amount,
              });
            }
            toast.success(v.plan ? `${v.plan} activated` : `Top-up successful · +${v.credits} CR`);
            refreshWalletData();
            return finish();
          }
          if (/success|complete|paid|finished|already/i.test(String(v.status))) {
            refreshWalletData();
            return finish();
          }
          if (!v.transient && (isFinalFailure(v.status) || v.intentStatus === "failed" || v.intentStatus === "expired")) {
            track("purchase_failed", { reference: targetRef, status: v.status });
            toast.error(`Payment ${v.status}`);
            return finish();
          }
        } catch {
          /* transient — keep polling */
        }
        if (tries >= 45) {
          setVerifying(false);
          setVerifyingRef(null);
          stopped = true;
          void runReconcile({ bypassCooldown: false });
          if (targetRef.startsWith("ntcrypto_")) {
            toast.message("Crypto payment pending — credits arrive automatically once confirmed on-chain.");
          } else {
            toast.message("Still waiting for your bank — your payment reference is saved safely on your account.");
          }
          return;
        }
        timer = setTimeout(tick, 4000);
      };
      setVerifyingRef(targetRef);
      setVerifying(true);
      timer = setTimeout(tick, 4000);
    });

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      setVerifying(false);
      setVerifyingRef(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, session?.user.id]);

  // Result of the YouTube subscription check (redirect back from Google).
  useEffect(() => {
    if (!yt) return;
    const messages: Record<string, () => void> = {
      ok: () => toast.success("All 4 steps complete · +11 CR"),
      steps: () =>
        toast.message("Subscription verified — complete the other follow steps to unlock 11 CR."),
      nosub: () => toast.error("We couldn't find a subscription on that Google account."),
      claimed: () => toast.message("You already claimed the YouTube reward."),
      device: () => toast.message("This reward was already claimed on this device."),
      unconfigured: () => toast.error("YouTube verification isn't configured yet."),
      error: () => toast.error("YouTube verification failed — please try again."),
    };
    (messages[yt] ?? messages.error)();
    qc.invalidateQueries({ queryKey: ["profile", "me"] });
    qc.invalidateQueries({ queryKey: ["social_task_claims"] });
    qc.invalidateQueries({ queryKey: ["credit_transactions"] });
    navigate({ to: "/wallet", search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yt]);

  if (!session) {
    return (
      <AppShell title="Wallet" subtitle="Sign in to manage credits and see your transactions.">
        <Button variant="hero" size="lg" className="mt-4 w-full" onClick={() => navigate({ to: "/auth" })}>
          Sign in
        </Button>
      </AppShell>
    );
  }
  if (isLoading || !profile) {
    return (
      <AppShell>
        <div className="flex h-40 items-center justify-center text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      </AppShell>
    );
  }

  const followerGoal = 500;
  const progress = Math.round((profile.followers_count / followerGoal) * 100);
  const settledGoal = 30;
  const winRate = Number(profile.win_rate);
  const creatorEligibility = manualSignalEligibility(profile);
  const transactions = txQ.data ?? [];
  const activePendingIntent =
    intents.find((i) => i.kind === "subscription" && (i.status === "pending" || i.status === "confirming")) ?? null;
  const activeTopupIntent =
    intents.find((i) => i.kind !== "subscription" && (i.status === "pending" || i.status === "confirming")) ?? null;
  const pendingHints = readAllPendingPayments();
  const explicitVerifyRef = verifyingRef ?? checkingRef ?? ref ?? null;
  const explicitVerifyIntent = explicitVerifyRef
    ? intents.find((i) => i.reference === explicitVerifyRef) ?? null
    : null;
  const activeVerificationTarget =
    explicitVerifyIntent ??
    explicitVerifyRef ??
    (pendingHints.topup || pendingHints.subscription
      ? pendingHints
      : activePendingIntent && activeTopupIntent
        ? "mixed"
        : activePendingIntent ?? activeTopupIntent);
  const verificationLabel = pendingVerificationLabel(activeVerificationTarget);
  const visibleIntents = intents.filter((i) => {
    if (i.status === "pending" || i.status === "confirming") return true;
    if (dismissedRefs[i.reference]) return false;
    return Date.now() - Date.parse(i.created_at) <= 24 * 60 * 60 * 1000;
  }).slice(0, 3);

  return (
    <AppShell title="Wallet" subtitle="Credits fuel scans, unlocks, and creator rewards.">
      <CryptoSubscriptionCheckout planId={cryptoCheckout} onClose={() => { setCryptoCheckout(null); void qc.invalidateQueries({ queryKey: ["profile", "me"] }); }} />
      <div className="mt-4 rounded-2xl border border-primary/40 bg-[image:var(--gradient-primary)] p-5 text-primary-foreground shadow-[var(--shadow-neon)]">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest opacity-90">
          <Zap className="h-3.5 w-3.5" /> In-app credits
        </div>
        {(() => {
          const matchedPlan = PLAN_LIST.find((p) => p.name === (profile as any).subscription_plan);
          const subState = describeSubscriptionState(profile as any, matchedPlan?.dailyCredits ?? 0);
          const subCr = subState.remainingDailyCredits;
          const purchasedCr = Number((profile as any).purchased_credits ?? 0);
          const subCaption =
            subState.status === "active"
              ? subState.endsBeforeNextRefill
                ? "Final day before expiry · spent first"
                : "Resets 00:00 UTC (01:00 WAT) · spent first"
              : subState.status === "expired"
                ? "Subscription expired · refills stopped"
                : "No active plan · 0 CR";
          return (
            <>
              <div className="mt-2 text-4xl font-black tabular-nums">
                {subState.totalAvailableCredits.toLocaleString()} <span className="text-lg font-bold opacity-80">CR</span>
              </div>
              <div className="mt-1 text-[11px] font-semibold opacity-90">Total available today</div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg bg-black/20 px-2.5 py-2">
                  <div className="opacity-85">
                    {subState.status === "active" && subState.planName
                      ? `${subState.planName} (today)`
                      : "Subscription (today)"}
                  </div>
                  <div className="font-bold tabular-nums">{subCr.toLocaleString()} CR</div>
                  <div className="mt-0.5 text-[10px] opacity-75">{subCaption}</div>
                </div>
                <div className="rounded-lg bg-black/20 px-2.5 py-2">
                  <div className="opacity-85">Permanent wallet</div>
                  <div className="font-bold tabular-nums">{profile.credits.toLocaleString()} CR</div>
                  <div className="mt-0.5 text-[10px] opacity-75">
                    {purchasedCr > 0 ? `${purchasedCr.toLocaleString()} purchased · never expires` : "Never expires"}
                  </div>
                </div>
              </div>
            </>
          );
        })()}
        <div className="mt-2 text-[11px] opacity-85">
          Spend order: Free onboarding scans → Daily Subscription CR → Permanent Wallet CR
        </div>
        <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-black/20 px-2 py-0.5 text-[11px] font-bold">
          Referral credits: {(profile.referral_credits ?? 0).toLocaleString()} CR
        </div>
        <div className="mt-1 text-[10px] opacity-80">Referral credits are scan-only — not withdrawable.</div>
        {verifyMut.isPending && (
          <div className="mt-3 flex items-center gap-2 text-[11px] opacity-90">
            <Loader2 className="h-3 w-3 animate-spin" /> {verificationLabel}
          </div>
        )}
      </div>

      {visibleIntents.map((intent) => {
        const info = describePaymentIntent(intent);
        const isPending = info.tone === "pending";
        const toneClasses =
          info.tone === "confirmed"
            ? "border-success/40 bg-success/10 text-foreground"
            : info.tone === "failed" || info.tone === "expired"
              ? "border-destructive/40 bg-destructive/10 text-foreground"
              : "border-amber-500/40 bg-amber-500/10 text-foreground";
        return (
          <div key={intent.reference} className={cn("mt-3 rounded-2xl border p-4", toneClasses)}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold">{info.title}</div>
                <div className="mt-1 text-xs text-muted-foreground">{info.detail}</div>
                <div className="mt-1.5 text-[10px] text-muted-foreground">
                  Ref: <span className="font-mono">{intent.reference}</span> · Started{" "}
                  {new Date(intent.created_at).toLocaleString()}
                </div>
              </div>
              {isPending ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={checkingPending}
                  onClick={() => void runReconcile({ explicitRef: intent.reference, bypassCooldown: true, showToast: true })}
                  className="shrink-0"
                >
                  {checkingPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Check status"}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDismissedRefs((prev) => ({ ...prev, [intent.reference]: true }))}
                  className="shrink-0 text-xs text-muted-foreground"
                >
                  Dismiss
                </Button>
              )}
            </div>
          </div>
        );
      })}

      <div id="subscription" className="scroll-mt-20">
        <PremiumSubscriptionCard
          className="mt-3"
          activePlan={(profile as any).subscription_plan}
          expiresAt={(profile as any).subscription_expires_at}
          subscriptionCredits={(profile as any).subscription_credits}
          subscriptionDailyCredits={(profile as any).subscription_daily_credits}
          nextRefillAt={(profile as any).subscription_next_refill_at}
          currency={currency}
          onCurrencyChange={setCurrency}
          onCryptoCheckout={setCryptoCheckout}
          pendingPayment={activePendingIntent}
          onPaymentUpdated={() => void runReconcile({ bypassCooldown: false })}
        />
      </div>

      <div className="mt-3 rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-bold text-foreground">
          <Info className="h-4 w-4 text-primary" /> How credits &amp; scan costs work
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
            <div className="text-muted-foreground">Scalp / Binary scan</div>
            <div className="font-bold text-foreground tabular-nums">{TRADE_TYPE_COSTS.Scalp} CR</div>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
            <div className="text-muted-foreground">Trade management</div>
            <div className="font-bold text-foreground tabular-nums">{MANAGEMENT_SCAN_FEE} CR</div>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
            <div className="text-muted-foreground">Single / Swing scan</div>
            <div className="font-bold text-foreground tabular-nums">
              {TRADE_TYPE_COSTS.Single} / {TRADE_TYPE_COSTS.Swing} CR
            </div>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
            <div className="text-muted-foreground">Position scan</div>
            <div className="font-bold text-foreground tabular-nums">{TRADE_TYPE_COSTS.Position} CR</div>
          </div>
        </div>
        <ul className="mt-2.5 space-y-1 text-[11px] leading-relaxed text-muted-foreground">
          <li>• Subscription daily CR resets once per day at 00:00 UTC to your plan allowance (unused daily CR do not stack or carry over).</li>
          <li>• Purchased &amp; earned Wallet CR never expire and stay untouched until daily plan CR run out.</li>
          <li>• Non-actionable WAIT verdicts charge {WAIT_REVIEW_FEE} CR flat and refund the remainder.</li>
        </ul>
      </div>

      <FollowEarnCard className="mt-3" />

      <CreatorEarningsCard className="mt-3" />

      <div className="mt-3 rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-bold">Refer & earn</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              {REFERRER_REWARD} CR for you, {REFERRED_REWARD} CR for them — paid after their first scan.
            </div>
          </div>
        </div>
        <ShareReferralButton handle={profile.handle} className="mt-3 w-full" />

        <div className="mt-3 divide-y divide-border/60 rounded-xl border border-border/60">
          {referralsQ.isLoading ? (
            <div className="flex h-14 items-center justify-center text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : (referralsQ.data ?? []).length === 0 ? (
            <div className="p-4 text-center text-[11px] text-muted-foreground">
              No referrals yet — share your link to start earning.
            </div>
          ) : (
            (referralsQ.data ?? []).map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">@{r.handle}</div>
                  <div className="truncate text-[10px] text-muted-foreground">
                    Joined {new Date(r.created_at).toLocaleDateString()}
                  </div>
                </div>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold",
                    r.status === "paid"
                      ? "bg-success/15 text-success"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {r.status === "paid" ? `Paid +${r.referrer_reward} CR` : "Pending first scan"}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="mt-3 rounded-2xl border border-border/60 bg-card p-4">
        {creatorEligibility.eligible ? (
          <div className="flex items-center gap-2 text-sm font-bold text-success">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            Creator access granted
          </div>
        ) : (
          <>
            <div className="text-sm font-bold">Creator monetization eligibility</div>
            <div className="mt-3 space-y-3">
              <Eligibility label="Followers" value={`${profile.followers_count} / ${followerGoal}`} progress={progress} />
              <Eligibility label="Settled trades" value={`${profile.settled_trades} / ${settledGoal}`} progress={(profile.settled_trades / settledGoal) * 100} />
              <Eligibility label="Win rate" value={`${winRate.toFixed(0)}% (min 55%)`} progress={winRate} ok={winRate >= 55} />
            </div>
          </>
        )}
      </div>

      <h2 className="mt-5 text-sm font-bold">Transactions</h2>
      <div className="mt-2 divide-y divide-border/60 rounded-2xl border border-border/60 bg-card">
        {txQ.isLoading ? (
          <div className="flex h-16 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : transactions.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            No transactions yet.
          </div>
        ) : transactions.map((tx) => {
          const pos = tx.amount > 0;
          return (
            <div key={tx.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-3">
              <div className={cn("grid h-9 w-9 place-items-center rounded-full", pos ? "bg-success/15 text-success" : "bg-muted text-muted-foreground")}>
                {pos ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold capitalize">{tx.type.replace(/_/g, " ")}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {tx.description ?? ""} · {new Date(tx.created_at).toLocaleString()}
                </div>
              </div>
              <div className={cn("text-sm font-black tabular-nums", pos ? "text-success" : "text-foreground")}>
                {pos ? "+" : ""}{tx.amount} CR
              </div>
            </div>
          );
        })}
      </div>
    </AppShell>
  );
}

function Eligibility({ label, value, progress, ok }: { label: string; value: string; progress: number; ok?: boolean }) {
  return (
    <div>
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn("font-bold", ok ? "text-primary" : "text-foreground")}>{value}</span>
      </div>
      <Progress value={Math.min(100, progress)} className="mt-1 h-1.5 bg-muted" />
    </div>
  );
}