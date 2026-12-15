import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { AD_NETWORKS, useAdNetworks, useMonetizationSettings } from "@/lib/ads";
import { getRewardedAdAnalytics } from "@/lib/rewarded-ads.functions";
import { saveAdNetworkAdmin, saveMonetizationSettingsAdmin } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

/** Admin controls: daily scan gate limits + pluggable ad network credentials. */
export function MonetizationCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const { data: settings } = useMonetizationSettings();
  const { data: networks = [] } = useAdNetworks();
  const rewardedAnalyticsQ = useQuery({
    queryKey: ["admin", "rewarded-ad-analytics", token],
    queryFn: async () => {
      try {
        return await getRewardedAdAnalytics({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        return null;
      }
    },
    staleTime: 30_000,
  });
  const [form, setForm] = useState({ gate_enabled: true, daily_free_scans: 2, daily_ad_unlocks: 2 });
  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  const saveSettings = useMutation({
    mutationFn: async () => {
      await saveMonetizationSettingsAdmin({
        data: {
          stepUpToken: token ?? undefined,
          gateEnabled: form.gate_enabled,
          dailyFreeScans: Math.max(0, Number(form.daily_free_scans) || 0),
          dailyAdUnlocks: Math.max(0, Number(form.daily_ad_unlocks) || 0),
        },
      });
    },
    onSuccess: () => {
      toast.success("Monetization settings saved");
      qc.invalidateQueries({ queryKey: ["monetization-settings"] });
      qc.invalidateQueries({ queryKey: ["scan-gate"] });
    },
    onError: (e) => {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Could not save settings");
    },
  });

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Scan gate</div>
        <div className="text-[11px] text-muted-foreground">
          Applies only to users whose credit balance is zero. Resets at midnight UTC.
        </div>
        <div className="mt-3 flex items-center justify-between">
          <div className="text-[12px] font-semibold">Enable daily scan limit</div>
          <Switch
            checked={form.gate_enabled}
            onCheckedChange={(v) => setForm({ ...form, gate_enabled: v })}
            aria-label="Toggle scan gate"
          />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">
            Free scans / day
            <Input
              type="number"
              min={0}
              value={form.daily_free_scans}
              onChange={(e) => setForm({ ...form, daily_free_scans: Number(e.target.value) })}
            />
          </label>
          <label className="text-[11px] text-muted-foreground">
            Ad unlocks / day
            <Input
              type="number"
              min={0}
              value={form.daily_ad_unlocks}
              onChange={(e) => setForm({ ...form, daily_ad_unlocks: Number(e.target.value) })}
            />
          </label>
        </div>
        <Button
          size="sm"
          variant="hero"
          className="mt-3 h-8 rounded-full text-[11px]"
          disabled={saveSettings.isPending}
          onClick={() => saveSettings.mutate()}
        >
          {saveSettings.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Save limits
        </Button>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Ad networks</div>
        <div className="text-[11px] text-muted-foreground">
          Credentials save independently of the toggle. Turning one network on turns the others off. AdMob requires the
          native Android wrapper; Unity Ads does not yet have an SDK adapter implemented.
        </div>
        <div className="mt-3 space-y-3">
          {AD_NETWORKS.map((n) => (
            <NetworkRow key={n.key} def={n} row={networks.find((r) => r.network === n.key)} />
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Rewarded Ad Unlock Verification &amp; Readiness
          </div>
          {rewardedAnalyticsQ.data &&
            !Array.isArray(rewardedAnalyticsQ.data) &&
            "migrationReady" in rewardedAnalyticsQ.data && (
              <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 text-[10px] font-semibold">
                {rewardedAnalyticsQ.data.migrationReady ? "Nonce ledger ready" : "Migration 0029 pending"}
              </span>
            )}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {rewardedAnalyticsQ.data &&
          !Array.isArray(rewardedAnalyticsQ.data) &&
          "ssvReadinessNote" in rewardedAnalyticsQ.data
            ? rewardedAnalyticsQ.data.ssvReadinessNote
            : "Tracks server-issued single-use unlock nonces and AdMob SSV verification readiness without modifying 3-free-scan onboarding or saved limits."}
        </p>
        {rewardedAnalyticsQ.data &&
          !Array.isArray(rewardedAnalyticsQ.data) &&
          "eventsSummary" in rewardedAnalyticsQ.data && (
          <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] sm:grid-cols-4">
            <div className="rounded-xl border border-border/60 bg-background/40 p-2">
              <div className="text-[10px] text-muted-foreground">Issued Nonces</div>
              <div className="font-bold tabular-nums">{rewardedAnalyticsQ.data.eventsSummary.issued}</div>
            </div>
            <div className="rounded-xl border border-border/60 bg-background/40 p-2">
              <div className="text-[10px] text-muted-foreground">Claimed Unlocks</div>
              <div className="font-bold tabular-nums">{rewardedAnalyticsQ.data.eventsSummary.claimed}</div>
            </div>
            <div className="rounded-xl border border-border/60 bg-background/40 p-2">
              <div className="text-[10px] text-muted-foreground">Rejected / Expired</div>
              <div className="font-bold tabular-nums">
                {rewardedAnalyticsQ.data.eventsSummary.rejected + rewardedAnalyticsQ.data.eventsSummary.expired}
              </div>
            </div>
            <div className="rounded-xl border border-border/60 bg-background/40 p-2">
              <div className="text-[10px] text-muted-foreground">SSV Verified</div>
              <div className="font-bold tabular-nums">{rewardedAnalyticsQ.data.eventsSummary.ssvVerifiedCount}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function NetworkRow({
  def,
  row,
}: {
  def: (typeof AD_NETWORKS)[number];
  row?: { network: string; enabled: boolean; credentials: Record<string, string> };
}) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [creds, setCreds] = useState<Record<string, string>>({});
  useEffect(() => setCreds(row?.credentials ?? {}), [row?.credentials]);

  const save = useMutation({
    mutationFn: async (patch: { enabled?: boolean; credentials?: Record<string, string> }) => {
      await saveAdNetworkAdmin({
        data: {
          stepUpToken: token ?? undefined,
          network: def.key,
          enabled: patch.enabled ?? row?.enabled ?? false,
          credentials: patch.credentials ?? creds,
        },
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ad-networks"] });
      toast.success(`${def.label} updated`);
    },
    onError: (e) => {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Could not update network");
    },
  });

  const statusMeta =
    def.key === "unity"
      ? { label: "Disabled — SDK adapter not implemented", cls: "border-warning/30 bg-warning/10 text-warning" }
      : def.key === "admob"
        ? {
            label: row?.enabled ? "Enabled (native wrapper)" : "Disabled",
            cls: row?.enabled
              ? "border-primary/30 bg-primary/10 text-primary"
              : "border-border/60 bg-muted/50 text-muted-foreground",
          }
        : def.key === "web"
          ? {
              label: row?.enabled ? "Active — PWA countdown placement" : "Disabled",
              cls: row?.enabled
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-border/60 bg-muted/50 text-muted-foreground",
            }
          : {
              label: row?.enabled ? "Active — 15s test modal" : "Disabled",
              cls: row?.enabled
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-border/60 bg-muted/50 text-muted-foreground",
            };

  return (
    <div className="rounded-xl border border-border/60 bg-background/40 p-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[12px] font-semibold">{def.label}</span>
            <span className={`rounded-full border px-2 py-0.5 text-[9px] font-semibold ${statusMeta.cls}`}>
              {statusMeta.label}
            </span>
          </div>
          <div className="text-[10px] text-muted-foreground">{def.hint}</div>
        </div>
        <Switch
          className="ml-auto"
          checked={!!row?.enabled}
          aria-label={`Toggle ${def.label}`}
          onCheckedChange={(v) => save.mutate({ enabled: v })}
        />
      </div>
      {def.fields.length > 0 && (
        <div className="mt-2 space-y-2">
          {def.fields.map((f) => (
            <Input
              key={f.key}
              placeholder={f.label + (f.placeholder ? ` — ${f.placeholder}` : "")}
              value={creds[f.key] ?? ""}
              onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
            />
          ))}
          <Button
            size="sm"
            variant="outline"
            className="h-7 rounded-full text-[11px]"
            disabled={save.isPending}
            onClick={() => save.mutate({ credentials: creds })}
          >
            {save.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save credentials"}
          </Button>
        </div>
      )}
    </div>
  );
}
