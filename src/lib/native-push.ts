/**
 * Native Android / iOS Push Notification Foundation (C10 / Activation 1).
 *
 * Uses `@capacitor/push-notifications` + Firebase Cloud Messaging (FCM).
 * Creates Android notification channels, awaits actual async token generation
 * and server persistence with bounded timeouts, coordinates singleton listeners,
 * handles token rotation / account switches / sign-out cleanup, routes notification
 * taps via `parseNotificationDestination()`, and exposes accurate readiness diagnostics.
 */

import { Capacitor } from "@capacitor/core";
import {
  deactivateNativePushDevice,
  registerNativePushDevice,
  updateNativePushPreferences,
} from "@/lib/native-push.functions";
import {
  parseNotificationDestination,
  type ParsedNotificationDestination,
} from "@/lib/notification-links";

export type NativePushDestination = ParsedNotificationDestination;

const SAFE_TRADE_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Extracts and validates the destination from a Capacitor notification tap event,
 * preserving pathname, query parameters, and hash while falling back to `/` for
 * unsafe or missing destinations.
 */
export function extractNativeNotificationDestination(
  ev: unknown,
): ParsedNotificationDestination | null {
  const payload = ev as
    | {
        notification?: { data?: Record<string, unknown> };
        data?: Record<string, unknown>;
      }
    | null
    | undefined;
  const data = payload?.notification?.data ?? payload?.data;
  if (!data || typeof data !== "object") return null;

  const rawUrl = typeof data.url === "string" ? data.url.trim() : "";
  if (rawUrl) {
    return parseNotificationDestination(rawUrl);
  }

  const rawTradeId =
    typeof data.tradeId === "string"
      ? data.tradeId.trim()
      : typeof data.trade_id === "string"
        ? data.trade_id.trim()
        : "";
  if (rawTradeId && SAFE_TRADE_ID_RE.test(rawTradeId)) {
    return parseNotificationDestination(`/?trade=${rawTradeId}#trade-${rawTradeId}`);
  }

  return null;
}

const DEVICE_ID_STORAGE_KEY = "njiko:native_device_id";
const LAST_REGISTERED_UID_KEY = "njiko:native_push_uid";
const PENDING_TIMEOUT_FENCE_KEY = "njiko:pending_timeout_fence";

export const NATIVE_PERMISSION_TIMEOUT_MS = 20_000;
export const NATIVE_REGISTRATION_TIMEOUT_MS = 15_000;
export const NATIVE_SERVER_TIMEOUT_MS = 12_000;

export const LEGACY_ANDROID_CHANNEL_IDS = [
  "njikotrade_alerts",
  "njikotrade_reminders",
  "njikotrade_billing",
  "njikotrade_marketing",
] as const;

export interface AndroidNotificationChannelConfig {
  id: string;
  name: string;
  description: string;
  importance: 1 | 2 | 3 | 4 | 5;
  sound?: string;
  vibration?: boolean;
}

/**
 * Versioned `_v2` channel IDs ensure existing Android installs migrate off v1
 * channels created with `sound: "default"` (which mapped to missing `res/raw/default`).
 * Omitting `sound` tells Android to use the device's system notification sound.
 */
export const NJIKOTRADE_ANDROID_CHANNELS: readonly AndroidNotificationChannelConfig[] = [
  {
    id: "njikotrade_alerts_v2",
    name: "AI Scan Alerts & Trade Timing",
    description: "Check Back reminders, Setup Expiry timers, and trade settlement updates.",
    importance: 4,
    vibration: true,
  },
  {
    id: "njikotrade_reminders_v2",
    name: "Community Outcome Reminders",
    description: "Creator prompts to report outcomes on published Community setups.",
    importance: 4,
    vibration: true,
  },
  {
    id: "njikotrade_billing_v2",
    name: "Subscription & Billing Notices",
    description: "Subscription activation, renewal, and expiry alerts.",
    importance: 4,
    vibration: true,
  },
  {
    id: "njikotrade_marketing_v2",
    name: "Product & Promotional Updates",
    description: "Optional opted-in announcements and engagement messages.",
    importance: 3,
    vibration: false,
  },
];

