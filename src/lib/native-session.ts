/**
 * Native session durability.
 *
 * The generated Supabase client stores its session in WebView localStorage.
 * On Android the WebView can be destroyed while the app is backgrounded (low
 * memory, "Don't keep activities", process death), and a remote-origin WebView
 * may come back with an empty storage partition — which reads to the user as
 * "logged out every time I reopen the app".
 *
 * Fix: mirror the Supabase auth token into Capacitor Preferences (real native
 * storage, survives process death), restore it into localStorage before the
 * client reads the session at boot, and re-validate/refresh the session when
 * the app returns to the foreground.
 *
 * No-op on the web and during SSR.
 */
import { Preferences } from "@capacitor/preferences";
import { supabase } from "@/integrations/supabase/client";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";

const MIRROR_PREFIX = "njiko-auth-mirror:";
const INDEX_KEY = `${MIRROR_PREFIX}keys`;

function isAuthKey(key: string) {
  return key.startsWith("sb-") && key.includes("-auth-token");
}

function localAuthKeys(): string[] {
  try {
    return Object.keys(window.localStorage).filter(isAuthKey);
  } catch {
    return [];
  }
}

/** Copy the current WebView auth token(s) into native storage. */
export async function mirrorSessionToNative(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const keys = localAuthKeys();
    await Preferences.set({ key: INDEX_KEY, value: JSON.stringify(keys) });
    for (const key of keys) {
      const value = window.localStorage.getItem(key);
      if (value) await Preferences.set({ key: MIRROR_PREFIX + key, value });
    }
  } catch (err) {
    console.error("[native-session] mirror failed:", err);
  }
}

/** Drop the native copy (sign-out). */
export async function clearNativeSession(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { value } = await Preferences.get({ key: INDEX_KEY });
    const keys: string[] = value ? JSON.parse(value) : [];
    for (const key of keys) await Preferences.remove({ key: MIRROR_PREFIX + key });
    await Preferences.remove({ key: INDEX_KEY });
  } catch (err) {
    console.error("[native-session] clear failed:", err);
  }
}

/**
 * Restore the native copy into localStorage when the WebView came back empty.
 * Must be awaited before anything reads the Supabase session.
 */
export async function restoreNativeSession(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { value } = await Preferences.get({ key: INDEX_KEY });
    const keys: string[] = value ? JSON.parse(value) : [];
    for (const key of keys) {
      if (window.localStorage.getItem(key)) continue; // WebView copy still there
      const stored = await Preferences.get({ key: MIRROR_PREFIX + key });
      if (stored.value) window.localStorage.setItem(key, stored.value);
    }
  } catch (err) {
    console.error("[native-session] restore failed:", err);
  }
}

/**
 * Keep the session alive across background/foreground transitions: on resume,
 * re-hydrate from native storage and refresh the token if supabase-js missed
 * its timer while the WebView was paused.
 */
export function installNativeSessionKeepAlive(): () => void {
  if (typeof window === "undefined" || !isNativeApp()) return () => {};

  let running = false;
  const onResume = async () => {
    if (running) return;
    running = true;
    try {
      await restoreNativeSession();
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      if (!session) return;
      const expiresAt = (session.expires_at ?? 0) * 1000;
      if (expiresAt - Date.now() < 60_000) {
        await supabase.auth.refreshSession();
      }
      await mirrorSessionToNative();
    } catch (err) {
      console.error("[native-session] resume check failed:", err);
    } finally {
      running = false;
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === "visible") void onResume();
  };
  const onPause = () => {
    if (document.visibilityState === "hidden") void mirrorSessionToNative();
  };

  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("visibilitychange", onPause);
  window.addEventListener("focus", onVisibility);
  window.addEventListener("pagehide", () => void mirrorSessionToNative());

  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    document.removeEventListener("visibilitychange", onPause);
    window.removeEventListener("focus", onVisibility);
  };
}
