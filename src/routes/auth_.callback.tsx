import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  captureAuthCallbackFlowFromLocation,
  isGenuineNewOAuthSignupUser,
  markPendingOAuthRegistration,
} from "@/lib/meta-pixel";
import { buildNativeAuthLinks, NATIVE_AUTH_CALLBACK } from "@/lib/native-oauth";
import { peekPendingDeletionOAuthReturnTarget } from "@/lib/account-deletion-reauth";
import { resolvePostAuthDestination } from "@/lib/onboarding";
import { trackOnce } from "@/lib/track";

export const Route = createFileRoute("/auth_/callback")({
  head: () => ({
    meta: [
      { title: "Signing you in · NjikoTrade" },
      { name: "description", content: "Finishing your NjikoTrade sign-in." },
      { property: "og:title", content: "Signing you in · NjikoTrade" },
      { property: "og:description", content: "Finishing your NjikoTrade sign-in." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AuthCallbackPage,
});

export function AuthCallbackPage({ forceNative = false }: { forceNative?: boolean }) {
  const navigate = useNavigate();
  const [appLink, setAppLink] = useState(NATIVE_AUTH_CALLBACK);
  const [intentLink, setIntentLink] = useState(NATIVE_AUTH_CALLBACK);
  const [isNativeHandoff, setIsNativeHandoff] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Capture the raw hash before supabase-js strips it from the URL.
    const rawHash = window.location.hash.substring(1);
    captureAuthCallbackFlowFromLocation(rawHash, window.location.search);
    const params = new URLSearchParams(window.location.search);
    const native = forceNative || params.get("native") === "true";
    setIsNativeHandoff(native);

    let active = true;
    let done = false;
    const finish = (
      access_token: string,
      refresh_token: string,
      user?: Parameters<typeof isGenuineNewOAuthSignupUser>[0],
    ) => {
      if (done || !active) return;
      done = true;
      if (native) {
        const links = buildNativeAuthLinks(access_token, refresh_token);
        setAppLink(links.appLink);
        setIntentLink(links.intentLink);
        // The explicit package target prevents Chrome from treating this as an
        // ordinary web navigation or silently ignoring an unclaimed scheme.
        window.location.replace(links.intentLink);
      } else {
        const isNewGoogleUser = Boolean(user && isGenuineNewOAuthSignupUser(user));
        if (isNewGoogleUser && user?.id) {
          markPendingOAuthRegistration(user.id);
          trackOnce(user.id, "registration_completed", "oauth", {
            registration_method: "google",
          });
        }
        const deletionReturn = peekPendingDeletionOAuthReturnTarget(user?.id);
        const dest = resolvePostAuthDestination({
          isGenuineNewSignup: isNewGoogleUser,
          deletionReturn,
        });
        void navigate({
          to: dest.to as never,
          ...(dest.search ? { search: dest.search as never } : {}),
          replace: true,
        });
      }
    };

    // Tokens straight from the hash: preserve instant native handoff, while on web
    // ensure supabase-js has persisted the session before clearing the callback route/hash.
    const hashParams = new URLSearchParams(rawHash);
    const at = hashParams.get("access_token");
    const rt = hashParams.get("refresh_token");
    if (at && rt) {
      if (native) {
        finish(at, rt);
      } else {
        void (async () => {
          let user: Parameters<typeof isGenuineNewOAuthSignupUser>[0] = null;
          try {
            const { data } = await supabase.auth.getSession();
            user = data.session?.user ?? null;
            if (!data.session) {
              const { data: setData } = await supabase.auth.setSession({ access_token: at, refresh_token: rt });
              user = setData.session?.user ?? null;
            }
          } catch {
            /* listener / getSession below handles fallback */
          }
          finish(at, rt, user);
        })();
      }
    }

    const errDesc = hashParams.get("error_description") ?? params.get("error_description");
    if (errDesc) setError(errDesc);

    // Otherwise wait for supabase-js to finish detecting the session.
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      if (session && (native || !(at && rt))) {
        finish(session.access_token, session.refresh_token, session.user);
      }
    });
    if (native || !(at && rt)) {
      void supabase.auth.getSession().then(({ data }) => {
        if (data.session) finish(data.session.access_token, data.session.refresh_token, data.session.user);
      });
    }
    const timer = window.setTimeout(() => {
      if (!done && !errDesc) setError("We couldn't finish signing you in. Please try again.");
    }, 10000);
    return () => {
      active = false;
      sub.subscription.unsubscribe();
      window.clearTimeout(timer);
    };
  }, [forceNative, navigate]);

  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <div className="grid h-12 w-12 place-items-center rounded-2xl bg-[image:var(--gradient-primary)] text-primary-foreground shadow-[var(--shadow-neon)]">
          <span className="text-lg font-black">N</span>
        </div>
        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Signing you in…
          </div>
        )}
        {isNativeHandoff && (
          <a
            href={intentLink}
            onClick={() => {
              // Older Android browsers may not understand intent:// links.
              window.setTimeout(() => {
                if (document.visibilityState === "visible") window.location.href = appLink;
              }, 800);
            }}
            className="rounded-xl bg-primary px-5 py-3 text-sm font-bold text-primary-foreground"
          >
            Return to NjikoTrade App
          </a>
        )}
      </div>
    </div>
  );
}
