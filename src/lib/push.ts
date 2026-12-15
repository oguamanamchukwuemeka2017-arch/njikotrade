import { useCallback, useEffect, useState } from "react";
import {
  getPushPublicKey,
  getPushSubscriptionHealth,
  removePushSubscription,
  savePushSubscription,
} from "@/lib/push.functions";
import {
  classifyDevicePushHealth,
  inspectRootRegistration,
  PUSH_UNAVAILABLE_CONFLICT_MESSAGE,
  type DevicePushHealthStatus,
  type ServiceWorkerRegistrationLike,
} from "@/lib/push-health";

const SW_URL = "/push-sw.js";
export const PUSH_DEDICATED_SCOPE = "/push/";
let lastKnownSwScopeConflict = false;

export function getLastKnownSwScopeConflict(): boolean {
  return lastKnownSwScopeConflict;
}

export type ServiceWorkerContainerLike = {
  getRegistration: (clientURL?: string) => Promise<ServiceWorkerRegistrationLike | undefined>;
  register: (
    scriptURL: string,
    options?: RegistrationOptions,
  ) => Promise<ServiceWorkerRegistrationLike>;
  ready: Promise<ServiceWorkerRegistrationLike>;
};

export type RootPushRegistrationCheck =
  | { status: "unsupported" | "error" | "none"; conflict: false; registration: null; conflictingScriptUrl: null }
  | { status: "reusable"; conflict: false; registration: ServiceWorkerRegistrationLike; conflictingScriptUrl: null }
  | { status: "conflict"; conflict: true; registration: ServiceWorkerRegistrationLike; conflictingScriptUrl: string };

export type EnsurePushWorkerResult =
  | {
      status: "ready";
      conflict: false;
      registration: ServiceWorkerRegistrationLike;
      reused: boolean;
      registered: boolean;
      conflictingScriptUrl: null;
    }
  | {
      status: "conflict";
      conflict: true;
      registration: null;
      reused: false;
      registered: false;
      conflictingScriptUrl: string;
    }
  | {
      status: "unsupported" | "unavailable";
      conflict: false;
      registration: null;
      reused: false;
      registered: false;
      conflictingScriptUrl: null;
    };

