/**
 * Generic fallback renderer for scan results.
 *
 * The hand-built views (ScanResultView / BinaryResultView / ManagementResultView)
 * still own every known v23 field with full polish. This component picks up
 * whatever those views don't know about — any field a new master prompt
 * introduces — so nothing the AI returns is silently dropped.
 */
import { Check, X, Sparkles } from "lucide-react";
import { collectExtraFields, type ExtraField } from "@/lib/scan-field-map";
import { cn } from "@/lib/utils";
import { hasResultValue, resultRewardRatio, showPendingResult } from "@/lib/result-display";

/** Clean only the display copy; raw AI output remains unchanged. */
function displayFields(value: any): any {
  if (Array.isArray(value)) return value.map(displayFields).filter(v => v !== undefined);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
      const clean = displayFields(child);
      return clean === undefined || (Array.isArray(clean) && !clean.length) ||
        (clean && typeof clean === "object" && !Object.keys(clean).length) ? [] : [[key, clean]];
    }));
  }
  return typeof value === "boolean" || hasResultValue(value) ? value : undefined;
}

export function DynamicScanFields({
  data,
  skip,
  title = "Additional analysis",
}: {
  data: any;
  /** Extra keys the calling view already renders itself. */
  skip?: string[];
  title?: string;
}) {
  const clean = displayFields(data);
  if (clean && !showPendingResult(data?.trade_bias)) {
    for (const key of Object.keys(clean)) if (key.startsWith("pending_") || key === "pending_order") delete clean[key];
  }
  const fields = collectExtraFields(clean, { skip }).map(field => field.key === "risk_to_reward"
    ? { key: field.key, label: field.label, kind: "text" as const, value: resultRewardRatio(data?.risk_to_reward) }
    : field);
  if (!fields.length) return null;

  const stats = fields.filter((f) => f.kind === "number" || f.kind === "bool");
  const rest = fields.filter((f) => f.kind !== "number" && f.kind !== "bool");

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 px-1">
        <Sparkles className="h-3.5 w-3.5 text-primary" />
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          {title}
        </span>
      </div>

      {stats.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {stats.map((f) => (
            <div key={f.key} className="rounded-2xl border border-border/60 bg-card p-3">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
                {f.label}
              </div>
              <div className="mt-1 truncate text-lg font-black tabular-nums">
                {f.kind === "bool" ? (f.value ? "Yes" : "No") : f.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {rest.map((f) => (
        <FieldBlock key={f.key} field={f} />
      ))}
    </div>
  );
}

function FieldBlock({ field }: { field: ExtraField }) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
        {field.label}
      </div>

      {field.kind === "text" && (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{field.value}</p>
      )}

      {field.kind === "chips" && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {field.value.map((v, i) => (
            <span
              key={`${v}-${i}`}
              className="rounded-full border border-border/60 bg-background px-2.5 py-0.5 text-[11px] font-semibold"
            >
              {v}
            </span>
          ))}
        </div>
      )}

      {field.kind === "gates" && (
        <div className="mt-2 space-y-1.5">
          {field.value.map((g, i) => (
            <div key={`${g.name}-${i}`} className="flex items-start gap-2">
              <span
                className={cn(
                  "mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full",
                  g.pass === true
                    ? "bg-primary/15 text-primary"
                    : g.pass === false
                      ? "bg-destructive/15 text-destructive"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {g.pass === true ? (
                  <Check className="h-3 w-3" />
                ) : g.pass === false ? (
                  <X className="h-3 w-3" />
                ) : (
                  <span className="text-[9px] font-black">?</span>
                )}
              </span>
              <div className="min-w-0">
                <div className="text-xs font-semibold">{g.name}</div>
                {g.detail && (
                  <div className="text-[11px] leading-relaxed text-muted-foreground">{g.detail}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {field.kind === "json" && (
        <pre className="mt-2 overflow-x-auto rounded-xl bg-background/60 p-2 text-[10px] leading-relaxed text-muted-foreground">
          {field.value}
        </pre>
      )}
    </div>
  );
}
