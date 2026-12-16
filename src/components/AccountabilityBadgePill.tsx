import { Award, CheckCircle2, ClipboardCheck, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ACCOUNTABILITY_BADGE_DISCLAIMER,
  type AccountabilityBadge,
  type AccountabilityBadgeTier,
} from "@/lib/trader-accountability";

const BADGE_STYLE: Record<AccountabilityBadgeTier, string> = {
  elite_accountability: "border-primary/50 bg-primary/15 text-primary",
  consistent_reporter: "border-success/45 bg-success/10 text-success",
  accountable_trader: "border-cyan-500/40 bg-cyan-500/10 text-cyan-400",
  active_reporter: "border-border/70 bg-secondary text-foreground",
};

const COMPACT_LABEL: Record<AccountabilityBadgeTier, string> = {
  elite_accountability: "Elite Reporter",
  consistent_reporter: "Consistent",
  accountable_trader: "Accountable",
  active_reporter: "Active Reporter",
};

function BadgeIcon({ tier, className }: { tier: AccountabilityBadgeTier; className?: string }) {
  if (tier === "elite_accountability") return <Award className={className} />;
  if (tier === "consistent_reporter") return <ShieldCheck className={className} />;
  if (tier === "accountable_trader") return <CheckCircle2 className={className} />;
  return <ClipboardCheck className={className} />;
}

/**
 * Displays a trader's highest earned community accountability badge.
 * Tooltip and aria label clarify that this measures reporting consistency only,
 * never trading skill, profitability, or broker-verified returns.
 */
export function AccountabilityBadgePill({
  badge,
  reportingPct,
  compact = false,
  className,
}: {
  badge: AccountabilityBadge | null | undefined;
  reportingPct?: number | null;
  compact?: boolean;
  className?: string;
}) {
  if (!badge) return null;

  const pctText =
    typeof reportingPct === "number" ? ` · ${reportingPct.toFixed(0)}% reported` : "";
  const titleText = `${badge.label}${pctText}. ${ACCOUNTABILITY_BADGE_DISCLAIMER}`;

  return (
    <span
      title={titleText}
      aria-label={`${badge.label} accountability badge`}
      data-accountability-badge={badge.tier}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border font-bold tracking-tight",
        compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-0.5 text-[10px]",
        BADGE_STYLE[badge.tier],
        className,
      )}
    >
      <BadgeIcon tier={badge.tier} className={compact ? "h-2.5 w-2.5" : "h-3 w-3"} />
      <span>{compact ? COMPACT_LABEL[badge.tier] : badge.label}</span>
    </span>
  );
}
