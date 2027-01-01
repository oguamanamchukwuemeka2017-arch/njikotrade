import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Loader2, MessageSquare, ShieldCheck } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AccountabilityBadgePill } from "@/components/AccountabilityBadgePill";
import { AccountabilityStatsCard } from "@/components/AccountabilityStatsCard";
import { OfficialVerifiedBadge } from "@/components/OfficialVerifiedBadge";
import { TradeCard } from "@/components/TradeCard";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useDmFeatureEnabled } from "@/lib/dm-client";
import { useSession } from "@/lib/session";
import {
  PUBLIC_FEED_TRADE_COLUMNS,
  fetchCreatorOutcomeBreakdown,
  useFollowing,
  useTraderAccountabilityBatch,
} from "@/lib/feed";
import { useFollowMutation } from "@/lib/follow";
import { avatarFor } from "@/lib/mock";
import type { Creator, FeedTrade } from "@/lib/feed";

export const Route = createFileRoute("/u/$handle")({
  head: ({ params }) => {
    const title = `@${params.handle} · NjikoTrade`;
    const description = `See @${params.handle}'s AI-graded trade setups, win rate and followers on NjikoTrade.`;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "profile" },
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: PublicProfile,
});

type PublicProfileRow = Creator & {
  roi: number | null;
  max_drawdown: number | null;
  settled_trades: number | null;
  unresolved_trades: number | null;
  is_official?: boolean | null;
};

