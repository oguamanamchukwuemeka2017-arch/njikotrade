import { communityOutcomePostUrl } from "@/lib/community-outcome-reminders";
import { sendPushToUsersBatch, type PushSendSummary } from "@/lib/push.server";
import type { FinalUserOutcome, OutcomeProvenance } from "@/lib/trade-outcomes";

const OUTCOME_LABEL: Record<FinalUserOutcome, string> = {
  WIN: "Win",
  LOSS: "Loss",
  BE: "Break-even",
  VOID: "Void / Cancelled",
};

export type CommunityOutcomeTradeSummary = {
  id: string;
  user_id: string;
  pair: string;
  shared: boolean;
  unpublished_at: string | null;
};

export type CommunityOutcomeNotifyInput = {
  tradeId: string;
  ownerId: string;
  result: FinalUserOutcome;
  provenance: OutcomeProvenance;
  didNotTake?: boolean;
};

export type CommunityOutcomeNotifyDeps = {
  loadTrade: (tradeId: string) => Promise<CommunityOutcomeTradeSummary | null>;
  loadOwnerHandle: (ownerId: string) => Promise<string | null>;
  loadSetupEngagerIds: (tradeId: string) => Promise<string[]>;
  filterRecipientsByPreferences: (userIds: string[]) => Promise<string[]>;
  findAlreadyNotifiedUserIds: (tradeId: string, userIds: string[]) => Promise<Set<string>>;
  insertNotifications: (
    rows: Array<{
      user_id: string;
      actor_id: string;
      type: string;
      trade_id: string;
      title: string;
      body: string;
      url: string;
    }>,
  ) => Promise<string[] | void>;
  sendPushBatch: (
    userIds: string[],
    payload: { title: string; body: string; url: string; tag: string },
  ) => Promise<PushSendSummary>;
};

export function buildCommunityOutcomeUpdateCopy(args: {
  tradeId: string;
  pair: string;
  result: FinalUserOutcome;
  provenance: OutcomeProvenance;
  actorHandle: string | null;
  didNotTake?: boolean;
}): {
  title: string;
  body: string;
  url: string;
  tag: string;
} {
  const who = args.actorHandle ? `@${args.actorHandle}` : "A trader";
  const pair = String(args.pair || "trade").trim() || "trade";
  const label =
    args.result === "VOID" && args.didNotTake
      ? "Not taken (Void)"
      : OUTCOME_LABEL[args.result] ?? args.result;
  const url = communityOutcomePostUrl(args.tradeId);
  const tag = `outcome-${args.tradeId}`;
  const isUserReported = args.provenance === "user_reported";

  if (isUserReported) {
    return {
      title: `${pair} outcome · ${label} (User-reported)`,
      body: `${who} reported their ${pair} setup as ${label} (self-reported, not verified). Tap to view the post.`,
      url,
      tag,
    };
  }

  return {
    title: `${pair} settled · ${label}`,
    body: `${who} closed the ${pair} setup as ${label}. Tap to view the post.`,
    url,
    tag,
  };
}

const inFlightOutcomeNotify = new Map<
  string,
  Promise<{ notified: number; pushed: number; skippedReason: string | null }>
>();

/**
 * Notifies only eligible, preference-opted-in users who unlocked, liked, or set a
 * watch alert on this specific shared setup — deduplicated per `(trade_id, user_id)`
 * and excluding the trade creator.
 */
export async function notifyCommunityOutcomeHoldersWithDeps(
  args: CommunityOutcomeNotifyInput,
  deps: CommunityOutcomeNotifyDeps,
): Promise<{
  notified: number;
  pushed: number;
  skippedReason: string | null;
}> {
  const existingInFlight = inFlightOutcomeNotify.get(args.tradeId);
  if (existingInFlight) {
    return existingInFlight.then(() => ({
      notified: 0,
      pushed: 0,
      skippedReason: "already_notified",
    }));
  }

  const run = (async () => {
    const trade = await deps.loadTrade(args.tradeId);
    if (!trade || trade.user_id !== args.ownerId || !trade.shared || trade.unpublished_at != null) {
      return { notified: 0, pushed: 0, skippedReason: "trade_not_public" };
    }

    const rawIds = await deps.loadSetupEngagerIds(args.tradeId);
    const uniqueEngagers = Array.from(new Set(rawIds.map((id) => id?.trim()).filter(Boolean))).filter(
      (id) => id !== args.ownerId,
    );
    if (uniqueEngagers.length === 0) {
      return { notified: 0, pushed: 0, skippedReason: "no_eligible_holders" };
    }

    const prefEligible = await deps.filterRecipientsByPreferences(uniqueEngagers);
    if (prefEligible.length === 0) {
      return { notified: 0, pushed: 0, skippedReason: "preferences_disabled" };
    }

    const alreadyNotified = await deps.findAlreadyNotifiedUserIds(args.tradeId, prefEligible);
    const recipientIds = prefEligible.filter((id) => !alreadyNotified.has(id));
    if (recipientIds.length === 0) {
      return { notified: 0, pushed: 0, skippedReason: "already_notified" };
    }

    const actorHandle = await deps.loadOwnerHandle(args.ownerId);
    const copy = buildCommunityOutcomeUpdateCopy({
      tradeId: args.tradeId,
      pair: trade.pair,
      result: args.result,
      provenance: args.provenance,
      actorHandle,
      didNotTake: args.didNotTake,
    });

    // One terminal outcome notification per (user_id, trade_id) is enforced at the database layer
    // via partial unique index uq_notifications_trade_outcome_user and ON CONFLICT DO NOTHING
    // RETURNING user_id, so concurrent Workers push only for newly inserted notification rows.
    const insertResult = await deps.insertNotifications(
      recipientIds.map((user_id) => ({
        user_id,
        actor_id: args.ownerId,
        type: "settlement",
        trade_id: args.tradeId,
        title: copy.title,
        body: copy.body,
        url: copy.url,
      })),
    );
    const newlyInsertedUserIds = Array.isArray(insertResult) ? insertResult : recipientIds;
    if (newlyInsertedUserIds.length === 0) {
      return { notified: 0, pushed: 0, skippedReason: "already_notified" };
    }

    let pushSent = 0;
    try {
      const pushRes = await deps.sendPushBatch(newlyInsertedUserIds, {
        title: copy.title,
        body: copy.body,
        url: copy.url,
        tag: copy.tag,
      });
      pushSent = pushRes.sent;
    } catch {
      // Keep committed in-app notifications intact when external push delivery fails.
    }

    return {
      notified: newlyInsertedUserIds.length,
      pushed: pushSent,
      skippedReason: null,
    };
  })();

  inFlightOutcomeNotify.set(args.tradeId, run);
  try {
    return await run;
  } finally {
    if (inFlightOutcomeNotify.get(args.tradeId) === run) {
      inFlightOutcomeNotify.delete(args.tradeId);
    }
  }
}

