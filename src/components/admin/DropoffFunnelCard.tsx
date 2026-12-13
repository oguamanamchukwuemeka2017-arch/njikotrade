import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

type F = {
  registered: number;
  tried: number;
  two_plus: number;
  visited_pricing: number;
  checkout: number;
  failed: number;
  paid: number;
};

/** Registered → Tried → 2+ scans → Visited pricing → Paid. */
export function DropoffFunnelCard() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "dropoff-funnel"],
    staleTime: 60_000,
    queryFn: async (): Promise<F> => {
      const { data, error } = await (supabase.rpc as any)("admin_dropoff_funnel");
      if (error) throw error;
      return data as F;
    },
  });

  const steps = data
    ? [
        { k: "Registered", v: data.registered },
        { k: "Tried scan / legacy demo", v: data.tried },
        { k: "2+ scans", v: data.two_plus },
        { k: "Visited pricing", v: data.visited_pricing },
        { k: "Legacy top-up paid", v: data.paid },
      ]
    : [];
  const pct = (n: number) => (data && data.registered > 0 ? Math.round((n / data.registered) * 100) : 0);

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-sm font-bold">Drop-off funnel (Legacy top-up conversion)</div>
      <div className="text-[11px] text-muted-foreground">
        Incomplete legacy metric: counts <code className="font-mono">topup</code> credit packs only and excludes
        subscription purchases until Phase 9C updates the underlying queries (“Tried” includes legacy{" "}
        <code className="font-mono">demo_scan</code> events).
      </div>
      {isLoading || !data ? (
        <div className="mt-3 flex h-10 items-center justify-center text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {steps.map((s, i) => {
            const prev = i > 0 ? steps[i - 1].v : s.v;
            const conv = prev > 0 ? Math.round((s.v / prev) * 100) : 0;
            return (
              <div key={s.k}>
                <div className="flex items-baseline justify-between text-[12px]">
                  <span className="font-semibold">{s.k}</span>
                  <span className="tabular-nums">
                    {s.v.toLocaleString()} <span className="text-muted-foreground">· {pct(s.v)}%</span>
                    {i > 0 && <span className="ml-1 text-[10px] text-muted-foreground">({conv}% of prev)</span>}
                  </span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${pct(s.v)}%` }} />
                </div>
              </div>
            );
          })}
          <div className="pt-1 text-[11px] text-muted-foreground">
            Checkouts started: {data.checkout} · Failed payments: {data.failed}
          </div>
        </div>
      )}
    </div>
  );
}