function PublicProfile() {
  const { handle } = Route.useParams();
  const session = useSession();
  const navigate = useNavigate();
  const { enabled: dmFeatureEnabled } = useDmFeatureEnabled();
  const followMut = useFollowMutation();
  const followingQ = useFollowing();

  const profileQ = useQuery({
    queryKey: ["publicProfile", handle],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles_public")
        .select("id,handle,display_name,avatar_url,followers_count,win_rate,roi,max_drawdown,settled_trades,unresolved_trades,is_official")
        .eq("handle", handle)
        .maybeSingle();
      if (error) throw error;
      return (data as PublicProfileRow | null) ?? null;
    },
  });

  const creatorId = profileQ.data?.id;
  const accountabilityQ = useTraderAccountabilityBatch(creatorId ? [creatorId] : []);
  const accountability = creatorId ? accountabilityQ.data?.get(creatorId) : undefined;
  const breakdownQ = useQuery({
    queryKey: ["creator", "outcome-breakdown", creatorId],
    enabled: !!creatorId,
    staleTime: 60_000,
    queryFn: () => fetchCreatorOutcomeBreakdown(creatorId!),
  });
  const breakdown = breakdownQ.data;
  const tradesQ = useQuery({
    queryKey: ["publicProfile", "trades", creatorId],
    enabled: !!creatorId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("feed_trades_public")
        .select(PUBLIC_FEED_TRADE_COLUMNS)
        .eq("user_id", creatorId!)
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) throw error;
      return (data ?? []) as FeedTrade[];
    },
  });

  const unlocksQ = useQuery({
    queryKey: ["feed", "unlocks", session?.user.id],
    enabled: !!session,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("trade_unlocks").select("trade_id");
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.trade_id as string));
    },
  });

  if (profileQ.isLoading) {
    return (
      <AppShell>
        <div className="flex h-40 items-center justify-center text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      </AppShell>
    );
  }

  const profile = profileQ.data;
  if (!profile) {
    return (
      <AppShell title="Trader not found" subtitle={`No NjikoTrade profile for @${handle}.`}>
        <Button variant="hero" className="mt-4 w-full" onClick={() => navigate({ to: "/" })}>
          Back to feed
        </Button>
      </AppShell>
    );
  }

  const isMe = session?.user.id === profile.id;
  const isFollowing = followingQ.data?.has(profile.id) ?? false;
  const trades = tradesQ.data ?? [];
  const unlockedIds = unlocksQ.data ?? new Set<string>();
  const settled = Number(profile.settled_trades ?? 0);
  const wins = Math.round((Number(profile.win_rate ?? 0) / 100) * settled);

  return (
    <AppShell>
      <div className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4">
        <img
          src={profile.avatar_url || avatarFor(profile.handle)}
          alt=""
          className="h-16 w-16 shrink-0 rounded-2xl border border-border/60"
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h1 className="truncate text-xl font-black">
              {profile.is_official ? profile.display_name || "NjikoTrade Official" : `@${profile.handle}`}
            </h1>
            {profile.is_official ? (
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
            {profile.display_name || "Trader"} · {(profile.followers_count ?? 0).toLocaleString()} followers
          </div>
        </div>
      </div>

      {!isMe && (
        <div className="mt-4 flex gap-2">
          <Button
            variant={isFollowing ? "secondary" : "hero"}
            className="flex-1"
            disabled={followMut.isPending}
            onClick={() => {
              if (!session) { navigate({ to: "/auth" }); return; }
              followMut.mutate({ targetId: profile.id, follow: !isFollowing });
            }}
          >
            {isFollowing ? "Following" : "Follow"}
          </Button>
          {dmFeatureEnabled && (
            <Button
              type="button"
              variant="outline"
              className="gap-1.5"
              onClick={() => {
                if (!session) {
                  navigate({ to: "/auth" });
                  return;
                }
                navigate({
                  to: "/messages/$threadId",
                  params: { threadId: "new" },
                  search: { to: profile.id },
                });
              }}
            >
              <MessageSquare className="h-4 w-4" />
              Message
            </Button>
          )}
        </div>
      )}

      <div className="mt-3 grid grid-cols-4 gap-2">
        <Stat
          k="Win rate"
          v={settled > 0 ? `${Number(profile.win_rate ?? 0).toFixed(0)}%` : "—"}
          sub={settled > 0 ? `${wins}/${settled} eligible` : "no eligible trades"}
          tone="text-success"
        />
        <Stat
          k="ROI"
          v={
            breakdown?.roi_reliability === "excluded_invalid_risk"
              ? "Excluded"
              : `${Number(profile.roi ?? 0).toFixed(1)}%`
          }
          sub={
            breakdown?.roi_reliability === "excluded_invalid_risk"
              ? `Invalid risk · Est @ 1%: ${breakdown.normalized_1pct_roi_pct >= 0 ? "+" : ""}${Number(breakdown.normalized_1pct_roi_pct).toFixed(1)}%`
              : breakdown?.roi_reliability === "default_unconfigured"
                ? "Assumed 1% risk"
                : undefined
          }
          tone={
            breakdown?.roi_reliability === "excluded_invalid_risk"
              ? "text-warning"
              : Number(profile.roi ?? 0) >= 0
                ? "text-success"
                : "text-destructive"
          }
        />
        <Stat k="Max DD" v={`${Number(profile.max_drawdown ?? 0).toFixed(1)}%`} tone="text-destructive" />
        <Stat
          k="Unresolved"
          v={`${Number(profile.unresolved_trades ?? 0)}`}
          sub="no result reported"
          tone={Number(profile.unresolved_trades ?? 0) > 0 ? "text-warning" : "text-muted-foreground"}
        />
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

      <AccountabilityStatsCard summary={accountability} />

      <h2 className="mt-6 text-sm font-bold">Shared setups</h2>
      <div className="mt-2 space-y-3">
        {tradesQ.isLoading ? (
          <div className="flex h-24 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : trades.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-6 text-center text-xs text-muted-foreground">
            @{profile.handle} hasn't shared any setups yet.
          </div>
        ) : (
          trades.map((t) => (
            <TradeCard
              key={t.id}
              trade={t}
              creator={profile}
              accountability={accountability}
              isUnlocked={unlockedIds.has(t.id)}
              isFollowing={isFollowing}
              isShared
            />
          ))
        )}
      </div>
    </AppShell>
  );
}

function Stat({ k, v, sub, tone }: { k: string; v: string; sub?: string; tone: string }) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-3">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{k}</div>
      <div className={`mt-1 text-lg font-black tabular-nums ${tone}`}>{v}</div>
      {sub ? <div className="mt-0.5 text-[9px] text-muted-foreground">{sub}</div> : null}
    </div>
  );
}
