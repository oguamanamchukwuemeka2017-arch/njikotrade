/**
 * Native Android / iOS Push Notification Foundation (C10 / Activation 1).
 *
 * Uses `@capacitor/push-notifications` + Firebase Cloud Messaging (FCM).
 * Creates Android notification channels, manages user-scoped device tokens,
 * handles token rotation / account switches / sign-out cleanup, routes notification
 * taps via `parseNotificationDestination()`, and exposes honest readiness diagnostics.
 */

import { Capacitor } from "@capacitor/core";
import {
  deactivateNativePushDevice,
  registerNativePushDevice,
  updateNativePushPreferences,
} from "@/lib/native-push.functions";
import { parseNotificationDestination } from "@/lib/notification-links";

const DEVICE_ID_STORAGE_KEY = "njiko:native_device_id";
const LAST_REGISTERED_UID_KEY = "njiko:native_push_uid";

export interface AndroidNotificationChannelConfig {
  id: string;
  name: string;
  description: string;
  importance: 1 | 2 | 3 | 4 | 5;
  sound?: string;
  vibration?: boolean;
}

export const NJIKOTRADE_ANDROID_CHANNELS: readonly AndroidNotificationChannelConfig[] = [
  {
    id: "njikotrade_alerts",
    name: "AI Scan Alerts & Trade Timing",
    description: "Check Back reminders, Setup Expiry timers, and trade settlement updates.",
    importance: 4,
    sound: "default",
    vibration: true,
  },
  {
    id: "njikotrade_reminders",
    name: "Community Outcome Reminders",
    description: "Creator prompts to report outcomes on published Community setups.",
    importance: 4,
    sound: "default",
    vibration: true,
  },
  {
    id: "njikotrade_billing",
    name: "Subscription & Billing Notices",
    description: "Subscription activation, renewal, and expiry alerts.",
    importance: 4,
    sound: "default",
    vibration: true,
  },
  {
    id: "njikotrade_marketing",
    name: "Product & Promotional Updates",
    description: "Optional opted-in announcements and engagement messages.",
    importance: 3,
    sound: "default",
    vibration: false,
  },
];

export interface NativePushPluginLike {
  requestPermissions: () => Promise<{ receive: "granted" | "denied" | "prompt" | "prompt-with-rationale" }>;
  checkPermissions: () => Promise<{ receive: "granted" | "denied" | "prompt" | "prompt-with-rationale" }>;
  register: () => Promise<void>;
  createChannel?: (channel: AndroidNotificationChannelConfig) => Promise<void>;
  addListener: (
    eventName: string,
    cb: (payload: Record<string, unknown>) => void,
  ) => Promise<{ remove: () => Promise<void> }>;
}

let cachedDynamicPlugin: NativePushPluginLike | null = null;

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
  if (!plugin) missing.push("@capacitor/push-notifications plugin runtime bridge");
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

export async function ensureAndroidNotificationChannels(plugin: NativePushPluginLike): Promise<void> {
  if (typeof window === "undefined" || Capacitor.getPlatform() !== "android") return;
  if (typeof plugin.createChannel !== "function") return;
  for (const ch of NJIKOTRADE_ANDROID_CHANNELS) {
    await plugin.createChannel(ch).catch(() => undefined);
  }
}

export async function initializeNativePushListeners(input: {
  userId: string;
  requestIfPrompt?: boolean;
  onNavigate?: (to: string) => void;
  onForegroundMessage?: (msg: { title: string; body: string; url?: string }) => void;
  onError?: (reason: string) => void;
}): Promise<{ active: boolean; cleanup: () => void; permission?: string; reason?: string }> {
  const plugin = await loadNativePushPlugin();
  if (!plugin) {
    return {
      active: false,
      cleanup: () => {},
      reason: "Capacitor PushNotifications plugin is not available in this runtime.",
    };
  }

  await ensureAndroidNotificationChannels(plugin);

  const perm = await plugin.checkPermissions();
  const shouldPrompt = input.requestIfPrompt !== false;
  const finalPerm =
    perm.receive === "granted"
      ? perm
      : shouldPrompt
        ? await plugin.requestPermissions()
        : perm;

  if (finalPerm.receive !== "granted") {
    return {
      active: false,
      cleanup: () => {},
      permission: finalPerm.receive,
      reason: finalPerm.receive === "denied" ? "permission_denied" : "permission_required",
    };
  }

  const deviceId = getOrCreateNativeDeviceId();
  const platform = Capacitor.getPlatform() === "ios" ? "ios" : "android";

  try {
    const previousUid = localStorage.getItem(LAST_REGISTERED_UID_KEY);
    if (previousUid && previousUid !== input.userId) {
      await deactivateNativePushDevice({ data: { deviceId } }).catch(() => {});
    }
    localStorage.setItem(LAST_REGISTERED_UID_KEY, input.userId);
  } catch {
    // Ignore storage restrictions
  }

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
    await plugin.addListener("registrationError", (ev) => {
      const detail = typeof ev.error === "string" ? ev.error : "fcm_registration_failed";
      input.onError?.(detail);
    }),
  );

  handles.push(
    await plugin.addListener("pushNotificationReceived", (ev) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const notif = ev as any;
      const title = typeof notif?.title === "string" ? notif.title : "NjikoTrade";
      const body = typeof notif?.body === "string" ? notif.body : "";
      const url = typeof notif?.data?.url === "string" ? notif.data.url : undefined;
      if (body || title) {
        input.onForegroundMessage?.({ title, body, url });
      }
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
    permission: "granted",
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
  try {
    localStorage.removeItem(LAST_REGISTERED_UID_KEY);
  } catch {}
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
