import { useEffect, useState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { saveMinStopSettingsAdmin } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

/**
 * Admin: minimum stop distance (price points) used by `scan-engine.server.ts`
 * to auto-widen AI stops. Relocated cleanly to `AI & Trading`; preserves
 * existing stored thresholds (`min_stop_xauusd = 8`, `min_stop_btcusd = 60`).
 */
export function MinStopCard() {
  const { token, handleStepUpError } = useAdminStepUp();
  const [v, setV] = useState({ min_stop_xauusd: 8, min_stop_btcusd: 60 });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase
      .from("monetization_settings")
      .select("min_stop_xauusd,min_stop_btcusd")
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          setV({
            min_stop_xauusd: Number(data.min_stop_xauusd),
            min_stop_btcusd: Number(data.min_stop_btcusd),
          });
        }
      });
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await saveMinStopSettingsAdmin({
        data: {
          stepUpToken: token ?? undefined,
          minStopXauusd: Math.max(0, Number(v.min_stop_xauusd) || 0),
          minStopBtcusd: Math.max(0, Number(v.min_stop_btcusd) || 0),
        },
      });
      toast.success("Minimum stop distances saved");
    } catch (e) {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Could not save stop settings");
    } finally {
      setSaving(false);
    }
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
          <Input
            type="number"
            min={0}
            step="0.1"
            value={v.min_stop_xauusd}
            onChange={(e) => setV({ ...v, min_stop_xauusd: Number(e.target.value) })}
          />
        </label>
        <label className="text-[11px] text-muted-foreground">
          BTCUSD
          <Input
            type="number"
            min={0}
            step="1"
            value={v.min_stop_btcusd}
            onChange={(e) => setV({ ...v, min_stop_btcusd: Number(e.target.value) })}
          />
        </label>
      </div>
      <Button
        size="sm"
        variant="hero"
        className="mt-3 h-8 rounded-full text-[11px]"
        disabled={saving}
        onClick={save}
      >
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
        Save stops
      </Button>
    </div>
  );
}
