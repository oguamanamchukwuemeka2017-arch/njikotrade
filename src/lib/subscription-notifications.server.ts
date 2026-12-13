/**
 * Server-side lease-fenced dispatcher for Phase 9B Subscription Expiration
 * & Renewal Notifications.
 *
 * Uses `public.subscription_notifications` (strictly isolated from `scan_alerts`
 * and `community_outcome_reminders`). Enforces entitlement identity, cancels
 * stale reminders after renewal/replacement, supports Phase 9A expiry cleanup,
 * guarantees at most one in-app notification record per event via
 * `uq_notifications_subscription_notification_id`, and delivers multi-device Web
 * Push when available with clean in-app fallback when push is unavailable.
 */
import {
  buildSubscriptionNotificationCopy,
  evaluateSubscriptionNotificationEligibility,
  type SubscriptionNotificationMilestone,
  type SubscriptionNotificationStatus,
  type SubscriptionProfileEligibilityInput,
} from "@/lib/subscription-notifications";
import { sendPushToUser } from "@/lib/push.server";
import {
  MAX_REMINDER_RETRIES,
  REMINDER_LEASE_MS,
} from "@/lib/scan-reminders.server";

const SUB_NOTIF_RETRY_BACKOFF_MS = [60_000, 300_000, 900_000] as const;

function computeNextRetryIso(nextRetryCount: number, nowMs: number): string {
  const idx = Math.max(0, Math.min(SUB_NOTIF_RETRY_BACKOFF_MS.length - 1, nextRetryCount - 1));
  return new Date(nowMs + SUB_NOTIF_RETRY_BACKOFF_MS[idx]).toISOString();
}

