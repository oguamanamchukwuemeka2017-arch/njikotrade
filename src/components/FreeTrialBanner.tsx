import { Link } from "@tanstack/react-router";
import { X, Zap } from "lucide-react";
import { useFreeTrial, useFreeTrialReminder } from "@/lib/free-trial";
import { cn } from "@/lib/utils";

/** Small countdown pill for the header / Scan tab. */
export function FreeTrialPill({ className }: { className?: string }) {
  const trial = useFreeTrial();
  if (!trial.active) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-[10px] font-bold text-primary",
        className,
      )}
    >
      <Zap className="h-3 w-3 fill-primary" />
      {trial.label}
    </span>
  );
}

/** 24h / 42h in-app nudge shown while welcome scans are still unused. */
export function FreeTrialBanner() {
  const nudge = useFreeTrialReminder();
  if (!nudge) return null;
  return (
    <div className="mx-4 mt-3 flex items-start gap-2 rounded-2xl border border-primary/40 bg-primary/10 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-semibold leading-snug text-foreground">{nudge.message}</p>
        <Link to="/scan" className="mt-1 inline-block text-[11px] font-bold text-primary underline">
          Scan now · {nudge.timeLeft}
        </Link>
      </div>
      <button
        aria-label="Dismiss"
        onClick={nudge.dismiss}
        className="mt-0.5 text-muted-foreground hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
