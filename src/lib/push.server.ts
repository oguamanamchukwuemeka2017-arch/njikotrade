import { buildPushPayload, type PushSubscription } from "@block65/webcrypto-web-push";

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  requireInteraction?: boolean;
  isPrivateMessage?: boolean;
  ttlSeconds?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
};

type SubscriptionRow = {
  id: string;
  user_id?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent?: string | null;
  failure_count?: number | null;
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

  const isDm =
    payload.isPrivateMessage === true ||
    (payload.tag ?? "").toLowerCase().startsWith("dm-") ||
    (payload.url ?? "").toLowerCase().startsWith("/messages");
  const ttl = Math.max(
    60,
    Math.min(Math.trunc(payload.ttlSeconds ?? (isDm ? 86_400 : 3_600)), 604_800),
  );
  const rawUrgency = payload.urgency ?? "high";
  const urgency: "low" | "normal" | "high" =
    rawUrgency === "very-low" ? "low" : rawUrgency;

  const request = await buildPushPayload(
    { data: payload as unknown as Record<string, string>, options: { ttl, urgency } },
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
  lastError?: string | null;
  acceptedWebIds?: string[];
  transientFailedWebIds?: string[];
  permanentFailedWebIds?: string[];
  acceptedNativeIds?: string[];
  transientFailedNativeIds?: string[];
  permanentFailedNativeIds?: string[];
};

export type PushTargetFilter = {
  targetWebSubIds?: readonly string[] | null;
  targetNativeDeviceIds?: readonly string[] | null;
  excludeWebSubIds?: readonly string[];
  excludeNativeDeviceIds?: readonly string[];
};

export function applyEndpointRetryFilter<T extends { id: string }>(
  items: readonly T[],
  targetIds?: readonly string[] | null,
  excludeIds?: readonly string[],
): T[] {
  const excluded = new Set(excludeIds ?? []);
  const targeted = Array.isArray(targetIds) ? new Set(targetIds) : null;
  return items.filter((item) => {
    if (excluded.has(item.id)) return false;
    if (targeted !== null && !targeted.has(item.id)) return false;
    return true;
  });
}

/**
 * Fans a payload to stored push subscriptions, pruning only endpoint-specific
 * gone/unsubscribed endpoints (404/410) and leaving 400/401/403 intact.
 */
export async function dispatchPushSubscriptions(
  subs: SubscriptionRow[],
  payload: PushPayload,
  sendFn: (row: SubscriptionRow, payload: PushPayload) => Promise<{ ok: boolean; status: number }>,
  pruneDeadIds?: (ids: string[]) => Promise<void>,
  recordTelemetry?: (input: {
    succeededIds: string[];
    failures: Array<{ id: string; errorCode: string }>;
  }) => Promise<void>,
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
      lastError: null,
    };
  }

  let sent = 0;
  let failed = 0;
  let permanentFailed = 0;
  let transientFailed = 0;
  let authFailed = 0;
  let payloadRejected = 0;
  let lastError: string | null = null;
  const dead: string[] = [];
  const succeededIds: string[] = [];
  const transientFailedWebIds: string[] = [];
  const permanentFailedWebIds: string[] = [];
  const failures: Array<{ id: string; errorCode: string }> = [];

  await Promise.all(
    subs.map(async (row) => {
      try {
        const res = await sendFn(row, payload);
        if (res.ok) {
          sent += 1;
          succeededIds.push(row.id);
        } else {
          failed += 1;
          const errCode = `web_push_http_${res.status}`;
          if (!lastError) lastError = errCode;
          if (isEndpointGoneStatus(res.status)) {
            dead.push(row.id);
          } else {
            failures.push({ id: row.id, errorCode: errCode });
          }
          if (isAuthConfigPushStatus(res.status)) authFailed += 1;
          if (res.status === 400 || res.status === 413) payloadRejected += 1;
          if (isPermanentPushStatus(res.status)) {
            permanentFailed += 1;
            permanentFailedWebIds.push(row.id);
          } else {
            transientFailed += 1;
            transientFailedWebIds.push(row.id);
          }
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
        transientFailedWebIds.push(row.id);
        if (!lastError) lastError = "web_push_network_error";
        failures.push({ id: row.id, errorCode: "web_push_network_error" });
        console.warn("[push] send failed", err instanceof Error ? err.message : err);
      }
    }),
  );

  if (dead.length && pruneDeadIds) {
    await pruneDeadIds(dead);
  }
  if (recordTelemetry && (succeededIds.length > 0 || failures.length > 0)) {
    await recordTelemetry({ succeededIds, failures }).catch(() => {});
  }

  return {
    sent,
    failed,
    permanentFailed,
    transientFailed,
    authFailed,
    payloadRejected,
    gonePruned: dead.length,
    lastError,
    acceptedWebIds: succeededIds,
    transientFailedWebIds,
    permanentFailedWebIds,
  };
}

