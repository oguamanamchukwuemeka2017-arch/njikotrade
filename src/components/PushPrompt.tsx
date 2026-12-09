import { useEffect, useState } from "react";
import { BellRing, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { usePushNotifications, pushEnvironment } from "@/lib/push";

const DISMISS_KEY = "njiko:push-prompt-dismissed";

/**
 * Asks for push permission shortly after sign-in. A permission prompt needs a
 * user gesture on iOS/Safari, so we surface a banner with an explicit button.
 */
export function PushPrompt() {
  const session = useSession();
  const { supported, permission, subscribed, busy, enable } = usePushNotifications(Boolean(session));
  const [dismissed, setDismissed] = useState(true);
  const [env, setEnv] = useState({ supported: false, iosNeedsInstall: false });

  useEffect(() => {
    if (typeof window === "undefined") return;
    setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    setEnv(pushEnvironment());
  }, []);

  if (!session || dismissed) return null;
  if (!supported && !env.iosNeedsInstall) return null;
  if (permission === "granted" && subscribed) return null;
  if (permission === "denied") return null;

  return (
    <div className="mx-4 mt-3 flex items-start gap-3 rounded-2xl border border-primary/40 bg-primary/10 p-3">
      <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-bold">Turn on phone alerts</div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
          {env.iosNeedsInstall
            ? "On iPhone, tap Share → Add to Home Screen, then open NjikoTrade from the icon to allow lock-screen alerts."
            : "Get likes, comments and watch alerts on your lock screen, even when NjikoTrade is closed."}
        </p>
        {!env.iosNeedsInstall && (
        <Button
          size="sm"
          variant="neon"
          className="mt-2 h-8 rounded-full text-[11px]"
          disabled={busy}
          onClick={() =>
            enable()
              .then(() => toast.success("Push notifications enabled"))
              .catch((err) => toast.error(err instanceof Error ? err.message : "Could not enable notifications"))
          }
        >
          {busy ? "Enabling…" : "Enable notifications"}
        </Button>
        )}
      </div>
      <button
        aria-label="Dismiss notification prompt"
        className="text-muted-foreground"
        onClick={() => {
          window.localStorage.setItem(DISMISS_KEY, "1");
          setDismissed(true);
        }}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
