import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { FEED_TRADE_COLUMNS, type FeedTrade } from "@/lib/feed";

export const UNREPORTED_SETUPS_PAGE_SIZE = 10;

export type UnreportedSetupFilter = "all" | "awaiting" | "running";

const TERMINAL_STATUSES = new Set([
  "WIN",
  "LOSS",
  "BE",
  "VOID",
  "CANCELLED",
  "CLOSED",
  "EXPIRED",
]);

const NON_ACTIONABLE_BIAS = new Set(["WAIT", "NO_TRADE", "CONDITIONAL"]);

export type UnreportedSetupClassification = {
  isConfirmedExecuted: boolean;
  classificationLabel: string;
  instrumentLabel: string;
  directionLabel: "BUY" | "SELL" | null;
  orderTypeLabel: string;
  publishedAtIso: string;
};

export type UnreportedSetupsPageResult = {
  items: FeedTrade[];
  totalFiltered: number;
  allCount: number;
  awaitingCount: number;
  runningCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/**
 * Pure check matching the database definition of a shared actionable setup that
 * has no final outcome yet (either awaiting entry/outcome or Still Running).
 * Never treats expired or unfilled setups as losses.
 */
export function isUnreportedActionableSetup(
  trade: Partial<FeedTrade> & {
    shared?: boolean | null;
    unpublished_at?: string | null;
    trade_bias?: string | null;
  },
): boolean {
  if (trade.shared === false || trade.unpublished_at != null) return false;
  if (trade.settled_at != null || trade.user_outcome != null) return false;
  const status = String(trade.status ?? "").trim().toUpperCase();
  if (TERMINAL_STATUSES.has(status)) return false;
  const bias = String(trade.trade_bias ?? "").trim().toUpperCase();
  if (NON_ACTIONABLE_BIAS.has(bias)) return false;
  return true;
}

export function matchesUnreportedFilter(
  trade: Partial<FeedTrade> & {
    shared?: boolean | null;
    unpublished_at?: string | null;
    trade_bias?: string | null;
  },
  filter: UnreportedSetupFilter,
): boolean {
  if (!isUnreportedActionableSetup(trade)) return false;
  if (filter === "running") return trade.execution_state === "IN_TRADE";
  if (filter === "awaiting") return trade.execution_state !== "IN_TRADE";
  return true;
}

function inferDirectionLabel(trade: Pick<FeedTrade, "direction" | "entry" | "sl" | "tp" | "pending_entry" | "pending_sl" | "pending_tp">): "BUY" | "SELL" | null {
  const raw = String(trade.direction ?? "").trim().toUpperCase();
  if (raw.startsWith("B") || raw.startsWith("L")) return "BUY";
  if (raw.startsWith("S")) return "SELL";
  const entry = trade.entry ?? trade.pending_entry;
  const tp = trade.tp ?? trade.pending_tp;
  const sl = trade.sl ?? trade.pending_sl;
  if (entry != null && tp != null) return tp < entry ? "SELL" : "BUY";
  if (entry != null && sl != null) return sl > entry ? "SELL" : "BUY";
  return null;
}

/**
 * Produces structured metadata distinguishing speculative generated setups
 * from confirmed live trades (`execution_state === "IN_TRADE"`).
 */
export function classifyUnreportedSetup(trade: FeedTrade): UnreportedSetupClassification {
  const isConfirmedExecuted = trade.execution_state === "IN_TRADE";
  const pendingOrder = trade.pending_order_type?.trim() || null;
  const isPending = Boolean(pendingOrder && trade.entry == null);

  const classificationLabel = isConfirmedExecuted
    ? "User-reported live trade · Still Running"
    : isPending
      ? "Generated pending setup · awaiting entry"
      : "Generated setup · not marked entered";

  const orderTypeLabel = pendingOrder
    ? pendingOrder.toUpperCase()
    : `Market (${trade.trade_type || "Single"})`;

  return {
    isConfirmedExecuted,
    classificationLabel,
    instrumentLabel: `${trade.pair} (${trade.market})`,
    directionLabel: inferDirectionLabel(trade),
    orderTypeLabel,
    publishedAtIso: trade.created_at,
  };
}

function applyUnreportedBaseFilters(q: any, userId: string, filter: UnreportedSetupFilter) {
  let next = q
    .eq("user_id", userId)
    .eq("shared", true)
    .is("unpublished_at", null)
    .is("settled_at", null)
    .is("user_outcome", null)
    .not("status", "in", "(WIN,LOSS,BE,VOID,CANCELLED,CLOSED,EXPIRED)");

  if (filter === "running") {
    next = next
      .eq("execution_state", "IN_TRADE")
      .or("trade_bias.is.null,trade_bias.not.in.(WAIT,NO_TRADE,CONDITIONAL)");
  } else if (filter === "awaiting") {
    next = next.or(
      [
        "and(execution_state.is.null,trade_bias.is.null)",
        "and(execution_state.is.null,trade_bias.not.in.(WAIT,NO_TRADE,CONDITIONAL))",
        "and(execution_state.neq.IN_TRADE,trade_bias.is.null)",
        "and(execution_state.neq.IN_TRADE,trade_bias.not.in.(WAIT,NO_TRADE,CONDITIONAL))",
      ].join(","),
    );
  } else {
    next = next.or("trade_bias.is.null,trade_bias.not.in.(WAIT,NO_TRADE,CONDITIONAL)");
  }

  return next;
}

/**
 * Fetches one indexed page of a creator's unreported shared setups plus
 * filter counts (`all`, `awaiting`, `running`) without touching private stats or AI.
 */
export async function fetchUnreportedSetupsPage(args: {
  userId: string;
  filter: UnreportedSetupFilter;
  page: number;
  pageSize?: number;
  client?: Pick<typeof supabase, "from">;
}): Promise<UnreportedSetupsPageResult> {
  const db = args.client ?? supabase;
  const pageSize = Math.max(1, Math.min(25, args.pageSize ?? UNREPORTED_SETUPS_PAGE_SIZE));
  const safePage = Math.max(0, Math.floor(args.page));
  const from = safePage * pageSize;
  const to = from + pageSize - 1;

  const dataQuery = applyUnreportedBaseFilters(
    db.from("trades").select(FEED_TRADE_COLUMNS, { count: "exact" }),
    args.userId,
    args.filter,
  )
    .order("created_at", { ascending: false })
    .range(from, to);

  const allCountQuery =
    args.filter === "all"
      ? null
      : applyUnreportedBaseFilters(
          db.from("trades").select("id", { count: "exact", head: true }),
          args.userId,
          "all",
        );

  const runningCountQuery =
    args.filter === "running"
      ? null
      : applyUnreportedBaseFilters(
          db.from("trades").select("id", { count: "exact", head: true }),
          args.userId,
          "running",
        );

  const [dataRes, allRes, runningRes] = await Promise.all([
    dataQuery,
    allCountQuery ?? Promise.resolve(null),
    runningCountQuery ?? Promise.resolve(null),
  ]);

  if (dataRes.error) throw dataRes.error;
  if (allRes?.error) throw allRes.error;
  if (runningRes?.error) throw runningRes.error;

  const items = (dataRes.data ?? []) as FeedTrade[];
  const totalFiltered = Number(dataRes.count ?? items.length);
  const allCount = args.filter === "all" ? totalFiltered : Number(allRes?.count ?? totalFiltered);
  const runningCount =
    args.filter === "running" ? totalFiltered : Number(runningRes?.count ?? 0);
  const awaitingCount = Math.max(0, allCount - runningCount);
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

  return {
    items,
    totalFiltered,
    allCount,
    awaitingCount,
    runningCount,
    page: Math.min(safePage, totalPages - 1),
    pageSize,
    totalPages,
  };
}

export function useUnreportedSetups(args: {
  userId: string | undefined;
  filter: UnreportedSetupFilter;
  page: number;
  pageSize?: number;
}) {
  return useQuery({
    queryKey: ["profile", "unreportedSetups", args.userId, args.filter, args.page, args.pageSize ?? UNREPORTED_SETUPS_PAGE_SIZE],
    enabled: Boolean(args.userId),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
    queryFn: () =>
      fetchUnreportedSetupsPage({
        userId: args.userId!,
        filter: args.filter,
        page: args.page,
        pageSize: args.pageSize,
      }),
  });
}
