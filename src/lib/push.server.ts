import { buildPushPayload, type PushSubscription } from "@block65/webcrypto-web-push";

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  requireInteraction?: boolean;
};

type SubscriptionRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

export function isPushConfigured(): boolean {
  const publicKey = process.env["VAPID_PUBLIC_KEY"];
  const privateKey = process.env["VAPID_PRIVATE_KEY"];
  return Boolean(publicKey && privateKey);
}

function vapid() {
  const publicKey = process.env["VAPID_PUBLIC_KEY"];
  const privateKey = process.env["VAPID_PRIVATE_KEY"];
  const subject = process.env["VAPID_SUBJECT"] || "mailto:support@njikotrade.com";
  if (!publicKey || !privateKey) throw new Error("push_not_configured");
  return { subject, publicKey, privateKey };
}

/** Sends one payload to a single stored subscription. */
async function sendToSubscription(row: SubscriptionRow, payload: PushPayload) {
  const subscription: PushSubscription = {
    endpoint: row.endpoint,
    expirationTime: null,
    keys: { p256dh: row.p256dh, auth: row.auth },
  };

  const request = await buildPushPayload(
    { data: payload as unknown as Record<string, string>, options: { ttl: 3600, urgency: "high" } },
    subscription,
    vapid(),
  );

  const res = await fetch(row.endpoint, request as unknown as RequestInit);
  return { ok: res.ok, status: res.status };
}

function isEndpointGoneStatus(status: number): boolean {
  return status === 404 || status === 410;
}

function isAuthConfigPushStatus(status: number): boolean {
  return status === 401 || status === 403;
}

function isPermanentPushStatus(status: number): boolean {
  return isEndpointGoneStatus(status) || isAuthConfigPushStatus(status) || status === 400 || status === 413;
}

export type PushSendSummary = {
  sent: number;
  failed: number;
  permanentFailed: number;
  transientFailed: number;
  authFailed: number;
  payloadRejected?: number;
  gonePruned: number;
  totalSubscriptions?: number;
  skipped?: number;
  truncated?: boolean;
  configError?: string | null;
};

/**
 * Fans a payload to stored push subscriptions, pruning only endpoint-specific
 * gone/unsubscribed endpoints (404/410) and leaving 400/401/403 intact.
 */
export async function dispatchPushSubscriptions(
  subs: SubscriptionRow[],
  payload: PushPayload,
  sendFn: (row: SubscriptionRow, payload: PushPayload) => Promise<{ ok: boolean; status: number }>,
  pruneDeadIds?: (ids: string[]) => Promise<void>,
): Promise<PushSendSummary> {
  if (!subs.length) {
    return {
      sent: 0,
      failed: 0,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: 0,
      payloadRejected: 0,
      gonePruned: 0,
    };
  }

  let sent = 0;
  let failed = 0;
  let permanentFailed = 0;
  let transientFailed = 0;
  let authFailed = 0;
  let payloadRejected = 0;
  const dead: string[] = [];

  await Promise.all(
    subs.map(async (row) => {
      try {
        const res = await sendFn(row, payload);
        if (res.ok) {
          sent += 1;
        } else {
          failed += 1;
          if (isEndpointGoneStatus(res.status)) dead.push(row.id);
          if (isAuthConfigPushStatus(res.status)) authFailed += 1;
          if (res.status === 400 || res.status === 413) payloadRejected += 1;
          if (isPermanentPushStatus(res.status)) permanentFailed += 1;
          else transientFailed += 1;
          if (!isEndpointGoneStatus(res.status)) {
            console.warn(
              isAuthConfigPushStatus(res.status)
                ? `[push] push auth/VAPID rejected (${res.status}) — subscription preserved`
                : `[push] endpoint responded ${res.status}`,
            );
          }
        }
      } catch (err) {
        failed += 1;
        transientFailed += 1;
        console.warn("[push] send failed", err instanceof Error ? err.message : err);
      }
    }),
  );

  if (dead.length && pruneDeadIds) {
    await pruneDeadIds(dead);
  }

  return {
    sent,
    failed,
    permanentFailed,
    transientFailed,
    authFailed,
    payloadRejected,
    gonePruned: dead.length,
  };
}

/**
 * Fan-out a notification to every device a user registered.
 * Only definitively expired/unsubscribed endpoints (404/410) are pruned.
 */