/**
 * Fan-out a notification to every device a user registered, with optional endpoint-level
 * filtering so retries target only unresolved/failed IDs and never resend to accepted endpoints.
 * Only definitively expired/unsubscribed endpoints (404/410) are pruned.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
  filter?: PushTargetFilter,
) {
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
      .select("id, user_id, endpoint, p256dh, auth, user_agent, failure_count")
      .eq("user_id", userId),
    listActiveNativePushDevicesForUsers([userId]),
  ]);

  const { nativeTargets: allNativeTargets, webTargets: allWebTargets, suppressedMobileWebCount } =
    selectPreferredPushChannels({
      nativeDevices,
      webSubscriptions: (subs ?? []) as SubscriptionRow[],
    });

  const nativeTargets = filter
    ? applyEndpointRetryFilter(
        allNativeTargets,
        filter.targetNativeDeviceIds,
        filter.excludeNativeDeviceIds,
      )
    : allNativeTargets;

  const webTargets = filter
    ? applyEndpointRetryFilter(
        allWebTargets,
        filter.targetWebSubIds,
        filter.excludeWebSubIds,
      )
    : allWebTargets;

  const recordWebTelemetry = async (input: {
    succeededIds: string[];
    failures: Array<{ id: string; errorCode: string }>;
  }) => {
    const nowIso = new Date().toISOString();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;
    if (input.succeededIds.length > 0) {
      await admin
        .from("push_subscriptions")
        .update({ failure_count: 0, last_error: null, updated_at: nowIso })
        .in("id", input.succeededIds);
    }
    for (const f of input.failures) {
      const existing = (subs ?? []).find((s) => s.id === f.id) as SubscriptionRow | undefined;
      const nextCount = Number(existing?.failure_count ?? 0) + 1;
      const res = await admin
        .from("push_subscriptions")
        .update({
          failure_count: nextCount,
          last_error: f.errorCode.slice(0, 120),
          last_failure_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", f.id);
      if (res.error) {
        await admin
          .from("push_subscriptions")
          .update({ failure_count: nextCount, updated_at: nowIso })
          .eq("id", f.id);
      }
    }
  };

  const [webSummary, nativeSummary] = await Promise.all([
    webPushConfigured && webTargets.length > 0
      ? dispatchPushSubscriptions(
          webTargets,
          payload,
          sendToSubscription,
          async (dead) => {
            await supabaseAdmin.from("push_subscriptions").delete().in("id", dead);
          },
          recordWebTelemetry,
        )
      : Promise.resolve<PushSendSummary>({
          sent: 0,
          failed: 0,
          permanentFailed: 0,
          transientFailed: 0,
          authFailed: 0,
          payloadRejected: 0,
          gonePruned: 0,
          lastError: null,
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
          lastError: null,
          acceptedDeviceIds: [] as string[],
          transientFailedDeviceIds: [] as string[],
          permanentFailedDeviceIds: [] as string[],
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
    lastError: nativeSummary.lastError ?? webSummary.lastError ?? null,
    acceptedWebIds: webSummary.acceptedWebIds ?? [],
    transientFailedWebIds: webSummary.transientFailedWebIds ?? [],
    permanentFailedWebIds: webSummary.permanentFailedWebIds ?? [],
    acceptedNativeIds: nativeSummary.acceptedDeviceIds ?? [],
    transientFailedNativeIds: nativeSummary.transientFailedDeviceIds ?? [],
    permanentFailedNativeIds: nativeSummary.permanentFailedDeviceIds ?? [],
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
