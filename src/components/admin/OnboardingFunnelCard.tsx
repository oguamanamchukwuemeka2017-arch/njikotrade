import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { AcquisitionFunnelData } from "@/components/admin/DropoffFunnelCard";
import { INTERNAL_TO_META_EVENT_MAP, META_PIXEL_INTEGRATION_STATUS } from "@/lib/meta-pixel-mapping";

/**
 * Separates the three historical/current scan completion cohorts without conflating eras:
 * 1) Current 3-free-scan onboarding (`onboarding_free_scans_granted` / `onboarding_free_scans_used`)
 * 2) Legacy ad-scan onboarding (`onboarding_ad_scans_allowed` / `onboarding_ad_scans_used`)
 * 3) All users completing 3+ AI scans regardless of funding source (`trades WHERE source <> 'manual'`)
 */
export function OnboardingFunnelCard() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "acquisition-funnel", "all"],
    staleTime: 60_000,
    queryFn: async (): Promise<AcquisitionFunnelData> => {
      const { data, error } = await (supabase.rpc as any)("admin_acquisition_funnel", {
        _period: "all",
      });
      if (error) throw error;
      return data as AcquisitionFunnelData;
    },
  });

  const pct = (n: number, denom: number) => (denom > 0 ? Math.min(100, Math.round((n / denom) * 100)) : 0);
  const freeGranted = data?.onboarding_free_scans_granted_users ?? 0;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Onboarding &amp; AI scan cohorts (Authoritative)</div>
        <div className="text-[11px] text-muted-foreground">
          Keeps current 3-free-scan onboarding, legacy ad-scan onboarding, and overall 3+ AI scan users separate.
          Manual trades and failed scans are excluded.
        </div>

        {isLoading ? (
          <div className="mt-3 flex h-10 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : error || !data ? (
          <div className="mt-3 text-[11px] text-muted-foreground">
            Waiting for migration 0025 (<code className="font-mono">admin_acquisition_funnel</code>).
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {[
              {
                label: "Granted current 3-free-scan onboarding",
                n: data.onboarding_free_scans_granted_users,
                denom: data.total_registered_users,
              },
              {
                label: "Completed 1st successful AI scan",
                n: data.first_scan_completed,
                denom: data.total_registered_users,
              },
              {
                label: "Completed current 3-free-scan onboarding",
                n: data.current_three_free_completed,
                denom: freeGranted,
              },
              {
                label: "Completed legacy ad-scan onboarding (no timestamps)",
                n: data.legacy_ad_three_completed,
                denom: data.legacy_ad_scans_granted_users,
              },
              {
                label: "Users with 3+ AI scans (any funding source)",
                n: data.users_three_plus_ai_scans,
                denom: data.total_registered_users,
              },
            ].map((row) => (
              <div key={row.label}>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">{row.label}</span>
                  <span className="font-bold tabular-nums">
                    {row.n.toLocaleString()}
                    <span className="ml-1 text-muted-foreground">({pct(row.n, row.denom)}%)</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${pct(row.n, row.denom)}%` }} />
                </div>
              </div>
            ))}
            <p className="pt-1 text-[10px] leading-relaxed text-muted-foreground">
              Historical counter completions in <code className="font-mono">profiles</code> do not carry per-step
              completion timestamps prior to Phase 8D-2 (<code className="font-mono">2026-12-13</code>).
            </p>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold">
            Meta Pixel readiness mapping (<span className="font-mono">{META_PIXEL_INTEGRATION_STATUS.pixelId}</span>)
          </div>
          <span className="rounded-full border border-border/60 bg-secondary px-2 py-0.5 text-[9px] font-bold uppercase text-muted-foreground">
            {META_PIXEL_INTEGRATION_STATUS.consentRequired
              ? "Consent-gated · Production only · autoConfig off · CAPI off"
              : "Prepared"}
          </span>
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          Authorized on <code className="font-mono">njikotrade.com</code> (including subdomains) only after marketing
          consent. PageView tracking is restricted to public routes only (scanner, wallet, profile, settings, and admin
          excluded). Strips screenshots, signals, balances, positions, risk settings, emails, phone numbers, raw user
          IDs, and payment references. Browser-local deduplication is single-browser best-effort (not cross-device
          exactly-once), and browser-based Purchase events cannot fire if a customer closes the app before returning
          after payment.
        </div>
        <div className="mt-3 space-y-1.5">
          {Object.entries(INTERNAL_TO_META_EVENT_MAP).map(([srcKey, spec]) => (
            <div
              key={srcKey}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-1.5 text-[11px]"
            >
              <div>
                <span className="font-mono font-bold text-foreground">{spec.metaEvent}</span>
                <span className="ml-1.5 text-[10px] text-muted-foreground">← {srcKey}</span>
              </div>
              <span className="text-[10px] text-muted-foreground">
                {!spec.metaPermitted
                  ? "Disabled (Financial Services / Core Setup policy)"
                  : spec.standard
                    ? "Standard · Permitted with consent"
                    : "Custom · Permitted with consent"}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
