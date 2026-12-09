import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { activeWatchesQueryKey } from "@/components/ActiveWatches";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { playWatchChime, primeAlertSound } from "@/lib/alert-sound";

const REMIND_OPTIONS = [
  { label: "20 min", minutes: 20 },
  { label: "1 hr", minutes: 60 },
  { label: "4 hrs", minutes: 240 },
];

/**
 * Free, credit-less re-scan reminder for WAIT verdicts.
 * No live price feed yet, so alerts fire on the "when to check again" timer
 * rather than on price touching the zone.
 */
export function NotifyMeAlert({
  pair,
  timeframe,
  tradeId,
  zones,
  note,
  disabled,
}: {
  pair: string;
  timeframe?: string | null;
  tradeId?: string | null;
  zones: string[];
  note?: string | null;
  disabled?: boolean;
}) {
  const [minutes, setMinutes] = useState(20);
  const [pending, setPending] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  if (!zones.length) return null;

  const onNotify = async (zone: string) => {
    setError(null);
    primeAlertSound();
    if (disabled) {
      setSaved((s) => ({ ...s, [zone]: true }));
      return;
    }
    setPending(zone);
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const uid = userRes.user?.id;
      if (!uid) throw new Error("Sign in to set an alert");
      const remindAt = new Date(Date.now() + minutes * 60_000).toISOString();
      let existingQuery = supabase
        .from("scan_alerts")
        .select("id")
        .eq("user_id", uid)
        .eq("pair", pair)
        .eq("zone_label", zone)
        .eq("dismissed", false)
        .is("notified_at", null);
      existingQuery = timeframe ? existingQuery.eq("timeframe", timeframe) : existingQuery.is("timeframe", null);
      const { data: existing, error: existingErr } = await existingQuery.limit(1).maybeSingle();
      if (existingErr) throw existingErr;

      if (existing?.id) {
        const { error: updErr } = await supabase
          .from("scan_alerts")
          .update({ remind_at: remindAt, note: note ?? null, updated_at: new Date().toISOString() })
          .eq("id", existing.id);
        if (updErr) throw updErr;
      } else {
        const { error: insErr } = await supabase.from("scan_alerts").insert({
          user_id: uid,
          trade_id: tradeId && tradeId !== "sample" ? tradeId : null,
          pair,
          timeframe: timeframe ?? null,
          zone_label: zone,
          note: note ?? null,
          remind_at: remindAt,
        });
        if (insErr) throw insErr;
      }
      setSaved((s) => ({ ...s, [zone]: true }));
      qc.invalidateQueries({ queryKey: activeWatchesQueryKey });
    } catch (e: any) {
      setError(e?.message || "Couldn't set the alert");
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
        Key levels to watch
      </div>

      <div className="mt-3 space-y-2">
        {zones.map((zone) => (
          <div
            key={zone}
            className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background px-3 py-2"
          >
            <span className="font-mono text-sm font-semibold">{zone}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending === zone || saved[zone]}
              onClick={() => onNotify(zone)}
              className={cn(
                "h-8 shrink-0 rounded-lg border px-2.5 text-[11px] font-bold transition",
                saved[zone]
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border/60 hover:border-primary/50 hover:text-primary",
              )}
            >
              {pending === zone ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : saved[zone] ? (
                <BellRing className="h-3.5 w-3.5" />
              ) : (
                <Bell className="h-3.5 w-3.5" />
              )}
              {saved[zone] ? `Watch saved · ${minutes}m` : "🔔 Notify Me"}
            </Button>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span className="text-[11px] text-muted-foreground">Remind me in</span>
        {REMIND_OPTIONS.map((o) => (
          <Button
            key={o.minutes}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setMinutes(o.minutes)}
            className={cn(
              "h-7 rounded-full border px-2.5 text-[11px] font-semibold transition",
              minutes === o.minutes
                ? "border-primary/50 bg-primary/10 text-primary"
                : "border-border/60 text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </Button>
        ))}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        Free — active watches cost no credits and stay visible in Notifications and on the Scan tab
        until you dismiss them or run a fresh scan.
        {" "}A chime plays when the watch is due.{" "}
        <button
          type="button"
          onClick={() => {
            primeAlertSound();
            playWatchChime();
          }}
          className="font-semibold text-primary underline underline-offset-2"
        >
          Preview sound
        </button>
      </p>

      {error && <p className="mt-2 text-[11px] font-semibold text-destructive">{error}</p>}
    </div>
  );
}
