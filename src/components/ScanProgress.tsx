import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { describeScanProgressHeader, type ScanPhase } from "@/lib/scan-lifecycle";
import { cn } from "@/lib/utils";

/**
 * Progressive analysis feedback. The grading model returns one strict JSON
 * payload (it can't be rendered token-by-token), so instead of a single
 * spinner we reveal each stage of the pipeline as it advances — the user sees
 * the analysis "load" rather than waiting on a blank button.
 */
const STAGES = [
  "Reading chart",
  "Grading gates",
  "Checking safety",
];

export function ScanProgress({
  queued,
  fast,
  phase,
}: {
  queued?: boolean;
  fast?: boolean;
  phase?: ScanPhase;
}) {
  const [step, setStep] = useState(0);
  const effectivePhase: ScanPhase = phase ?? (queued ? "queued" : "analyzing");
  const pausedForSlot = effectivePhase === "queued" || effectivePhase === "submitting";

  useEffect(() => {
    if (pausedForSlot) return;
    const id = setInterval(() => setStep((s) => Math.min(s + 1, STAGES.length - 1)), fast ? 850 : 2200);
    return () => clearInterval(id);
  }, [pausedForSlot, fast]);

  return (
    <div className="mt-4 rounded-xl border border-border/60 bg-card/60 p-3">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        {describeScanProgressHeader(effectivePhase)}
      </div>
      <ul className="space-y-1.5">
        {STAGES.map((label, i) => {
          const done = !pausedForSlot && i < step;
          const active = !pausedForSlot && i === step;
          return (
            <li
              key={label}
              className={cn(
                "flex items-center gap-2 text-xs transition-opacity",
                done ? "text-muted-foreground" : active ? "text-foreground" : "text-muted-foreground/50",
              )}
            >
              {done ? (
                <Check className="h-3.5 w-3.5 text-success" />
              ) : active ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <span className="h-1.5 w-1.5 rounded-full bg-border" />
              )}
              <span className={cn(active && "font-semibold")}>{label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}