import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Clock3, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { playWatchChime, vibrateAlert } from "@/lib/alert-sound";

export const activeWatchesQueryKey = ["scan-alerts", "active"] as const;

type ActiveWatch = {
  id: string;
  pair: string;
  timeframe: string | null;
  zone_label: string;
  note: string | null;
  remind_at: string;
  created_at: string;
};

function formatWatchWindow(remindAt: string) {
  const due = new Date(remindAt).getTime();
  if (!Number.isFinite(due)) return "Watch active";
  const minutes = Math.ceil((due - Date.now()) / 60_000);
  if (minutes <= 0) return "Ready to re-check";
  if (minutes < 60) return `${minutes} min watch window`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hr watch window`;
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
        .select("id,pair,timeframe,zone_label,note,remind_at,created_at")
        .eq("dismissed", false)
        .is("notified_at", null)
        .order("remind_at", { ascending: true })
        .limit(20);
      if (error) throw error;
      return (data ?? []) as ActiveWatch[];
    },
  });
}

/**
 * Plays a distinct chime (+ haptic) the moment a saved watch reaches its
 * remind time, so the reminder isn't purely visual.
 */
export function useWatchDueChime() {
  const { data: watches = [] } = useActiveWatches();
  const chimedRef = useRef<Set<string>>(new Set());
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const now = Date.now();
    const due = watches.filter((w) => new Date(w.remind_at).getTime() <= now);
    const fresh = due.filter((w) => !chimedRef.current.has(w.id));
    if (!fresh.length) return;
    fresh.forEach((w) => chimedRef.current.add(w.id));
    playWatchChime();
    vibrateAlert();
    const first = fresh[0];
    toast(
      fresh.length > 1
        ? `${fresh.length} watches ready to re-check`
        : `${first.pair} · ${first.zone_label} ready to re-check`,
      { description: "Run a fresh scan to see if the zone is still valid.", duration: 10_000 },
    );
  }, [watches]);
}

export function ActiveWatches({
  className,
  compact = false,
  limit = 5,
  showEmpty = true,
}: {
  className?: string;
  compact?: boolean;
  limit?: number;
  showEmpty?: boolean;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const { data: watches = [], isLoading } = useActiveWatches();
  const visible = watches.slice(0, limit);

  const dismiss = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("scan_alerts")
        .update({ dismissed: true, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: activeWatchesQueryKey }),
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
    <div className={cn("rounded-2xl border border-border/60 bg-card", className)}>
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="text-sm font-bold">Active watches</div>
          <div className="text-[11px] text-muted-foreground">Saved WAIT zones waiting for a fresh scan</div>
        </div>
        <BellRing className="h-4 w-4 text-primary" />
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 px-4 py-8 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading watches…
        </div>
      ) : visible.length === 0 ? (
        <div className="grid place-items-center px-4 py-8 text-center">
          <BellRing className="h-6 w-6 text-muted-foreground" />
          <div className="mt-2 text-sm font-semibold">No active watches</div>
          <div className="text-[11px] text-muted-foreground">WAIT result zones you save will stay here.</div>
        </div>
      ) : (
        <div className={cn("divide-y divide-border/60", compact && "max-h-80 overflow-y-auto")}>
          {visible.map((watch) => {
            const ready = new Date(watch.remind_at).getTime() <= Date.now();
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
                    <Clock3 className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-bold">{watch.zone_label}</span>
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        {watch.pair}{watch.timeframe ? ` · ${watch.timeframe}` : ""}
                      </span>
                    </div>
                    <div className={cn("mt-1 text-[11px] font-semibold", ready ? "text-primary" : "text-muted-foreground")}>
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
                    disabled={dismiss.isPending}
                    onClick={() => dismiss.mutate(watch.id)}
                    aria-label="Dismiss watch"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                <Button asChild variant="neon" size="sm" className="mt-3 w-full rounded-full">
                  <Link to="/scan">Run fresh scan</Link>
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}