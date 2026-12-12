/**
 * Server-side lease-fenced dispatch for Phase 7D Community Outcome Reminders.
 *
 * Uses the dedicated `public.community_outcome_reminders` table (kept strictly
 * isolated from `public.scan_alerts`). Re-verifies creator ownership, post
 * visibility, outcome finality, and notification opt-out before sending.
 */
import {
  buildCommunityOutcomeNotificationCopy,
  computeNextFollowUpIso,
  evaluateCommunityOutcomeEligibility,
  MAX_AUTO_COMMUNITY_CYCLES,
  type CommunityOutcomeReminderStage,
  type CommunityOutcomeReminderStatus,
  type CommunityTradeEligibilityInput,
} from "@/lib/community-outcome-reminders";
import { sendPushToUser } from "@/lib/push.server";
import {
  FAILED_MAX_AGE_MS,
  FAILED_RETRY_COOLDOWN_MS,
  MAX_REMINDER_RETRIES,
  REMINDER_LEASE_MS,
} from "@/lib/scan-reminders.server";

const COMMUNITY_RETRY_BACKOFF_MS = [60_000, 300_000, 900_000] as const;

function computeNextRetryIso(nextRetryCount: number, nowMs: number): string {
  const idx = Math.max(0, Math.min(COMMUNITY_RETRY_BACKOFF_MS.length - 1, nextRetryCount - 1));
  return new Date(nowMs + COMMUNITY_RETRY_BACKOFF_MS[idx]).toISOString();
}

