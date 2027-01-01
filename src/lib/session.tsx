import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";
import {
  restoreNativeSession,
  mirrorSessionToNative,
  clearNativeSession,
  installNativeSessionKeepAlive,
} from "@/lib/native-session";
import { getMyTradingProfile } from "@/lib/profile.functions";

type AuthState = {
  session: Session | null;
  loading: boolean;
};

const AuthContext = createContext<AuthState>({ session: null, loading: true });

export function shouldClearDmCacheOnSessionChange(
  prevUserId: string | null | undefined,
  nextUserId: string | null | undefined,
): boolean {
  if (!nextUserId && Boolean(prevUserId)) return true;
  if (prevUserId && nextUserId && prevUserId !== nextUserId) return true;
  return false;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ session: null, loading: true });
  const qc = useQueryClient();
  const prevUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;
    let unsubscribe = () => {};
    let stopKeepAlive = () => {};

    const syncDmCacheForSession = (nextSession: Session | null) => {
      const nextUid = nextSession?.user?.id ?? null;
      if (shouldClearDmCacheOnSessionChange(prevUserIdRef.current, nextUid)) {
        qc.removeQueries({ queryKey: ["dm"] });
      }
      prevUserIdRef.current = nextUid;
    };

    const start = async () => {
      // Native: pull the session back out of Capacitor Preferences before the
      // Supabase client reads storage — the WebView copy can be wiped while the
      // app is backgrounded. On web, subscribe immediately so OAuth callbacks
      // never race listener registration.
      if (isNativeApp()) {
        await restoreNativeSession();
        if (!mounted) return;
      }

      // Register listener FIRST so we don't miss the INITIAL_SESSION event
      // fired synchronously by supabase-js after subscribe.
      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        if (!mounted) return;
        syncDmCacheForSession(session);
        setState({ session, loading: false });
        if (event === "SIGNED_OUT") {
          qc.removeQueries({ queryKey: ["profile", "me"] });
          qc.removeQueries({ queryKey: ["dm"] });
          void clearNativeSession();
        } else if (event === "SIGNED_IN" || event === "USER_UPDATED" || event === "TOKEN_REFRESHED") {
          qc.invalidateQueries({ queryKey: ["profile", "me"] });
          void mirrorSessionToNative();
        } else if (event === "INITIAL_SESSION" && session) {
          void mirrorSessionToNative();
        }
      });
      unsubscribe = () => sub.subscription.unsubscribe();

      // Belt-and-braces: also hydrate from storage in case the listener
      // is late (some browsers throttle iframe events).
      const { data } = await supabase.auth.getSession();
      if (!mounted) return;
      syncDmCacheForSession(data.session);
      setState((prev) => (prev.session ? prev : { session: data.session, loading: false }));

      stopKeepAlive = installNativeSessionKeepAlive();
    };

    void start();

    return () => {
      mounted = false;
      unsubscribe();
      stopKeepAlive();
    };
  }, [qc]);


  const value = useMemo(() => state, [state]);

  // Cold start (esp. native, where the session lives in Capacitor Preferences
  // and is read asynchronously): hold rendering until the session resolves so
  // no screen or guard can treat a still-loading session as "signed out".
  if (state.loading && isNativeApp()) {
    return (
      <AuthContext.Provider value={value}>
        <div className="grid min-h-screen place-items-center bg-background">
          <div className="flex flex-col items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-[image:var(--gradient-primary)] text-primary-foreground shadow-[var(--shadow-neon)]">
              <span className="text-lg font-black">N</span>
            </div>
            <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
              <div className="h-full w-1/2 animate-pulse rounded-full bg-primary" />
            </div>
          </div>
        </div>
      </AuthContext.Provider>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}


export function useAuth() {
  return useContext(AuthContext);
}

export function useSession() {
  return useAuth().session;
}

export function useMyProfile() {
  const session = useSession();
  const userId = session?.user.id;
  return useQuery({
    queryKey: ["profile", "me", userId],
    enabled: !!userId,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      // Routed through njikotrade.com Cloudflare server function (under caller JWT + RLS)
      // so WebView / CapacitorHttp never depends on direct mobile DNS for *.supabase.co.
      return getMyTradingProfile({ data: {} });
    },
  });
}