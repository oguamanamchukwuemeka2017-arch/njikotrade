import { useCallback, useEffect, useState } from "react";
import { getPushPublicKey, removePushSubscription, savePushSubscription } from "@/lib/push.functions";

const SW_URL = "/push-sw.js";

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

/** Registers the messaging service worker (push + notification clicks only). */
export async function registerPushWorker() {
  if (!pushSupported()) return null;
  return navigator.serviceWorker.register(SW_URL, { scope: "/" });
}

export function usePushNotifications(enabled: boolean) {
  const [supported, setSupported] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pushSupported()) return;
    setSupported(true);
    setPermission(Notification.permission);
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      const reg = await registerPushWorker();
      const existing = await reg?.pushManager.getSubscription();
      if (!cancelled) setSubscribed(Boolean(existing));
      // Re-sync an existing subscription so the database always has this device.
      if (existing) {
        const json = existing.toJSON();
        if (json.keys?.p256dh && json.keys?.auth && existing.endpoint) {
          await savePushSubscription({
            data: {
              endpoint: existing.endpoint,
              p256dh: json.keys.p256dh,
              auth: json.keys.auth,
              userAgent: navigator.userAgent.slice(0, 400),
            },
          }).catch(() => undefined);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const enable = useCallback(async () => {
    if (!pushSupported()) throw new Error("Push notifications aren't supported on this browser.");
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") throw new Error("Notification permission was not granted.");

      const reg = await registerPushWorker();
      if (!reg) throw new Error("Service worker registration failed.");
      await navigator.serviceWorker.ready;

      const { publicKey } = await getPushPublicKey();
      if (!publicKey) throw new Error("Push is not configured on the server yet.");

      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }));

      await savePushSubscription({
        data: {
          endpoint: sub.endpoint,
          p256dh: bufferToBase64Url(sub.getKey("p256dh")),
          auth: bufferToBase64Url(sub.getKey("auth")),
          userAgent: navigator.userAgent.slice(0, 400),
        },
      });
      setSubscribed(true);
    } finally {
      setBusy(false);
    }
  }, []);

  const disable = useCallback(async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration(SW_URL);
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await removePushSubscription({ data: { endpoint: sub.endpoint } }).catch(() => undefined);
        await sub.unsubscribe();
      }
      setSubscribed(false);
    } finally {
      setBusy(false);
    }
  }, []);

  return { supported, permission, subscribed, busy, enable, disable };
}
