import { useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Gift, Loader2, Lock, PenLine, Settings, ShieldCheck } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { TradeCard } from "@/components/TradeCard";
import { Button } from "@/components/ui/button";
import { CommunitySection } from "@/components/CommunityLinks";
import { supabase } from "@/integrations/supabase/client";
import { useSession, useMyProfile } from "@/lib/session";
import { avatarFor } from "@/lib/mock";
import {
  FEED_TRADE_COLUMNS,
  fetchCreatorOutcomeBreakdown,
  useTraderAccountabilityBatch,
  type FeedTrade,
} from "@/lib/feed";
import { AccountabilityBadgePill } from "@/components/AccountabilityBadgePill";
import { AccountabilityStatsCard } from "@/components/AccountabilityStatsCard";
import { OfficialVerifiedBadge } from "@/components/OfficialVerifiedBadge";
import { ManualSignalSheet } from "@/components/ManualSignalSheet";
import { UnreportedSetupsSection } from "@/components/UnreportedSetupsSection";
import { manualSignalEligibility, manualSignalTier } from "@/lib/creator-tier";
import { revokeAdminStepUp } from "@/lib/admin-security.functions";

export const Route = createFileRoute("/profile")({
  head: () => ({
    meta: [
      { title: "Profile · NjikoTrade" },
      { name: "description", content: "Your NjikoTrade profile — stats, shared trades, and settings." },
      { property: "og:title", content: "Profile · NjikoTrade" },
      { property: "og:description", content: "Your NjikoTrade profile — stats, shared trades, and settings." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Profile,
});

function Profile() {
  const session = useSession();
  const navigate = useNavigate();
  const { data: profile, isLoading } = useMyProfile();
  const accountabilityQ = useTraderAccountabilityBatch(profile?.id ? [profile.id] : []);
  const accountability = profile?.id ? accountabilityQ.data?.get(profile.id) : undefined;
  const breakdownQ = useQuery({
    queryKey: ["creator", "outcome-breakdown", profile?.id],
    enabled: !!profile?.id,
    staleTime: 60_000,
    queryFn: () => fetchCreatorOutcomeBreakdown(profile!.id),
  });
  const breakdown = breakdownQ.data;
  const [signalOpen, setSignalOpen] = useState(false);
  // Shared and private trades are fetched separately: a single limited query over
  // all trades let a busy scanner's private scans push shared posts past the cutoff.
  const myTradesQ = useQuery({
    queryKey: ["profile", "myTrades", session?.user.id],
    enabled: !!session,
    queryFn: async () => {
      const base = () =>
        supabase
          .from("trades")
          .select(`${FEED_TRADE_COLUMNS},shared`)
          .eq("user_id", session!.user.id)
          .order("created_at", { ascending: false })
          .limit(50);
      const [sharedRes, privateRes] = await Promise.all([
        base().eq("shared", true),
        base().eq("shared", false),
      ]);
      if (sharedRes.error) throw sharedRes.error;
      if (privateRes.error) throw privateRes.error;
      return {
        shared: (sharedRes.data ?? []) as (FeedTrade & { shared: boolean })[],
        private: (privateRes.data ?? []) as (FeedTrade & { shared: boolean })[],
      };
    },
  });

  if (!session) {
    return (
      <AppShell title="Profile" subtitle="Sign in to see your stats and shared trades.">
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

  const handle = `@${profile.handle}`;
  const avatar = profile.avatar_url || avatarFor(profile.handle);
  const myTrades = myTradesQ.data?.shared ?? [];
  const privateTrades = myTradesQ.data?.private ?? [];
  const settled = Number(profile.settled_trades) || 0;
  const unresolved = Number((profile as { unresolved_trades?: number }).unresolved_trades ?? 0) || 0;
  const wins = Math.round((Number(profile.win_rate) / 100) * settled);
  const eligibility = manualSignalEligibility(profile);
  const tier = manualSignalTier(profile);
  return (
    <AppShell>
      <div className="mt-1 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4">
        <img src={avatar} alt="" className="h-16 w-16 shrink-0 rounded-2xl border border-border/60" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h1 className="truncate text-xl font-black">{handle}</h1>
            {(profile as { is_official?: boolean }).is_official ? (
              <OfficialVerifiedBadge showLabel />
            ) : (
              <ShieldCheck className="h-4 w-4 shrink-0 text-primary" />
            )}
            <AccountabilityBadgePill
              badge={accountability?.badge}
              reportingPct={accountability?.reportingPct}
            />
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {profile.display_name || "Trader"} · {new Date(profile.created_at).toLocaleDateString(undefined, { month: "short", year: "numeric" })}
          </div>
        </div>
        <Link to="/settings" className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border/60 bg-card text-muted-foreground">
          <Settings className="h-4 w-4" />
        </Link>
      </div>

      <div className="mt-4 grid grid-cols-4 divide-x divide-border/60 rounded-2xl border border-border/60 bg-card py-3 text-center">
        {[
          ["Settled", settled],
          ["Unresolved", unresolved],
          ["Followers", profile.followers_count],
          ["Following", profile.following_count],
        ].map(([k, v]) => (
          <div key={k as string}>
            <div
              className={`text-base font-black tabular-nums ${k === "Unresolved" && Number(v) > 0 ? "text-warning" : ""}`}
            >
              {v}
            </div>
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{k}</div>
          </div>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        {[
          {
            k: "Win rate",
            v: settled >= 10 ? `${Number(profile.win_rate).toFixed(0)}%` : "—",
            sub:
              settled === 0
                ? "no settled trades"
                : settled < 10
                  ? `not enough yet (${settled}/10 eligible)`
                  : `${wins}/${settled} eligible wins`,
            tone: "text-success",
          },
          {
            k: "ROI",
            v:
              breakdown?.roi_reliability === "excluded_invalid_risk"
                ? "Excluded"
                : `${Number(profile.roi).toFixed(1)}%`,
            sub:
              breakdown?.roi_reliability === "excluded_invalid_risk"
                ? `Invalid risk (${breakdown.stored_risk_per_trade_pct ?? "?"}%) · Est @ 1%: ${breakdown.normalized_1pct_roi_pct >= 0 ? "+" : ""}${Number(breakdown.normalized_1pct_roi_pct).toFixed(1)}%`
                : breakdown?.roi_reliability === "default_unconfigured"
                  ? "Assumed 1% risk"
                  : undefined,
            tone:
              breakdown?.roi_reliability === "excluded_invalid_risk"
                ? "text-warning"
                : Number(profile.roi) >= 0
                  ? "text-success"
                  : "text-destructive",
          },
          { k: "Max DD", v: `${Number(profile.max_drawdown).toFixed(1)}%`, tone: "text-destructive" },
        ].map((s) => (
          <div key={s.k} className="rounded-2xl border border-border/60 bg-card p-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{s.k}</div>
            <div className={`mt-1 text-lg font-black tabular-nums ${s.tone}`}>{s.v}</div>
            {"sub" in s && s.sub ? (
              <div className="mt-0.5 text-[9px] text-muted-foreground">{s.sub}</div>
            ) : null}
          </div>
        ))}
      </div>

      {breakdown && (
        <div className="mt-2 rounded-2xl border border-border/60 bg-card/70 px-3 py-2 text-[10px] text-muted-foreground">
          <span className="font-semibold text-foreground">Outcome provenance:</span>{" "}
          {breakdown.verified_wins + breakdown.verified_losses + breakdown.verified_bes} screenshot-verified ·{" "}
          {breakdown.legacy_wins + breakdown.legacy_losses + breakdown.legacy_bes} legacy unverified (admin) ·{" "}
          {breakdown.user_reported_wins + breakdown.user_reported_losses + breakdown.user_reported_bes} user-reported ·{" "}
          {breakdown.admin_reviewed_count} admin-reviewed ·{" "}
          {breakdown.invalid_non_entry_count + breakdown.unverified_other_count} excluded/unverified
        </div>
      )}

      <AccountabilityStatsCard summary={accountability} isOwnProfile />

      <Button variant="neon" className="mt-4 w-full rounded-full">Edit profile</Button>
      {eligibility.eligible ? (
        <>
          <Button variant="hero" className="mt-2 w-full rounded-full" onClick={() => setSignalOpen(true)}>
            <PenLine className="h-4 w-4" /> Post manual signal · up to {tier.maxUnlockCost} CR
          </Button>
          <ManualSignalSheet stats={profile} open={signalOpen} onOpenChange={setSignalOpen} />
        </>
      ) : (
        <div className="mt-2 rounded-2xl border border-dashed border-border/60 bg-card/50 p-3 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-1.5 font-bold text-foreground">
            <Lock className="h-3.5 w-3.5" /> Unlock manual signals
          </div>
          <p className="mt-1">
            Post your own trade calls once you clear the creator bar: 500 followers, 30 settled trades and a
            55% verified win rate. You still need {eligibility.missing.join(", ")}.
          </p>
        </div>
      )}
      <Button
        variant="ghost"
        className="mt-2 w-full rounded-full text-muted-foreground"
        onClick={async () => { await revokeAdminStepUp({ data: {} }).catch(() => {}); await supabase.auth.signOut(); navigate({ to: "/auth" }); }}
      >
        Sign out
      </Button>

      <CommunitySection />

      <UnreportedSetupsSection
        creator={{
          id: profile.id,
          handle: profile.handle,
          display_name: profile.display_name,
          avatar_url: profile.avatar_url,
          followers_count: profile.followers_count,
          win_rate: Number(profile.win_rate),
        }}
      />

      <h2 className="mt-6 text-sm font-bold">Shared trades</h2>
      <div className="mt-2 space-y-3">
        {myTradesQ.isLoading ? (
          <div className="flex h-16 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : myTrades.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-6 text-center text-xs text-muted-foreground">
            You haven't shared any setups yet.
          </div>
        ) : (
          myTrades.map((t) => (
            <TradeCard
              key={t.id}
              trade={t}
              creator={{
                id: profile.id,
                handle: profile.handle,
                display_name: profile.display_name,
                avatar_url: profile.avatar_url,
                followers_count: profile.followers_count,
                win_rate: Number(profile.win_rate),
              }}
              isUnlocked
              accountability={accountability}
              showDownload
              isShared
            />
          ))
        )}
      </div>

      <h2 className="mt-6 text-sm font-bold">My trades · private</h2>
      <p className="mt-1 text-[11px] text-muted-foreground">
        Only you can see these — including posts you deleted from the Feed. Settle them to build a
        verified track record before you publish anything.
      </p>
      <div className="mt-2 space-y-3">
        {myTradesQ.isLoading ? (
          <div className="flex h-16 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : privateTrades.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-6 text-center text-xs text-muted-foreground">
            No private trades yet — scans you don't share will show up here.
          </div>
        ) : (
          privateTrades.map((t) => (
            <TradeCard
              key={t.id}
              trade={t}
              creator={{
                id: profile.id,
                handle: profile.handle,
                display_name: profile.display_name,
                avatar_url: profile.avatar_url,
                followers_count: profile.followers_count,
                win_rate: Number(profile.win_rate),
              }}
              isUnlocked
              showDownload
            />
          ))
        )}
      </div>
    </AppShell>
  );
}