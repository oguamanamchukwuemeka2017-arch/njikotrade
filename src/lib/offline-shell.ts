/**
 * Offline-First Shell & Sign-Out Cache Safety Utilities (C11).
 *
 * Guarantees:
 * - Only safe static app-shell assets and public academy metadata may be cached.
 * - Authenticated API calls, wallet balances, subscriptions, scan endpoints,
 *   and mutations are strictly network-only and NEVER cached offline.
 * - Preserves Monetag `public/sw.js` if active at root scope `"/"`.
 */

import { useEffect, useState } from "react";
import { inspectRootPushRegistration } from "@/lib/push";

export const PWA_SHELL_SW_URL = "/pwa-sw.js";
export const PWA_SHELL_CACHE_PREFIX = "njikotrade-shell-";

const STATIC_ASSET_PREFIXES = ["/assets/", "/icons/", "/videos/"];
const STATIC_SHELL_EXACT = new Set(["/", "/offline.html", "/manifest.webmanifest"]);

export function isCacheableStaticAssetPath(pathname: string): boolean {
  if (STATIC_SHELL_EXACT.has(pathname)) return true;
  if (STATIC_ASSET_PREFIXES.some((p) => pathname.startsWith(p))) return true;
  return /\.(?:css|js|woff2?|png|jpg|jpeg|webp|svg|ico)$/i.test(pathname);
}

export function isForbiddenOfflineApiUrl(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return (
    lower.includes("/auth/v1/") ||
    lower.includes("/rest/v1/") ||
    lower.includes("/functions/v1/") ||
    lower.includes("/api/") ||
    lower.includes("/_serverfn") ||
    lower.includes("scan") ||
    lower.includes("wallet") ||
    lower.includes("payment") ||
    lower.includes("subscription")
  );
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  return online;
}

/**
 * Registers the static shell SW only when root scope `/` is NOT already held
 * by Monetag `/sw.js` or `/push-sw.js`, ensuring zero SW conflicts.
 */
export async function registerSafeOfflineShellWorker(): Promise<{
  registered: boolean;
  reason: string;
}> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return { registered: false, reason: "unsupported" };
  }
  const rootCheck = await inspectRootPushRegistration();
  if (rootCheck.conflict) {
    return { registered: false, reason: "foreign_root_sw_preserved" };
  }
  try {
    await navigator.serviceWorker.register(PWA_SHELL_SW_URL, { scope: "/offline-shell/" });
    return { registered: true, reason: "scoped_shell_registered" };
  } catch {
    return { registered: false, reason: "registration_failed" };
  }
}

/** Purges cached dynamic/offline storage when a user signs out. */
export async function purgeOfflineUserCaches(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => !k.startsWith(PWA_SHELL_CACHE_PREFIX))
          .map((k) => caches.delete(k)),
      );
    }
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) {
        reg.active?.postMessage({ type: "SIGN_OUT_PURGE" });
      }
    }
  } catch {
    // Non-fatal on restricted storage contexts
  }
}
