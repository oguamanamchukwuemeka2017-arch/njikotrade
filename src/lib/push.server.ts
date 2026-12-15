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
  user_id?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent?: string | null;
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
  nativeSent?: number;
  nativeFailed?: number;
  nativePruned?: number;
  suppressedWebCount?: number;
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
  const {
    dispatchFcmDevices,
    getFcmServerReadiness,
    listActiveNativePushDevicesForUsers,
    selectPreferredPushChannels,
  } = await import("@/lib/native-push.server");

  const webPushConfigured = isPushConfigured();
  const fcmReady = getFcmServerReadiness().fcmConfigured;
  if (!webPushConfigured && !fcmReady) {
    vapid(); // Preserve push_not_configured throw contract when neither push channel is ready.
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [{ data: subs }, nativeDevices] = await Promise.all([
    supabaseAdmin
      .from("push_subscriptions")
      .select("id, user_id, endpoint, p256dh, auth, user_agent")
      .eq("user_id", userId),
    listActiveNativePushDevicesForUsers([userId]),
  ]);

  const { nativeTargets, webTargets, suppressedMobileWebCount } = selectPreferredPushChannels({
    nativeDevices,
    webSubscriptions: (subs ?? []) as SubscriptionRow[],
  });

  const [webSummary, nativeSummary] = await Promise.all([
    webPushConfigured && webTargets.length > 0
      ? dispatchPushSubscriptions(
          webTargets,
          payload,
          sendToSubscription,
          async (dead) => {
            await supabaseAdmin.from("push_subscriptions").delete().in("id", dead);
          },
        )
      : Promise.resolve<PushSendSummary>({
          sent: 0,
          failed: 0,
          permanentFailed: 0,
          transientFailed: 0,
          authFailed: 0,
          payloadRejected: 0,
          gonePruned: 0,
        }),
    nativeTargets.length > 0
      ? dispatchFcmDevices(nativeTargets, payload)
      : Promise.resolve({
          sent: 0,
          failed: 0,
          permanentFailed: 0,
          transientFailed: 0,
          authFailed: 0,
          invalidatedTokens: 0,
          skippedByPreference: 0,
          configError: null,
        }),
  ]);

  return {
    sent: webSummary.sent + nativeSummary.sent,
    failed: webSummary.failed + nativeSummary.failed,
    permanentFailed: webSummary.permanentFailed + nativeSummary.permanentFailed,
    transientFailed: webSummary.transientFailed + nativeSummary.transientFailed,
    authFailed: webSummary.authFailed + nativeSummary.authFailed,
    payloadRejected: webSummary.payloadRejected ?? 0,
    gonePruned: webSummary.gonePruned + nativeSummary.invalidatedTokens,
    nativeSent: nativeSummary.sent,
    nativeFailed: nativeSummary.failed,
    nativePruned: nativeSummary.invalidatedTokens,
    suppressedWebCount: suppressedMobileWebCount,
    configError:
      webSummary.configError ?? (nativeSummary.configError && webTargets.length === 0 ? nativeSummary.configError : null),
  };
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
  const {
    dispatchFcmDevices,
    getFcmServerReadiness,
    listActiveNativePushDevicesForUsers,
    selectPreferredPushChannels,
  } = await import("@/lib/native-push.server");

  const webPushConfigured = isPushConfigured();
  const fcmReady = getFcmServerReadiness().fcmConfigured;

  if (!userIds.length || (!webPushConfigured && !fcmReady)) {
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
      configError: webPushConfigured || fcmReady ? null : "push_not_configured",
    };
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const allSubs: SubscriptionRow[] = [];
  for (let i = 0; i < userIds.length; i += 100) {
    const chunk = userIds.slice(i, i + 100);
    const { data: subs } = await supabaseAdmin
      .from("push_subscriptions")
      .select("id, user_id, endpoint, p256dh, auth, user_agent")
      .in("user_id", chunk);
    if (subs?.length) {
      allSubs.push(...(subs as SubscriptionRow[]));
    }
  }

  const nativeDevices = await listActiveNativePushDevicesForUsers(userIds);
  const nativeByUser = new Map<string, typeof nativeDevices>();
  for (const d of nativeDevices) {
    const arr = nativeByUser.get(d.user_id) ?? [];
    arr.push(d);
    nativeByUser.set(d.user_id, arr);
  }

  const filteredWebSubs: SubscriptionRow[] = [];
  let suppressedWebCount = 0;
  for (const sub of allSubs) {
    const userNatives = sub.user_id ? (nativeByUser.get(sub.user_id) ?? []) : [];
    const dedup = selectPreferredPushChannels({
      nativeDevices: userNatives,
      webSubscriptions: [sub],
    });
    if (dedup.webTargets.length > 0) filteredWebSubs.push(sub);
    else suppressedWebCount += dedup.suppressedMobileWebCount;
  }

  const [webSummary, nativeSummary] = await Promise.all([
    webPushConfigured && filteredWebSubs.length > 0
      ? dispatchPushBatchWithCap(
          filteredWebSubs,
          payload,
          sendToSubscription,
          async (deadIds) => {
            await supabaseAdmin.from("push_subscriptions").delete().in("id", deadIds);
          },
          opts,
        )
      : Promise.resolve<PushSendSummary>({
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
        }),
    fcmReady && nativeDevices.length > 0
      ? dispatchFcmDevices(nativeDevices.slice(0, opts?.maxSubscriptions ?? 30), payload)
      : Promise.resolve({
          sent: 0,
          failed: 0,
          permanentFailed: 0,
          transientFailed: 0,
          authFailed: 0,
          invalidatedTokens: 0,
          skippedByPreference: 0,
          configError: null,
        }),
  ]);

  return {
    sent: webSummary.sent + nativeSummary.sent,
    failed: webSummary.failed + nativeSummary.failed,
    permanentFailed: webSummary.permanentFailed + nativeSummary.permanentFailed,
    transientFailed: webSummary.transientFailed + nativeSummary.transientFailed,
    authFailed: webSummary.authFailed + nativeSummary.authFailed,
    payloadRejected: webSummary.payloadRejected ?? 0,
    gonePruned: webSummary.gonePruned + nativeSummary.invalidatedTokens,
    totalSubscriptions: (webSummary.totalSubscriptions ?? 0) + nativeDevices.length,
    skipped: (webSummary.skipped ?? 0) + nativeSummary.skippedByPreference,
    truncated: webSummary.truncated,
    nativeSent: nativeSummary.sent,
    nativeFailed: nativeSummary.failed,
    nativePruned: nativeSummary.invalidatedTokens,
    suppressedWebCount,
    configError: webSummary.configError ?? nativeSummary.configError,
  };
}
