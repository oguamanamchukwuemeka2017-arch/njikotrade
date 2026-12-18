/**
 * Server-side Native Push Device Registry, Sign-Out Cleanup, Channel Dedup,
 * and Cloudflare-Workers-Compatible Firebase Cloud Messaging (FCM HTTP v1) Dispatch (C10 / Activation 1).
 *
 * - Uses WebCrypto RS256 JWT + Google OAuth2 token exchange (zero Node-only dependencies).
 * - Preserves private Firebase service-account credentials strictly server-side.
 * - Never exposes complete FCM device tokens or private keys in logs or admin responses.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type NativePushPlatform = "android" | "ios" | "web";

export type AndroidNotificationChannelId =
  | "njikotrade_alerts_v2"
  | "njikotrade_reminders_v2"
  | "njikotrade_billing_v2"
  | "njikotrade_marketing_v2";

export interface FcmReadinessStatus {
  fcmConfigured: boolean;
  projectId: string | null;
  clientEmailMasked: string | null;
  missingSecrets: string[];
  configError: string | null;
  note: string;
}

export interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface NativePushDeviceRow {
  id: string;
  user_id: string;
  platform: NativePushPlatform;
  device_id: string;
  fcm_token: string;
  app_version?: string | null;
  notifications_enabled: boolean;
  marketing_push_enabled: boolean;
  is_active: boolean;
  last_seen_at?: string | null;
  signed_out_at?: string | null;
  invalidated_reason?: string | null;
  delivery_success_count?: number | null;
  delivery_failure_count?: number | null;
  last_delivered_at?: string | null;
  last_delivery_error?: string | null;
}

export interface FcmSendPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  requireInteraction?: boolean;
  /** When true (or tagged as private/dm/chat), replaces lock-screen body with generic copy. */
  isPrivateMessage?: boolean;
  /** Optional provider TTL in seconds (default 86400s for DM notifications, 3600s otherwise). */
  ttlSeconds?: number;
  /** Optional Web Push urgency hint. */
  urgency?: "very-low" | "low" | "normal" | "high";
}

/**
 * Prevents exposing private direct/chat message bodies on device lock screens
 * by substituting generic notification copy while preserving safe deep-link routing.
 */
export function redactPrivatePushPayload(payload: FcmSendPayload): {
  title: string;
  body: string;
  url: string;
  tag?: string;
} {
  const tagLower = (payload.tag ?? "").toLowerCase();
  const urlLower = (payload.url ?? "").toLowerCase();
  const isPrivate =
    payload.isPrivateMessage === true ||
    tagLower.startsWith("dm-") ||
    tagLower.startsWith("dm:") ||
    tagLower.startsWith("private-") ||
    tagLower.startsWith("chat-") ||
    urlLower.startsWith("/messages") ||
    urlLower.startsWith("/chat");

  if (!isPrivate) {
    return {
      title: payload.title,
      body: payload.body,
      url: payload.url || "/",
      tag: payload.tag,
    };
  }

  return {
    title: "NjikoTrade",
    body: "You have a new private message. Open NjikoTrade to view.",
    url: payload.url || "/messages",
    tag: payload.tag,
  };
}

export interface NativeDispatchSummary {
  sent: number;
  failed: number;
  permanentFailed: number;
  transientFailed: number;
  authFailed: number;
  invalidatedTokens: number;
  skippedByPreference: number;
  configError: string | null;
  lastError?: string | null;
  acceptedDeviceIds?: string[];
  transientFailedDeviceIds?: string[];
  permanentFailedDeviceIds?: string[];
}

let cachedAccessToken: { token: string; expiresAtMs: number; projectId: string } | null = null;

export function resetFcmAccessTokenCacheForTests(): void {
  cachedAccessToken = null;
}

export function maskEmailForDiagnostics(email: string | null | undefined): string | null {
  const clean = (email ?? "").trim();
  if (!clean) return null;
  const at = clean.indexOf("@");
  if (at <= 2) return `***${clean.slice(Math.max(0, at))}`;
  return `${clean.slice(0, 3)}***${clean.slice(at)}`;
}

