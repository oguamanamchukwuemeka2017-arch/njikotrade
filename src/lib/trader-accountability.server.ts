import {
  computeTraderAccountability,
  type AccountabilityTradeInput,
  type TraderAccountabilitySummary,
} from "@/lib/trader-accountability";

const MAX_USERS_PER_BATCH = 50;
const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

const ACCOUNTABILITY_TRADE_COLUMNS =
  "id,user_id,pair,timeframe,direction,trade_bias,trade_type,shared,unpublished_at,entry,sl,tp,tp1,pending_entry,pending_sl,pending_tp,status,execution_state,user_outcome,outcome_provenance,verification_method,settled_at,settlement_verified,settlement_note,created_at";

export type TraderAccountabilityDeps = {
  fetchPublishedTradesPage: (
    userIds: string[],
    from: number,
    to: number,
  ) => Promise<AccountabilityTradeInput[]>;
  nowMs?: () => number;
};

/**
 * Pure paginated server aggregator for community trader accountability.
 * Executes a single batched query across up to 50 user IDs (never N+1 per card)
 * and paginates deterministically without returning raw trade rows to callers.
 */
export async function getTraderAccountabilityBatchWithDeps(
  rawUserIds: string[],
  deps: TraderAccountabilityDeps,
): Promise<Record<string, TraderAccountabilitySummary>> {
  const uniqueIds = Array.from(
    new Set(rawUserIds.map((id) => id.trim()).filter(Boolean)),
  ).slice(0, MAX_USERS_PER_BATCH);

  if (uniqueIds.length === 0) return {};

  const rowsByUser = new Map<string, AccountabilityTradeInput[]>();
  for (const uid of uniqueIds) {
    rowsByUser.set(uid, []);
  }

  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const rows = await deps.fetchPublishedTradesPage(uniqueIds, from, to);
    for (const row of rows) {
      const uid = row.user_id?.trim();
      if (!uid) continue;
      const bucket = rowsByUser.get(uid);
      if (bucket) bucket.push(row);
    }
    if (rows.length < PAGE_SIZE) break;
  }

  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const result: Record<string, TraderAccountabilitySummary> = {};
  for (const uid of uniqueIds) {
    result[uid] = computeTraderAccountability(rowsByUser.get(uid) ?? [], nowMs);
  }
  return result;
}

export async function getTraderAccountabilityBatchServer(
  userIds: string[],
): Promise<Record<string, TraderAccountabilitySummary>> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return getTraderAccountabilityBatchWithDeps(userIds, {
    async fetchPublishedTradesPage(ids, from, to) {
      const { data, error } = await supabaseAdmin
        .from("trades")
        .select(ACCOUNTABILITY_TRADE_COLUMNS)
        .in("user_id", ids)
        .or("shared.eq.true,unpublished_at.not.is.null")
        .order("user_id", { ascending: true })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
      if (error) throw new Error(error.message);
      return (data ?? []) as AccountabilityTradeInput[];
    },
  });
}
