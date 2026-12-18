/**
 * Server-side Private Message Push Notification Coordination (CE-07 / CE-09).
 *
 * - Enforces strictly generic push copy (no message body, no private trade info).
 * - Uses atomic database RPCs (`dm_claim_push_notification`, `dm_finalize_push_dispatch`,
 *   `dm_claim_due_push_dispatches`) for cross-Worker idempotency, deferred unread cooldown
 *   recovery, endpoint-scoped retries (max 3), and abandoned claim lease recovery.
 * - Retries target only failed or unresolved endpoints using internal row UUIDs and never resend
 *   to endpoints that already recorded provider acceptance for the same message.
 *   (Unavoidable edge-case limitation: if an external push provider accepts an HTTP request immediately
 *    before a Worker crashes before `dm_finalize_push_dispatch` records acceptance, recovering that
 *    abandoned claim may re-dispatch to the unresolved endpoint.)
 * - Distinguishes provider acceptance (FCM / Web Push HTTP 2xx) from confirmed device display.
 */

import type { FcmSendPayload } from "@/lib/native-push.server";
import type { PushSendSummary, PushTargetFilter } from "@/lib/push.server";

export const DM_PUSH_TITLE = "NjikoTrade";
export const DM_PUSH_BODY = "You have a new private message. Open NjikoTrade to view.";
export const DM_PUSH_COOLDOWN_SECONDS = 60;
export const DM_PUSH_TTL_SECONDS = 86_400;

export type DmPushClaimResult = {
  should_notify: boolean;
  reason?: string;
  claim_id?: string;
  recipient_id?: string;
  thread_id?: string;
  message_id?: string;
  thread_status?: string;
  cooldown_seconds?: number;
  deferred?: boolean;
};

export type DmPushTriggerInput = {
  threadId: string;
  messageId: string;
  senderId: string;
  deduplicated?: boolean;
};

export type DmPushDispatchResult = {
  dispatched: boolean;
  providerAccepted?: boolean;
  partialFailure?: boolean;
  deferred?: boolean;
  skippedReason: string | null;
  recipientId?: string;
  summary?: PushSendSummary;
  error?: string;
};

export type DmPushDueClaimItem = {
  claim_id: string;
  recipient_id: string;
  thread_id: string;
  message_id: string;
  sender_id: string;
  is_retry?: boolean;
  retry_count?: number;
  recovered_from_abandoned?: boolean;
  target_native_device_ids?: string[] | null;
  target_web_sub_ids?: string[] | null;
  exclude_native_device_ids?: string[];
  exclude_web_sub_ids?: string[];
};

export type DmPushDueBatchResult = {
  claims: DmPushDueClaimItem[];
  cancelled: number;
  expired: number;
  abandonedRecovered: number;
};

export type DmPushFinalizeArgs = {
  _recipient_id: string;
  _thread_id: string;
  _claim_id: string;
  _accepted_count: number;
  _transient_failed_count: number;
  _permanent_failed_count: number;
  _last_error: string | null;
  _cooldown_seconds: number;
  _accepted_native_ids?: string[];
  _accepted_web_ids?: string[];
  _failed_native_ids?: string[];
  _failed_web_ids?: string[];
};

export type DmPushDispatcherDeps = {
  claimPushSlot: (args: {
    _thread_id: string;
    _message_id: string;
    _sender_id: string;
    _cooldown_seconds: number;
  }) => Promise<DmPushClaimResult>;
  finalizePushDispatch?: (args: DmPushFinalizeArgs) => Promise<unknown>;
  sendPushToUser: (
    userId: string,
    payload: FcmSendPayload,
    filter?: PushTargetFilter,
  ) => Promise<PushSendSummary>;
  cooldownSeconds?: number;
};

export type DmDuePushDispatcherDeps = {
  claimDueDispatches: (args: {
    _limit: number;
    _ttl_seconds: number;
  }) => Promise<DmPushDueBatchResult>;
  finalizePushDispatch: (args: DmPushFinalizeArgs) => Promise<unknown>;
  sendPushToUser: (
    userId: string,
    payload: FcmSendPayload,
    filter?: PushTargetFilter,
  ) => Promise<PushSendSummary>;
  cooldownSeconds?: number;
};

export type DmDuePushRunSummary = {
  claimed: number;
  providerAccepted: number;
  partialFailures: number;
  transientFailed: number;
  permanentFailed: number;
  cancelled: number;
  expired: number;
  abandonedRecovered: number;
};

/**
 * Builds the strictly generic push notification payload for a DM thread.
 * Uses a stable message-scoped tag so retries deduplicate cleanly without silently
 * replacing distinct messages on lock screens.
 */
export function buildDmPushPayload(threadId: string, messageId?: string): FcmSendPayload {
  const cleanMsg = typeof messageId === "string" ? messageId.trim() : "";
  return {
    title: DM_PUSH_TITLE,
    body: DM_PUSH_BODY,
    url: `/messages/${threadId}`,
    tag: cleanMsg ? `dm-${threadId}-${cleanMsg}` : `dm-${threadId}`,
    isPrivateMessage: true,
    ttlSeconds: DM_PUSH_TTL_SECONDS,
    urgency: "high",
  };
}

