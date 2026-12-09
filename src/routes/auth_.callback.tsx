import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { buildNativeAuthLinks, NATIVE_AUTH_CALLBACK } from "@/lib/native-oauth";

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
    const params = new URLSearchParams(window.location.search);
    const native = forceNative || params.get("native") === "true";
    setIsNativeHandoff(native);

    let done = false;
    const finish = (access_token: string, refresh_token: string) => {
      if (done) return;
      done = true;
      if (native) {
        const links = buildNativeAuthLinks(access_token, refresh_token);
        setAppLink(links.appLink);
        setIntentLink(links.intentLink);
        // The explicit package target prevents Chrome from treating this as an
        // ordinary web navigation or silently ignoring an unclaimed scheme.
        window.location.replace(links.intentLink);
      } else {
        void navigate({ to: "/" });
      }
    };

    // Tokens straight from the hash (fastest path).
    const hashParams = new URLSearchParams(rawHash);
    const at = hashParams.get("access_token");
    const rt = hashParams.get("refresh_token");
    if (at && rt) finish(at, rt);

    const errDesc = hashParams.get("error_description") ?? params.get("error_description");
    if (errDesc) setError(errDesc);

    // Otherwise wait for supabase-js to finish detecting the session.
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      if (session) finish(session.access_token, session.refresh_token);
    });
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) finish(data.session.access_token, data.session.refresh_token);
    });
    const timer = window.setTimeout(() => {
      if (!done && !errDesc) setError("We couldn't finish signing you in. Please try again.");
    }, 10000);
    return () => {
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
