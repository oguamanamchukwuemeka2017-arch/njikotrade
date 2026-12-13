import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlarmClock, Bell, BellRing, Clock3, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { formatReminderLocalTime, resolveIanaTimeZone } from "@/lib/dynamic-scan-reminders";
import { cancelScanReminder } from "@/lib/scan-reminders.functions";
import { useMyProfile, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { claimChimeKey, playWatchChime, vibrateAlert } from "@/lib/alert-sound";

export const activeWatchesQueryKey = ["scan-alerts", "active"] as const;

export type ActiveWatch = {
  id: string;
  trade_id: string | null;
  scan_job_id: string | null;
  reminder_type: "manual" | "check_back" | "setup_expiry";
  status?: string | null;
  pair: string;
  timeframe: string | null;
  zone_label: string;
  note: string | null;
  remind_at: string;
  created_at: string;
};

export function reminderTypeLabel(type?: string | null) {
  if (type === "check_back") return "Check Back";
  if (type === "setup_expiry") return "Setup Expiry";
  return "Manual Watch";
}

export function formatWatchWindow(remindAt: string) {
  const due = new Date(remindAt).getTime();
  if (!Number.isFinite(due)) return "Watch active";
  const minutes = Math.ceil((due - Date.now()) / 60_000);
  if (minutes <= 0) return "Ready to re-check";
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const remMins = minutes % 60;
  return remMins > 0 ? `${hours}h ${remMins}m left` : `${hours}h left`;
}

export function formatWatchLocalClock(remindAt: string, timeZone?: string | null) {
  const d = new Date(remindAt);
  if (!Number.isFinite(d.getTime())) return null;
  const zone = resolveIanaTimeZone(timeZone) ?? "Africa/Lagos";
  return formatReminderLocalTime(d, zone);
}

export function useActiveWatches() {
  const session = useSession();
  const userId = session?.user.id;

  return useQuery({
    queryKey: [...activeWatchesQueryKey, userId],
    enabled: !!userId,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("scan_alerts")
        .select("id,trade_id,scan_job_id,reminder_type,status,pair,timeframe,zone_label,note,remind_at,created_at")
        .eq("dismissed", false)
        .is("notified_at", null)
        .order("remind_at", { ascending: true })
        .limit(30);
      if (error) throw error;
      return (data ?? []) as ActiveWatch[];
    },
  });
}

/**
 * Plays a distinct chime (+ haptic) the moment a saved watch reaches its
 * remind time while the app is open.
 */
export function useWatchDueChime() {
  const { data: watches = [] } = useActiveWatches();
  const { data: profile } = useMyProfile();
  const remindersEnabled = (profile as any)?.auto_scan_reminders !== false;
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!remindersEnabled) return;
    const now = Date.now();
    const due = watches.filter((w) => new Date(w.remind_at).getTime() <= now);
    const fresh = due.filter((w) => claimChimeKey(`watch:${w.id}`));
    if (!fresh.length) return;
    void playWatchChime();
    vibrateAlert();
    const first = fresh[0];
    toast(
      fresh.length > 1
        ? `${fresh.length} reminders due`
        : `${first.pair} · ${reminderTypeLabel(first.reminder_type)} due`,
      {
        description:
          first.reminder_type === "setup_expiry"
            ? "Setup validity ended — reassess the chart before acting."
            : "Run a fresh scan to see if the setup is still valid.",
        duration: 10_000,
      },
    );
  }, [watches, remindersEnabled]);
}