export interface NativePushPluginLike {
  requestPermissions: () => Promise<{ receive: "granted" | "denied" | "prompt" | "prompt-with-rationale" }>;
  checkPermissions: () => Promise<{ receive: "granted" | "denied" | "prompt" | "prompt-with-rationale" }>;
  register: () => Promise<void>;
  createChannel?: (channel: AndroidNotificationChannelConfig) => Promise<void>;
  deleteChannel?: (channel: { id: string }) => Promise<void>;
  addListener: (
    eventName: string,
    cb: (payload: Record<string, unknown>) => void,
  ) => Promise<{ remove: () => Promise<void> }>;
}

export interface NativePushInitResult {
  active: boolean;
  cleanup: () => void;
  permission?: string;
  reason?: string;
  errorCode?: string;
  syncedDeviceId?: string;
}

export interface NativePushActivationDeps {
  loadPlugin?: () => Promise<NativePushPluginLike | null>;
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  getDeviceId?: () => string;
  getSessionId?: () => Promise<string | null> | string | null;
  registerDevice?: typeof registerNativePushDevice;
  deactivateDevice?: typeof deactivateNativePushDevice;
  permissionTimeoutMs?: number;
  registrationTimeoutMs?: number;
  serverTimeoutMs?: number;
}

let cachedDynamicPlugin: NativePushPluginLike | null = null;
let activeEpoch = 0;
let activeUserId: string | null = null;
let activeHandles: Array<{ remove: () => Promise<void> }> = [];
let lastPersistedToken: string | null = null;
let lastAttemptSeq = 0;
const activeAbortControllers = new Set<AbortController>();
const pendingAttemptCancels = new Set<() => void>();
let activeCallbacks: {
  onNavigate?: (dest: ParsedNotificationDestination) => void;
  onForegroundMessage?: (msg: { title: string; body: string; url?: string }) => void;
  onError?: (reason: string) => void;
} = {};
let pendingNavigationDest: {
  userId: string;
  dest: ParsedNotificationDestination;
} | null = null;
let inFlightActivation: {
  userId: string;
  requestIfPrompt: boolean;
  epoch: number;
  promise: Promise<NativePushInitResult>;
} | null = null;

function nextAttemptSeq(): number {
  const nowSeq = Date.now() * 1000;
  let sessionSeq = 0;
  let localSeq = 0;
  try {
    const rawSess =
      typeof window !== "undefined" ? window.sessionStorage?.getItem("njiko:native_push_seq") : null;
    if (rawSess) sessionSeq = Number(rawSess) || 0;
  } catch {}
  try {
    const rawLocal = getStorage()?.getItem("njiko:native_push_seq");
    if (rawLocal) localSeq = Number(rawLocal) || 0;
  } catch {}
  const next = Math.max(lastAttemptSeq + 1, sessionSeq + 1, localSeq + 1, nowSeq);
  lastAttemptSeq = next;
  try {
    if (typeof window !== "undefined") {
      window.sessionStorage?.setItem("njiko:native_push_seq", String(next));
    }
  } catch {}
  try {
    getStorage()?.setItem("njiko:native_push_seq", String(next));
  } catch {}
  return next;
}

async function resolveCurrentClientSessionId(
  customGetter?: () => Promise<string | null> | string | null,
): Promise<string | null> {
  if (customGetter) {
    try {
      return await customGetter();
    } catch {
      return null;
    }
  }
  if (typeof window === "undefined") return null;
  const hasSupabaseEnv = Boolean(
    import.meta.env?.VITE_SUPABASE_URL ||
      (typeof process !== "undefined" && process.env?.VITE_SUPABASE_URL),
  );
  if (!hasSupabaseEnv) return null;
  try {
    const mod = await import("@/integrations/supabase/client");
    const { data } = await mod.supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = "=".repeat((4 - (b64.length % 4)) % 4);
    const claims = JSON.parse(atob(b64 + pad)) as { session_id?: unknown };
    return typeof claims.session_id === "string" ? claims.session_id : null;
  } catch {
    return null;
  }
}

function pendingFenceKey(userId: string): string {
  return `${PENDING_TIMEOUT_FENCE_KEY}:${userId}`;
}

function cancelOutstandingClientRegistrations(): void {
  for (const controller of activeAbortControllers) {
    try {
      controller.abort();
    } catch {}
  }
  activeAbortControllers.clear();
  for (const cancelFn of pendingAttemptCancels) {
    try {
      cancelFn();
    } catch {}
  }
  pendingAttemptCancels.clear();
}