export async function sendPushToUser(userId: string, payload: PushPayload) {
  // Validate VAPID config before checking subscriptions so callers can
  // classify configuration absence distinctly if needed.
  vapid();

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: subs } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId);

  return dispatchPushSubscriptions(
    (subs ?? []) as SubscriptionRow[],
    payload,
    sendToSubscription,
    async (dead) => {
      await supabaseAdmin.from("push_subscriptions").delete().in("id", dead);
    },
  );
}

export async function dispatchPushBatchWithCap(
  allSubs: SubscriptionRow[],
  payload: PushPayload,
  sendFn: (row: SubscriptionRow, payload: PushPayload) => Promise<{ ok: boolean; status: number }>,
  pruneDeadIds?: (ids: string[]) => Promise<void>,
  opts?: { batchSize?: number; budgetMs?: number; maxSubscriptions?: number; now?: () => number },
): Promise<PushSendSummary> {
  const batchSize = Math.max(1, Math.min(opts?.batchSize ?? 6, 12));
  const budgetMs = opts?.budgetMs ?? 8_000;
  const maxSubscriptions = opts?.maxSubscriptions ?? 30;
  const now = opts?.now ?? Date.now;
  const deadline = now() + budgetMs;

  const totalSubscriptions = allSubs.length;
  const targetSubs = allSubs.slice(0, maxSubscriptions);
  const deadIds: string[] = [];
  let attempted = 0;
  const totals: PushSendSummary = {
    sent: 0,
    failed: 0,
    permanentFailed: 0,
    transientFailed: 0,
    authFailed: 0,
    payloadRejected: 0,
    gonePruned: 0,
    totalSubscriptions,
    skipped: 0,
    truncated: false,
  };

  for (let i = 0; i < targetSubs.length; i += batchSize) {
    if (now() >= deadline) break;
    const chunk = targetSubs.slice(i, i + batchSize);
    attempted += chunk.length;
    const part = await dispatchPushSubscriptions(
      chunk,
      payload,
      sendFn,
      async (dead) => {
        deadIds.push(...dead);
      },
    );
    totals.sent += part.sent;
    totals.failed += part.failed;
    totals.permanentFailed += part.permanentFailed;
    totals.transientFailed += part.transientFailed;
    totals.authFailed += part.authFailed;
    totals.payloadRejected = (totals.payloadRejected ?? 0) + (part.payloadRejected ?? 0);
  }

  const skipped = Math.max(0, totalSubscriptions - attempted);
  totals.skipped = skipped;
  totals.truncated = skipped > 0;
  if (skipped > 0) {
    console.warn("[push] batch truncated; remaining follower pushes skipped", {
      totalSubscriptions,
      attempted,
      sent: totals.sent,
      failed: totals.failed,
      skipped,
    });
  }

  if (deadIds.length && pruneDeadIds) {
    await pruneDeadIds(deadIds);
    totals.gonePruned = deadIds.length;
  }

  return totals;
}

/**
 * Bulk-fetches subscriptions across all eligible followers and dispatches
 * pushes in small connection-bounded batches without hiding skipped deliveries.
 */
export async function sendPushToUsersBatch(
  userIds: string[],
  payload: PushPayload,
  opts?: { batchSize?: number; budgetMs?: number; maxSubscriptions?: number },
): Promise<PushSendSummary> {
  if (!userIds.length || !isPushConfigured()) {
    return {
      sent: 0,
      failed: 0,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: 0,
      payloadRejected: 0,
      gonePruned: 0,
      totalSubscriptions: 0,
      skipped: 0,
      truncated: false,
      configError: isPushConfigured() ? null : "push_not_configured",
    };
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const allSubs: SubscriptionRow[] = [];
  for (let i = 0; i < userIds.length; i += 100) {
    const chunk = userIds.slice(i, i + 100);
    const { data: subs } = await supabaseAdmin
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .in("user_id", chunk);
    if (subs?.length) {
      allSubs.push(...(subs as SubscriptionRow[]));
    }
  }

  return dispatchPushBatchWithCap(
    allSubs,
    payload,
    sendToSubscription,
    async (deadIds) => {
      await supabaseAdmin.from("push_subscriptions").delete().in("id", deadIds);
    },
    opts,
  );
}