export function pushSupported() {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** iOS only exposes Web Push to sites installed on the Home Screen. */
export function pushEnvironment() {
  if (typeof window === "undefined") return { supported: false, iosNeedsInstall: false };
  const ua = navigator.userAgent;
  const isIOS = /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches;
  return { supported: pushSupported(), iosNeedsInstall: isIOS && !standalone && !pushSupported() };
}

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function bufferToBase64Url(buffer: ArrayBuffer | null) {
  if (!buffer) return "";
  const bytes = new Uint8Array(buffer);
  let binary = "";
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function resolveSwContainer(
  swContainer?: ServiceWorkerContainerLike | null,
): ServiceWorkerContainerLike | null {
  if (swContainer !== undefined) return swContainer;
  if (!pushSupported()) return null;
  return navigator.serviceWorker as unknown as ServiceWorkerContainerLike;
}

/**
 * Inspects the root-scope service worker registration across active, waiting,
 * and installing workers without modifying or unregistering anything.
 */
export async function inspectRootPushRegistration(
  swContainer?: ServiceWorkerContainerLike | null,
): Promise<RootPushRegistrationCheck> {
  const container =
    swContainer !== undefined
      ? swContainer
      : typeof navigator !== "undefined" && "serviceWorker" in navigator
        ? (navigator.serviceWorker as unknown as ServiceWorkerContainerLike)
        : null;
  if (!container) {
    return { status: "unsupported", conflict: false, registration: null, conflictingScriptUrl: null };
  }

  let reg: ServiceWorkerRegistrationLike | undefined;
  try {
    reg = await container.getRegistration("/");
  } catch {
    return { status: "error", conflict: false, registration: null, conflictingScriptUrl: null };
  }

  const inspected = inspectRootRegistration(reg, SW_URL);
  if (swContainer === undefined) {
    lastKnownSwScopeConflict = inspected.conflict;
  }
  return inspected;
}

/** Inspects whether a foreign SW (such as Monetag /sw.js) occupies root scope. */
export async function detectPushScopeConflict(
  swContainer?: ServiceWorkerContainerLike | null,
): Promise<boolean> {
  const checked = await inspectRootPushRegistration(swContainer);
  return checked.conflict;
}

/**
 * Single centralized service worker registration gate.
 * Reuses an existing `/push-sw.js` root registration, preserves any foreign root
 * worker untouched without overwriting or unregistering it, and only registers
 * `/push-sw.js` when no conflicting registration occupies `"/"`.
 */
export async function ensureDedicatedPushWorkerRegistration(
  swContainer?: ServiceWorkerContainerLike | null,
): Promise<EnsurePushWorkerResult> {
  const container = resolveSwContainer(swContainer);
  if (!container) {
    return {
      status: "unsupported",
      conflict: false,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: null,
    };
  }

  let existingScoped: ServiceWorkerRegistrationLike | undefined;
  try {
    existingScoped = await container.getRegistration(PUSH_DEDICATED_SCOPE);
  } catch {
    existingScoped = undefined;
  }

  if (existingScoped) {
    const inspected = inspectRootRegistration(existingScoped, SW_URL);
    if (inspected.status === "reusable") {
      return {
        status: "ready",
        conflict: false,
        registration: inspected.registration,
        reused: true,
        registered: false,
        conflictingScriptUrl: null,
      };
    }
  }

  try {
    const registered = await container.register(SW_URL, { scope: PUSH_DEDICATED_SCOPE });
    const postCheck = inspectRootRegistration(registered, SW_URL);
    if (postCheck.status === "conflict") {
      return {
        status: "conflict",
        conflict: true,
        registration: null,
        reused: false,
        registered: false,
        conflictingScriptUrl: postCheck.conflictingScriptUrl,
      };
    }
    return {
      status: "ready",
      conflict: false,
      registration: registered,
      reused: false,
      registered: true,
      conflictingScriptUrl: null,
    };
  } catch {
    return {
      status: "unavailable",
      conflict: false,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: null,
    };
  }
}

export async function ensurePushWorkerRegistration(
  swContainer?: ServiceWorkerContainerLike | null,
  options?: { allowScopedFallback?: boolean },
): Promise<EnsurePushWorkerResult> {
  const container = resolveSwContainer(swContainer);
  if (!container) {
    return {
      status: "unsupported",
      conflict: false,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: null,
    };
  }

  const inspected = await inspectRootPushRegistration(container);
  if (inspected.status === "conflict") {
    if (options?.allowScopedFallback) {
      return ensureDedicatedPushWorkerRegistration(container);
    }
    return {
      status: "conflict",
      conflict: true,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: inspected.conflictingScriptUrl,
    };
  }
  if (inspected.status === "reusable") {
    return {
      status: "ready",
      conflict: false,
      registration: inspected.registration,
      reused: true,
      registered: false,
      conflictingScriptUrl: null,
    };
  }
  if (inspected.status === "unsupported" || inspected.status === "error") {
    return {
      status: "unavailable",
      conflict: false,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: null,
    };
  }

  const registered = await container.register(SW_URL, { scope: "/" });
  const postCheck = inspectRootRegistration(registered, SW_URL);
  if (postCheck.status === "conflict") {
    if (swContainer === undefined) {
      lastKnownSwScopeConflict = true;
    }
    return {
      status: "conflict",
      conflict: true,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: postCheck.conflictingScriptUrl,
    };
  }

  return {
    status: "ready",
    conflict: false,
    registration: registered,
    reused: false,
    registered: true,
    conflictingScriptUrl: null,
  };
}

/** Registers the messaging service worker only when root scope is free of foreign workers. */
export async function registerPushWorker(swContainer?: ServiceWorkerContainerLike | null) {
  const result = await ensurePushWorkerRegistration(swContainer);
  return result.registration;
}

export type InspectDevicePushDeps = {
  swContainer?: ServiceWorkerContainerLike | null;
  enabled: boolean;
  allowScopedFallback?: boolean;
  userAgent?: string;
  getHealth?: (args: { data: { endpoint: string | null } }) => Promise<{
    pushConfigured: boolean;
    currentDeviceActive: boolean;
    totalUserDevices: number;
  }>;
  saveSubscription?: (args: {
    data: { endpoint: string; p256dh: string; auth: string; userAgent?: string };
  }) => Promise<unknown>;
};

/** Inspects device SW ownership, local subscription, and server subscription health safely. */
export async function inspectDevicePushState(deps: InspectDevicePushDeps) {
  const ensured = await ensurePushWorkerRegistration(deps.swContainer, {
    allowScopedFallback: deps.allowScopedFallback,
  }).catch(
    (): EnsurePushWorkerResult => ({
      status: "unavailable",
      conflict: false,
      registration: null,
      reused: false,
      registered: false,
      conflictingScriptUrl: null,
    }),
  );

  const conflict = ensured.conflict;
  const reg = conflict ? null : ensured.registration;
  const existing =
    !conflict && reg?.pushManager
      ? await reg.pushManager.getSubscription().catch(() => null)
      : null;
  const localSubscribed = Boolean(existing);

  let pushConfigured = true;
  let serverRegistered: boolean | null = null;
  let totalUserDevices = 0;

  if (deps.enabled) {
    try {
      const getHealth = deps.getHealth ?? getPushSubscriptionHealth;
      const health = await getHealth({
        data: { endpoint: existing?.endpoint ?? null },
      });
      pushConfigured = health.pushConfigured;
      serverRegistered = health.currentDeviceActive;
      totalUserDevices = health.totalUserDevices;

      // Keep active subscriptions synced when valid locally, non-conflicting, and active on server.
      if (!conflict && existing && health.currentDeviceActive) {
        const json = existing.toJSON();
        if (json.keys?.p256dh && json.keys?.auth && existing.endpoint) {
          const save = deps.saveSubscription ?? savePushSubscription;
          await save({
            data: {
              endpoint: existing.endpoint,
              p256dh: json.keys.p256dh,
              auth: json.keys.auth,
              userAgent: (deps.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "")).slice(0, 400),
            },
          }).catch(() => undefined);
        }
      }
    } catch {
      // Leave serverRegistered null on transient network error.
    }
  }

  return {
    swScopeConflict: conflict,
    reusedRegistration: ensured.reused,
    registeredNewWorker: ensured.registered,
    localSubscribed,
    pushConfigured,
    serverRegistered,
    totalUserDevices,
  };
}

export type PerformPushSubscribeDeps = {
  forceFreshEndpoint: boolean;
  allowScopedFallback?: boolean;
  swContainer?: ServiceWorkerContainerLike | null;
  getPermission?: () => NotificationPermission;
  requestPermission?: () => Promise<NotificationPermission>;
  getPublicKey?: () => Promise<{ publicKey: string | null }>;
  saveSubscription?: (args: {
    data: { endpoint: string; p256dh: string; auth: string; userAgent?: string };
  }) => Promise<unknown>;
  userAgent?: string;
};

/**
 * Subscribes or reconnects the current device through the non-displacing SW guard.
 * Refuses to displace any foreign root worker or return success while push is unavailable.
 */
export async function performPushSubscribeOrReconnect(deps: PerformPushSubscribeDeps) {
  const swContainer = resolveSwContainer(deps.swContainer);
  if (!swContainer) {
    throw new Error("Push notifications aren't supported on this browser.");
  }

  const currentPermission =
    deps.getPermission?.() ??
    (typeof Notification !== "undefined" ? Notification.permission : "denied");
  if (currentPermission === "denied") {
    throw new Error("Notifications are blocked in browser settings. Enable site notifications first.");
  }

  // Never request notification permission or mutate subscriptions when a foreign SW owns root scope,
  // unless using dedicated /push/ scope fallback which never touches root `/`.
  const preCheck = await inspectRootPushRegistration(swContainer);
  if (preCheck.conflict && !deps.allowScopedFallback) {
    throw new Error(PUSH_UNAVAILABLE_CONFLICT_MESSAGE);
  }

  const permission =
    currentPermission === "granted"
      ? "granted"
      : await (deps.requestPermission
          ? deps.requestPermission()
          : Notification.requestPermission());
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }

  const ensured = await ensurePushWorkerRegistration(swContainer, {
    allowScopedFallback: deps.allowScopedFallback,
  });
  if (ensured.conflict) {
    throw new Error(PUSH_UNAVAILABLE_CONFLICT_MESSAGE);
  }
  if (!ensured.registration) {
    throw new Error("Push alerts could not be started on this browser.");
  }

  const readyReg = await swContainer.ready.catch(() => ensured.registration);
  const postReadyCheck = await inspectRootPushRegistration(swContainer);
  if (postReadyCheck.conflict && !deps.allowScopedFallback) {
    throw new Error(PUSH_UNAVAILABLE_CONFLICT_MESSAGE);
  }
  const activeReg =
    postReadyCheck.conflict && deps.allowScopedFallback
      ? ensured.registration
      : readyReg ?? ensured.registration;
  if (!activeReg.pushManager) {
    throw new Error("Push alerts could not be started on this browser.");
  }

  const getKey = deps.getPublicKey ?? getPushPublicKey;
  const { publicKey } = await getKey();
  if (!publicKey) {
    const err = new Error("Push notifications are not configured on the server yet.");
    (err as Error & { pushNotConfigured?: boolean }).pushNotConfigured = true;
    throw err;
  }

  let sub = await activeReg.pushManager.getSubscription();
  if (deps.forceFreshEndpoint && sub) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }

  if (!sub) {
    sub = await activeReg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const save = deps.saveSubscription ?? savePushSubscription;
  await save({
    data: {
      endpoint: sub.endpoint,
      p256dh: bufferToBase64Url(sub.getKey("p256dh")),
      auth: bufferToBase64Url(sub.getKey("auth")),
      userAgent: (deps.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "")).slice(0, 400),
    },
  });

  const finalCheck = await inspectRootPushRegistration(swContainer);
  if (finalCheck.conflict) {
    throw new Error(PUSH_UNAVAILABLE_CONFLICT_MESSAGE);
  }

  return {
    permission: "granted" as const,
    subscribed: true,
    serverRegistered: true,
    swScopeConflict: false,
    pushConfigured: true,
  };
}