/** Sanitize diagnostic messages so tokens, JWTs, or secrets never surface in UI or logs. */
export function sanitizeNativePushDiagnostic(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const cleaned = raw
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-jwt]")
    .replace(/[A-Za-z0-9_:-]{28,}/g, "[redacted-token]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]")
    .trim();
  return cleaned || fallback;
}

function withBoundedTimeout<T>(promise: Promise<T>, ms: number, timeoutCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutCode));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function clearActiveListeners(): Promise<void> {
  const toRemove = activeHandles;
  activeHandles = [];
  for (const h of toRemove) {
    await h.remove().catch(() => {});
  }
}

/** Test-only helper to reset module-level singleton registration state cleanly. */
export function resetNativePushStateForTests(): void {
  activeEpoch += 1;
  activeUserId = null;
  lastPersistedToken = null;
  lastAttemptSeq = 0;
  inFlightActivation = null;
  activeCallbacks = {};
  cancelOutstandingClientRegistrations();
  const toRemove = activeHandles;
  activeHandles = [];
  for (const h of toRemove) {
    void h.remove().catch(() => {});
  }
}

export function getNativePushPlugin(): NativePushPluginLike | null {
  if (typeof window === "undefined") return null;
  if (!Capacitor.isNativePlatform()) return null;
  if (cachedDynamicPlugin) return cachedDynamicPlugin;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plugin = (window as any)?.Capacitor?.Plugins?.PushNotifications;
  if (plugin && typeof plugin.register === "function") {
    return plugin as NativePushPluginLike;
  }
  return null;
}

function isNativePushPluginAvailable(): boolean {
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return false;
  if (getNativePushPlugin()) return true;
  return typeof Capacitor.isPluginAvailable === "function"
    ? Capacitor.isPluginAvailable("PushNotifications")
    : false;
}

