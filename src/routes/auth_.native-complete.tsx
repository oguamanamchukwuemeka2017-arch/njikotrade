import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { mirrorSessionToNative } from "@/lib/native-session";

export const Route = createFileRoute("/auth_/native-complete")({
  head: () => ({
    meta: [
      { title: "Completing sign-in · NjikoTrade" },
      { name: "description", content: "Completing your secure NjikoTrade app sign-in." },
      { property: "og:title", content: "Completing sign-in · NjikoTrade" },
      { property: "og:description", content: "Completing your secure NjikoTrade app sign-in." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: NativeCompletePage,
});

function NativeCompletePage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    let active = true;

    const completeSignIn = async () => {
      try {
        const hashParams = new URLSearchParams(window.location.hash.substring(1));
        const queryParams = new URLSearchParams(window.location.search);
        const params = hashParams.size > 0 ? hashParams : queryParams;
        const access_token = params.get("access_token");
        const refresh_token = params.get("refresh_token");
        if (!access_token || !refresh_token) {
          throw new Error("The app did not receive the Google session. Please try again.");
        }

        const { data, error: sessionError } = await supabase.auth.setSession({
          access_token,
          refresh_token,
        });
        if (sessionError) throw sessionError;
        if (!data.session) throw new Error("Google sign-in did not create a session.");

        await mirrorSessionToNative();
        const { data: verified, error: verifyError } = await supabase.auth.getUser();
        if (verifyError) throw verifyError;
        if (!verified.user) throw new Error("Google sign-in could not be verified.");
        if (!active) return;
        setComplete(true);
        window.history.replaceState(null, "", "/auth/native-complete");
        await navigate({ to: "/", replace: true });
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Google sign-in failed.");
      }
    };

    void completeSignIn();
    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <div className="grid h-12 w-12 place-items-center rounded-2xl bg-[image:var(--gradient-primary)] text-primary-foreground shadow-[var(--shadow-neon)]">
          <span className="text-lg font-black">N</span>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : complete ? (
          <div className="flex items-center gap-2 text-sm font-semibold text-primary">
            <CheckCircle2 className="h-4 w-4" /> Signed in
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Finishing Google sign-in…
          </div>
        )}
      </div>
    </div>
  );
}