async function executeClaimedPushDispatch(input: {
  claimId?: string;
  recipientId: string;
  threadId: string;
  messageId: string;
  cooldownSeconds: number;
  targetFilter?: PushTargetFilter;
  sendPushToUser: DmPushDispatcherDeps["sendPushToUser"];
  finalizePushDispatch?: DmPushDispatcherDeps["finalizePushDispatch"];
}): Promise<DmPushDispatchResult> {
  const payload = buildDmPushPayload(input.threadId, input.messageId);
  let summary: PushSendSummary | undefined;
  let caughtError: string | null = null;

  try {
    summary = input.targetFilter
      ? await input.sendPushToUser(input.recipientId, payload, input.targetFilter)
      : await input.sendPushToUser(input.recipientId, payload);
  } catch (err) {
    caughtError = err instanceof Error ? err.message.slice(0, 120) : "push_delivery_error";
  }

  const accepted = summary?.sent ?? 0;
  const transientFailed = caughtError ? 1 : (summary?.transientFailed ?? 0);
  const permanentFailed = summary?.permanentFailed ?? 0;
  const lastError =
    caughtError ??
    summary?.lastError ??
    summary?.configError ??
    (accepted === 0 && (summary?.failed ?? 0) === 0 ? "no_active_devices_or_suppressed" : null);

  if (input.claimId && input.finalizePushDispatch) {
    await input
      .finalizePushDispatch({
        _recipient_id: input.recipientId,
        _thread_id: input.threadId,
        _claim_id: input.claimId,
        _accepted_count: accepted,
        _transient_failed_count: transientFailed,
        _permanent_failed_count: permanentFailed,
        _last_error: lastError,
        _cooldown_seconds: input.cooldownSeconds,
        _accepted_native_ids: summary?.acceptedNativeIds ?? [],
        _accepted_web_ids: summary?.acceptedWebIds ?? [],
        _failed_native_ids: caughtError
          ? [...(input.targetFilter?.targetNativeDeviceIds ?? [])]
          : (summary?.transientFailedNativeIds ?? []),
        _failed_web_ids: caughtError
          ? [...(input.targetFilter?.targetWebSubIds ?? [])]
          : (summary?.transientFailedWebIds ?? []),
      })
      .catch(() => {});
  }

  if (caughtError) {
    return {
      dispatched: false,
      providerAccepted: false,
      skippedReason: "push_delivery_error",
      recipientId: input.recipientId,
      error: caughtError,
    };
  }

  return {
    dispatched: accepted > 0,
    providerAccepted: accepted > 0,
    partialFailure: accepted > 0 && transientFailed > 0,
    skippedReason: accepted > 0 ? null : lastError || "no_active_devices_or_suppressed",
    recipientId: input.recipientId,
    summary,
  };
}

/**
 * Claims an idempotent, cooldown-gated push notification slot and dispatches generic
 * Android FCM + Web Push alerts to the intended recipient only.
 */
export async function dispatchDmPushNotificationWithDeps(
  input: DmPushTriggerInput,
  deps: DmPushDispatcherDeps,
): Promise<DmPushDispatchResult> {
  if (!input.threadId || !input.messageId || !input.senderId) {
    return { dispatched: false, skippedReason: "invalid_input" };
  }
  if (input.deduplicated) {
    return { dispatched: false, skippedReason: "deduplicated" };
  }

  const cooldownSeconds = deps.cooldownSeconds ?? DM_PUSH_COOLDOWN_SECONDS;
  let claim: DmPushClaimResult;
  try {
    claim = await deps.claimPushSlot({
      _thread_id: input.threadId,
      _message_id: input.messageId,
      _sender_id: input.senderId,
      _cooldown_seconds: cooldownSeconds,
    });
  } catch (err) {
    return {
      dispatched: false,
      skippedReason: "claim_failed",
      error: err instanceof Error ? err.message : "claim_failed",
    };
  }

  if (!claim?.should_notify || !claim.recipient_id) {
    return {
      dispatched: false,
      deferred: Boolean(claim?.deferred),
      skippedReason: claim?.reason || "suppressed",
    };
  }

  // Defense in depth: never notify the message sender.
  if (claim.recipient_id === input.senderId) {
    return { dispatched: false, skippedReason: "self_recipient" };
  }

  return executeClaimedPushDispatch({
    claimId: claim.claim_id,
    recipientId: claim.recipient_id,
    threadId: claim.thread_id || input.threadId,
    messageId: claim.message_id || input.messageId,
    cooldownSeconds,
    sendPushToUser: deps.sendPushToUser,
    finalizePushDispatch: deps.finalizePushDispatch,
  });
}

