import { Link } from "@tanstack/react-router";
import { Crown, Sparkles, X, Zap } from "lucide-react";
import { useFreeTrial, useFreeTrialReminder } from "@/lib/free-trial";
import { describeFreeScanProgress } from "@/lib/scan-entitlement";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** Small trial pill for the header / Scan tab. */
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

/** In-app nudge shown while welcome free scans are still unused. */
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

/**
 * Progress indicator shown on the Scan form while free trial scans remain,
 * and on scan results after scans 1, 2, and 3. Works in both light and dark themes.
 */
export function FreeScanProgressBanner({
  remaining,
  used,
  limit = 3,
  onUpgrade,
  className,
}: {
  remaining: number;
  used?: number | null;
  limit?: number | null;
  onUpgrade?: () => void;
  className?: string;
}) {
  const info = describeFreeScanProgress({ remaining, used, limit });

  return (
    <div
      className={cn(
        "rounded-2xl border border-primary/40 bg-card p-3.5 text-foreground shadow-sm",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold text-primary">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <span>{info.headline}</span>
        </div>
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-bold tabular-nums text-primary">
          {info.used}/{info.limit}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label="Free onboarding scan progress"
        aria-valuemin={0}
        aria-valuemax={info.limit}
        aria-valuenow={info.used}
        className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-all duration-300"
          style={{ width: `${info.pct}%` }}
        />
      </div>

      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{info.subline}</p>

      {info.showPaywallAfterScan && onUpgrade && (
        <Button size="sm" variant="hero" className="mt-3 w-full rounded-full" onClick={onUpgrade}>
          <Crown className="h-3.5 w-3.5" /> View subscription plans
        </Button>
      )}
    </div>
  );
}
