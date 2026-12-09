/**
 * Mobile (Capacitor) builds serve the app from a local webview origin, so any
 * relative request to `/api/*` or `/_serverFn/*` would hit localhost instead of
 * the live NjikoTrade backend. On native we resolve those against an absolute
 * base URL; on the web the base stays empty so nothing changes.
 */
import { isNativeApp } from "@/integrations/supabase/nativeStorage";

const DEFAULT_ORIGIN = "https://njikotrade.com";

function remoteOrigin(): string {
  if (typeof window === "undefined") return DEFAULT_ORIGIN;
  const injected = (window as unknown as { __NJIKO_APP_ORIGIN__?: string }).__NJIKO_APP_ORIGIN__;
  return injected || DEFAULT_ORIGIN;
}

/** Absolute backend origin on native, empty string (same-origin) on the web. */
export const API_BASE_URL: string = isNativeApp() ? remoteOrigin() : "";

const SERVER_PATHS = ["/api/", "/_serverFn"];

function needsServer(pathname: string) {
  return SERVER_PATHS.some((p) => pathname.startsWith(p));
}

/** Prepend the native base URL to a relative API / server-function path. */
export function apiUrl(path: string): string {
  if (!API_BASE_URL || !path.startsWith("/")) return path;
  return `${API_BASE_URL}${path}`;
}

/**
 * Re-points same-origin server calls at the live backend inside the Capacitor
 * webview. Installed once, no-op on the web and during SSR.
 */
export function installNativeApiBridge() {
  if (typeof window === "undefined" || !API_BASE_URL) return;
  // Native builds now load the live production origin directly, so relative
  // calls already hit the right server — no rewriting needed.
  if (API_BASE_URL.replace(/\/$/, "") === window.location.origin) return;
  const w = window as unknown as { __njikoApiBridge__?: boolean };
  if (w.__njikoApiBridge__) return;
  w.__njikoApiBridge__ = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const isRequest = typeof Request !== "undefined" && input instanceof Request;
      const raw = isRequest ? (input as Request).url : String(input);
      const url = new URL(raw, window.location.href);
      if (url.origin === window.location.origin && needsServer(url.pathname)) {
        const target = `${API_BASE_URL}${url.pathname}${url.search}`;
        return isRequest
          ? nativeFetch(new Request(target, input as Request), init)
          : nativeFetch(target, init);
      }
    } catch {
      /* fall through untouched */
    }
    return nativeFetch(input as RequestInfo, init);
  };
}

installNativeApiBridge();