export function ActiveWatchesList({
  watches,
  isLoading,
  onCancel,
  cancelling,
  timeZone,
  className,
  compact = false,
}: {
  watches: ActiveWatch[];
  isLoading?: boolean;
  onCancel: (watch: ActiveWatch) => void;
  cancelling?: boolean;
  timeZone?: string | null;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div className={cn("rounded-2xl border border-border/60 bg-card", className)}>
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="text-sm font-bold">Active watches</div>
          <div className="text-[11px] text-muted-foreground">
            Check-back, setup-expiry &amp; manual zone reminders
          </div>
        </div>
        <BellRing className="h-4 w-4 text-primary" />
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 px-4 py-8 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading watches…
        </div>
      ) : watches.length === 0 ? (
        <div className="grid place-items-center px-4 py-8 text-center">
          <BellRing className="h-6 w-6 text-muted-foreground" />
          <div className="mt-2 text-sm font-semibold">No active watches</div>
          <div className="text-[11px] text-muted-foreground">
            Check-back, setup-expiry, and manual zone reminders you set appear here.
          </div>
        </div>
      ) : (
        <div className={cn("divide-y divide-border/60", compact && "max-h-80 overflow-y-auto")}>
          {watches.map((watch) => {
            const ready = new Date(watch.remind_at).getTime() <= Date.now();
            const clock = formatWatchLocalClock(watch.remind_at, timeZone);
            const typeLabel = reminderTypeLabel(watch.reminder_type);
            const TypeIcon =
              watch.reminder_type === "setup_expiry"
                ? AlarmClock
                : watch.reminder_type === "check_back"
                  ? Clock3
                  : Bell;
            return (
              <div key={watch.id} className="px-4 py-3">
                <div className="flex items-start gap-3">
                  <div
                    className={cn(
                      "mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl border",
                      ready
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border/60 bg-background text-muted-foreground",
                    )}
                  >
                    <TypeIcon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                        {typeLabel}
                      </span>
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        {watch.pair}
                        {watch.timeframe ? ` · ${watch.timeframe}` : ""}
                      </span>
                      {watch.scan_job_id && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          #{watch.scan_job_id.slice(0, 6)}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 font-mono text-xs font-bold text-foreground">
                      {watch.zone_label}
                    </div>
                    <div
                      className={cn(
                        "mt-0.5 text-[11px] font-semibold tabular-nums",
                        ready ? "text-primary" : "text-muted-foreground",
                      )}
                    >
                      {clock ? `${clock} · ` : ""}
                      {formatWatchWindow(watch.remind_at)}
                    </div>
                    {watch.note && !compact && (
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                        {watch.note}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 rounded-full text-muted-foreground"
                    disabled={cancelling}
                    onClick={() => onCancel(watch)}
                    aria-label={`Cancel ${typeLabel} for ${watch.pair}`}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                <Button asChild variant="neon" size="sm" className="mt-3 w-full rounded-full">
                  <Link
                    to="/scan"
                    search={
                      watch.trade_id
                        ? ({
                            trade: watch.trade_id,
                            ...(watch.scan_job_id ? { job: watch.scan_job_id } : {}),
                          } as any)
                        : undefined
                    }
                  >
                    {watch.trade_id ? "Open scan" : "Run fresh scan"}
                  </Link>
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ActiveWatches({
  className,
  compact = false,
  limit = 10,
  showEmpty = true,
}: {
  className?: string;
  compact?: boolean;
  limit?: number;
  showEmpty?: boolean;
}) {
  const session = useSession();
  const profileQ = useMyProfile();
  const qc = useQueryClient();
  const cancelDynamicFn = useServerFn(cancelScanReminder);
  const { data: watches = [], isLoading } = useActiveWatches();
  const visible = watches.slice(0, limit);

  const dismiss = useMutation({
    mutationFn: async (watch: ActiveWatch) => {
      if (
        (watch.reminder_type === "check_back" || watch.reminder_type === "setup_expiry") &&
        watch.trade_id
      ) {
        const res = await cancelDynamicFn({
          data: {
            trade_id: watch.trade_id,
            scan_job_id: watch.scan_job_id ?? null,
            reminder_type: watch.reminder_type,
            reason: "user_cancelled",
          },
        });
        if (!res.ok) throw new Error(res.reason || "Could not cancel reminder");
        return;
      }

      const { error } = await supabase
        .from("scan_alerts")
        .update({
          dismissed: true,
          status: "cancelled",
          processing_at: null,
          cancelled_reason: "user_cancelled",
          updated_at: new Date().toISOString(),
        })
        .eq("id", watch.id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: activeWatchesQueryKey });
      qc.invalidateQueries({ queryKey: ["scan-reminders"] });
    },
  });

  if (!session) {
    if (!showEmpty) return null;
    return (
      <div className={cn("rounded-2xl border border-border/60 bg-card p-4", className)}>
        <div className="text-sm font-bold">Active watches</div>
        <p className="mt-1 text-xs text-muted-foreground">Sign in to save chart-level reminders.</p>
      </div>
    );
  }

  if (!isLoading && visible.length === 0 && !showEmpty) return null;

  return (
    <ActiveWatchesList
      watches={visible}
      isLoading={isLoading}
      onCancel={(watch) => dismiss.mutate(watch)}
      cancelling={dismiss.isPending}
      timeZone={(profileQ.data as any)?.timezone}
      className={className}
      compact={compact}
    />
  );
}