export type CommunityOutcomeReminderRow = {
  id: string;
  trade_id: string;
  user_id: string;
  pair: string;
  trade_type: string;
  timeframe: string | null;
  cycle_number: number;
  reminder_stage: CommunityOutcomeReminderStage;
  status: CommunityOutcomeReminderStatus;
  remind_at: string;
  processing_at: string | null;
  notified_at: string | null;
  push_sent_at: string | null;
  dismissed: boolean;
  retry_count: number;
  next_retry_at: string | null;
  last_error: string | null;
  cancelled_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type CommunityOutcomeStore = {
  listDueCandidates: (args: {
    nowIso: string;
    staleLeaseIso: string;
    retryBeforeIso: string;
    minRemindAtIso: string;
    limit: number;
  }) => Promise<CommunityOutcomeReminderRow[]>;
  claimCandidate: (args: {
    id: string;
    expectedStatus: "pending" | "processing" | "failed";
    expectedProcessingAt: string | null;
    expectedUpdatedAt: string;
    claimIso: string;
  }) => Promise<CommunityOutcomeReminderRow | null>;
  loadTradesById: (tradeIds: string[]) => Promise<Record<string, CommunityTradeEligibilityInput>>;
  loadCreatorPrefsByUserId: (userIds: string[]) => Promise<Record<string, boolean>>;
  markCancelled: (args: {
    id: string;
    expectedProcessingAt: string;
    nowIso: string;
    cancelledReason: string;
  }) => Promise<boolean>;
  markSent: (args: {
    id: string;
    expectedProcessingAt: string;
    nowIso: string;
    pushSentAt: string | null;
  }) => Promise<boolean>;
  markFailed: (args: {
    id: string;
    expectedProcessingAt: string;
    nowIso: string;
    retryCount: number;
    nextRetryAt: string | null;
    lastError: string;
    permanent: boolean;
    notifiedAt?: string | null;
  }) => Promise<boolean>;
  insertNotification: (row: {
    user_id: string;
    type: string;
    trade_id: string;
    community_reminder_id: string;
    title: string;
    body: string;
    url: string;
  }) => Promise<void>;
  insertFollowUpReminder: (row: {
    trade_id: string;
    user_id: string;
    pair: string;
    trade_type: string;
    timeframe: string | null;
    cycle_number: number;
    reminder_stage: "follow_up";
    remind_at: string;
  }) => Promise<void>;
  sendPush: (
    userId: string,
    payload: {
      title: string;
      body: string;
      url?: string;
      tag?: string;
      requireInteraction?: boolean;
    },
  ) => Promise<{
    sent: number;
    failed: number;
    permanentFailed?: number;
    transientFailed?: number;
  }>;
};

export function createSupabaseCommunityOutcomeStore(client: any): CommunityOutcomeStore {
  return {
    async listDueCandidates({ nowIso, staleLeaseIso, retryBeforeIso, limit }) {
      const { data, error } = await client
        .from("community_outcome_reminders")
        .select("*")
        .eq("dismissed", false)
        .is("notified_at", null)
        .lte("remind_at", nowIso)
        .or(
          [
            "status.eq.pending",
            `and(status.eq.processing,processing_at.lte.${staleLeaseIso})`,
            `and(status.eq.failed,retry_count.lt.${MAX_REMINDER_RETRIES},next_retry_at.lte.${nowIso})`,
            `and(status.eq.failed,retry_count.lt.${MAX_REMINDER_RETRIES},next_retry_at.is.null,updated_at.lte.${retryBeforeIso})`,
          ].join(","),
        )
        .order("remind_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as CommunityOutcomeReminderRow[];
    },

    async claimCandidate({ id, expectedStatus, expectedProcessingAt, expectedUpdatedAt, claimIso }) {
      let q = client
        .from("community_outcome_reminders")
        .update({
          status: "processing",
          processing_at: claimIso,
          updated_at: claimIso,
        })
        .eq("id", id)
        .eq("status", expectedStatus)
        .eq("dismissed", false)
        .is("notified_at", null);

      if (expectedStatus === "processing" && expectedProcessingAt) {
        q = q.eq("processing_at", expectedProcessingAt);
      } else if (expectedStatus === "failed" && expectedUpdatedAt) {
        q = q.eq("updated_at", expectedUpdatedAt);
      }

      const { data, error } = await q.select("*").maybeSingle();
      if (error) throw error;
      return (data as CommunityOutcomeReminderRow | null) ?? null;
    },

    async loadTradesById(tradeIds) {
      if (!tradeIds.length) return {};
      const { data, error } = await client
        .from("trades")
        .select(
          "id,user_id,shared,unpublished_at,pair,trade_type,timeframe,status,execution_state,user_outcome,settled_at,invalidation_triggered,trade_bias,created_at",
        )
        .in("id", tradeIds);
      if (error) throw error;
      const map: Record<string, CommunityTradeEligibilityInput> = {};
      for (const t of (data ?? []) as CommunityTradeEligibilityInput[]) {
        map[t.id] = t;
      }
      return map;
    },

    async loadCreatorPrefsByUserId(userIds) {
      if (!userIds.length) return {};
      const { data, error } = await client
        .from("profiles")
        .select("id,community_outcome_reminders,auto_scan_reminders")
        .in("id", userIds);
      if (error) throw error;
      const map: Record<string, boolean> = {};
      for (const p of (data ?? []) as {
        id: string;
        community_outcome_reminders?: boolean | null;
        auto_scan_reminders?: boolean | null;
      }[]) {
        map[p.id] =
          p.community_outcome_reminders !== false && p.auto_scan_reminders !== false;
      }
      return map;
    },

    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const { data, error } = await client
        .from("community_outcome_reminders")
        .update({
          status: "cancelled",
          dismissed: true,
          processing_at: null,
          next_retry_at: null,
          cancelled_reason: cancelledReason,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "processing")
        .eq("processing_at", expectedProcessingAt)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.id);
    },

    async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
      const patch: Record<string, any> = {
        status: "sent",
        notified_at: nowIso,
        processing_at: null,
        next_retry_at: null,
        last_error: null,
        updated_at: nowIso,
      };
      if (pushSentAt !== undefined) {
        patch.push_sent_at = pushSentAt;
      }
      const { data, error } = await client
        .from("community_outcome_reminders")
        .update(patch)
        .eq("id", id)
        .eq("status", "processing")
        .eq("processing_at", expectedProcessingAt)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.id);
    },

    async markFailed({
      id,
      expectedProcessingAt,
      nowIso,
      retryCount,
      nextRetryAt,
      lastError,
      permanent,
      notifiedAt,
    }) {
      const patch: Record<string, any> = {
        status: "failed",
        dismissed: permanent === true,
        retry_count: retryCount,
        next_retry_at: permanent === true ? null : nextRetryAt,
        last_error: lastError,
        processing_at: null,
        updated_at: nowIso,
      };
      if (notifiedAt !== undefined) {
        patch.notified_at = notifiedAt;
      }
      const { data, error } = await client
        .from("community_outcome_reminders")
        .update(patch)
        .eq("id", id)
        .eq("status", "processing")
        .eq("processing_at", expectedProcessingAt)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.id);
    },

    async insertNotification(row) {
      const { error } = await client.from("notifications").insert(row);
      if (error) {
        if (error.code === "23505" || /duplicate key/i.test(String(error.message ?? ""))) {
          return;
        }
        throw error;
      }
    },

    async insertFollowUpReminder(row) {
      const { error } = await client.from("community_outcome_reminders").insert({
        trade_id: row.trade_id,
        user_id: row.user_id,
        pair: row.pair,
        trade_type: row.trade_type,
        timeframe: row.timeframe,
        cycle_number: row.cycle_number,
        reminder_stage: row.reminder_stage,
        status: "pending",
        remind_at: row.remind_at,
      });
      if (error) {
        if (error.code === "23505" || /duplicate key/i.test(String(error.message ?? ""))) {
          return;
        }
        throw error;
      }
    },

    sendPush: sendPushToUser,
  };
}