export type SubscriptionNotificationRow = {
  id: string;
  user_id: string;
  entitlement_id: string;
  milestone: SubscriptionNotificationMilestone;
  plan_name: string;
  daily_credits: number;
  expires_at: string;
  source_reference: string | null;
  status: SubscriptionNotificationStatus;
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

export type SubscriptionNotificationDispatchSummary = {
  claimed: number;
  delivered: number;
  sentRows: number;
  cancelledRows: number;
  failedRows: number;
};

export type SubscriptionNotificationStore = {
  listDueCandidates: (args: {
    nowIso: string;
    staleLeaseIso: string;
    retryBeforeIso: string;
    limit: number;
    userId?: string;
  }) => Promise<SubscriptionNotificationRow[]>;
  claimCandidate: (args: {
    id: string;
    expectedStatus: "pending" | "processing" | "failed";
    expectedProcessingAt: string | null;
    expectedUpdatedAt: string;
    claimIso: string;
  }) => Promise<SubscriptionNotificationRow | null>;
  loadProfilesByUserId: (
    userIds: string[],
  ) => Promise<Record<string, SubscriptionProfileEligibilityInput>>;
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
    subscription_notification_id: string;
    title: string;
    body: string;
    url: string;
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

function isDuplicateError(error: unknown): boolean {
  const code = (error as any)?.code;
  const msg = String((error as any)?.message ?? error ?? "");
  return code === "23505" || /duplicate key|unique/i.test(msg);
}

export function createSupabaseSubscriptionNotificationStore(
  client: any,
): SubscriptionNotificationStore {
  return {
    async listDueCandidates({ nowIso, staleLeaseIso, retryBeforeIso, limit, userId }) {
      let query = client
        .from("subscription_notifications")
        .select("*")
        .eq("dismissed", false)
        .is("notified_at", null)
        .lte("remind_at", nowIso);

      if (userId) {
        query = query.eq("user_id", userId);
      }

      const { data, error } = await query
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
      return (data ?? []) as SubscriptionNotificationRow[];
    },

    async claimCandidate({
      id,
      expectedStatus,
      expectedProcessingAt,
      expectedUpdatedAt,
      claimIso,
    }) {
      let query = client
        .from("subscription_notifications")
        .update({
          status: "processing",
          processing_at: claimIso,
          updated_at: claimIso,
        })
        .eq("id", id)
        .eq("dismissed", false)
        .is("notified_at", null)
        .eq("status", expectedStatus)
        .eq("updated_at", expectedUpdatedAt);

      if (expectedProcessingAt === null) {
        query = query.is("processing_at", null);
      } else {
        query = query.eq("processing_at", expectedProcessingAt);
      }

      const { data, error } = await query.select("*").maybeSingle();
      if (error) throw error;
      return (data as SubscriptionNotificationRow | null) ?? null;
    },

    async loadProfilesByUserId(userIds) {
      if (!userIds.length) return {};
      const { data, error } = await client
        .from("profiles")
        .select(
          "id,subscription_plan,subscription_daily_credits,subscription_expires_at,subscription_entitlement_id,subscription_notifications,auto_scan_reminders",
        )
        .in("id", userIds);
      if (error) throw error;
      const out: Record<string, SubscriptionProfileEligibilityInput> = {};
      for (const row of data ?? []) {
        out[row.id] = {
          id: row.id,
          subscription_plan: row.subscription_plan ?? null,
          subscription_daily_credits: Number(row.subscription_daily_credits ?? 0),
          subscription_expires_at: row.subscription_expires_at ?? null,
          subscription_entitlement_id: row.subscription_entitlement_id ?? null,
          subscription_notifications: row.subscription_notifications !== false,
          auto_scan_reminders: row.auto_scan_reminders !== false,
        };
      }
      return out;
    },

    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const { data, error } = await client
        .from("subscription_notifications")
        .update({
          status: "cancelled",
          dismissed: true,
          cancelled_reason: cancelledReason,
          processing_at: null,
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
      const { data, error } = await client
        .from("subscription_notifications")
        .update({
          status: "sent",
          notified_at: nowIso,
          push_sent_at: pushSentAt,
          processing_at: null,
          last_error: null,
          next_retry_at: null,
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
      const { data, error } = await client
        .from("subscription_notifications")
        .update({
          status: "failed",
          retry_count: retryCount,
          next_retry_at: nextRetryAt,
          last_error: lastError,
          dismissed: permanent,
          notified_at: notifiedAt ?? null,
          processing_at: null,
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

    async insertNotification(row) {
      const { error } = await client.from("notifications").insert({
        user_id: row.user_id,
        type: row.type,
        subscription_notification_id: row.subscription_notification_id,
        title: row.title,
        body: row.body,
        url: row.url,
      });
      if (error && !isDuplicateError(error)) throw error;
    },

    async sendPush(userId, payload) {
      return sendPushToUser(userId, payload);
    },
  };
}

export async function dispatchDueSubscriptionNotificationsWithStore(
  store: SubscriptionNotificationStore,
  opts?: { limit?: number; nowMs?: number; userId?: string },
): Promise<SubscriptionNotificationDispatchSummary> {
  const limit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 200)));
  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleLeaseIso = new Date(nowMs - REMINDER_LEASE_MS).toISOString();
  const retryBeforeIso = new Date(nowMs - SUB_NOTIF_RETRY_BACKOFF_MS[0]).toISOString();

  const due = await store.listDueCandidates({
    nowIso,
    staleLeaseIso,
    retryBeforeIso,
    limit,
    userId: opts?.userId,
  });

  if (!due.length) {
    return { claimed: 0, delivered: 0, sentRows: 0, cancelledRows: 0, failedRows: 0 };
  }

  const claimedRows: SubscriptionNotificationRow[] = [];
  for (const row of due) {
    if (
      row.status !== "pending" &&
      row.status !== "processing" &&
      row.status !== "failed"
    ) {
      continue;
    }
    const claimIso = new Date(nowMs + claimedRows.length).toISOString();
    const claimed = await store
      .claimCandidate({
        id: row.id,
        expectedStatus: row.status,
        expectedProcessingAt: row.processing_at ?? null,
        expectedUpdatedAt: row.updated_at,
        claimIso,
      })
      .catch(() => null);
    if (claimed) claimedRows.push(claimed);
  }

  if (!claimedRows.length) {
    return { claimed: 0, delivered: 0, sentRows: 0, cancelledRows: 0, failedRows: 0 };
  }

  const userIds = Array.from(new Set(claimedRows.map((r) => r.user_id)));
  const profilesByUserId = await store.loadProfilesByUserId(userIds);

  let delivered = 0;
  let sentRows = 0;
  let cancelledRows = 0;
  let failedRows = 0;

  const revalidateRow = async (row: SubscriptionNotificationRow, checkNowMs: number) => {
    const latestMap = await store.loadProfilesByUserId([row.user_id]).catch(() => profilesByUserId);
    const latestProfile = latestMap[row.user_id] ?? profilesByUserId[row.user_id];
    return evaluateSubscriptionNotificationEligibility({
      milestone: row.milestone,
      entitlementId: row.entitlement_id,
      rowExpiresAtIso: row.expires_at,
      profile: latestProfile,
      nowMs: checkNowMs,
    });
  };

  for (const row of claimedRows) {
    const lease = row.processing_at;
    if (!lease) continue;

    const decision = await revalidateRow(row, nowMs);

    if (!decision.send) {
      if (decision.reason === "not_yet_due") {
        // Return lease gently only if somehow selected before exact timestamp
        await store
          .markFailed({
            id: row.id,
            expectedProcessingAt: lease,
            nowIso: new Date().toISOString(),
            retryCount: row.retry_count,
            nextRetryAt: row.expires_at,
            lastError: "not_yet_due",
            permanent: false,
          })
          .catch(() => false);
        continue;
      }

      const cancelled = await store
        .markCancelled({
          id: row.id,
          expectedProcessingAt: lease,
          nowIso: new Date().toISOString(),
          cancelledReason: decision.reason,
        })
        .catch(() => false);
      if (cancelled) cancelledRows += 1;
      continue;
    }

    const copy = buildSubscriptionNotificationCopy({
      milestone: row.milestone,
      entitlementId: row.entitlement_id,
      planName: row.plan_name,
      dailyCredits: row.daily_credits,
      expiresAtIso: row.expires_at,
    });

    let pushDispatched = false;
    let pushSentAt: string | null = null;
    try {
      const pushRes = await store.sendPush(row.user_id, {
        title: copy.title,
        body: copy.body,
        url: copy.url,
        tag: copy.tag,
        requireInteraction: false,
      });

      const transientOnly = pushRes.sent === 0 && (pushRes.transientFailed ?? 0) > 0;
      if (transientOnly) {
        throw new Error("push_transient_failure");
      }

      pushDispatched = true;
      if (pushRes.sent > 0) {
        delivered += pushRes.sent;
        pushSentAt = new Date().toISOString();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "push_error";
      // When push isn't configured or permanently unavailable, deliver in-app notification cleanly.
      if (msg === "push_not_configured") {
        pushDispatched = true;
        pushSentAt = null;
      } else {
        const postPushDecision = await revalidateRow(row, nowMs);
        if (!postPushDecision.send && postPushDecision.reason !== "not_yet_due") {
          const cancelled = await store
            .markCancelled({
              id: row.id,
              expectedProcessingAt: lease,
              nowIso: new Date().toISOString(),
              cancelledReason: postPushDecision.reason,
            })
            .catch(() => false);
          if (cancelled) cancelledRows += 1;
          continue;
        }
        const nextRetryCount = (row.retry_count ?? 0) + 1;
        const terminal = nextRetryCount >= MAX_REMINDER_RETRIES;
        const failIso = new Date().toISOString();
        const marked = await store
          .markFailed({
            id: row.id,
            expectedProcessingAt: lease,
            nowIso: failIso,
            retryCount: nextRetryCount,
            nextRetryAt: terminal ? null : computeNextRetryIso(nextRetryCount, nowMs),
            lastError: msg.slice(0, 200) || "push_exception",
            permanent: terminal,
            ...(terminal ? { notifiedAt: failIso } : {}),
          })
          .catch(() => false);
        if (marked && terminal) {
          await store
            .insertNotification({
              user_id: row.user_id,
              type: copy.type,
              subscription_notification_id: row.id,
              title: copy.title,
              body: copy.body,
              url: copy.url,
            })
            .catch(() => {});
        }
        failedRows += 1;
        continue;
      }
    }

    if (pushDispatched) {
      const preInboxDecision = await revalidateRow(row, nowMs);
      if (!preInboxDecision.send && preInboxDecision.reason !== "not_yet_due") {
        const cancelled = await store
          .markCancelled({
            id: row.id,
            expectedProcessingAt: lease,
            nowIso: new Date().toISOString(),
            cancelledReason: preInboxDecision.reason,
          })
          .catch(() => false);
        if (cancelled) cancelledRows += 1;
        continue;
      }

      const sentIso = new Date().toISOString();
      const markedSent = await store
        .markSent({
          id: row.id,
          expectedProcessingAt: lease,
          nowIso: sentIso,
          pushSentAt,
        })
        .catch(() => false);
      if (!markedSent) continue;
      sentRows += 1;

      await store
        .insertNotification({
          user_id: row.user_id,
          type: copy.type,
          subscription_notification_id: row.id,
          title: copy.title,
          body: copy.body,
          url: copy.url,
        })
        .catch(() => {});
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

export async function dispatchDueSubscriptionNotifications(opts?: {
  limit?: number;
  userId?: string;
}): Promise<SubscriptionNotificationDispatchSummary> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return dispatchDueSubscriptionNotificationsWithStore(
    createSupabaseSubscriptionNotificationStore(supabaseAdmin),
    opts,
  );
}

/**
 * Best-effort immediate dispatch after genuine subscription payment confirmation.
 * Safe on webhook retries & DB errors: the 5-minute maintenance scheduler retries
 * any pending activation notification idempotently.
 */
export async function notifyActivatedSubscriptionBestEffort(userId: string): Promise<void> {
  if (!userId) return;
  try {
    await dispatchDueSubscriptionNotifications({ limit: 5, userId });
  } catch {
    // Non-fatal: periodic maintenance sweep will deliver any pending activation notice.
  }
}