export async function loadNativePushPlugin(): Promise<NativePushPluginLike | null> {
  const immediate = getNativePushPlugin();
  if (immediate) return immediate;
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return null;
  try {
    const mod = await import("@capacitor/push-notifications");
    if (mod?.PushNotifications && typeof mod.PushNotifications.register === "function") {
      cachedDynamicPlugin = mod.PushNotifications as unknown as NativePushPluginLike;
      return cachedDynamicPlugin;
    }
  } catch {
    // Plugin unavailable in pure web context
  }
  return null;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getOrCreateNativeDeviceId(): string {
  const storage = getStorage();
  if (!storage) return "server-device";
  try {
    const existing = storage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    storage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `dev-${Date.now()}`;
  }
}

export function getNativePushReadiness(): {
  isNativePlatform: boolean;
  platform: string;
  pluginAvailable: boolean;
  missingPrerequisites: string[];
} {
  const isNative = typeof window !== "undefined" && Capacitor.isNativePlatform();
  const platform = typeof window !== "undefined" ? Capacitor.getPlatform() : "web";
  const pluginAvailable = isNative ? isNativePushPluginAvailable() : false;
  const missing: string[] = [];
  if (isNative && !pluginAvailable) {
    missing.push("@capacitor/push-notifications plugin runtime bridge");
  }
  return {
    isNativePlatform: isNative,
    platform,
    pluginAvailable,
    missingPrerequisites: missing,
  };
}

/**
 * When running inside a Capacitor native shell with FCM plugin available,
 * suppresses duplicate Web Push prompts so Android users don't receive double alerts.
 */
export function shouldSuppressWebPushForNative(): boolean {
  if (typeof window === "undefined") return false;
  return isNativePushPluginAvailable();
}

export async function ensureAndroidNotificationChannels(
  plugin: NativePushPluginLike,
  platformOverride?: string,
): Promise<void> {
  const platform =
    platformOverride ?? (typeof window !== "undefined" ? Capacitor.getPlatform() : "web");
  if (platform !== "android") return;
  if (typeof plugin.deleteChannel === "function") {
    for (const legacyId of LEGACY_ANDROID_CHANNEL_IDS) {
      await plugin.deleteChannel({ id: legacyId }).catch(() => undefined);
    }
  }
  if (typeof plugin.createChannel !== "function") return;
  for (const ch of NJIKOTRADE_ANDROID_CHANNELS) {
    await plugin.createChannel(ch).catch(() => undefined);
  }
}

/**
 * Ensures `_v2` Android notification channels exist at app boot so closed/cold
 * background deliveries find the target channel even before push sync completes.
 */
export async function precreateAndroidChannelsOnBoot(): Promise<void> {
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return;
  if (Capacitor.getPlatform() !== "android") return;
  const plugin = await loadNativePushPlugin();
  if (!plugin) return;
  await ensureAndroidNotificationChannels(plugin, "android");
}

export async function initializeNativePushListeners(
  input: {
    userId: string;
    requestIfPrompt?: boolean;
    onNavigate?: (dest: ParsedNotificationDestination) => void;
    onForegroundMessage?: (msg: { title: string; body: string; url?: string }) => void;
    onError?: (reason: string) => void;
  },
  deps: NativePushActivationDeps = {},
): Promise<NativePushInitResult> {
  const shouldPrompt = input.requestIfPrompt !== false;
  const switchingAccount = activeUserId !== null && activeUserId !== input.userId;
  if (switchingAccount) {
    activeCallbacks = {};
    pendingNavigationDest = null;
  }
  activeCallbacks = {
    onNavigate: input.onNavigate ?? activeCallbacks.onNavigate,
    onForegroundMessage: input.onForegroundMessage ?? activeCallbacks.onForegroundMessage,
    onError: input.onError ?? activeCallbacks.onError,
  };
  if (
    pendingNavigationDest &&
    pendingNavigationDest.userId === input.userId &&
    activeCallbacks.onNavigate
  ) {
    const queued = pendingNavigationDest.dest;
    pendingNavigationDest = null;
    activeCallbacks.onNavigate(queued);
  }

  if (
    inFlightActivation &&
    inFlightActivation.userId === input.userId &&
    inFlightActivation.epoch === activeEpoch &&
    (inFlightActivation.requestIfPrompt || !shouldPrompt)
  ) {
    return inFlightActivation.promise;
  }

  if (switchingAccount || inFlightActivation) {
    activeEpoch += 1;
    lastPersistedToken = null;
    inFlightActivation = null;
    cancelOutstandingClientRegistrations();
  }

  const attemptEpoch = activeEpoch;
  activeUserId = input.userId;

  const isNativeFn =
    deps.isNativePlatform ?? (() => typeof window !== "undefined" && Capacitor.isNativePlatform());
  const getPlatformFn =
    deps.getPlatform ?? (() => (typeof window !== "undefined" ? Capacitor.getPlatform() : "web"));
  const loadPluginFn = deps.loadPlugin ?? loadNativePushPlugin;
  const getDeviceIdFn = deps.getDeviceId ?? getOrCreateNativeDeviceId;
  const registerFn = deps.registerDevice ?? registerNativePushDevice;
  const deactivateFn = deps.deactivateDevice ?? deactivateNativePushDevice;
  const permissionTimeoutMs = deps.permissionTimeoutMs ?? NATIVE_PERMISSION_TIMEOUT_MS;
  const registrationTimeoutMs = deps.registrationTimeoutMs ?? NATIVE_REGISTRATION_TIMEOUT_MS;
  const serverTimeoutMs = deps.serverTimeoutMs ?? NATIVE_SERVER_TIMEOUT_MS;
  const scopedFenceKey = pendingFenceKey(input.userId);

  const cleanupForEpoch = () => {
    if (attemptEpoch !== activeEpoch) return;
    activeEpoch += 1;
    activeUserId = null;
    lastPersistedToken = null;
    inFlightActivation = null;
    cancelOutstandingClientRegistrations();
    void clearActiveListeners();
  };

  let currentSessionId: string | null = null;

  const runActivation = async (): Promise<NativePushInitResult> => {
    currentSessionId = await resolveCurrentClientSessionId(deps.getSessionId);
    if (!isNativeFn()) {
      return {
        active: false,
        cleanup: () => {},
        errorCode: "not_native",
        reason: "Native push notifications are only available in the mobile app.",
      };
    }

    const plugin = await loadPluginFn();
    if (!plugin) {
      return {
        active: false,
        cleanup: () => {},
        errorCode: "plugin_unavailable",
        reason: "Capacitor PushNotifications plugin is not available in this runtime.",
      };
    }

    if (attemptEpoch !== activeEpoch || activeUserId !== input.userId) {
      return {
        active: false,
        cleanup: () => {},
        errorCode: "cancelled",
        reason: "Notification activation was cancelled.",
      };
    }

    const runtimePlatform = getPlatformFn();
    const platform = runtimePlatform === "ios" ? "ios" : "android";
    await ensureAndroidNotificationChannels(plugin, runtimePlatform);

    let perm: { receive: "granted" | "denied" | "prompt" | "prompt-with-rationale" };
    try {
      perm = await withBoundedTimeout(
        plugin.checkPermissions(),
        permissionTimeoutMs,
        "permission_timeout",
      );
      if (perm.receive !== "granted" && shouldPrompt) {
        perm = await withBoundedTimeout(
          plugin.requestPermissions(),
          permissionTimeoutMs,
          "permission_timeout",
        );
      }
    } catch (err) {
      const isTimeout = err instanceof Error && err.message === "permission_timeout";
      return {
        active: false,
        cleanup: () => {},
        errorCode: isTimeout ? "permission_timeout" : "permission_check_failed",
        reason: isTimeout
          ? "Notification permission check timed out. Check Android notification settings and try again."
          : sanitizeNativePushDiagnostic(err, "Could not verify Android notification permission."),
      };
    }

    if (perm.receive !== "granted") {
      return {
        active: false,
        cleanup: () => {},
        permission: perm.receive,
        errorCode: perm.receive === "denied" ? "permission_denied" : "permission_required",
        reason:
          perm.receive === "denied"
            ? "Notifications are blocked on Android. Enable notifications for NjikoTrade in device Settings."
            : "Notification permission is required to enable Android alerts.",
      };
    }

    if (attemptEpoch !== activeEpoch || activeUserId !== input.userId) {
      return {
        active: false,
        cleanup: () => {},
        errorCode: "cancelled",
        reason: "Notification activation was cancelled.",
      };
    }

    const deviceId = getDeviceIdFn();

    try {
      const storage = getStorage();
      const previousUid = storage ? storage.getItem(LAST_REGISTERED_UID_KEY) : null;
      if (previousUid && previousUid !== input.userId) {
        await withBoundedTimeout(
          deactivateFn({ data: { deviceId, reason: "account_switch" } }),
          serverTimeoutMs,
          "deactivate_timeout",
        ).catch(() => {});
        lastPersistedToken = null;
      }
      if (storage) {
        storage.setItem(LAST_REGISTERED_UID_KEY, input.userId);
      }
    } catch {
      // Ignore storage restrictions
    }

    // Replace any previously registered native listeners cleanly (singleton ownership).
    // Flush only pending timeout fences scoped to the exact same (userId, sessionId, deviceId).
    try {
      const storage = getStorage();
      const rawPending = storage?.getItem(scopedFenceKey);
      if (rawPending) {
        const parsed = JSON.parse(rawPending) as {
          userId?: string;
          sessionId?: string | null;
          deviceId?: string;
          attemptSeq?: number;
        } | null;
        if (
          parsed?.userId === input.userId &&
          parsed?.deviceId === deviceId &&
          typeof parsed.attemptSeq === "number"
        ) {
          const sameSession =
            !parsed.sessionId || !currentSessionId || parsed.sessionId === currentSessionId;
          if (!sameSession) {
            // Prior session was superseded by a fresh sign-in; clear client marker without hitting server under wrong session
            storage?.removeItem(scopedFenceKey);
          } else {
            const flushed = await withBoundedTimeout(
              deactivateFn({
                data: { deviceId, reason: "client_timeout", attemptSeq: parsed.attemptSeq },
              }),
              Math.min(Math.max(serverTimeoutMs, 150), 3_000),
              "fence_flush_timeout",
            ).then(
              () => true,
              () => false,
            );
            if (flushed) {
              storage?.removeItem(scopedFenceKey);
            }
          }
        }
      }
    } catch {}
    await clearActiveListeners();

    if (attemptEpoch !== activeEpoch || activeUserId !== input.userId) {
      return {
        active: false,
        cleanup: () => {},
        errorCode: "cancelled",
        reason: "Notification activation was cancelled.",
      };
    }

    type AttemptPhase = "pending" | "persisting" | "succeeded" | "failed" | "timed_out" | "cancelled";
    let phase: AttemptPhase = "pending";
    let resolveAttempt!: (result: NativePushInitResult) => void;
    const attemptPromise = new Promise<NativePushInitResult>((resolve) => {
      resolveAttempt = resolve;
    });

    const isEpochCurrent = () =>
      attemptEpoch === activeEpoch && activeUserId === input.userId;

    let registrationTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      registrationTimer = null;
      if (phase !== "pending") return;
      phase = "timed_out";
      const timeoutSeq = nextAttemptSeq();
      void deactivateFn({
        data: { deviceId, reason: "client_timeout", attemptSeq: timeoutSeq },
      }).catch(() => {});
      resolveAttempt({
        active: false,
        permission: "granted",
        cleanup: cleanupForEpoch,
        errorCode: "registration_timeout",
        reason:
          "Timed out waiting for Firebase device token. Check your network and Google Play services, then tap Enable / Refresh again.",
      });
    }, registrationTimeoutMs);

    const stopRegistrationTimer = () => {
      if (registrationTimer !== null) {
        clearTimeout(registrationTimer);
        registrationTimer = null;
      }
    };

    const cancelCurrentAttempt = () => {
      stopRegistrationTimer();
      if (phase === "pending" || phase === "persisting") {
        phase = "cancelled";
        resolveAttempt({
          active: false,
          permission: "granted",
          cleanup: () => {},
          errorCode: "cancelled",
          reason: "Notification activation was cancelled.",
        });
      }
    };
    pendingAttemptCancels.add(cancelCurrentAttempt);

    const persistTimeoutFence = (seq: number) => {
      try {
        getStorage()?.setItem(
          scopedFenceKey,
          JSON.stringify({
            userId: input.userId,
            sessionId: currentSessionId,
            deviceId,
            attemptSeq: seq,
          }),
        );
      } catch {}
    };

    const sendTimeoutFenceWithRetry = async (seq: number): Promise<boolean> => {
      const perAttemptMs = Math.min(Math.max(serverTimeoutMs, 150), 3_000);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await withBoundedTimeout(
            deactivateFn({
              data: { deviceId, reason: "client_timeout", attemptSeq: seq },
            }),
            perAttemptMs,
            "fence_timeout",
          );
          try {
            getStorage()?.removeItem(scopedFenceKey);
          } catch {}
          return true;
        } catch {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 25));
          }
        }
      }
      persistTimeoutFence(seq);
      return false;
    };

    const persistToken = async (fcmToken: string): Promise<void> => {
      const attemptSeq = nextAttemptSeq();
      const controller = new AbortController();
      activeAbortControllers.add(controller);
      try {
        await withBoundedTimeout(
          registerFn({
            data: { platform, deviceId, fcmToken, attemptSeq },
            signal: controller.signal,
          } as Parameters<typeof registerNativePushDevice>[0]),
          serverTimeoutMs,
          "server_registration_timeout",
        );
        if (controller.signal.aborted || !isEpochCurrent()) {
          throw new Error("registration_aborted");
        }
        lastPersistedToken = fcmToken;
        try {
          getStorage()?.removeItem(scopedFenceKey);
        } catch {}
      } catch (err) {
        const timedOut = err instanceof Error && err.message === "server_registration_timeout";
        controller.abort();
        if (timedOut) {
          const fenced = await sendTimeoutFenceWithRetry(attemptSeq);
          if (!fenced) {
            throw new Error("server_registration_timeout_unconfirmed");
          }
        }
        throw err;
      } finally {
        activeAbortControllers.delete(controller);
      }
    };

    try {
      const handles: Array<{ remove: () => Promise<void> }> = [];

      handles.push(
        await plugin.addListener("registration", async (ev) => {
          const fcmToken = typeof ev.value === "string" ? ev.value.trim() : "";

          // Reject late callbacks after timeout, failure, account switch, or sign-out.
          if (!isEpochCurrent() || phase === "timed_out" || phase === "failed" || phase === "cancelled") {
            return;
          }

          if (!fcmToken) {
            if (phase === "pending") {
              stopRegistrationTimer();
              phase = "failed";
              const msg = "Firebase returned an empty notification token.";
              activeCallbacks.onError?.(msg);
              resolveAttempt({
                active: false,
                permission: "granted",
                cleanup: cleanupForEpoch,
                errorCode: "empty_fcm_token",
                reason: msg,
              });
            }
            return;
          }

          // Subsequent background token rotation after initial activation succeeded cleanly.
          if (phase === "succeeded") {
            if (fcmToken === lastPersistedToken) return;
            await persistToken(fcmToken).catch((err) => {
              activeCallbacks.onError?.(
                sanitizeNativePushDiagnostic(err, "Failed to sync refreshed notification token."),
              );
            });
            return;
          }

          if (phase !== "pending") return;
          phase = "persisting";
          stopRegistrationTimer();

          try {
            await persistToken(fcmToken);
            if (!isEpochCurrent()) {
              phase = "cancelled";
              resolveAttempt({
                active: false,
                permission: "granted",
                cleanup: () => {},
                errorCode: "cancelled",
                reason: "Sign-out or account switch interrupted device registration.",
              });
              return;
            }
            phase = "succeeded";
            resolveAttempt({
              active: true,
              permission: "granted",
              syncedDeviceId: deviceId,
              cleanup: cleanupForEpoch,
            });
          } catch (err) {
            phase = "failed";
            const isTimeout = err instanceof Error && err.message === "server_registration_timeout";
            const isUnconfirmedTimeout =
              err instanceof Error && err.message === "server_registration_timeout_unconfirmed";
            const msg = isUnconfirmedTimeout
              ? "Timed out saving push registration and could not confirm server cancellation. Tap Enable / Refresh again or Sign out to reset."
              : isTimeout
                ? "Timed out saving Android push token to server. Please try again."
                : sanitizeNativePushDiagnostic(
                    err,
                    "Could not register Android notification token on server.",
                  );
            activeCallbacks.onError?.(msg);
            resolveAttempt({
              active: false,
              permission: "granted",
              cleanup: cleanupForEpoch,
              errorCode: isUnconfirmedTimeout
                ? "server_registration_timeout_unconfirmed"
                : isTimeout
                  ? "server_registration_timeout"
                  : "server_registration_failed",
              reason: msg,
            });
          }
        }),
      );

      handles.push(
        await plugin.addListener("registrationError", (ev) => {
          if (!isEpochCurrent()) return;
          const detail = sanitizeNativePushDiagnostic(
            typeof ev.error === "string" ? ev.error : "Firebase registration failed.",
            "Firebase registration failed.",
          );
          activeCallbacks.onError?.(detail);
          if (phase === "pending") {
            stopRegistrationTimer();
            phase = "failed";
            resolveAttempt({
              active: false,
              permission: "granted",
              cleanup: cleanupForEpoch,
              errorCode: "fcm_registration_failed",
              reason: detail,
            });
          }
        }),
      );

      handles.push(
        await plugin.addListener("pushNotificationReceived", (ev) => {
          if (!isEpochCurrent()) return;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const notif = ev as any;
          const title = typeof notif?.title === "string" ? notif.title : "NjikoTrade";
          const body = typeof notif?.body === "string" ? notif.body : "";
          const url = typeof notif?.data?.url === "string" ? notif.data.url : undefined;
          if (body || title) {
            activeCallbacks.onForegroundMessage?.({ title, body, url });
          }
        }),
      );

      handles.push(
        await plugin.addListener("pushNotificationActionPerformed", (ev) => {
          if (!isEpochCurrent()) return;
          const dest = extractNativeNotificationDestination(ev);
          if (!dest) return;
          if (activeCallbacks.onNavigate) {
            activeCallbacks.onNavigate(dest);
          } else if (activeUserId) {
            pendingNavigationDest = { userId: activeUserId, dest };
          }
        }),
      );

      activeHandles = handles;

      if (!isEpochCurrent()) {
        stopRegistrationTimer();
        phase = "cancelled";
        await clearActiveListeners();
        return {
          active: false,
          cleanup: () => {},
          errorCode: "cancelled",
          reason: "Notification activation was cancelled.",
        };
      }

      await withBoundedTimeout(plugin.register(), registrationTimeoutMs, "plugin_register_timeout");
      return await attemptPromise;
    } catch (err) {
      stopRegistrationTimer();
      phase = "failed";
      const isTimeout = err instanceof Error && err.message === "plugin_register_timeout";
      const msg = isTimeout
        ? "Android push plugin registration timed out."
        : sanitizeNativePushDiagnostic(err, "Could not start Android notification registration.");
      return {
        active: false,
        permission: "granted",
        cleanup: cleanupForEpoch,
        errorCode: isTimeout ? "registration_timeout" : "plugin_register_failed",
        reason: msg,
      };
    } finally {
      pendingAttemptCancels.delete(cancelCurrentAttempt);
    }
  };

  const promise = runActivation().finally(() => {
    if (inFlightActivation?.promise === promise) {
      inFlightActivation = null;
    }
  });

  inFlightActivation = {
    userId: input.userId,
    requestIfPrompt: shouldPrompt,
    epoch: attemptEpoch,
    promise,
  };

  return promise;
}

