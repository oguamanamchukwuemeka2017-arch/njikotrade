/**
 * Pure classification helpers for per-device Web Push health, reconnect recovery,
 * and root-scope service worker conflict detection (`/sw.js` vs `/push-sw.js`).
 */

export type DevicePushHealthStatus =
  | "active"
  | "reconnect_needed"
  | "sw_conflict"
  | "permission_needed"
  | "permission_denied"
  | "disabled_by_preference"
  | "ios_install_required"
  | "unsupported"
  | "server_not_configured";

export const PUSH_UNAVAILABLE_CONFLICT_MESSAGE =
  "Lock-screen push alerts are currently unavailable on this browser because another background feature is active. You will still get in-app notifications and reminder chimes while NjikoTrade is open.";

export type ServiceWorkerScriptRef = {
  scriptURL?: string | null;
} | null | undefined;

export type ServiceWorkerRegistrationLike = {
  active?: ServiceWorkerScriptRef;
  waiting?: ServiceWorkerScriptRef;
  installing?: ServiceWorkerScriptRef;
  pushManager?: {
    getSubscription: () => Promise<PushSubscription | null>;
    subscribe: (options: PushSubscriptionOptionsInit) => Promise<PushSubscription>;
  };
};

export type RootSwInspectionResult<
  T extends ServiceWorkerRegistrationLike = ServiceWorkerRegistrationLike,
> =
  | { status: "none"; conflict: false; registration: null; conflictingScriptUrl: null }
  | { status: "reusable"; conflict: false; registration: T; conflictingScriptUrl: null }
  | { status: "conflict"; conflict: true; registration: T; conflictingScriptUrl: string };

export type DevicePushHealthInput = {
  supported: boolean;
  iosNeedsInstall?: boolean;
  permission: NotificationPermission | "unsupported";
  localSubscribed: boolean;
  /** True when this browser's endpoint exists on server `push_subscriptions` (null if unknown). */
  serverRegistered: boolean | null;
  pushConfigured: boolean;
  autoScanRemindersEnabled?: boolean;
  swScopeConflict?: boolean;
};

/**
 * Checks whether the current root-scope service worker registration points to a
 * different worker script (e.g. Monetag `/sw.js`) instead of `/push-sw.js`.
 */
export function isRootSwScopeConflict(
  scriptUrl: string | null | undefined,
  expectedPath = "/push-sw.js",
): boolean {
  if (!scriptUrl) return false;
  try {
    const pathname = new URL(scriptUrl, "https://njikotrade.com").pathname;
    return pathname !== expectedPath;
  } catch {
    return !scriptUrl.endsWith(expectedPath);
  }
}

/**
 * Inspects a root-scope service worker registration across installing, waiting, and
 * active workers so a foreign worker in any lifecycle state is preserved untouched.
 */
export function inspectRootRegistration<T extends ServiceWorkerRegistrationLike>(
  reg: T | null | undefined,
  expectedPath = "/push-sw.js",
): RootSwInspectionResult<T> {
  if (!reg) {
    return { status: "none", conflict: false, registration: null, conflictingScriptUrl: null };
  }

  const candidateUrls = [
    reg.installing?.scriptURL,
    reg.waiting?.scriptURL,
    reg.active?.scriptURL,
  ].filter((url): url is string => typeof url === "string" && url.length > 0);

  for (const url of candidateUrls) {
    if (isRootSwScopeConflict(url, expectedPath)) {
      return {
        status: "conflict",
        conflict: true,
        registration: reg,
        conflictingScriptUrl: url,
      };
    }
  }

  if (candidateUrls.length > 0) {
    return { status: "reusable", conflict: false, registration: reg, conflictingScriptUrl: null };
  }

  return { status: "none", conflict: false, registration: null, conflictingScriptUrl: null };
}

export function classifyDevicePushHealth(
  input: DevicePushHealthInput,
): {
  status: DevicePushHealthStatus;
  reconnectNeeded: boolean;
} {
  if (input.iosNeedsInstall) {
    return { status: "ios_install_required", reconnectNeeded: false };
  }
  if (!input.supported || input.permission === "unsupported") {
    return { status: "unsupported", reconnectNeeded: false };
  }
  if (input.autoScanRemindersEnabled === false) {
    return { status: "disabled_by_preference", reconnectNeeded: false };
  }
  if (input.permission === "denied") {
    return { status: "permission_denied", reconnectNeeded: false };
  }
  if (!input.pushConfigured) {
    return { status: "server_not_configured", reconnectNeeded: false };
  }
  if (input.swScopeConflict) {
    return { status: "sw_conflict", reconnectNeeded: false };
  }
  if (input.permission === "default") {
    return { status: "permission_needed", reconnectNeeded: false };
  }

  // Permission is "granted": verify local subscription and server registration.
  if (!input.localSubscribed || input.serverRegistered === false) {
    return { status: "reconnect_needed", reconnectNeeded: true };
  }
  return { status: "active", reconnectNeeded: false };
}

/** Formats server push delivery summary into a user-safe status message without hiding auth/config failures as expired. */
export function describeTestPushOutcome(summary: {
  sent: number;
  failed: number;
  gonePruned?: number;
  authFailed?: number;
  payloadRejected?: number;
  transientFailed?: number;
  configError?: string | null;
  swScopeConflict?: boolean;
}): { ok: boolean; message: string; suggestReconnect: boolean } {
  if (summary.configError === "push_not_configured") {
    return {
      ok: false,
      message: "Push notifications are not configured on the server right now.",
      suggestReconnect: false,
    };
  }
  if (summary.sent > 0) {
    const prunedNote =
      (summary.gonePruned ?? 0) > 0
        ? ` (${summary.gonePruned} expired endpoint cleaned up)`
        : "";
    return {
      ok: true,
      message: `Test sent to ${summary.sent} device${summary.sent === 1 ? "" : "s"}${prunedNote}.`,
      suggestReconnect: false,
    };
  }
  if (summary.swScopeConflict) {
    return {
      ok: false,
      message: PUSH_UNAVAILABLE_CONFLICT_MESSAGE,
      suggestReconnect: false,
    };
  }
  if ((summary.gonePruned ?? 0) > 0 && summary.sent === 0) {
    return {
      ok: false,
      message: "This device's push subscription had expired. Tap Reconnect notifications to restore lock-screen alerts.",
      suggestReconnect: true,
    };
  }
  if ((summary.authFailed ?? 0) > 0) {
    return {
      ok: false,
      message: "Push authentication was rejected by the push service. Your subscription was kept — check VAPID configuration.",
      suggestReconnect: false,
    };
  }
  if ((summary.payloadRejected ?? 0) > 0) {
    return {
      ok: false,
      message: "Push payload was rejected by the push service.",
      suggestReconnect: false,
    };
  }
  if ((summary.transientFailed ?? 0) > 0) {
    return {
      ok: false,
      message: "Push service was temporarily unavailable. Your subscription was kept — try again shortly.",
      suggestReconnect: false,
    };
  }
  return {
    ok: false,
    message: "No active push subscription was found for this device. Tap Reconnect notifications to enable alerts.",
    suggestReconnect: true,
  };
}
