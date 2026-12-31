import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";
import { expiresAt } from "@/lib/expiry";
import { getTraderAccountabilityBatch } from "@/lib/trader-accountability.functions";
import type { TraderAccountabilitySummary } from "@/lib/trader-accountability";

/** Shared column list for owner-scoped `public.trades` queries (profile / unreported setups). */
export const FEED_TRADE_COLUMNS =
  "id,user_id,market,pair,timeframe,entry,sl,tp,tp1,tp2,tp3,status,score,confidence_pct,unlock_cost,likes_count,comments_count,trade_type,scan_mode,trade_bias,invalidation_triggered,created_at,image_url,direction,settled_at,settlement_verified,pending_order_type,pending_entry,pending_sl,pending_tp,pending_lot_size,management_next_check,trigger_verified,trigger_note,triggered_at,source,manual_note,gates_passed,risk_reward_ratio,entry_window_minutes,resolution_deadline_at,unresolved,scanned_at,execution_state,execution_updated_at,user_outcome,outcome_target,outcome_platform,outcome_provenance,outcome_reported_at,verification_method,settlement_note,settlement_proof_path";

/** Column list for `public.feed_trades_public` (private account/audit fields and locked levels protected at DB level). */
export const PUBLIC_FEED_TRADE_COLUMNS =
  "id,user_id,market,pair,timeframe,entry,sl,tp,tp1,tp2,tp3,status,score,confidence_pct,unlock_cost,likes_count,comments_count,trade_type,created_at,image_url,direction,settled_at,settlement_verified,pending_order_type,pending_entry,pending_sl,pending_tp,pending_lot_size,management_next_check,trigger_verified,trigger_note,triggered_at,source,manual_note,gates_passed,risk_reward_ratio,entry_window_minutes,resolution_deadline_at,unresolved,scanned_at,execution_state,execution_updated_at,user_outcome,outcome_target,outcome_platform,outcome_provenance,outcome_reported_at,verification_method,settlement_note,has_settlement_proof,is_additional_entry,is_pending_setup,pending_order_kind,has_entry_levels,has_sl_level,has_tp_level";

export type FeedTrade = {
  id: string;
  user_id: string | null;
  market: string;
  pair: string;
  timeframe: string;
  entry: number | null;
  sl: number | null;
  tp: number | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  status: string;
  score: number | null;
  confidence_pct?: number | null;
  unlock_cost: number;
  likes_count: number;
  comments_count: number;
  trade_type: string;
  scan_mode?: string | null;
  trade_bias?: string | null;
  invalidation_triggered?: boolean | null;
  scan_audit?: unknown;
  created_at: string;
  scanned_at?: string | null;
  image_url?: string | null;
  direction?: string | null;
  settled_at?: string | null;
  settlement_verified?: boolean | null;
  pending_order_type?: string | null;
  pending_entry?: number | null;
  pending_sl?: number | null;
  pending_tp?: number | null;
  pending_lot_size?: number | null;
  management_next_check?: string | null;
  trigger_verified?: boolean | null;
  trigger_note?: string | null;
  triggered_at?: string | null;
  source?: string | null;
  manual_note?: string | null;
  gates_passed?: number | null;
  risk_reward_ratio?: number | null;
  /** Creator-chosen entry window for manual signals (minutes). */
  entry_window_minutes?: number | null;
  resolution_deadline_at?: string | null;
  unresolved?: boolean | null;
  execution_state?: string | null;
  execution_updated_at?: string | null;
  user_outcome?: string | null;
  outcome_target?: string | null;
  outcome_platform?: string | null;
  outcome_provenance?: string | null;
  outcome_reported_at?: string | null;
  verification_method?: string | null;
  settlement_note?: string | null;
  settlement_proof_path?: string | null;
  has_settlement_proof?: boolean | null;
  is_additional_entry?: boolean | null;
  is_pending_setup?: boolean | null;
  pending_order_kind?: string | null;
  has_entry_levels?: boolean | null;
  has_sl_level?: boolean | null;
  has_tp_level?: boolean | null;
};

export type Creator = {
  id: string;
  handle: string;
  display_name: string | null;
  avatar_url: string | null;
  followers_count: number;
  win_rate: number;
};

