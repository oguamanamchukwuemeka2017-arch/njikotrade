import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { AD_NETWORKS, useAdNetworks, useMonetizationSettings } from "@/lib/ads";
import { OnboardingFunnelCard } from "@/components/admin/OnboardingFunnelCard";

/** Admin controls: daily scan gate limits + pluggable ad network credentials. */
export function MonetizationCard() {
  const qc = useQueryClient();
  const { data: settings } = useMonetizationSettings();
  const { data: networks = [] } = useAdNetworks();
  const [form, setForm] = useState({ gate_enabled: true, daily_free_scans: 2, daily_ad_unlocks: 2 });
  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  const saveSettings = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("monetization_settings")
        .update({
          gate_enabled: form.gate_enabled,
          daily_free_scans: Math.max(0, Number(form.daily_free_scans) || 0),
          daily_ad_unlocks: Math.max(0, Number(form.daily_ad_unlocks) || 0),
          updated_at: new Date().toISOString(),
        })
        .eq("id", true);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Monetization settings saved");
      qc.invalidateQueries({ queryKey: ["monetization-settings"] });
      qc.invalidateQueries({ queryKey: ["scan-gate"] });
    },
    onError: () => toast.error("Could not save settings"),
  });

  return (
    <div className="space-y-4">
      <OnboardingFunnelCard />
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

      <MinStopCard />

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Ad networks</div>
        <div className="text-[11px] text-muted-foreground">
          Credentials save independently of the toggle. Turning one network on turns the others off. AdMob and Unity
          need a native wrapper — until then they fall back to the test ad instead of breaking scans.
        </div>
        <div className="mt-3 space-y-3">
          {AD_NETWORKS.map((n) => (
            <NetworkRow key={n.key} def={n} row={networks.find((r) => r.network === n.key)} />
          ))}
        </div>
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
  const [creds, setCreds] = useState<Record<string, string>>({});
  useEffect(() => setCreds(row?.credentials ?? {}), [row?.credentials]);

  const save = useMutation({
    mutationFn: async (patch: { enabled?: boolean; credentials?: Record<string, string> }) => {
      const { error } = await supabase
        .from("ad_networks")
        .upsert(
          {
            network: def.key,
            enabled: patch.enabled ?? row?.enabled ?? false,
            credentials: patch.credentials ?? creds,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "network" },
        );
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ad-networks"] });
      toast.success(`${def.label} updated`);
    },
    onError: () => toast.error("Could not update network"),
  });

  return (
    <div className="rounded-xl border border-border/60 bg-background/40 p-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-semibold">{def.label}</div>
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

/** Admin: minimum stop distance (price points) used to auto-widen AI stops. */
function MinStopCard() {
  const [v, setV] = useState({ min_stop_xauusd: 6, min_stop_btcusd: 60 });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    supabase
      .from("monetization_settings")
      .select("min_stop_xauusd,min_stop_btcusd")
      .maybeSingle()
      .then(({ data }) => {
        if (data) setV({ min_stop_xauusd: Number(data.min_stop_xauusd), min_stop_btcusd: Number(data.min_stop_btcusd) });
      });
  }, []);
  const save = async () => {
    setSaving(true);
    const { error } = await supabase
      .from("monetization_settings")
      .update({
        min_stop_xauusd: Math.max(0, Number(v.min_stop_xauusd) || 0),
        min_stop_btcusd: Math.max(0, Number(v.min_stop_btcusd) || 0),
        updated_at: new Date().toISOString(),
      })
      .eq("id", true);
    setSaving(false);
    if (error) toast.error("Could not save stop settings");
    else toast.success("Minimum stop distances saved");
  };
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-sm font-bold">Minimum stop distance</div>
      <div className="text-[11px] text-muted-foreground">
        AI stops closer than this to the entry zone are widened automatically (price points).
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="text-[11px] text-muted-foreground">
          XAUUSD
          <Input type="number" min={0} step="0.1" value={v.min_stop_xauusd}
            onChange={(e) => setV({ ...v, min_stop_xauusd: Number(e.target.value) })} />
        </label>
        <label className="text-[11px] text-muted-foreground">
          BTCUSD
          <Input type="number" min={0} step="1" value={v.min_stop_btcusd}
            onChange={(e) => setV({ ...v, min_stop_btcusd: Number(e.target.value) })} />
        </label>
      </div>
      <Button size="sm" variant="hero" className="mt-3 h-8 rounded-full text-[11px]" disabled={saving} onClick={save}>
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
        Save stops
      </Button>
    </div>
  );
}
