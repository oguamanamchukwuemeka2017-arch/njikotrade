/**
 * Native (Capacitor) Google OAuth starts standard Supabase Google OAuth in the
 * system browser, then returns through the approved web callback and the app's
 * deep-link listener.
 */
import { App, type URLOpenListenerEvent } from "@capacitor/app";
import { supabase } from "@/integrations/supabase/client";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";
import { mirrorSessionToNative } from "@/lib/native-session";

export const NATIVE_AUTH_CALLBACK = "com.njikotrade.app://auth-callback";
export const NATIVE_ANDROID_PACKAGE = "com.njikotrade.app";
/** Approved web domain that bounces the tokens back into the app. */
export const NATIVE_WEB_BRIDGE = "https://njikotrade.com/auth/native-callback";

/**
 * Chrome handles an explicit Android intent more reliably than assigning a
 * custom-scheme URL after an OAuth redirect. Tokens travel in the query
 * because the `#Intent;...` suffix belongs to Android's intent syntax.
 */
export function buildNativeAuthLinks(accessToken: string, refreshToken: string) {
  const query = new URLSearchParams({
    access_token: accessToken,
    refresh_token: refreshToken,
  }).toString();
  return {
    appLink: `${NATIVE_AUTH_CALLBACK}?${query}`,
    intentLink: `intent://auth-callback?${query}#Intent;scheme=com.njikotrade.app;package=${NATIVE_ANDROID_PACKAGE};end`,
  };
}

export async function signInWithGoogleNative(options?: {
  reauthPrompt?: boolean;
}): Promise<{ error?: Error }> {
  // Start Supabase Google OAuth directly from the user's tap. The authorize URL
  // is on an external origin, so Android opens it in the system browser while
  // the app's WebView remains available for the deep-link return.
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: NATIVE_WEB_BRIDGE,
      ...(options?.reauthPrompt ? { queryParams: { prompt: "consent select_account" } } : {}),
    },
  });
  if (error) return { error };
  return {};
}

type NativeOAuthResult = { ok: true; userId: string } | { ok: false; error: Error };

function readOAuthValue(url: URL, key: string): string | null {
  const queryValue = url.searchParams.get(key);
  if (queryValue) return queryValue;
  return new URLSearchParams(url.hash.replace(/^#/, "")).get(key);
}

async function establishNativeSession(rawUrl: string): Promise<NativeOAuthResult> {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== `${NATIVE_AUTH_CALLBACK.split(":")[0]}:` || url.host !== "auth-callback") {
      return { ok: false, error: new Error("Ignored an unrelated app link.") };
    }

    const errorDescription =
      readOAuthValue(url, "error_description") ?? readOAuthValue(url, "error");
    if (errorDescription) return { ok: false, error: new Error(errorDescription) };

    const accessToken = readOAuthValue(url, "access_token");
    const refreshToken = readOAuthValue(url, "refresh_token");
    const code = readOAuthValue(url, "code");

    if (accessToken && refreshToken) {
      const { error } = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) throw error;
    } else if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) throw error;
    } else {
      throw new Error("The Google sign-in response did not include a session.");
    }

    const { data, error: verifyError } = await supabase.auth.getUser();
    if (verifyError) throw verifyError;
    if (!data.user) throw new Error("Google sign-in could not be verified.");
    await mirrorSessionToNative();
    return { ok: true, userId: data.user.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error : new Error("Google sign-in failed."),
    };
  }
}

/**
 * Owns the native OAuth return. It handles both a running app (`appUrlOpen`)
 * and a process launched from the callback (`getLaunchUrl`). The returned
 * cleanup function removes the single listener registered by the root shell.
 */
export function installNativeOAuthListener(options: {
  onSuccess: (info?: { userId?: string }) => void;
  onError: (error: Error) => void;
}): () => void {
  if (!isNativeApp()) return () => {};

  let active = true;
  let lastUrl = "";
  let removeListener: (() => Promise<void>) | undefined;

  const consume = async (rawUrl?: string) => {
    if (!active || !rawUrl || rawUrl === lastUrl) return;
    if (!rawUrl.startsWith(NATIVE_AUTH_CALLBACK)) return;
    lastUrl = rawUrl;
    const result = await establishNativeSession(rawUrl);
    if (!active) return;
    if (result.ok) options.onSuccess({ userId: result.userId });
    else options.onError(result.error);
  };

  void App.addListener("appUrlOpen", (event: URLOpenListenerEvent) => {
    void consume(event.url);
  }).then((handle) => {
    if (!active) {
      void handle.remove();
      return;
    }
    removeListener = () => handle.remove();
  });

  void App.getLaunchUrl().then((result) => {
    void consume(result?.url);
  });

  return () => {
    active = false;
    if (removeListener) void removeListener();
  };
}