/** True once a shared setup's entry window has closed (card stays visible for settlement). */
export function isFeedExpired(t: FeedTrade, now = Date.now()) {
  const actionable = t.entry != null && t.sl != null && t.tp != null;
  if (!actionable) return false;
  return now >= expiresAt(t.created_at, t.trade_type, t.timeframe);
}

/** Aborts a request after 10s so mobile webviews never spin forever. */
export const FEED_TIMEOUT_MS = 10_000;

export function feedTimeout() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

export function useFeed() {
  const session = useSession();
  const uid = session?.user.id;

  const tradesQ = useQuery({
    queryKey: ["feed", "trades"],
    staleTime: 30_000,
    refetchOnMount: true,
    retry: 1,
    queryFn: async () => {
      const t = feedTimeout();
      try {
        const { data, error } = await (supabase as any)
          .from("feed_trades_public")
          .select(PUBLIC_FEED_TRADE_COLUMNS)
          .order("created_at", { ascending: false })
          .limit(50)
          .abortSignal(t.signal);
        if (error) throw error;
        return (data ?? []) as FeedTrade[];
      } finally {
        t.done();
      }
    },
  });

  // Expired setups stay on the feed (flagged as closed) so creators can settle them.
  const trades = useMemo(() => tradesQ.data ?? [], [tradesQ.data]);
  const userIds = useMemo(
    () =>
      Array.from(
        new Set(trades.map((t) => t.user_id).filter((id): id is string => Boolean(id))),
      ),
    [trades],
  );

  const creatorsQ = useQuery({
    queryKey: ["feed", "creators", userIds.join(",")],
    enabled: userIds.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles_public")
        .select("id,handle,display_name,avatar_url,followers_count,win_rate")
        .in("id", userIds);
      if (error) throw error;
      const map = new Map<string, Creator>();
      for (const p of data ?? []) {
        if (p.id) map.set(p.id, p as unknown as Creator);
      }
      return map;
    },
  });

  const accountabilityQ = useTraderAccountabilityBatch(userIds);

  const unlocksQ = useQuery({
    // Keyed by user only — the previous per-trade-id key thrashed the cache on
    // every feed refresh and re-queried on each poll.
    queryKey: ["feed", "unlocks", uid],
    enabled: !!uid,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trade_unlocks")
        .select("trade_id");
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.trade_id));
    },
  });

  return {
    isLoading: tradesQ.isLoading,
    isError: tradesQ.isError,
    error: tradesQ.error as Error | null,
    refetch: () => {
      void tradesQ.refetch();
    },
    trades,
    creators: creatorsQ.data ?? new Map<string, Creator>(),
    accountability: accountabilityQ.data ?? new Map<string, TraderAccountabilitySummary>(),
    unlockedIds: unlocksQ.data ?? new Set<string>(),
  };
}

/** Set of trade ids the signed-in user has liked. */
export function useMyLikes() {
  const session = useSession();
  const uid = session?.user.id;
  return useQuery({
    queryKey: ["feed", "likes", uid],
    enabled: !!uid,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trade_likes")
        .select("trade_id")
        .eq("user_id", uid!);
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.trade_id as string));
    },
  });
}

export function useFollowing() {
  const session = useSession();
  const uid = session?.user.id;
  return useQuery({
    queryKey: ["follows", "following", uid],
    enabled: !!uid,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("follows")
        .select("following_id")
        .eq("follower_id", uid!);
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.following_id as string));
    },
  });
}

export type CreatorOutcomeBreakdown = {
  verified_wins: number;
  verified_losses: number;
  verified_bes: number;
  legacy_wins: number;
  legacy_losses: number;
  legacy_bes: number;
  admin_reviewed_count: number;
  user_reported_wins: number;
  user_reported_losses: number;
  user_reported_bes: number;
  user_reported_voids: number;
  unverified_other_count: number;
  invalid_non_entry_count: number;
  roi_reliability: "valid_configured" | "default_unconfigured" | "excluded_invalid_risk";
  stored_risk_per_trade_pct: number | null;
  realized_roi_pct: number | null;
  normalized_1pct_roi_pct: number;
};

