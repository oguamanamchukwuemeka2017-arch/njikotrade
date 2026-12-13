import { useEffect, useState } from "react";
import { BellRing, Info, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMyProfile, useSession } from "@/lib/session";
import { usePushNotifications, pushEnvironment } from "@/lib/push";
import { PUSH_UNAVAILABLE_CONFLICT_MESSAGE } from "@/lib/push-health";

const DISMISS_KEY = "njiko:push-prompt-dismissed";

export function PushConflictNoticeCard({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="mx-4 mt-3 flex items-start gap-3 rounded-2xl border border-warning/40 bg-warning/10 p-3">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-bold">Lock-screen push alerts unavailable</div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
          {PUSH_UNAVAILABLE_CONFLICT_MESSAGE}
        </p>
      </div>
      <button
        aria-label="Dismiss notification status notice"
        className="text-muted-foreground"
        onClick={onDismiss}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

/**
 * Prompts signed-in users to enable Web Push, shows a non-destructive availability
 * notice when another browser worker holds root scope, or offers one-tap reconnect
 * when an already-granted device loses its push subscription cleanly.
 */
export function PushPrompt() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const autoRemindersEnabled = (profile as any)?.auto_scan_reminders !== false;
  const {
    supported,
    permission,
    subscribed,
    reconnectNeeded,
    swScopeConflict,
    busy,
    enable,
    reconnect,
  } = usePushNotifications(Boolean(session), autoRemindersEnabled);
  const [dismissed, setDismissed] = useState(true);
  const [reconnectDismissed, setReconnectDismissed] = useState(false);
  const [env, setEnv] = useState({ supported: false, iosNeedsInstall: false });

  useEffect(() => {
    if (typeof window === "undefined") return;
    setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    setEnv(pushEnvironment());
  }, []);

  if (!session || !autoRemindersEnabled) return null;
  if (!supported && !env.iosNeedsInstall) return null;
  if (permission === "denied") return null;

  if (permission === "granted" && swScopeConflict) {
    if (reconnectDismissed) return null;
    return <PushConflictNoticeCard onDismiss={() => setReconnectDismissed(true)} />;
  }

  const isReconnectFlow = permission === "granted" && reconnectNeeded;
  if (isReconnectFlow) {
    if (reconnectDismissed) return null;
    return (
      <div className="mx-4 mt-3 flex items-start gap-3 rounded-2xl border border-warning/40 bg-warning/10 p-3">
        <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold">Reconnect phone alerts on this device</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            This device's push subscription expired or was cleared. Reconnect once to resume lock-screen alerts.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2 h-8 rounded-full border-warning/50 text-[11px] font-bold"
            disabled={busy}
            onClick={() =>
              reconnect()
                .then(() => toast.success("Notifications reconnected on this device"))
                .catch((err) =>
                  toast.error(err instanceof Error ? err.message : "Could not reconnect notifications"),
                )
            }
          >
            {busy ? "Reconnecting…" : "Reconnect notifications"}
          </Button>
        </div>
        <button
          aria-label="Dismiss reconnect prompt"
          className="text-muted-foreground"
          onClick={() => setReconnectDismissed(true)}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  if (dismissed) return null;
  if (swScopeConflict) {
    return (
      <PushConflictNoticeCard
        onDismiss={() => {
          window.localStorage.setItem(DISMISS_KEY, "1");
          setDismissed(true);
        }}
      />
    );
  }
  if (permission === "granted" && subscribed) return null;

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
