import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

export type AcquisitionPeriod = "today" | "7d" | "30d" | "all";

export const ACQUISITION_PERIODS: { id: AcquisitionPeriod; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "all", label: "All time" },
];

export type UtmBreakdownRow = {
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  new_registrations: number;
  existing_user_touches: number;
  cohort_first_scans: number;
  cohort_three_free_scans: number;
  cohort_paying_customers: number;
  period_first_scans: number;
  period_paying_customers: number;
  qualifying_payments: number;
};

export type AcquisitionFunnelData = {
  period: AcquisitionPeriod;
  since: string | null;
  total_registered_users: number;
  new_registrations: number;
  onboarding_free_scans_granted_users: number;
  legacy_ad_scans_granted_users: number;
  first_scan_completed: number;
  current_three_free_completed: number;
  current_three_free_completed_timestamped_in_period: number;
  legacy_ad_three_completed: number;
  users_three_plus_ai_scans: number;
  pricing_visitors: number;
  checkout_initiations: number;
  checkout_users: number;
  unique_paying_customers: number;
  first_time_paying_customers: number;
  returning_paying_customers: number;
  ever_converted_customers: number;
  qualifying_payments: number;
  subscription_purchases: number;
  initial_subscriptions: number;
  repeat_subscription_purchases: number;
  confirmed_auto_renewals: number | null;
  confirmed_auto_renewals_status?: string;
  topup_purchases: number;
  wallet_deposit_users: number;
  wallet_deposit_count: number;
  attributed_users: number;
  attributed_new_registrations: number;
  utm_breakdown: UtmBreakdownRow[];
  data_boundaries?: {
    pricing_events_available_since?: string;
    checkout_events_available_since?: string;
    payment_intents_available_since?: string;
    free_scan_charge_timestamps_available_since?: string;
    legacy_ad_completion_timestamps_unavailable?: boolean;
    current_free_scan_historical_timestamps_partial?: boolean;
    repeat_subscriptions_may_include_manual_repurchases?: boolean;
    anonymous_pre_auth_pricing_tracked?: boolean;
    wallet_deposits_excluded_from_revenue?: boolean;
  };
};

/**
 * Authoritative Growth & Acquisition funnel powered by `admin_acquisition_funnel`.
 * Keeps mutually exclusive customer breakdowns, separates registration-cohort vs
 * period-activity campaign rows, and excludes wallet deposits from paid revenue.
 */