export async function fetchCreatorOutcomeBreakdown(
  userId: string,
): Promise<CreatorOutcomeBreakdown | null> {
  const { data, error } = await supabase.rpc(
    "get_creator_outcome_breakdown" as never,
    { _user_id: userId } as never,
  );
  if (error || !data) return null;
  const first = Array.isArray(data) ? data[0] : data;
  return (first as CreatorOutcomeBreakdown | null) ?? null;
}

export function useTopTraders(limit = 6) {
  return useQuery({
    queryKey: ["profiles", "top", limit],
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: async () => {
      const t = feedTimeout();
      try {
        const { data, error } = await supabase
          .from("profiles_public")
          .select("id,handle,avatar_url,followers_count,win_rate,roi,max_drawdown,settled_trades")
          .gte("settled_trades", 10)
          .order("roi", { ascending: false })
          .limit(limit)
          .abortSignal(t.signal);
        if (error) throw error;
        return data ?? [];
      } finally {
        t.done();
      }
    },
  });
}

/** Creator search by handle or display name for the feed search bar. */
export function useCreatorSearch(term: string) {
  const q = term.trim().replace(/^@/, "");
  return useQuery({
    queryKey: ["profiles", "search", q.toLowerCase()],
    enabled: q.length >= 2,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles_public")
        .select("id,handle,display_name,avatar_url,followers_count,win_rate")
        .or(`handle.ilike.%${q}%,display_name.ilike.%${q}%`)
        .order("followers_count", { ascending: false })
        .limit(10);
      if (error) throw error;
      return (data ?? []) as unknown as Creator[];
    },
  });
}

/**
 * Merges an independently loaded focused trade into the feed list and pins
 * `targetTradeId` first so deep-linked posts outside the top 50 stay immediately visible.
 */
export function orderFeedWithFocusedTrade(
  trades: readonly FeedTrade[],
  focusedTrade: FeedTrade | null | undefined,
  targetTradeId: string | undefined,
): FeedTrade[] {
  const merged =
    focusedTrade && !trades.some((t) => t.id === focusedTrade.id)
      ? [focusedTrade, ...trades]
      : [...trades];
  if (!targetTradeId) return merged;
  const idx = merged.findIndex((t) => t.id === targetTradeId);
  if (idx <= 0) return merged;
  const target = merged[idx];
  return [target, ...merged.slice(0, idx), ...merged.slice(idx + 1)];
}

/**
 * Batched creator accountability summary query (<= 50 creators per call, zero N+1).
 */
export function useTraderAccountabilityBatch(userIds: readonly string[]) {
  const uniqueIds = useMemo(
    () => Array.from(new Set(userIds.map((id) => id.trim()).filter(Boolean))).sort().slice(0, 50),
    [userIds],
  );
  return useQuery({
    queryKey: ["feed", "accountability", uniqueIds.join(",")],
    enabled: uniqueIds.length > 0,
    staleTime: 60_000,
    retry: 1,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const record = await getTraderAccountabilityBatch({ data: { userIds: uniqueIds } });
      return new Map<string, TraderAccountabilitySummary>(Object.entries(record));
    },
  });
}

/** Fetches a single shared trade post (and its creator) for exact-post deep links. */
export function useFeedTradeById(tradeId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ["feed", "trade", tradeId],
    enabled: Boolean(tradeId && enabled),
    staleTime: 30_000,
    queryFn: async (): Promise<{ trade: FeedTrade | null; creator: Creator | null }> => {
      const { data, error } = await (supabase as any)
        .from("feed_trades_public")
        .select(PUBLIC_FEED_TRADE_COLUMNS)
        .eq("id", tradeId!)
        .maybeSingle();
      if (error) throw error;
      if (!data) return { trade: null, creator: null };
      const trade = data as FeedTrade;
      if (!trade.user_id) {
        return { trade, creator: null };
      }
      const { data: profile } = await supabase
        .from("profiles_public")
        .select("id,handle,display_name,avatar_url,followers_count,win_rate")
        .eq("id", trade.user_id)
        .maybeSingle();
      return {
        trade,
        creator: (profile as unknown as Creator | null) ?? null,
      };
    },
  });
}