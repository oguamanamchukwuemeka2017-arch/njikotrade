import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Sparkles, TrendingUp, Loader2 } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { FocusedTradeStatusBanner } from "@/components/FocusedTradeStatusBanner";
import { TradeCard } from "@/components/TradeCard";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AI_NAME, avatarFor } from "@/lib/mock";
import {
  orderFeedWithFocusedTrade,
  useFeed,
  useFeedTradeById,
  useTopTraders,
  useTraderAccountabilityBatch,
  useFollowing,
  useCreatorSearch,
} from "@/lib/feed";
import { useFollowMutation } from "@/lib/follow";
import { useMarkTradeNotificationsRead } from "@/lib/notifications";
import { useSession } from "@/lib/session";
import { CreatorLink } from "@/components/CreatorLink";
import { cn } from "@/lib/utils";

const FEED_TRADE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { trade?: string } => ({
    trade:
      typeof search.trade === "string" && FEED_TRADE_UUID_RE.test(search.trade.trim())
        ? search.trade.trim()
        : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Feed · NjikoTrade" },
      { name: "description", content: "Community trade feed with AI-graded setups from top traders." },
      { property: "og:title", content: "Feed · NjikoTrade" },
      { property: "og:description", content: "Community trade feed with AI-graded setups from top traders." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Feed,
});

const sortChips = ["Latest", "Trending", "Top Traders"];
const scopeChips = ["All", "Following", "Unlocked", "Single", "Scalp", "Swing", "Position"];
const markets = ["All", "Forex", "Crypto", "Stocks", "Indices"];

function marketMatches(tradeMarket: string, chip: string) {
  if (chip === "All") return true;
  const m = tradeMarket.toUpperCase();
  if (chip === "Forex") return m.startsWith("FOREX") || m === "FX";
  if (chip === "Crypto") return m.startsWith("CRYPTO");
  if (chip === "Stocks") return m.startsWith("STOCK");
  if (chip === "Indices") return m.startsWith("INDIC");
  return true;
}

function Feed() {
  const { trade: targetTradeId } = Route.useSearch();
  const navigate = useNavigate();
  const session = useSession();
  const markTradeRead = useMarkTradeNotificationsRead();
  const markedReadKeysRef = useRef<Set<string>>(new Set());
  const [sort, setSort] = useState("Latest");
  const [scope, setScope] = useState("All");
  const [market, setMarket] = useState("All");
  const [search, setSearch] = useState("");
  const { trades, creators, accountability, unlockedIds, isLoading, isError, refetch } = useFeed();
  const hasTargetInFeed = Boolean(targetTradeId && trades.some((t) => t.id === targetTradeId));
  const focusedQ = useFeedTradeById(targetTradeId, Boolean(targetTradeId && !hasTargetInFeed));
  const focusedResolvedTrade = hasTargetInFeed
    ? trades.find((t) => t.id === targetTradeId) ?? null
    : focusedQ.data?.trade ?? null;
  const focusedUnavailable =
    Boolean(targetTradeId) &&
    !hasTargetInFeed &&
    !isLoading &&
    !focusedQ.isLoading &&
    !focusedQ.isError &&
    !focusedQ.data?.trade;
  const topTraders = useTopTraders(6);
  const followingQ = useFollowing();
  const following = followingQ.data ?? new Set<string>();
  const followMut = useFollowMutation();
  const creatorResults = useCreatorSearch(search);

  const focusedCreatorId = focusedQ.data?.creator?.id;
  const focusedAcctQ = useTraderAccountabilityBatch(
    focusedCreatorId && !accountability.has(focusedCreatorId) ? [focusedCreatorId] : [],
  );

  const mergedCreators = useMemo(() => {
    const fc = focusedQ.data?.creator;
    if (!fc || creators.has(fc.id)) return creators;
    const next = new Map(creators);
    next.set(fc.id, fc);
    return next;
  }, [creators, focusedQ.data?.creator]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase().replace(/^@/, "");
    const baseTrades =
      focusedQ.data?.trade && !trades.some((t) => t.id === focusedQ.data!.trade!.id)
        ? [focusedQ.data.trade, ...trades]
        : trades;
    const filtered = baseTrades.filter((t) => {
      if (targetTradeId && t.id === targetTradeId) return true;
      if (!marketMatches(t.market, market)) return false;
      if (scope === "Following" && (!t.user_id || !following.has(t.user_id))) return false;
      if (scope === "Unlocked" && !unlockedIds.has(t.id)) return false;
      if (["Single", "Scalp", "Swing", "Position"].includes(scope) && t.trade_type?.toLowerCase() !== scope.toLowerCase())
        return false;
      if (q) {
        const creator = t.user_id ? mergedCreators.get(t.user_id) : undefined;
        const haystack = [
          t.pair,
          t.pair.replace(/[^a-z0-9]/gi, ""),
          t.market,
          t.timeframe,
          creator?.handle ?? "",
          creator?.display_name ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    const sorted = [...filtered];
    if (sort === "Latest") {
      sorted.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    } else if (sort === "Trending") {
      sorted.sort(
        (a, b) =>
          b.likes_count + b.comments_count - (a.likes_count + a.comments_count) ||
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
    } else if (sort === "Top Traders") {
      sorted.sort(
        (a, b) =>
          ((b.user_id ? mergedCreators.get(b.user_id)?.win_rate : 0) ?? 0) -
          ((a.user_id ? mergedCreators.get(a.user_id)?.win_rate : 0) ?? 0),
      );
    }
    return orderFeedWithFocusedTrade(sorted, focusedQ.data?.trade, targetTradeId);
  }, [trades, focusedQ.data?.trade, mergedCreators, search, market, scope, sort, following, unlockedIds, targetTradeId]);

  useEffect(() => {
    if (!targetTradeId || typeof document === "undefined") return;
    if (!focusedResolvedTrade) return;
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(`trade-${targetTradeId}`);
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [targetTradeId, focusedResolvedTrade, visible.length]);

  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid || !targetTradeId) return;
    if (!focusedResolvedTrade && !focusedUnavailable) return;
    const visitKey = `${uid}:${targetTradeId}`;
    if (markedReadKeysRef.current.has(visitKey)) return;
    markedReadKeysRef.current.add(visitKey);
    markTradeRead.mutate(targetTradeId);
  }, [session?.user?.id, targetTradeId, focusedResolvedTrade, focusedUnavailable, markTradeRead]);

  return (
    <AppShell>
      <div className="mt-1">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-5 w-5 text-primary" />
          <h1 className="text-2xl font-black tracking-tight">Community Feed</h1>
        </div>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Sparkles className="h-3.5 w-3.5 text-primary" /> Shared picks vetted by {AI_NAME}
        </p>
      </div>

      <div className="relative mt-4">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search trader or pair…"
          className="h-11 rounded-xl border-border/60 bg-card pl-9"
        />
      </div>

      {search.trim().replace(/^@/, "").length >= 2 && (
        <section className="mt-4">
          <h2 className="mb-2 text-sm font-bold">Traders</h2>
          {creatorResults.isLoading ? (
            <div className="flex h-16 items-center justify-center text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : (creatorResults.data?.length ?? 0) === 0 ? (
            <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-3 text-center text-xs text-muted-foreground">
              No traders match "{search.trim()}".
            </div>
          ) : (
            <div className="space-y-2">
              {creatorResults.data!.map((c) => (
                <CreatorLink
                  key={c.id}
                  handle={c.handle}
                  className="flex items-center gap-3 rounded-2xl border border-border/60 bg-card p-3"
                >
                  <img
                    src={c.avatar_url || avatarFor(c.handle ?? "")}
                    alt=""
                    className="h-10 w-10 shrink-0 rounded-full border border-border/60"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-bold">@{c.handle ?? "trader"}</div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {c.display_name ? `${c.display_name} · ` : ""}
                      {(c.followers_count ?? 0).toLocaleString()} followers · {Number(c.win_rate ?? 0).toFixed(0)}% win
                    </div>
                  </div>
                </CreatorLink>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="mt-5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-bold">Top traders</h2>
          <span className="text-[11px] text-muted-foreground">Ranked by ROI</span>
        </div>
        {topTraders.isError ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-dashed border-border/60 bg-card/50 p-3 text-xs text-muted-foreground">
            <span>Couldn't load top traders.</span>
            <Button variant="secondary" size="sm" className="rounded-full" onClick={() => topTraders.refetch()}>
              Retry
            </Button>
          </div>
        ) : topTraders.isLoading ? (
          <div className="flex h-24 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : (topTraders.data?.length ?? 0) === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-4 text-center text-xs text-muted-foreground">
            No ranked traders yet. Complete 10 settled trades to appear here.
          </div>
        ) : (
          <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-2">
            {topTraders.data!.map((t) => (
              <div
                key={t.id}
                className="w-40 shrink-0 snap-start rounded-2xl border border-border/60 bg-card p-3 shadow-[var(--shadow-card)]"
              >
                <CreatorLink handle={t.handle} className="block">
                  <img
                    src={t.avatar_url || avatarFor(t.handle ?? "")}
                    alt=""
                    className="h-12 w-12 rounded-full border border-border/60"
                  />
                  <div className="mt-2 truncate text-sm font-bold">@{t.handle ?? "trader"}</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {(t.followers_count ?? 0).toLocaleString()} · {Number(t.win_rate ?? 0).toFixed(0)}% win
                  </div>
                </CreatorLink>
                {(() => {
                  const tid = t.id ?? "";
                  const isF = tid ? following.has(tid) : false;
                  return (
                    <Button
                      variant={isF ? "secondary" : "neon"}
                      size="sm"
                      className="mt-2 w-full rounded-full"
                      disabled={!tid || followMut.isPending}
                      onClick={() => tid && followMut.mutate({ targetId: tid, follow: !isF })}
                    >
                      {isF ? "Following" : "Follow"}
                    </Button>
                  );
                })()}
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="mt-4 -mx-4 flex gap-2 overflow-x-auto px-4">
        {sortChips.map((c) => (
          <button
            key={c}
            onClick={() => setSort(c)}
            className={cn(
              "shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition",
              sort === c
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border/60 bg-card text-muted-foreground",
            )}
          >
            {c}
          </button>
        ))}
      </div>
      <div className="mt-2 -mx-4 flex gap-2 overflow-x-auto px-4">
        {scopeChips.map((c) => (
          <button
            key={c}
            onClick={() => setScope(c)}
            className={cn(
              "shrink-0 rounded-full border px-3 py-1 text-[11px] font-medium",
              scope === c
                ? "border-primary/60 bg-primary/15 text-primary"
                : "border-border/60 bg-card text-muted-foreground",
            )}
          >
            {c}
          </button>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-5 gap-2">
        {markets.map((m) => (
          <button
            key={m}
            onClick={() => setMarket(m)}
            className={cn(
              "rounded-lg border px-2 py-1.5 text-[11px] font-semibold",
              market === m
                ? "border-primary bg-primary/10 text-primary"
                : "border-border/60 bg-card text-muted-foreground",
            )}
          >
            {m}
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-3">
        <FocusedTradeStatusBanner
          targetTradeId={targetTradeId}
          hasTargetInFeed={hasTargetInFeed}
          focusedLoading={focusedQ.isLoading}
          focusedError={focusedQ.isError}
          focusedResolvedTrade={focusedResolvedTrade}
          focusedUnavailable={focusedUnavailable}
          hasSession={Boolean(session)}
          onRetry={() => void focusedQ.refetch()}
          onClear={() => void navigate({ to: "/" })}
        />
        {isError ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-6 text-center">
            <div className="text-sm font-semibold">Couldn't load the feed</div>
            <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
              The request timed out or your connection dropped. Check your network and try again.
            </p>
            <Button variant="neon" size="sm" className="mt-4 rounded-full" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        ) : isLoading ? (
          <div className="flex h-24 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : visible.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-6 text-center">
            <div className="text-sm font-semibold">No shared trades yet</div>
            <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
              The feed lights up as traders share graded setups. Post one from the Scan tab or invite a friend.
            </p>
            <Link
              to="/scan"
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[image:var(--gradient-primary)] px-4 py-2 text-xs font-bold text-primary-foreground shadow-[var(--shadow-neon)]"
            >
              <Sparkles className="h-3.5 w-3.5" /> Grade a setup
            </Link>
          </div>
        ) : (
          visible.map((t) => (
            <TradeCard
              key={t.id}
              trade={t}
              creator={t.user_id ? mergedCreators.get(t.user_id) : undefined}
              accountability={
                t.user_id
                  ? accountability.get(t.user_id) ?? focusedAcctQ.data?.get(t.user_id)
                  : undefined
              }
              isUnlocked={unlockedIds.has(t.id)}
              isFollowing={t.user_id ? following.has(t.user_id) : false}
              isShared
              highlighted={t.id === targetTradeId}
            />
          ))
        )}
      </div>
    </AppShell>
  );
}