export function createSupabaseCommunityOutcomeNotifyDeps(
  supabaseAdmin: any,
): CommunityOutcomeNotifyDeps {
  return {
    async loadTrade(tradeId) {
      const { data, error } = await supabaseAdmin
        .from("trades")
        .select("id,user_id,pair,shared,unpublished_at")
        .eq("id", tradeId)
        .maybeSingle();
      if (error) throw error;
      return (data as CommunityOutcomeTradeSummary | null) ?? null;
    },

    async loadOwnerHandle(ownerId) {
      const { data } = await supabaseAdmin
        .from("profiles")
        .select("handle")
        .eq("id", ownerId)
        .maybeSingle();
      return (data as { handle?: string | null } | null)?.handle ?? null;
    },

    async loadSetupEngagerIds(tradeId) {
      const [{ data: unlocks }, { data: likes }, { data: watches }] = await Promise.all([
        supabaseAdmin.from("trade_unlocks").select("user_id").eq("trade_id", tradeId),
        supabaseAdmin.from("trade_likes").select("user_id").eq("trade_id", tradeId),
        supabaseAdmin
          .from("scan_alerts")
          .select("user_id")
          .eq("trade_id", tradeId)
          .eq("reminder_type", "manual")
          .eq("dismissed", false),
      ]);

      return [
        ...(unlocks ?? []).map((r: { user_id?: string | null }) => r.user_id ?? ""),
        ...(likes ?? []).map((r: { user_id?: string | null }) => r.user_id ?? ""),
        ...(watches ?? []).map((r: { user_id?: string | null }) => r.user_id ?? ""),
      ].filter(Boolean);
    },

    async filterRecipientsByPreferences(userIds) {
      if (!userIds.length) return [];
      const allowed: string[] = [];
      for (let i = 0; i < userIds.length; i += 100) {
        const chunk = userIds.slice(i, i + 100);
        const { data, error } = await supabaseAdmin
          .from("profiles")
          .select("id,community_outcome_reminders,auto_scan_reminders")
          .in("id", chunk);
        if (error) throw error;
        for (const row of (data ?? []) as Array<{
          id: string;
          community_outcome_reminders?: boolean | null;
          auto_scan_reminders?: boolean | null;
        }>) {
          if (row.community_outcome_reminders !== false && row.auto_scan_reminders !== false) {
            allowed.push(row.id);
          }
        }
      }
      return allowed;
    },

    async findAlreadyNotifiedUserIds(tradeId, userIds) {
      const notified = new Set<string>();
      for (let i = 0; i < userIds.length; i += 100) {
        const chunk = userIds.slice(i, i + 100);
        const { data, error } = await supabaseAdmin
          .from("notifications")
          .select("user_id")
          .eq("trade_id", tradeId)
          .in("type", ["settlement", "community_trade_outcome"])
          .in("user_id", chunk);
        if (error) throw error;
        for (const row of (data ?? []) as Array<{ user_id?: string | null }>) {
          if (row.user_id) notified.add(row.user_id);
        }
      }
      return notified;
    },

    async insertNotifications(rows) {
      if (!rows.length) return [];
      const insertedUserIds: string[] = [];
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        const first = chunk[0];
        const { data, error } = await supabaseAdmin.rpc(
          "insert_community_outcome_notifications" as never,
          {
            _user_ids: chunk.map((r) => r.user_id),
            _actor_id: first.actor_id,
            _trade_id: first.trade_id,
            _type: first.type,
            _title: first.title,
            _body: first.body,
            _url: first.url,
          } as never,
        );
        if (error) throw error;
        for (const row of (data ?? []) as Array<{ user_id?: string | null }>) {
          if (row.user_id) insertedUserIds.push(row.user_id);
        }
      }
      return insertedUserIds;
    },

    async sendPushBatch(userIds, payload) {
      return sendPushToUsersBatch(userIds, payload);
    },
  };
}

export async function notifyCommunityOutcomeHolders(args: CommunityOutcomeNotifyInput) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return notifyCommunityOutcomeHoldersWithDeps(
    args,
    createSupabaseCommunityOutcomeNotifyDeps(supabaseAdmin),
  );
}