export function usePushNotifications(
  enabled: boolean,
  autoScanRemindersEnabled = true,
) {
  const [supported, setSupported] = useState(false);
  const [iosNeedsInstall, setIosNeedsInstall] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [subscribed, setSubscribed] = useState(false);
  const [serverRegistered, setServerRegistered] = useState<boolean | null>(null);
  const [pushConfigured, setPushConfigured] = useState(true);
  const [swScopeConflict, setSwScopeConflict] = useState(false);
  const [totalUserDevices, setTotalUserDevices] = useState(0);
  const [busy, setBusy] = useState(false);

  const inspectDeviceState = useCallback(async () => {
    if (!pushSupported()) return;
    const snapshot = await inspectDevicePushState({ enabled, allowScopedFallback: true });
    lastKnownSwScopeConflict = snapshot.swScopeConflict;
    setSwScopeConflict(snapshot.swScopeConflict);
    setSubscribed(snapshot.localSubscribed);
    if (!enabled) return;
    setPushConfigured(snapshot.pushConfigured);
    setServerRegistered(snapshot.serverRegistered);
    setTotalUserDevices(snapshot.totalUserDevices);
  }, [enabled]);

  useEffect(() => {
    const env = pushEnvironment();
    setIosNeedsInstall(env.iosNeedsInstall);
    if (!env.supported) return;
    setSupported(true);
    setPermission(Notification.permission);
    if (!enabled) return;
    void inspectDeviceState();
  }, [enabled, inspectDeviceState]);

  const subscribeOrReconnect = useCallback(async (forceFreshEndpoint: boolean) => {
    if (!pushSupported()) throw new Error("Push notifications aren't supported on this browser.");
    if (Notification.permission === "denied") {
      setPermission("denied");
      throw new Error("Notifications are blocked in browser settings. Enable site notifications first.");
    }
    setBusy(true);
    try {
      const result = await performPushSubscribeOrReconnect({
        forceFreshEndpoint,
        allowScopedFallback: true,
      });
      lastKnownSwScopeConflict = false;
      setPermission(result.permission);
      setPushConfigured(result.pushConfigured);
      setSubscribed(result.subscribed);
      setServerRegistered(result.serverRegistered);
      setSwScopeConflict(false);
    } catch (err) {
      if (typeof Notification !== "undefined") {
        setPermission(Notification.permission);
      }
      if ((err as Error & { pushNotConfigured?: boolean })?.pushNotConfigured) {
        setPushConfigured(false);
      }
      const checked = await inspectRootPushRegistration().catch(() => null);
      if (checked?.conflict) {
        lastKnownSwScopeConflict = true;
        setSwScopeConflict(true);
        setSubscribed(false);
      }
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const enable = useCallback(() => subscribeOrReconnect(false), [subscribeOrReconnect]);

  const reconnect = useCallback(async () => {
    if (!autoScanRemindersEnabled) {
      throw new Error("Scan reminder alerts are turned off in Preferences.");
    }
    const forceFresh = subscribed && serverRegistered === false;
    await subscribeOrReconnect(forceFresh);
  }, [autoScanRemindersEnabled, subscribed, serverRegistered, subscribeOrReconnect]);

  const disable = useCallback(async () => {
    setBusy(true);
    try {
      const inspected = await inspectRootPushRegistration();
      if (!inspected.conflict && inspected.status === "reusable" && inspected.registration.pushManager) {
        const sub = await inspected.registration.pushManager.getSubscription();
        if (sub) {
          await removePushSubscription({ data: { endpoint: sub.endpoint } }).catch(() => undefined);
          await sub.unsubscribe();
        }
      }
      if ("serviceWorker" in navigator) {
        const scopedReg = await navigator.serviceWorker.getRegistration(PUSH_DEDICATED_SCOPE).catch(() => undefined);
        if (scopedReg?.pushManager) {
          const scopedSub = await scopedReg.pushManager.getSubscription();
          if (scopedSub) {
            await removePushSubscription({ data: { endpoint: scopedSub.endpoint } }).catch(() => undefined);
            await scopedSub.unsubscribe();
          }
        }
      }
      setSubscribed(false);
      setServerRegistered(false);
    } finally {
      setBusy(false);
    }
  }, []);

  const health = classifyDevicePushHealth({
    supported,
    iosNeedsInstall,
    permission,
    localSubscribed: subscribed,
    serverRegistered,
    pushConfigured,
    autoScanRemindersEnabled,
    swScopeConflict,
  });

  return {
    supported,
    iosNeedsInstall,
    permission,
    subscribed,
    serverRegistered,
    pushConfigured,
    swScopeConflict,
    totalUserDevices,
    status: health.status as DevicePushHealthStatus,
    reconnectNeeded: health.reconnectNeeded,
    busy,
    enable,
    reconnect,
    disable,
    refreshHealth: inspectDeviceState,
  };
}
