import { Activity, ClipboardCheck, Info, ShieldCheck } from "lucide-react";
import { AccountabilityBadgePill } from "@/components/AccountabilityBadgePill";
import {
  ACCOUNTABILITY_BADGE_DISCLAIMER,
  type TraderAccountabilitySummary,
} from "@/lib/trader-accountability";
import { cn } from "@/lib/utils";

/**
 * Public & profile-level accountability breakdown keeping reporting consistency
 * completely separate from Win Rate, ROI, Max Drawdown, and Leaderboard rank.
 */
export function AccountabilityStatsCard({
  summary,
  isOwnProfile = false,
}: {
  summary: TraderAccountabilitySummary | null | undefined;
  isOwnProfile?: boolean;
}) {
  if (!summary) return null;

  const pctLabel = summary.reportingPct === null ? "—" : `${summary.reportingPct.toFixed(1)}%`;

  return (
    <section
      aria-label="Community accountability metrics"
      className="mt-3 rounded-2xl border border-border/60 bg-card p-3.5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ClipboardCheck className="h-4 w-4 text-primary" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-foreground">
            Community accountability
          </h2>
        </div>
        {summary.badge ? (
          <AccountabilityBadgePill
            badge={summary.badge}
            reportingPct={summary.reportingPct}
          />
        ) : (
          <span className="rounded-full border border-border/60 bg-background/60 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
            {summary.nextBadge
              ? `${summary.eligibleSetupsCount}/${summary.nextBadge.minEligibleSetups} eligible for ${summary.nextBadge.label}`
              : "Building record"}
          </span>
        )}
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <MetricTile
          label="Reporting rate"
          value={pctLabel}
          sub={
            summary.eligibleSetupsCount > 0
              ? `${summary.reportedTerminalCount}/${summary.eligibleSetupsCount} due`
              : "no due setups yet"
          }
          tone={
            summary.reportingPct !== null && summary.reportingPct >= 80
              ? "text-success"
              : summary.reportingPct !== null && summary.reportingPct >= 60
                ? "text-primary"
                : "text-foreground"
          }
        />
        <MetricTile
          label="Eligible setups"
          value={String(summary.eligibleSetupsCount)}
          sub="actionable & due"
        />
        <MetricTile
          label="Reported"
          value={String(summary.reportedTerminalCount)}
          sub="terminal outcomes"
          tone="text-success"
        />
        <MetricTile
          label="Unreported"
          value={String(summary.unreportedEligibleCount)}
          sub="missing outcome"
          tone={summary.unreportedEligibleCount > 0 ? "text-warning" : "text-muted-foreground"}
        />
        <MetricTile
          label="Running trades"
          value={String(summary.runningTradesCount)}
          sub="user-reported · not penalized"
          tone="text-primary"
        />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
        <span className="rounded-full border border-border/60 bg-background/60 px-2 py-0.5">
          Generated setups: <strong className="text-foreground">{summary.generatedSetupsCount}</strong>
        </span>
        <span className="rounded-full border border-border/60 bg-background/60 px-2 py-0.5">
          Executed (self/verified): <strong className="text-foreground">{summary.executedTradesCount}</strong>
        </span>
        <span className="rounded-full border border-border/60 bg-background/60 px-2 py-0.5">
          Skipped (not taken): <strong className="text-foreground">{summary.skippedSetupsCount}</strong>
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/5 px-2 py-0.5 text-success">
          <ShieldCheck className="h-3 w-3" />
          Verified outcomes: <strong>{summary.verifiedOutcomesCount}</strong>
        </span>
        {summary.userReportedOutcomesCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/60 px-2 py-0.5">
            <Activity className="h-3 w-3" />
            Self-reported: <strong className="text-foreground">{summary.userReportedOutcomesCount}</strong>
          </span>
        )}
      </div>

      {summary.staleRunningCount > 0 && (
        <p className="mt-2 text-[10px] text-warning">
          {summary.staleRunningCount} user-reported running trade{summary.staleRunningCount === 1 ? " is" : "s are"} past the review window (14d/30d) awaiting an outcome update — not classified as a loss or closed.
        </p>
      )}

      {summary.nextBadge && (
        <p className="mt-2 text-[10px] text-muted-foreground">
          {isOwnProfile ? "Your next" : "Next"} accountability milestone:{" "}
          <strong className="text-foreground">{summary.nextBadge.label}</strong> (
          {summary.nextBadge.minEligibleSetups}+ eligible setups &amp;{" "}
          {summary.nextBadge.minReportingPct}% reporting).
        </p>
      )}

      <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 h-3 w-3 shrink-0 text-primary/80" />
        <span>
          {ACCOUNTABILITY_BADGE_DISCLAIMER} Missing or running setups are never classified as losses.
        </span>
      </p>
    </section>
  );
}

function MetricTile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: string;
}) {
  return (
    <div className="rounded-xl border border-border/50 bg-background/50 p-2.5">
      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className={cn("mt-0.5 text-base font-black tabular-nums", tone ?? "text-foreground")}>
        {value}
      </div>
      <div className="truncate text-[9px] text-muted-foreground">{sub}</div>
    </div>
  );
}
