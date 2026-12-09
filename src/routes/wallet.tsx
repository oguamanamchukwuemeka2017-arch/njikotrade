import { savePendingPayment, readPendingPayment, clearPendingPayment, isFinalFailure } from "@/lib/pending-payment";
import { track } from "@/lib/track";
import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Zap, ArrowUpRight, ArrowDownLeft, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { CryptoSubscriptionCheckout } from "@/components/CryptoSubscriptionCheckout";
import { supabase } from "@/integrations/supabase/client";
import { useMyProfile, useSession } from "@/lib/session";
import { verifyTopup } from "@/lib/payments.functions";
import { type PlanId } from "@/lib/payments/packs";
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

  // Pending checkout: taken from the return URL or remembered locally when the
  // user left for a bank transfer. Polled every 4s until credited or failed.
  const [verifying, setVerifying] = useState(false);
  const verifyMut = { isPending: verifying };
  useEffect(() => {
    if (!session) return;
    const reference = ref || readPendingPayment();
    if (ref) navigate({ to: "/wallet", search: {}, replace: true });
    if (!reference) return;
    savePendingPayment(reference);
    let stopped = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
      qc.invalidateQueries({ queryKey: ["credit_transactions"] });
    };
    const finish = () => { stopped = true; clearPendingPayment(); setVerifying(false); };
    const tick = async () => {
      if (stopped) return;
      tries += 1;
      try {
        const res = await verifyFn({ data: { reference } });
        if (stopped) return;
        if (res.credited) {
          track("purchase_completed", { reference, credits: res.credits });
          toast.success(res.plan ? `${res.plan} activated` : `Top-up successful · +${res.credits} CR`);
          refresh();
          return finish();
        }
        if (/success|complete|paid|finished|already/i.test(String(res.status))) {
          refresh(); // already credited (e.g. by the webhook)
          return finish();
        }
        if (isFinalFailure(res.status)) {
          track("purchase_failed", { reference, status: res.status });
          toast.error(`Payment ${res.status}`);
          return finish();
        }
      } catch {
        /* transient — keep polling */
      }
      if (tries >= 45) {
        setVerifying(false);
        stopped = true;
        if (reference.startsWith("ntcrypto_")) {
          toast.message("Crypto payment pending — credits arrive automatically once confirmed on-chain.");
        } else {
          toast.message("Still waiting for your bank — we'll keep checking next time you open Wallet.");
        }
        return;
      }
      timer = setTimeout(tick, 4000);
    };
    setVerifying(true);
    void tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); setVerifying(false); };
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

  return (
    <AppShell title="Wallet" subtitle="Credits fuel scans, unlocks, and creator rewards.">
      <CryptoSubscriptionCheckout planId={cryptoCheckout} onClose={() => { setCryptoCheckout(null); void qc.invalidateQueries({ queryKey: ["profile", "me"] }); }} />
      <div className="mt-4 rounded-2xl border border-primary/40 bg-[image:var(--gradient-primary)] p-5 text-primary-foreground shadow-[var(--shadow-neon)]">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest opacity-90">
          <Zap className="h-3.5 w-3.5" /> In-app credits
        </div>
        {(() => {
          const subActive = !!(profile as any).subscription_expires_at && new Date((profile as any).subscription_expires_at) > new Date();
          const subCr = subActive ? Number((profile as any).subscription_credits ?? 0) : 0;
          return (
            <>
              <div className="mt-2 text-4xl font-black tabular-nums">
                {(profile.credits + subCr).toLocaleString()} <span className="text-lg font-bold opacity-80">CR</span>
              </div>
              <div className="mt-1 text-[11px] font-semibold opacity-90">Total balance</div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg bg-black/20 px-2 py-1.5">
                  <div className="opacity-80">Subscription</div>
                  <div className="font-bold tabular-nums">{subCr.toLocaleString()} CR</div>
                </div>
                <div className="rounded-lg bg-black/20 px-2 py-1.5">
                  <div className="opacity-80">Wallet</div>
                  <div className="font-bold tabular-nums">{profile.credits.toLocaleString()} CR</div>
                </div>
              </div>
            </>
          );
        })()}
        <div className="mt-2 text-[11px] opacity-80">1 CR ≈ ₦0.1 · used for scans, unlocks, tips</div>
        <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-black/20 px-2 py-0.5 text-[11px] font-bold">
          Referral credits: {(profile.referral_credits ?? 0).toLocaleString()} CR
        </div>
        <div className="mt-1 text-[10px] opacity-80">Referral credits are scan-only — not withdrawable.</div>
        {verifyMut.isPending && (
          <div className="mt-3 flex items-center gap-2 text-[11px] opacity-90">
            <Loader2 className="h-3 w-3 animate-spin" /> Verifying top-up…
          </div>
        )}
      </div>

      <PremiumSubscriptionCard
        className="mt-3"
        activePlan={(profile as any).subscription_plan}
        expiresAt={(profile as any).subscription_expires_at}
        subscriptionCredits={(profile as any).subscription_credits}
        currency={currency}
        onCurrencyChange={setCurrency}
        onCryptoCheckout={setCryptoCheckout}
      />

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