export async function deactivateCurrentNativePushDevice(
  deps: Pick<NativePushActivationDeps, "isNativePlatform" | "getDeviceId" | "deactivateDevice"> = {},
): Promise<void> {
  const isNativeFn =
    deps.isNativePlatform ?? (() => typeof window !== "undefined" && Capacitor.isNativePlatform());
  activeEpoch += 1;
  activeUserId = null;
  lastPersistedToken = null;
  inFlightActivation = null;
  activeCallbacks = {};
  pendingNavigationDest = null;
  cancelOutstandingClientRegistrations();
  await clearActiveListeners();

  if (!isNativeFn()) return;
  const deviceId = (deps.getDeviceId ?? getOrCreateNativeDeviceId)();
  try {
    getStorage()?.removeItem(LAST_REGISTERED_UID_KEY);
  } catch {}
  const deactivateFn = deps.deactivateDevice ?? deactivateNativePushDevice;
  await deactivateFn({ data: { deviceId, reason: "user_sign_out" } }).catch(() => {});
}

export async function syncNativePushPreferences(input: {
  notificationsEnabled: boolean;
  marketingPushEnabled: boolean;
  throwOnError?: boolean;
  updatePreferencesFn?: typeof updateNativePushPreferences;
}): Promise<{ ok: boolean; error?: string }> {
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) {
    return { ok: true };
  }
  const deviceId = getOrCreateNativeDeviceId();
  const updateFn = input.updatePreferencesFn ?? updateNativePushPreferences;
  try {
    await withBoundedTimeout(
      updateFn({
        data: {
          deviceId,
          notificationsEnabled: input.notificationsEnabled,
          marketingPushEnabled: input.marketingPushEnabled,
        },
      }),
      NATIVE_SERVER_TIMEOUT_MS,
      "preference_sync_timeout",
    );
    return { ok: true };
  } catch (err) {
    const message = sanitizeNativePushDiagnostic(err, "Could not sync Android notification preferences.");
    if (input.throwOnError) {
      throw new Error(message);
    }
    return { ok: false, error: message };
  }
}

export async function enableNativePushFromSettings(
  input: {
    userId: string;
    notificationsEnabled: boolean;
    marketingPushEnabled: boolean;
  },
  deps: {
    initializeFn?: typeof initializeNativePushListeners;
    syncPrefsFn?: typeof syncNativePushPreferences;
  } = {},
): Promise<{ ok: boolean; message: string }> {
  const initFn = deps.initializeFn ?? initializeNativePushListeners;
  const syncFn = deps.syncPrefsFn ?? syncNativePushPreferences;
  try {
    const res = await initFn({
      userId: input.userId,
      requestIfPrompt: true,
    });
    if (!res.active) {
      return {
        ok: false,
        message: res.reason || "Could not enable Android notifications",
      };
    }
    const prefRes = await syncFn({
      notificationsEnabled: input.notificationsEnabled,
      marketingPushEnabled: input.marketingPushEnabled,
    });
    if (!prefRes.ok) {
      return {
        ok: false,
        message:
          prefRes.error || "Device registered, but notification preferences failed to sync.",
      };
    }
    return {
      ok: true,
      message: "Native Android notifications active",
    };
  } catch (err) {
    return {
      ok: false,
      message: sanitizeNativePushDiagnostic(err, "Could not enable Android notifications"),
    };
  }
}
