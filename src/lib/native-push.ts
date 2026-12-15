/**
 * Native Android / iOS Push Notification Foundation (C10).
 *
 * Designed for Capacitor PushNotifications + Firebase Cloud Messaging (FCM).
 * Gracefully degrades with honest readiness status until `@capacitor/push-notifications`,
 * `android/app/google-services.json`, and FCM v1 server credentials are added.
 */

import { Capacitor } from "@capacitor/core";
import {
  deactivateNativePushDevice,
  registerNativePushDevice,
  updateNativePushPreferences,
} from "@/lib/native-push.functions";
import { parseNotificationDestination } from "@/lib/notification-links";

const DEVICE_ID_STORAGE_KEY = "njiko:native_device_id";

export interface NativePushPluginLike {
  requestPermissions: () => Promise<{ receive: "granted" | "denied" | "prompt" }>;
  checkPermissions: () => Promise<{ receive: "granted" | "denied" | "prompt" }>;
  register: () => Promise<void>;
  addListener: (
    eventName: string,
    cb: (payload: Record<string, unknown>) => void,
  ) => Promise<{ remove: () => Promise<void> }>;
}

export function getNativePushPlugin(): NativePushPluginLike | null {
  if (typeof window === "undefined") return null;
  if (!Capacitor.isNativePlatform()) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plugin = (window as any)?.Capacitor?.Plugins?.PushNotifications;
  if (!plugin || typeof plugin.register !== "function") return null;
  return plugin as NativePushPluginLike;
}

export function getOrCreateNativeDeviceId(): string {
  if (typeof window === "undefined") return "server-device";
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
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
  const plugin = getNativePushPlugin();
  const missing: string[] = [];
  if (!plugin) missing.push("@capacitor/push-notifications plugin");
  if (platform === "android") {
    missing.push("android/app/google-services.json + Firebase Cloud Messaging v1 service account");
  }
  return {
    isNativePlatform: isNative,
    platform,
    pluginAvailable: Boolean(plugin),
    missingPrerequisites: missing,
  };
}

/**
 * When running inside a Capacitor native shell with FCM plugin available,
 * suppresses duplicate Web Push prompts so Android users don't receive double alerts.
 */
export function shouldSuppressWebPushForNative(): boolean {
  if (typeof window === "undefined") return false;
  return Capacitor.isNativePlatform() && Boolean(getNativePushPlugin());
}

export async function initializeNativePushListeners(input: {
  userId: string;
  onNavigate?: (to: string) => void;
}): Promise<{ active: boolean; cleanup: () => void; reason?: string }> {
  const plugin = getNativePushPlugin();
  if (!plugin) {
    return {
      active: false,
      cleanup: () => {},
      reason: "Capacitor PushNotifications plugin is not installed in this build.",
    };
  }

  const perm = await plugin.checkPermissions();
  const finalPerm = perm.receive === "granted" ? perm : await plugin.requestPermissions();
  if (finalPerm.receive !== "granted") {
    return { active: false, cleanup: () => {}, reason: "permission_denied" };
  }

  const deviceId = getOrCreateNativeDeviceId();
  const platform = Capacitor.getPlatform() === "ios" ? "ios" : "android";
  const handles: Array<{ remove: () => Promise<void> }> = [];

  handles.push(
    await plugin.addListener("registration", async (ev) => {
      const fcmToken = typeof ev.value === "string" ? ev.value : "";
      if (!fcmToken) return;
      await registerNativePushDevice({
        data: { platform, deviceId, fcmToken },
      }).catch(() => {});
    }),
  );

  handles.push(
    await plugin.addListener("pushNotificationActionPerformed", (ev) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawUrl = (ev as any)?.notification?.data?.url as string | undefined;
      if (rawUrl && input.onNavigate) {
        const dest = parseNotificationDestination(rawUrl);
        input.onNavigate(dest.to);
      }
    }),
  );

  await plugin.register();

  return {
    active: true,
    cleanup: () => {
      for (const h of handles) {
        void h.remove().catch(() => {});
      }
    },
  };
}

export async function deactivateCurrentNativePushDevice(): Promise<void> {
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return;
  const deviceId = getOrCreateNativeDeviceId();
  await deactivateNativePushDevice({ data: { deviceId } }).catch(() => {});
}

export async function syncNativePushPreferences(input: {
  notificationsEnabled: boolean;
  marketingPushEnabled: boolean;
}): Promise<void> {
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return;
  const deviceId = getOrCreateNativeDeviceId();
  await updateNativePushPreferences({
    data: {
      deviceId,
      notificationsEnabled: input.notificationsEnabled,
      marketingPushEnabled: input.marketingPushEnabled,
    },
  }).catch(() => {});
}