/**
 * Processes due deferred unread cooldown notifications, bounded retries, and
 * abandoned dispatch leases reclaimed from `dm_claim_due_push_dispatches`.
 * Retries target only failed or unresolved endpoint IDs while never resending
 * to endpoints that already recorded acceptance for the same message.
 */
export async function dispatchDueDmPushNotificationsWithDeps(
  deps: DmDuePushDispatcherDeps,
  opts?: { limit?: number; ttlSeconds?: number },
): Promise<DmDuePushRunSummary> {
  const batch = await deps.claimDueDispatches({
    _limit: opts?.limit ?? 20,
    _ttl_seconds: opts?.ttlSeconds ?? DM_PUSH_TTL_SECONDS,
  });
  const claims = Array.isArray(batch?.claims) ? batch.claims : [];
  const cooldownSeconds = deps.cooldownSeconds ?? DM_PUSH_COOLDOWN_SECONDS;

  let providerAccepted = 0;
  let partialFailures = 0;
  let transientFailed = 0;
  let permanentFailed = 0;

  for (const c of claims) {
    if (!c?.claim_id || !c?.recipient_id || !c?.thread_id || !c?.message_id) continue;
    if (c.recipient_id === c.sender_id) continue;

    const targetFilter: PushTargetFilter | undefined =
      c.is_retry ||
      Array.isArray(c.target_native_device_ids) ||
      Array.isArray(c.target_web_sub_ids) ||
      (c.exclude_native_device_ids?.length ?? 0) > 0 ||
      (c.exclude_web_sub_ids?.length ?? 0) > 0
        ? {
            targetNativeDeviceIds: c.target_native_device_ids ?? null,
            targetWebSubIds: c.target_web_sub_ids ?? null,
            excludeNativeDeviceIds: c.exclude_native_device_ids ?? [],
            excludeWebSubIds: c.exclude_web_sub_ids ?? [],
          }
        : undefined;

    const outcome = await executeClaimedPushDispatch({
      claimId: c.claim_id,
      recipientId: c.recipient_id,
      threadId: c.thread_id,
      messageId: c.message_id,
      cooldownSeconds,
      targetFilter,
      sendPushToUser: deps.sendPushToUser,
      finalizePushDispatch: deps.finalizePushDispatch,
    });
    if (outcome.providerAccepted) {
      providerAccepted += 1;
      if (outcome.partialFailure) partialFailures += 1;
    } else if ((outcome.summary?.transientFailed ?? 0) > 0 || outcome.error) {
      transientFailed += 1;
    } else {
      permanentFailed += 1;
    }
  }

  return {
    claimed: claims.length,
    providerAccepted,
    partialFailures,
    transientFailed,
    permanentFailed,
    cancelled: Number(batch?.cancelled ?? 0),
    expired: Number(batch?.expired ?? 0),
    abandonedRecovered: Number(batch?.abandonedRecovered ?? 0),
  };
}

export async function createSupabaseDmPushDispatcher(opts?: {
  cooldownSeconds?: number;
}): Promise<(input: DmPushTriggerInput) => Promise<DmPushDispatchResult>> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { sendPushToUser } = await import("@/lib/push.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  const deps: DmPushDispatcherDeps = {
    cooldownSeconds: opts?.cooldownSeconds ?? DM_PUSH_COOLDOWN_SECONDS,
    async claimPushSlot(args) {
      const { data, error } = await admin.rpc("dm_claim_push_notification", args);
      if (error) throw new Error(error.message);
      return (data ?? { should_notify: false, reason: "empty_claim" }) as DmPushClaimResult;
    },
    async finalizePushDispatch(args) {
      const { data, error } = await admin.rpc("dm_finalize_push_dispatch", args);
      if (error) return null;
      return data;
    },
    async sendPushToUser(userId, payload, filter) {
      return sendPushToUser(userId, payload, filter);
    },
  };

  return (input) => dispatchDmPushNotificationWithDeps(input, deps);
}

export async function dispatchDueDmPushNotifications(opts?: {
  limit?: number;
  ttlSeconds?: number;
}): Promise<DmDuePushRunSummary> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { sendPushToUser } = await import("@/lib/push.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  return dispatchDueDmPushNotificationsWithDeps(
    {
      cooldownSeconds: DM_PUSH_COOLDOWN_SECONDS,
      async claimDueDispatches(args) {
        const { data, error } = await admin.rpc("dm_claim_due_push_dispatches", args);
        if (error) {
          if (error.message.includes("dm_claim_due_push_dispatches")) {
            return { claims: [], cancelled: 0, expired: 0, abandonedRecovered: 0 };
          }
          throw new Error(error.message);
        }
        return (data ?? {
          claims: [],
          cancelled: 0,
          expired: 0,
          abandonedRecovered: 0,
        }) as DmPushDueBatchResult;
      },
      async finalizePushDispatch(args) {
        const { data, error } = await admin.rpc("dm_finalize_push_dispatch", args);
        if (error) return null;
        return data;
      },
      async sendPushToUser(userId, payload, filter) {
        return sendPushToUser(userId, payload, filter);
      },
    },
    opts,
  );
}