export async function dispatchDueCommunityOutcomeRemindersWithStore(
  store: CommunityOutcomeStore,
  opts?: { limit?: number; now?: Date },
): Promise<{
  claimed: number;
  delivered: number;
  sentRows: number;
  cancelledRows: number;
  failedRows: number;
}> {
  const now = opts?.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const candidates = await store.listDueCandidates({
    nowIso,
    staleLeaseIso: new Date(nowMs - REMINDER_LEASE_MS).toISOString(),
    retryBeforeIso: new Date(nowMs - FAILED_RETRY_COOLDOWN_MS).toISOString(),
    minRemindAtIso: new Date(nowMs - FAILED_MAX_AGE_MS).toISOString(),
    limit: opts?.limit ?? 100,
  });

  if (!candidates.length) {
    return { claimed: 0, delivered: 0, sentRows: 0, cancelledRows: 0, failedRows: 0 };
  }

  const claimedRows: CommunityOutcomeReminderRow[] = [];
  for (const row of candidates) {
    if (row.status === "failed" && Date.parse(row.remind_at) < nowMs - FAILED_MAX_AGE_MS) {
      continue;
    }
    const claimed = await store.claimCandidate({
      id: row.id,
      expectedStatus: row.status as "pending" | "processing" | "failed",
      expectedProcessingAt: row.processing_at,
      expectedUpdatedAt: row.updated_at,
      claimIso: nowIso,
    });
    if (claimed) claimedRows.push(claimed);
  }

  if (!claimedRows.length) {
    return { claimed: 0, delivered: 0, sentRows: 0, cancelledRows: 0, failedRows: 0 };
  }

  const tradeIds = Array.from(new Set(claimedRows.map((r) => r.trade_id)));
  const tradesById = await store.loadTradesById(tradeIds);
  const userIds = Array.from(
    new Set(
      claimedRows
        .map((r) => tradesById[r.trade_id]?.user_id ?? r.user_id)
        .filter(Boolean),
    ),
  );
  const prefsByUserId = await store.loadCreatorPrefsByUserId(userIds);

  let delivered = 0;
  let sentRows = 0;
  let cancelledRows = 0;
  let failedRows = 0;

  for (const reminder of claimedRows) {
    const lease = reminder.processing_at ?? nowIso;
    const trade = tradesById[reminder.trade_id];
    const creatorId = trade?.user_id ?? reminder.user_id;
    const prefsEnabled = prefsByUserId[creatorId];

    const check = evaluateCommunityOutcomeEligibility(trade, reminder.user_id, prefsEnabled, nowMs);
    if (!check.eligible) {
      const cancelled = await store.markCancelled({
        id: reminder.id,
        expectedProcessingAt: lease,
        nowIso: new Date().toISOString(),
        cancelledReason: check.reason,
      });
      if (cancelled) cancelledRows += 1;
      continue;
    }

    const verifiedTrade = trade!;
    const copy = buildCommunityOutcomeNotificationCopy({
      tradeId: verifiedTrade.id,
      pair: verifiedTrade.pair,
      stage: reminder.reminder_stage,
      cycleNumber: reminder.cycle_number,
      executionState: verifiedTrade.execution_state,
    });

    const alreadyPushed = Boolean(reminder.push_sent_at);
    let pushDispatched = alreadyPushed;
    let pushSentAt: string | null = reminder.push_sent_at ?? null;

    try {
      if (!alreadyPushed) {
        const pushRes = await store.sendPush(verifiedTrade.user_id, {
          title: copy.title,
          body: copy.body,
          url: copy.url,
          tag: copy.tag,
          requireInteraction: false,
        });

        const permanentCount = pushRes.permanentFailed ?? 0;
        const transientCount =
          pushRes.transientFailed ?? Math.max(0, pushRes.failed - permanentCount);

        if (pushRes.sent === 0 && pushRes.failed > 0) {
          const nextRetryCount = (reminder.retry_count ?? 0) + 1;
          const permanentStatus = transientCount === 0 && permanentCount > 0;
          const retryExhausted = nextRetryCount >= MAX_REMINDER_RETRIES;
          const terminal = permanentStatus || retryExhausted;
          const failTimeIso = new Date().toISOString();
          const updated = await store.markFailed({
            id: reminder.id,
            expectedProcessingAt: lease,
            nowIso: failTimeIso,
            retryCount: nextRetryCount,
            nextRetryAt: terminal ? null : computeNextRetryIso(nextRetryCount, nowMs),
            lastError: permanentStatus
              ? "permanent_push_failure"
              : retryExhausted
                ? "retry_limit_exceeded"
                : "transient_push_failure",
            permanent: terminal,
            ...(terminal ? { notifiedAt: failTimeIso } : {}),
          });
          if (updated) {
            failedRows += 1;
            if (terminal) {
              try {
                await store.insertNotification({
                  user_id: verifiedTrade.user_id,
                  type: copy.type,
                  trade_id: verifiedTrade.id,
                  community_reminder_id: reminder.id,
                  title: copy.title,
                  body: copy.body,
                  url: copy.url,
                });
              } catch (notifErr) {
                console.warn("[push] community in-app fallback notification failed", notifErr);
              }
            }
          }
          continue;
        }

        delivered += pushRes.sent;
        pushDispatched = true;
        if (pushRes.sent > 0) {
          pushSentAt = new Date().toISOString();
        }
      }

      const sentAtIso = new Date().toISOString();
      const markedSent = await store.markSent({
        id: reminder.id,
        expectedProcessingAt: lease,
        nowIso: sentAtIso,
        pushSentAt,
      });
      if (!markedSent) {
        continue;
      }
      sentRows += 1;

      try {
        await store.insertNotification({
          user_id: verifiedTrade.user_id,
          type: copy.type,
          trade_id: verifiedTrade.id,
          community_reminder_id: reminder.id,
          title: copy.title,
          body: copy.body,
          url: copy.url,
        });
      } catch (notifErr) {
        console.warn("[push] community outcome notification insert failed", notifErr);
      }

      if (reminder.cycle_number < MAX_AUTO_COMMUNITY_CYCLES) {
        const nextRemindAt = computeNextFollowUpIso(
          verifiedTrade.trade_type,
          verifiedTrade.timeframe,
          reminder.cycle_number,
          nowMs,
        );
        await store
          .insertFollowUpReminder({
            trade_id: verifiedTrade.id,
            user_id: verifiedTrade.user_id,
            pair: verifiedTrade.pair,
            trade_type: verifiedTrade.trade_type || reminder.trade_type,
            timeframe: verifiedTrade.timeframe,
            cycle_number: reminder.cycle_number + 1,
            reminder_stage: "follow_up",
            remind_at: nextRemindAt,
          })
          .catch((err) => {
            console.warn("[push] failed to schedule next community outcome cycle", err);
          });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "push_error";
      if (pushDispatched) {
        const retried = await store
          .markSent({
            id: reminder.id,
            expectedProcessingAt: lease,
            nowIso: new Date().toISOString(),
            pushSentAt,
          })
          .catch(() => false);
        if (retried) sentRows += 1;
        else failedRows += 1;
      } else {
        const permanentStatus = msg === "push_not_configured";
        const nextRetryCount = (reminder.retry_count ?? 0) + 1;
        const terminal = permanentStatus || nextRetryCount >= MAX_REMINDER_RETRIES;
        const failTimeIso = new Date().toISOString();
        const marked = await store
          .markFailed({
            id: reminder.id,
            expectedProcessingAt: lease,
            nowIso: failTimeIso,
            retryCount: nextRetryCount,
            nextRetryAt: terminal ? null : computeNextRetryIso(nextRetryCount, nowMs),
            lastError: msg.slice(0, 200) || "push_exception",
            permanent: terminal,
            ...(terminal ? { notifiedAt: failTimeIso } : {}),
          })
          .catch(() => false);
        if (marked && terminal) {
          try {
            await store.insertNotification({
              user_id: verifiedTrade.user_id,
              type: copy.type,
              trade_id: verifiedTrade.id,
              community_reminder_id: reminder.id,
              title: copy.title,
              body: copy.body,
              url: copy.url,
            });
          } catch (notifErr) {
            console.warn("[push] community in-app fallback notification failed", notifErr);
          }
        }
        failedRows += 1;
      }
    }
  }

  return {
    claimed: claimedRows.length,
    delivered,
    sentRows,
    cancelledRows,
    failedRows,
  };
}

export async function dispatchDueCommunityOutcomeReminders(opts?: { limit?: number }) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return dispatchDueCommunityOutcomeRemindersWithStore(
    createSupabaseCommunityOutcomeStore(supabaseAdmin),
    opts,
  );
}