export function maskTokenForDiagnostics(token: string | null | undefined): string {
  const clean = (token ?? "").trim();
  if (clean.length <= 10) return "***";
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

export function parseFirebaseServiceAccount(rawJson: string | null | undefined): {
  ok: boolean;
  account: FirebaseServiceAccount | null;
  error: string | null;
} {
  const raw = (rawJson ?? "").trim();
  if (!raw) {
    return { ok: false, account: null, error: "FIREBASE_SERVICE_ACCOUNT_JSON is not set." };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<FirebaseServiceAccount>;
    const projectId = (process.env.FIREBASE_PROJECT_ID ?? parsed.project_id ?? "").trim();
    const clientEmail = (parsed.client_email ?? "").trim();
    const privateKey = (parsed.private_key ?? "").replace(/\\n/g, "\n").trim();
    if (!projectId) {
      return { ok: false, account: null, error: "Firebase project_id is missing." };
    }
    if (!clientEmail || !clientEmail.includes("@")) {
      return { ok: false, account: null, error: "Firebase service account client_email is invalid." };
    }
    if (!privateKey.includes("BEGIN PRIVATE KEY")) {
      return { ok: false, account: null, error: "Firebase service account private_key is malformed." };
    }
    return {
      ok: true,
      account: {
        project_id: projectId,
        client_email: clientEmail,
        private_key: privateKey,
      },
      error: null,
    };
  } catch {
    return {
      ok: false,
      account: null,
      error: "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.",
    };
  }
}

export function getFcmServerReadiness(): FcmReadinessStatus {
  const missing: string[] = [];
  const rawProjectId = process.env.FIREBASE_PROJECT_ID?.trim() ?? "";
  const rawServiceJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ?? "";

  if (!rawServiceJson) missing.push("FIREBASE_SERVICE_ACCOUNT_JSON");
  const parsed = parseFirebaseServiceAccount(rawServiceJson);
  const effectiveProjectId = rawProjectId || parsed.account?.project_id || null;
  if (!effectiveProjectId) missing.push("FIREBASE_PROJECT_ID");

  const configError = rawServiceJson && !parsed.ok ? parsed.error : null;
  const fcmConfigured = missing.length === 0 && parsed.ok;

  return {
    fcmConfigured,
    projectId: effectiveProjectId,
    clientEmailMasked: maskEmailForDiagnostics(parsed.account?.client_email),
    missingSecrets: missing,
    configError,
    note: fcmConfigured
      ? `Firebase Cloud Messaging v1 configured for project ${effectiveProjectId}.`
      : configError
        ? `FCM configuration invalid: ${configError}`
        : `FCM live push dispatch awaits server secrets (${missing.join(", ")}) plus android/app/google-services.json.`,
  };
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToPkcs8ArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function mintFcmOAuthToken(
  account: FirebaseServiceAccount,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<string> {
  if (
    cachedAccessToken &&
    cachedAccessToken.projectId === account.project_id &&
    cachedAccessToken.expiresAtMs - 60_000 > nowMs
  ) {
    return cachedAccessToken.token;
  }

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp,
    }),
  );
  const signingInput = `${header}.${claimSet}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8ArrayBuffer(account.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  const assertion = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  const body = (await tokenRes.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number; error_description?: string; error?: string }
    | null;

  if (!tokenRes.ok || !body?.access_token) {
    throw new Error(
      `fcm_oauth_failed:${body?.error_description || body?.error || tokenRes.status}`,
    );
  }

  cachedAccessToken = {
    token: body.access_token,
    expiresAtMs: nowMs + Math.max(60, Number(body.expires_in ?? 3600)) * 1000,
    projectId: account.project_id,
  };
  return body.access_token;
}

export function resolveAndroidNotificationChannel(payload: FcmSendPayload): AndroidNotificationChannelId {
  const tag = (payload.tag ?? "").toLowerCase();
  const url = (payload.url ?? "").toLowerCase();
  if (tag.startsWith("sub-") || url.includes("subscription") || url.includes("/wallet")) {
    return "njikotrade_billing_v2";
  }
  if (tag.includes("community") || tag.includes("outcome")) {
    return "njikotrade_reminders_v2";
  }
  if (tag.startsWith("marketing") || tag.startsWith("campaign")) {
    return "njikotrade_marketing_v2";
  }
  if (
    payload.isPrivateMessage === true ||
    tag.startsWith("dm-") ||
    tag.startsWith("dm:") ||
    url.startsWith("/messages")
  ) {
    return "njikotrade_alerts_v2";
  }
  return "njikotrade_alerts_v2";
}

export function buildFcmV1Message(input: {
  token: string;
  payload: FcmSendPayload;
  channelId?: AndroidNotificationChannelId;
}): Record<string, unknown> {
  const safePayload = redactPrivatePushPayload(input.payload);
  const channelId = input.channelId ?? resolveAndroidNotificationChannel(input.payload);
  const safeUrl = safePayload.url || "/";
  const safeTag = safePayload.tag || channelId;
  const isMarketing = channelId === "njikotrade_marketing_v2";
  const isDm =
    input.payload.isPrivateMessage === true ||
    (safeTag ?? "").toLowerCase().startsWith("dm-") ||
    (safeTag ?? "").toLowerCase().startsWith("dm:") ||
    safeUrl.toLowerCase().startsWith("/messages");
  const hasExplicitTtl =
    typeof input.payload.ttlSeconds === "number" && Number.isFinite(input.payload.ttlSeconds);
  const ttlSec = hasExplicitTtl
    ? Math.max(60, Math.min(Math.trunc(input.payload.ttlSeconds!), 2_419_200))
    : isDm
      ? 86_400
      : undefined;

  return {
    message: {
      token: input.token,
      notification: {
        title: safePayload.title,
        body: safePayload.body,
      },
      data: {
        url: safeUrl,
        tag: safeTag,
        channelId,
      },
      android: {
        priority: isMarketing ? "NORMAL" : "HIGH",
        ...(ttlSec !== undefined ? { ttl: `${ttlSec}s` } : {}),
        notification: {
          channel_id: channelId,
          default_sound: true,
          default_vibrate_timings: true,
          ...(isDm ? { notification_priority: "PRIORITY_HIGH" } : {}),
          tag: safeTag,
        },
      },
      apns: {
        ...(isDm
          ? {
              headers: {
                "apns-push-type": "alert",
                "apns-priority": "10",
              },
            }
          : {}),
        payload: {
          aps: {
            sound: "default",
          },
        },
      },
    },
  };
}

export function classifyFcmErrorResponse(status: number, bodyText: string): {
  shouldDeactivateToken: boolean;
  isAuthError: boolean;
  errorCode: string;
} {
  const upper = bodyText.toUpperCase();
  if (
    upper.includes("UNREGISTERED") ||
    upper.includes("SENDER_ID_MISMATCH") ||
    (status === 404 && !upper.includes("PROJECT"))
  ) {
    return {
      shouldDeactivateToken: true,
      isAuthError: false,
      errorCode: upper.includes("SENDER_ID_MISMATCH") ? "fcm_sender_id_mismatch" : "fcm_unregistered",
    };
  }
  if (
    status === 400 &&
    (upper.includes("REGISTRATION TOKEN") ||
      upper.includes("INVALID REGISTRATION") ||
      upper.includes("NOT A VALID FCM REGISTRATION TOKEN"))
  ) {
    return {
      shouldDeactivateToken: true,
      isAuthError: false,
      errorCode: "fcm_invalid_token",
    };
  }
  if (status === 400) {
    return {
      shouldDeactivateToken: false,
      isAuthError: false,
      errorCode: "fcm_malformed_payload",
    };
  }
  if (status === 401 || status === 403) {
    return {
      shouldDeactivateToken: false,
      isAuthError: true,
      errorCode: `fcm_auth_${status}`,
    };
  }
  return {
    shouldDeactivateToken: false,
    isAuthError: false,
    errorCode: `fcm_http_${status}`,
  };
}

export async function dispatchFcmDevices(
  devices: readonly NativePushDeviceRow[],
  payload: FcmSendPayload,
  deps?: {
    serviceAccount?: FirebaseServiceAccount | null;
    fetchFn?: typeof fetch;
    getAccessTokenFn?: (acc: FirebaseServiceAccount) => Promise<string>;
    markDeviceResultFn?: (input: {
      deviceId: string;
      ok: boolean;
      errorCode?: string | null;
      deactivateReason?: string | null;
    }) => Promise<void>;
  },
): Promise<NativeDispatchSummary> {
  const isMarketing = resolveAndroidNotificationChannel(payload) === "njikotrade_marketing_v2";
  const eligibleDevices: NativePushDeviceRow[] = [];
  let skippedByPreference = 0;

  for (const d of devices) {
    if (!d.is_active || !d.notifications_enabled) {
      skippedByPreference += 1;
      continue;
    }
    if (isMarketing && !d.marketing_push_enabled) {
      skippedByPreference += 1;
      continue;
    }
    eligibleDevices.push(d);
  }

  if (!eligibleDevices.length) {
    return {
      sent: 0,
      failed: 0,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: 0,
      invalidatedTokens: 0,
      skippedByPreference,
      configError: null,
    };
  }

  const account =
    deps?.serviceAccount !== undefined
      ? deps.serviceAccount
      : parseFirebaseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_JSON).account;

  if (!account) {
    return {
      sent: 0,
      failed: 0,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: 0,
      invalidatedTokens: 0,
      skippedByPreference,
      configError: "fcm_not_configured",
    };
  }

  const fetchFn = deps?.fetchFn ?? fetch;
  let accessToken: string;
  try {
    accessToken = deps?.getAccessTokenFn
      ? await deps.getAccessTokenFn(account)
      : await mintFcmOAuthToken(account, fetchFn);
  } catch (err) {
    return {
      sent: 0,
      failed: eligibleDevices.length,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: eligibleDevices.length,
      invalidatedTokens: 0,
      skippedByPreference,
      configError: err instanceof Error ? err.message : "fcm_oauth_failed",
    };
  }

  let sent = 0;
  let failed = 0;
  let permanentFailed = 0;
  let transientFailed = 0;
  let authFailed = 0;
  let invalidatedTokens = 0;
  let lastError: string | null = null;
  const acceptedDeviceIds: string[] = [];
  const transientFailedDeviceIds: string[] = [];
  const permanentFailedDeviceIds: string[] = [];

  const markResult =
    deps?.markDeviceResultFn ??
    (async ({ deviceId, ok, errorCode, deactivateReason }) => {
      const nowIso = new Date().toISOString();
      const target = eligibleDevices.find((dev) => dev.id === deviceId);
      const patch: Record<string, unknown> = { updated_at: nowIso };
      if (ok) {
        patch.last_seen_at = nowIso;
        patch.last_delivered_at = nowIso;
        patch.last_delivery_error = null;
        patch.delivery_success_count = Number(target?.delivery_success_count ?? 0) + 1;
      } else {
        patch.last_delivery_error = errorCode ?? "fcm_delivery_failed";
        patch.last_delivery_error_at = nowIso;
        patch.delivery_failure_count = Number(target?.delivery_failure_count ?? 0) + 1;
        if (deactivateReason) {
          patch.is_active = false;
          patch.invalidated_reason = deactivateReason;
        }
      }
      // Graceful write: fallback without telemetry columns if migration 0030 is not yet applied
      const res = await (supabaseAdmin as any)
        .from("native_push_devices")
        .update(patch)
        .eq("id", deviceId);
      if (res.error && deactivateReason) {
        await (supabaseAdmin as any)
          .from("native_push_devices")
          .update({
            is_active: false,
            invalidated_reason: deactivateReason,
            updated_at: nowIso,
          })
          .eq("id", deviceId);
      }
    });

  const endpoint = `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;

  await Promise.all(
    eligibleDevices.map(async (dev) => {
      try {
        const body = buildFcmV1Message({ token: dev.fcm_token, payload });
        const resp = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });

        if (resp.ok) {
          sent += 1;
          acceptedDeviceIds.push(dev.id);
          await markResult({ deviceId: dev.id, ok: true }).catch(() => {});
          return;
        }

        const rawErr = await resp.text().catch(() => "");
        const classified = classifyFcmErrorResponse(resp.status, rawErr);
        failed += 1;
        if (!lastError) lastError = classified.errorCode;
        if (classified.isAuthError) authFailed += 1;
        if (classified.shouldDeactivateToken) {
          permanentFailed += 1;
          invalidatedTokens += 1;
          permanentFailedDeviceIds.push(dev.id);
        } else {
          transientFailed += 1;
          transientFailedDeviceIds.push(dev.id);
        }

        await markResult({
          deviceId: dev.id,
          ok: false,
          errorCode: classified.errorCode,
          deactivateReason: classified.shouldDeactivateToken ? classified.errorCode : null,
        }).catch(() => {});
      } catch (err) {
        failed += 1;
        transientFailed += 1;
        transientFailedDeviceIds.push(dev.id);
        const msg = err instanceof Error ? err.message.slice(0, 120) : "network_error";
        if (!lastError) lastError = msg;
        await markResult({
          deviceId: dev.id,
          ok: false,
          errorCode: msg,
        }).catch(() => {});
      }
    }),
  );

  return {
    sent,
    failed,
    permanentFailed,
    transientFailed,
    authFailed,
    invalidatedTokens,
    skippedByPreference,
    configError: null,
    lastError,
    acceptedDeviceIds,
    transientFailedDeviceIds,
    permanentFailedDeviceIds,
  };
}

