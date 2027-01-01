import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Loader2, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { disclaimer } from "@/lib/mock";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";
import { signInWithGoogleNative } from "@/lib/native-oauth";
import { isGenuineConfirmedEmailSignupUser, trackMetaCompleteRegistration } from "@/lib/meta-pixel";
import { resolvePostAuthDestination } from "@/lib/onboarding";
import { trackOnce } from "@/lib/track";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in · NjikoTrade" },
      { name: "description", content: "Sign in to unlock vetted trade insights on NjikoTrade." },
      { property: "og:title", content: "Sign in · NjikoTrade" },
      { property: "og:description", content: "Sign in to unlock vetted trade insights on NjikoTrade." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

export function formatAuthErrorDisplay(err: unknown): { message: string; status?: number } {
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === "object" &&
          err !== null &&
          "message" in err &&
          typeof (err as { message?: unknown }).message === "string"
        ? (err as { message: string }).message
        : "Auth failed";
  const status =
    typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
      ? err.status
      : undefined;
  const code =
    typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
      ? err.code
      : "";

  if (
    status === 429 ||
    code === "over_email_send_rate_limit" ||
    /email rate limit|over_email_send_rate_limit/i.test(rawMessage)
  ) {
    return {
      message:
        "Email sign-up is temporarily busy because the confirmation email limit was reached. Use Continue with Google above for instant access, or try email sign-up again in a few minutes.",
      status: 429,
    };
  }

  return { message: rawMessage, status };
}

function AuthPage() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [authError, setAuthError] = useState<{ message: string; status?: number } | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === "up" && !agreed) {
      toast.error("Please agree to the Terms of Service and Privacy Policy to continue.");
      return;
    }
    setAuthError(null);
    setAuthSuccess(null);
    setLoading(true);
    try {
      if (mode === "in") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) {
          console.error('FULL AUTH ERROR:', error);
          setAuthError(formatAuthErrorDisplay(error));
          return;
        }
        toast.success("Welcome back");
        navigate({ to: "/" });
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: window.location.origin,
            data: displayName ? { display_name: displayName } : undefined,
          },
        });
        if (error) {
          console.error('FULL AUTH ERROR:', error);
          setAuthError(formatAuthErrorDisplay(error));
          return;
        }
        if (!data.session) {
          setAuthSuccess("Account created — check your email to confirm it, then sign in.");
          setMode("in");
          return;
        }
        if (data.session?.user?.id && isGenuineConfirmedEmailSignupUser(data.session.user)) {
          trackMetaCompleteRegistration({
            userId: data.session.user.id,
            method: "email",
          });
        }
        if (data.session?.user?.id) {
          trackOnce(data.session.user.id, "registration_completed", "email", {
            registration_method: "email",
          });
        }
        toast.success("Account created · 3 free AI scans unlocked", {
          description: "Upload your first chart to get started.",
        });
        const dest = resolvePostAuthDestination({ isGenuineNewSignup: true });
        navigate({ to: dest.to as never, ...(dest.search ? { search: dest.search as never } : {}) });
      }
    } catch (err) {
      console.error('FULL AUTH ERROR:', err);
      setAuthError(formatAuthErrorDisplay(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    if (mode === "up" && !agreed) {
      toast.error("Please agree to the Terms of Service and Privacy Policy to continue.");
      return;
    }
    setAuthError(null);
    setAuthSuccess(null);
    setGoogleLoading(true);
    try {
      if (isNativeApp()) {
        const { error } = await signInWithGoogleNative();
        if (error) setAuthError({ message: error.message });
        return;
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) {
        setAuthError({ message: error.message || "Google sign-in failed" });
        return;
      }
    } catch (err) {
      setAuthError({ message: err instanceof Error ? err.message : "Google sign-in failed" });
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-10">
        <div className="flex items-center gap-2">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-[image:var(--gradient-primary)] text-primary-foreground shadow-[var(--shadow-neon)]">
            <span className="text-lg font-black">N</span>
          </div>
          <div>
            <div className="text-lg font-black tracking-tight">NjikoTrade</div>
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">AI trade journal</div>
          </div>
        </div>

        <div className="mt-10">
          <h1 className="text-3xl font-black tracking-tight">
            {mode === "in" ? "Welcome back." : "Join the tape."}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {mode === "in"
              ? "Sign in to unlock vetted trade insights."
              : "Create an account and get 3 free AI chart scans (valid for 24 hours)."}
          </p>
        </div>

        <div className="mt-6 flex rounded-full border border-border/60 bg-card p-1 text-xs font-semibold">
          {(["in", "up"] as const).map((m) => (
            <button
              key={m}
              onClick={() => {
                setMode(m);
                setAuthError(null);
                setAuthSuccess(null);
              }}
              className={cn(
                "flex-1 rounded-full py-2 transition",
                mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground",
              )}
            >
              {m === "in" ? "Sign in" : "Create account"}
            </button>
          ))}
        </div>

        <Button
          type="button"
          variant="outline"
          size="lg"
          className="mt-6 w-full gap-2 rounded-xl border-border/60 bg-card"
          onClick={handleGoogle}
          disabled={googleLoading || loading}
        >
          {googleLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : (
            <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
              <path fill="#EA4335" d="M12 10.2v3.9h5.4c-.24 1.4-1.7 4.1-5.4 4.1-3.25 0-5.9-2.7-5.9-6s2.65-6 5.9-6c1.85 0 3.1.8 3.8 1.47l2.6-2.5C16.9 3.6 14.7 2.6 12 2.6 6.9 2.6 2.8 6.7 2.8 12s4.1 9.4 9.2 9.4c5.3 0 8.8-3.7 8.8-9 0-.6-.06-1.05-.13-1.5H12z" />
            </svg>
          )}
          Continue with Google
        </Button>

        <div className="my-4 flex items-center gap-3 text-[10px] uppercase tracking-widest text-muted-foreground">
          <div className="h-px flex-1 bg-border/60" /> or {mode === "in" ? "sign in" : "sign up"} with email
          <div className="h-px flex-1 bg-border/60" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "up" && (
            <div className="space-y-1.5">
              <Label htmlFor="handle">Display name (optional)</Label>
              <Input
                id="handle"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="pipdrip"
                className="h-11 rounded-xl bg-card"
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@domain.com"
              className="h-11 rounded-xl bg-card"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="h-11 rounded-xl bg-card"
            />
          </div>

          <Button type="submit" variant="hero" size="lg" className="w-full" disabled={loading || googleLoading || (mode === "up" && !agreed)}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : mode === "in" ? "Sign in" : (
              <span className="flex items-center gap-2">
                Create account <Zap className="h-4 w-4" /> 3 free scans
              </span>
            )}
          </Button>
          {authSuccess && (
            <div
              role="status"
              className="rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 py-2.5 text-sm font-medium text-emerald-700 dark:text-emerald-400"
            >
              {authSuccess}
            </div>
          )}
          {authError && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2.5 text-sm font-medium text-destructive"
            >
              {authError.message}
              {authError.status !== undefined && <span className="ml-1">(status {authError.status})</span>}
            </div>
          )}
        </form>

        {mode === "up" && (
          <label className="mt-4 flex items-start gap-2 text-[12px] leading-relaxed text-muted-foreground">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-border/60 accent-[--color-primary]"
              aria-label="Agree to Terms of Service and Privacy Policy"
            />
            <span>
              I agree to the{" "}
              <Link to="/terms" className="underline underline-offset-2 text-foreground">Terms of Service</Link>{" "}
              and{" "}
              <Link to="/privacy" className="underline underline-offset-2 text-foreground">Privacy Policy</Link>, and understand NjikoTrade is educational only — not financial advice.
            </span>
          </label>
        )}

        <div className="mt-auto space-y-3 pt-10">
          <div className="rounded-2xl border border-border/60 bg-card/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
            {disclaimer}
          </div>
          <div className="flex items-center justify-center gap-4 text-[11px] text-muted-foreground">
            <Link to="/terms">Terms of Service</Link>
            <span className="opacity-30">·</span>
            <Link to="/privacy">Privacy Policy</Link>
          </div>
        </div>
      </div>
    </div>
  );
}