export function DropoffFunnelCard() {
  const [period, setPeriod] = useState<AcquisitionPeriod>("all");

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "acquisition-funnel", period],
    staleTime: 60_000,
    queryFn: async (): Promise<AcquisitionFunnelData> => {
      const { data, error } = await (supabase.rpc as any)("admin_acquisition_funnel", {
        _period: period,
      });
      if (error) throw error;
      return data as AcquisitionFunnelData;
    },
  });

  const baseCount = period === "all" ? data?.total_registered_users ?? 0 : data?.new_registrations ?? 0;
  const pct = (n: number) => (baseCount > 0 ? Math.min(100, Math.round((n / baseCount) * 100)) : 0);

  const steps = data
    ? [
        {
          k: period === "all" ? "Registered users" : "New registrations (period)",
          v: baseCount,
        },
        { k: "First successful AI scan completed", v: data.first_scan_completed },
        {
          k:
            period === "all"
              ? "Completed all 3 free onboarding scans"
              : "Completed 3 free onboarding scans (timestamped post-0021)",
          v:
            period === "all"
              ? data.current_three_free_completed
              : data.current_three_free_completed_timestamped_in_period,
        },
        { k: "Pricing page visitors (signed-in)", v: data.pricing_visitors },
        { k: "Checkout initiations (unique users)", v: data.checkout_users },
        {
          k:
            period === "all"
              ? "Ever converted paying customers"
              : "Unique first-time paying customers",
          v: period === "all" ? data.ever_converted_customers : data.first_time_paying_customers,
        },
      ]
    : [];

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold">Acquisition &amp; conversion funnel</div>
          <div className="text-[11px] text-muted-foreground">
            Deduplicated subscriptions + credit packs; wallet deposits, admin grants, and daily refills excluded.
          </div>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Reporting period">
          {ACQUISITION_PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[10px] font-bold transition-colors",
                period === p.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/60 bg-background/60 text-muted-foreground hover:text-foreground",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="mt-4 flex h-14 items-center justify-center text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : error ? (
        <div className="mt-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-[11px] text-warning">
          Authoritative funnel RPC (<code className="font-mono">admin_acquisition_funnel</code>) is pending migration
          0025 deployment.
        </div>
      ) : !data ? null : (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <MetricTile label="Registered (all-time)" value={data.total_registered_users} />
            <MetricTile label="New in period" value={data.new_registrations} />
            <MetricTile label="Checkout events" value={data.checkout_initiations} sub={`${data.checkout_users} users`} />
            <MetricTile
              label="Unique paying (period)"
              value={data.unique_paying_customers}
              sub={`${data.qualifying_payments} orders`}
            />
            <MetricTile
              label={period === "all" ? "Single-order buyers" : "First-time buyers"}
              value={data.first_time_paying_customers}
              sub="Mutually exclusive"
            />
            <MetricTile
              label={period === "all" ? "Repeat buyers (2+)" : "Returning buyers"}
              value={data.returning_paying_customers}
              sub={`${data.repeat_subscription_purchases} repeat subs`}
            />
          </div>

          <div className="space-y-2 pt-1">
            {steps.map((s, i) => {
              const prev = i > 0 ? steps[i - 1].v : s.v;
              const conv = prev > 0 ? Math.min(100, Math.round((s.v / prev) * 100)) : 0;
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
          </div>

          <div className="rounded-xl border border-border/60 bg-background/40 p-2.5 text-[11px] space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">Product purchase mix (deduplicated)</span>
              <span className="tabular-nums text-muted-foreground">
                Initial subs: {data.initial_subscriptions} · Repeat sub purchases: {data.repeat_subscription_purchases} ·
                Auto-renewals:{" "}
                {data.confirmed_auto_renewals === null ? "N/A historically" : data.confirmed_auto_renewals} · Credit
                packs: {data.topup_purchases}
              </span>
            </div>
            <div className="text-[10px] text-muted-foreground">
              Note: repeat subscription purchases combine in-period renewals and manual post-expiry re-purchases
              (historical auto-renewals are {data.confirmed_auto_renewals_status ?? "unavailable_historically"}, not 0).
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-1 text-muted-foreground">
              <span>Wallet deposits (held USD balance — excluded from earned revenue &amp; buyers)</span>
              <span className="font-mono font-semibold text-foreground">
                {data.wallet_deposit_count} ({data.wallet_deposit_users} users)
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-border/60 bg-background/40 p-2.5 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="font-bold">Campaign &amp; unattributed breakdown</span>
              <span className="text-[10px] text-muted-foreground">
                {data.attributed_new_registrations} approx. new (24h window) · {data.attributed_users} total attributed
              </span>
            </div>
            {(data.utm_breakdown?.length ?? 0) === 0 ? (
              <div className="mt-1 text-[10px] text-muted-foreground">
                No cohort or payment activity in this reporting period.
              </div>
            ) : (
              <div className="mt-2 space-y-1.5">
                {data.utm_breakdown.map((row) => (
                  <div
                    key={`${row.utm_source}:${row.utm_medium}:${row.utm_campaign}`}
                    className="rounded-lg border border-border/40 px-2.5 py-1.5 text-[10px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">
                        {row.utm_source} / {row.utm_medium} / {row.utm_campaign}
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        Cohort new reg: {row.new_registrations} (1st scan: {row.cohort_first_scans} · 3-free:{" "}
                        {row.cohort_three_free_scans} · paid: {row.cohort_paying_customers})
                      </span>
                    </div>
                    <div className="mt-0.5 tabular-nums text-muted-foreground">
                      Period activity: {row.existing_user_touches} existing touches · {row.period_first_scans} 1st
                      scans · {row.period_paying_customers} paying customers ({row.qualifying_payments} orders)
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <p className="text-[10px] leading-relaxed text-muted-foreground">
            Historical note: pricing views started 2026-09-25 (signed-in users only), checkout events started
            2026-09-28, payment intents started 2026-12-11, timestamped free-scan completion charges started
            2026-12-13 (earlier onboarding counter completions have unavailable timestamps), and UTM attribution applies
            from migration 0025 onward.
          </p>
        </div>
      )}
    </div>
  );
}

function MetricTile({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="rounded-xl border border-border/60 bg-background/40 px-2.5 py-2">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-sm font-black tabular-nums">{value.toLocaleString()}</div>
      {sub && <div className="text-[9px] text-muted-foreground">{sub}</div>}
    </div>
  );
}