export async function listActiveNativePushDevicesForUsers(
  userIds: readonly string[],
  deps?: {
    rpcFn?: (
      fn: string,
      params: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  },
): Promise<NativePushDeviceRow[]> {
  if (!userIds.length) return [];
  const callRpc =
    deps?.rpcFn ??
    (async (fn: string, params: Record<string, unknown>) =>
      (supabaseAdmin as any).rpc(fn, params));
  const rows: NativePushDeviceRow[] = [];
  for (let i = 0; i < userIds.length; i += 100) {
    const chunk = userIds.slice(i, i + 100);
    const { data, error } = await callRpc("list_active_native_push_devices_for_users_fenced", {
      p_user_ids: chunk,
    });
    if (!error && Array.isArray(data) && data.length) {
      rows.push(...(data as NativePushDeviceRow[]));
    }
  }
  return rows;
}

export async function registerNativePushDeviceServer(
  input: {
    userId: string;
    sessionId: string;
    platform: NativePushPlatform;
    deviceId: string;
    fcmToken: string;
    appVersion?: string | null;
    attemptSeq?: number;
  },
  deps?: {
    rpcFn?: (
      fn: string,
      params: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  },
): Promise<{ ok: true; deviceId: string; sessionId?: string; registrationSeq?: number }> {
  const cleanToken = input.fcmToken.trim();
  const cleanDevice = input.deviceId.trim();
  const callRpc =
    deps?.rpcFn ??
    (async (fn: string, params: Record<string, unknown>) =>
      (supabaseAdmin as any).rpc(fn, params));

  const { data, error } = await callRpc("register_native_push_device_fenced", {
    p_user_id: input.userId,
    p_session_id: input.sessionId,
    p_platform: input.platform,
    p_device_id: cleanDevice,
    p_fcm_token: cleanToken,
    p_app_version: input.appVersion?.trim() || null,
    p_attempt_seq: Math.max(1, Math.trunc(input.attemptSeq ?? 1)),
  });

  if (error) {
    throw new Error(error.message);
  }
  const result = (data ?? {}) as {
    ok?: boolean;
    reason?: string;
    deviceId?: string;
    sessionId?: string;
    registrationSeq?: number;
  };
  if (!result.ok) {
    throw new Error(result.reason || "native_push_registration_rejected");
  }
  return {
    ok: true,
    deviceId: result.deviceId || cleanDevice,
    sessionId: result.sessionId,
    registrationSeq: result.registrationSeq,
  };
}

export async function deactivateNativePushDeviceServer(
  input: {
    userId: string;
    sessionId: string;
    deviceId: string;
    reason?: string;
    attemptSeq?: number;
  },
  deps?: {
    rpcFn?: (
      fn: string,
      params: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  },
): Promise<{ ok: true; deactivated?: boolean; reason?: string }> {
  const callRpc =
    deps?.rpcFn ??
    (async (fn: string, params: Record<string, unknown>) =>
      (supabaseAdmin as any).rpc(fn, params));

  const { data, error } = await callRpc("deactivate_native_push_device_fenced", {
    p_user_id: input.userId,
    p_device_id: input.deviceId.trim(),
    p_session_id: input.sessionId,
    p_reason: input.reason ?? "user_sign_out",
    p_attempt_seq: input.attemptSeq !== undefined ? Math.max(0, Math.trunc(input.attemptSeq)) : null,
  });

  if (error) {
    throw new Error(error.message);
  }
  const result = (data ?? {}) as { ok?: boolean; deactivated?: boolean; reason?: string };
  if (result.ok === false) {
    throw new Error(result.reason || "native_push_deactivation_rejected");
  }
  return {
    ok: true,
    deactivated: result.deactivated,
    reason: result.reason,
  };
}

export async function updateNativePushPreferencesServer(input: {
  userId: string;
  deviceId?: string | null;
  notificationsEnabled: boolean;
  marketingPushEnabled: boolean;
}): Promise<{ ok: true }> {
  let q = (supabaseAdmin as any)
    .from("native_push_devices")
    .update({
      notifications_enabled: input.notificationsEnabled,
      marketing_push_enabled: input.marketingPushEnabled,
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", input.userId);

  if (input.deviceId?.trim()) {
    q = q.eq("device_id", input.deviceId.trim());
  }

  const { error } = await q;
  if (error) throw new Error(error.message);
  return { ok: true };
}

/**
 * Pure deduplication helper: when a user has active native FCM tokens and
 * also holds Web Push subscriptions, avoid sending duplicate mobile notifications
 * while preserving desktop/iPhone Safari PWA Web Push subscriptions untouched.
 */
export function selectPreferredPushChannels<
  TWeb extends { id: string; user_agent?: string | null },
  TNative extends { id: string; platform: string; notifications_enabled: boolean },
>(input: {
  nativeDevices: readonly TNative[];
  webSubscriptions: readonly TWeb[];
}): {
  nativeTargets: TNative[];
  webTargets: TWeb[];
  suppressedMobileWebCount: number;
} {
  const nativeTargets = input.nativeDevices.filter((d) => d.notifications_enabled);
  if (nativeTargets.length === 0) {
    return {
      nativeTargets: [],
      webTargets: [...input.webSubscriptions],
      suppressedMobileWebCount: 0,
    };
  }
  const webTargets: TWeb[] = [];
  let suppressedMobileWebCount = 0;
  for (const w of input.webSubscriptions) {
    const isAndroidWebview = /android|wv/i.test(w.user_agent ?? "");
    if (isAndroidWebview) {
      suppressedMobileWebCount += 1;
    } else {
      webTargets.push(w);
    }
  }
  return { nativeTargets, webTargets, suppressedMobileWebCount };
}
