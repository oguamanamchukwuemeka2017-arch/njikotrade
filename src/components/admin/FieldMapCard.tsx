/**
 * Admin editor for the scan field mapping.
 *
 * Lets an admin point each canonical concept the app depends on (verdict,
 * confidence, gates, levels…) at whatever field name their master prompt
 * actually emits. Blank = "my prompt already uses the standard name".
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save, RotateCcw, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { CANONICAL_FIELDS, CANONICAL_FIELD_HELP } from "@/lib/scan-field-map";
import { getScanFieldMapAdmin, saveScanFieldMapAdmin } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

export function FieldMapCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const mapQ = useQuery({
    queryKey: ["admin", "scan-field-map", token],
    queryFn: async () => {
      try {
        return await getScanFieldMapAdmin({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState("");

  useEffect(() => {
    if (mapQ.data) setDraft({ ...mapQ.data });
  }, [mapQ.data]);

  const activeCount = useMemo(
    () => Object.values(mapQ.data ?? {}).filter((v) => typeof v === "string" && v.trim()).length,
    [mapQ.data],
  );

  const save = async () => {
    setBusy(true);
    try {
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(draft)) {
        if (typeof v === "string" && v.trim()) clean[k] = v.trim();
      }
      await saveScanFieldMapAdmin({
        data: { stepUpToken: token ?? undefined, mapping: clean },
      });
      toast.success("Field mapping saved — applies to new scans within ~15s");
      qc.invalidateQueries({ queryKey: ["admin", "scan-field-map"] });
    } catch (e: any) {
      handleStepUpError(e);
      toast.error(e?.message ?? "Save failed");
    } finally {
      setBusy(false);
    }
  };

  /** Paste a sample JSON response to see which canonical fields are missing. */
  const sampleKeys = useMemo(() => {
    if (!sample.trim()) return null;
    try {
      const parsed = JSON.parse(sample);
      if (!parsed || typeof parsed !== "object") return null;
      return Object.keys(parsed);
    } catch {
      return null;
    }
  }, [sample]);

  const unmapped = useMemo(() => {
    if (!sampleKeys) return [];
    const used = new Set<string>();
    for (const [k, v] of Object.entries(draft)) if (v?.trim()) used.add(v.trim());
    return CANONICAL_FIELDS.filter((f) => !sampleKeys.includes(f) && !used.has(draft[f] ?? ""));
  }, [sampleKeys, draft]);

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-bold">Prompt field mapping</div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {mapQ.isLoading
              ? "Loading…"
              : activeCount === 0
                ? "No overrides — using standard NjikoTrade field names."
                : `${activeCount} field${activeCount === 1 ? "" : "s"} remapped.`}
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)}>
          <Wand2 className="h-3.5 w-3.5" /> {open ? "Close" : "Configure"}
        </Button>
      </div>

      {open && (
        <div className="mt-4 space-y-4">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            If your master prompt renames a field, type its name on the right. Leave blank when your
            prompt already uses the standard name. Any field NOT listed here still renders
            automatically on the result screen — mapping is only needed for fields the app&apos;s
            logic depends on (charging, refunds, auto-post, sharing).
          </p>

          <div>
            <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              Paste a sample JSON response (optional)
            </div>
            <textarea
              rows={4}
              value={sample}
              onChange={(e) => setSample(e.target.value)}
              placeholder='{"direction_call":"BUY","conviction":72, ...}'
              className="mt-1 w-full rounded-xl border border-border/60 bg-background p-2 font-mono text-[11px] outline-none focus:border-primary"
            />
            {sample.trim() && !sampleKeys && (
              <div className="mt-1 text-[11px] text-destructive">Not valid JSON.</div>
            )}
            {sampleKeys && (
              <div className="mt-1 text-[11px] text-muted-foreground">
                {unmapped.length === 0
                  ? "All canonical fields are covered by this response."
                  : `Not covered yet: ${unmapped.join(", ")}`}
              </div>
            )}
          </div>

          <div className="space-y-2">
            {CANONICAL_FIELDS.map((f) => (
              <label key={f} className="block rounded-xl border border-border/60 bg-background p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-bold">{f}</span>
                  {sampleKeys?.includes(f) && (
                    <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[9px] font-bold text-primary">
                      IN SAMPLE
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">
                  {CANONICAL_FIELD_HELP[f]}
                </div>
                <input
                  value={draft[f] ?? ""}
                  onChange={(e) => setDraft((d) => ({ ...d, [f]: e.target.value }))}
                  placeholder={`your prompt's name for ${f}`}
                  className="mt-1.5 w-full rounded-lg border border-border/60 bg-card px-2 py-1.5 font-mono text-[11px] outline-none focus:border-primary"
                />
              </label>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" variant="hero" onClick={save} disabled={busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save mapping
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setDraft({ ...(mapQ.data ?? {}) })}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
