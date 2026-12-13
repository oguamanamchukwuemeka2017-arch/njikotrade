import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

type Funnel = { eligible: number; step1: number; step2: number; step3: number };

/** Drop-off report for the one-time ad-funded onboarding scans. */
export function OnboardingFunnelCard() {
  const { data, isLoading } = useQuery({
    queryKey: ["onboarding-funnel"],
    staleTime: 60_000,
    queryFn: async (): Promise<Funnel | null> => {
      const { data, error } = await (supabase.rpc as any)("onboarding_funnel");
      if (error) throw error;
      return (data ?? null) as unknown as Funnel | null;
    },
  });

  const pct = (n: number) => (data && data.eligible > 0 ? Math.round((n / data.eligible) * 100) : 0);

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-sm font-bold">Ad-funded onboarding funnel (Legacy)</div>
      <div className="text-[11px] text-muted-foreground">
        Incomplete legacy metric tracking <code className="font-mono">onboarding_ad_scans_allowed</code>; excludes
        current free-scan grants (<code className="font-mono">onboarding_free_scans_granted</code>) until Phase 9C
        updates the underlying queries.
      </div>
      {isLoading || !data ? (
        <div className="mt-3 flex h-10 items-center justify-center text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {[
            { label: "Given the allowance", n: data.eligible },
            { label: "Completed scan 1", n: data.step1 },
            { label: "Completed scan 2", n: data.step2 },
            { label: "Completed all 3", n: data.step3 },
          ].map((row) => (
            <div key={row.label}>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">{row.label}</span>
                <span className="font-bold">
                  {row.n}
                  <span className="ml-1 text-muted-foreground">({pct(row.n)}%)</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${pct(row.n)}%` }} />
              </div>
            </div>
          ))}
          <div className="pt-1 text-[11px] text-muted-foreground">
            Drop-off after scan 1: {Math.max(data.step1 - data.step3, 0)} user
            {Math.max(data.step1 - data.step3, 0) === 1 ? "" : "s"} never finished all three.
          </div>
        </div>
      )}
    </div>
  );
}
