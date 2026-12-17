/**
 * Server-side Private Message Push Notification Coordination (CE-07).
 *
 * - Enforces strictly generic push copy (no message body, no private trade info).
 * - Uses atomic database RPC (`dm_claim_push_notification`) for cross-Worker idempotency,
 *   recipient preference enforcement, block/rejection checks, and per-thread cooldown grouping.
 * - Reuses existing unified Android FCM + Web Push / iPhone PWA dispatch without creating
 *   permanent per-message notification rows.
 * - Never throws back to message persistence callers on push failure.
 */

import type { FcmSendPayload } from "@/lib/native-push.server";
import type { PushSendSummary } from "@/lib/push.server";

export const DM_PUSH_TITLE = "NjikoTrade";
export const DM_PUSH_BODY = "You have a new private message. Open NjikoTrade to view.";
export const DM_PUSH_COOLDOWN_SECONDS = 60;

export type DmPushClaimResult = {
  should_notify: boolean;
  reason?: string;
  recipient_id?: string;
  thread_id?: string;
  message_id?: string;
  thread_status?: string;
};

export type DmPushTriggerInput = {
  threadId: string;
  messageId: string;
  senderId: string;
  deduplicated?: boolean;
};

export type DmPushDispatchResult = {
  dispatched: boolean;
  skippedReason: string | null;
  recipientId?: string;
  summary?: PushSendSummary;
  error?: string;
};

export type DmPushDispatcherDeps = {
  claimPushSlot: (args: {
    _thread_id: string;
    _message_id: string;
    _sender_id: string;
    _cooldown_seconds: number;
  }) => Promise<DmPushClaimResult>;
  sendPushToUser: (
    userId: string,
    payload: FcmSendPayload,
  ) => Promise<PushSendSummary>;
  cooldownSeconds?: number;
};

/**
 * Builds the strictly generic push notification payload for a DM thread.
 * Contains no message text, sender handle, or referenced setup details.
 */
export function buildDmPushPayload(threadId: string): FcmSendPayload {
  return {
    title: DM_PUSH_TITLE,
    body: DM_PUSH_BODY,
    url: `/messages/${threadId}`,
    tag: `dm-${threadId}`,
    isPrivateMessage: true,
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

  let claim: DmPushClaimResult;
  try {
    claim = await deps.claimPushSlot({
      _thread_id: input.threadId,
      _message_id: input.messageId,
      _sender_id: input.senderId,
      _cooldown_seconds: deps.cooldownSeconds ?? DM_PUSH_COOLDOWN_SECONDS,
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
      skippedReason: claim?.reason || "suppressed",
    };
  }

  // Defense in depth: never notify the message sender.
  if (claim.recipient_id === input.senderId) {
    return { dispatched: false, skippedReason: "self_recipient" };
  }

  const payload = buildDmPushPayload(claim.thread_id || input.threadId);
  try {
    const summary = await deps.sendPushToUser(claim.recipient_id, payload);
    return {
      dispatched: (summary?.sent ?? 0) > 0,
      skippedReason: (summary?.sent ?? 0) > 0 ? null : "no_active_devices_or_suppressed",
      recipientId: claim.recipient_id,
      summary,
    };
  } catch (err) {
    // Message persistence must succeed even if push delivery is unavailable or errors out.
    return {
      dispatched: false,
      skippedReason: "push_delivery_error",
      recipientId: claim.recipient_id,
      error: err instanceof Error ? err.message : "push_delivery_error",
    };
  }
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
    async sendPushToUser(userId, payload) {
      return sendPushToUser(userId, payload);
    },
  };

  return (input) => dispatchDmPushNotificationWithDeps(input, deps);
}
