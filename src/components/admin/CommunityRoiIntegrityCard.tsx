import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Eye, FileWarning, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
} from "@/components/admin/AdminUiShared";
import { Button } from "@/components/ui/button";
import {
  getCommunityRoiIntegrityReport,
  type AffectedRoiProfile,
  type CommunityRoiIntegrityReport,
} from "@/lib/admin-health-roi.functions";
import { previewAdjustableRoiCalculation } from "@/lib/roi-integrity";
import { useAdminStepUp } from "@/lib/admin-stepup";

type RoiTab = "affected" | "remediation";

export function CommunityRoiIntegrityCard() {
  const { token, handleStepUpError } = useAdminStepUp();
  const [tab, setTab] = useState<RoiTab>("affected");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const reportQ = useQuery({
    queryKey: ["admin", "community-roi-integrity", token],
    queryFn: async () => {
      try {
        return await getCommunityRoiIntegrityReport({
          data: { stepUpToken: token ?? undefined },
        });
      } catch (err) {
        handleStepUpError(err);
        throw err;
      }
    },
  });

  const report: CommunityRoiIntegrityReport | undefined =
    reportQ.data && !Array.isArray(reportQ.data) ? reportQ.data : undefined;

  return (
    <AdminCardErrorBoundary title="Community Reporting Integrity">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card p-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-bold">Community Reporting & ROI Integrity Review</h2>
              <AdminStatusBadge status="read-only" tone="info" />
            </div>
            <p className="text-[11px] text-muted-foreground">
              Investigates extreme stored ROI (e.g. ~147,900% anomaly) and unbounded risk settings without mutating
              historical trades, risk settings, outcome_provenance, or leaderboard records.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={reportQ.isFetching}
            onClick={() => void reportQ.refetch()}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${reportQ.isFetching ? "animate-spin" : ""}`} />
            Refresh Review
          </Button>
        </div>

        {reportQ.isError && (
          <AdminQueryErrorBanner
            title="Failed to load Community ROI Integrity report"
            message={reportQ.error instanceof Error ? reportQ.error.message : "Unknown error"}
            onRetry={() => void reportQ.refetch()}
            retrying={reportQ.isFetching}
          />
        )}

        <AdminSubNav<RoiTab>
          activeId={tab}
          onSelect={setTab}
          ariaLabel="Community ROI Integrity tabs"
          items={[
            {
              id: "affected",
              label: "Flagged Profiles",
              badge: report ? report.summary.totalAffected : undefined,
            },
            {
              id: "remediation",
              label: "Remediation Plan",
              badge: report ? report.remediationPlan.length : undefined,
            },
          ]}
        />

        {reportQ.isLoading && !report ? (
          <div className="flex h-28 items-center justify-center rounded-2xl border border-border/60 bg-card text-xs text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Auditing creator ROI calculations…
          </div>
        ) : report ? (
          tab === "affected" ? (
            <AdminCardErrorBoundary title="Flagged ROI Profiles">
              <AffectedProfilesView
                report={report}
                expandedId={expandedId}
                onToggleExpand={(id) => setExpandedId((prev) => (prev === id ? null : id))}
              />
            </AdminCardErrorBoundary>
          ) : (
            <AdminCardErrorBoundary title="Remediation Plan">
              <RemediationPlanView report={report} />
            </AdminCardErrorBoundary>
          )
        ) : null}
      </div>
    </AdminCardErrorBoundary>
  );
}

function AffectedProfilesView({
  report,
  expandedId,
  onToggleExpand,
}: {
  report: CommunityRoiIntegrityReport;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
}) {
  const [previewRiskPct, setPreviewRiskPct] = useState("1");
  const [previewMaxR, setPreviewMaxR] = useState("10");
  const [verifiedOnlyPreview, setVerifiedOnlyPreview] = useState(true);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryTile label="Flagged Profiles" value={String(report.summary.totalAffected)} />
        <SummaryTile
          label={`|ROI| >= ${report.thresholds.minAbsRoiPct}%`}
          value={String(report.summary.extremeRoiCount)}
        />
        <SummaryTile
          label={`Risk > ${report.thresholds.maxSensibleRiskPct}%`}
          value={String(report.summary.extremeRiskCount)}
        />
        <SummaryTile
          label="Unverified Settlements"
          value={String(report.summary.unverifiedSettlementProfileCount)}
        />
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold">
            Non-Destructive Scenario Preview (Adjustable — Not Auto-Enforced Policy)
          </div>
          <span className="text-[10px] text-muted-foreground">
            Preserves stored trades, risk settings, and outcome_provenance
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <label className="flex items-center gap-1.5">
            <span>Risk %/trade:</span>
            <input
              type="number"
              min={0.1}
              max={25}
              step={0.25}
              value={previewRiskPct}
              onChange={(e) => setPreviewRiskPct(e.target.value)}
              className="h-7 w-16 rounded border border-border/60 bg-background px-1.5 text-xs tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span>Optional Max R:</span>
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              value={previewMaxR}
              onChange={(e) => setPreviewMaxR(e.target.value)}
              className="h-7 w-16 rounded border border-border/60 bg-background px-1.5 text-xs tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={verifiedOnlyPreview}
              onChange={(e) => setVerifiedOnlyPreview(e.target.checked)}
            />
            <span>Verified settlements only</span>
          </label>
        </div>
      </div>

      {report.affectedProfiles.length === 0 ? (
        <div className="flex items-center gap-2 rounded-2xl border border-border/60 bg-card p-4 text-xs text-muted-foreground">
          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          No profiles currently exceed |ROI| &gt;= {report.thresholds.minAbsRoiPct}% or risk_per_trade_pct &gt;{" "}
          {report.thresholds.maxSensibleRiskPct}%.
        </div>
      ) : (
        <div className="space-y-3">
          {report.affectedProfiles.map((p) => {
            const scenario = previewAdjustableRoiCalculation({
              trades: p.sampleTrades.map((t) => ({
                status: t.status,
                result_r: t.resultR,
                risk_reward_ratio: t.riskRewardRatio,
                settlement_verified: t.settlementVerified,
                closed_at: t.closedAt,
              })),
              riskPerTradePct: Number(previewRiskPct) || 1,
              maxRewardMultiple: Number(previewMaxR) > 0 ? Number(previewMaxR) : null,
              verifiedOnly: verifiedOnlyPreview,
            });
            return (
              <ProfileRowCard
                key={p.id}
                profile={p}
                scenarioPreview={scenario}
                expanded={expandedId === p.id}
                onToggle={() => onToggleExpand(p.id)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProfileRowCard({
  profile,
  scenarioPreview,
  expanded,
  onToggle,
}: {
  profile: AffectedRoiProfile;
  scenarioPreview: { roiPct: number; sampleCount: number };
  expanded: boolean;
  onToggle: () => void;
}) {
  const a = profile.analysis;
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold">@{profile.handle}</span>
            {profile.displayName && (
              <span className="text-[11px] text-muted-foreground">({profile.displayName})</span>
            )}
            <AdminStatusBadge status="flagged for review" tone="warning" />
            {profile.creatorAccessGranted && <AdminStatusBadge status="creator" tone="info" />}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {a.anomalyFlags.map((flag) => (
              <span
                key={flag}
                className="rounded-md border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 font-mono text-[10px] text-destructive"
              >
                {flag}
              </span>
            ))}
          </div>
        </div>

        <Button size="sm" variant="outline" onClick={onToggle}>
          <Eye className="mr-1.5 h-3.5 w-3.5" />
          {expanded ? "Hide Inputs" : "Inspect Inputs"}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5 text-[11px]">
        <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
          <div className="text-[10px] text-muted-foreground">Stored ROI</div>
          <div className="font-black text-destructive tabular-nums">{a.storedRoi.toLocaleString()}%</div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
          <div className="text-[10px] text-muted-foreground">Stored Risk / Trade</div>
          <div className="font-bold tabular-nums">
            {a.storedRiskPerTradePct !== null ? `${a.storedRiskPerTradePct}%` : "null"}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
          <div className="text-[10px] text-muted-foreground">Proposed (Clamped {a.proposedClampedRiskPct}%)</div>
          <div className="font-bold text-primary tabular-nums">{a.proposedCorrectedRoi.toLocaleString()}%</div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
          <div className="text-[10px] text-muted-foreground">Proposed (Verified-Only)</div>
          <div className="font-bold text-emerald-500 tabular-nums">{a.proposedVerifiedOnlyRoi.toLocaleString()}%</div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
          <div className="text-[10px] text-muted-foreground">Settled (Verified / Total)</div>
          <div className="font-bold tabular-nums">
            {a.verifiedSettledCount} / {a.settledTradesCount}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        {a.explanation} · Interactive scenario preview ({scenarioPreview.sampleCount} trade(s)):{" "}
        <span className="font-bold text-primary tabular-nums">{scenarioPreview.roiPct.toLocaleString()}%</span>
      </p>

      {expanded && (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="text-[11px] font-bold">
            Settled Trades Sample ({profile.sampleTrades.length}) — outcome_provenance preserved
          </div>
          {profile.sampleTrades.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">No WIN/LOSS/BE trades found for this profile.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px] tabular-nums">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1">Pair</th>
                    <th>Status</th>
                    <th>Result R</th>
                    <th>R:R</th>
                    <th>Verified</th>
                    <th>Provenance</th>
                    <th>Method</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.sampleTrades.map((t) => (
                    <tr key={t.id} className="border-t border-border/60">
                      <td className="py-1 font-semibold">{t.pair}</td>
                      <td>{t.status}</td>
                      <td>{t.resultR ?? "—"}</td>
                      <td>{t.riskRewardRatio ?? "—"}</td>
                      <td>{t.settlementVerified ? "Yes" : "No"}</td>
                      <td className="font-mono text-[10px]">{t.outcomeProvenance ?? "—"}</td>
                      <td className="font-mono text-[10px]">{t.verificationMethod ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RemediationPlanView({ report }: { report: CommunityRoiIntegrityReport }) {
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-2">
        <div className="flex items-center gap-2 text-xs font-bold">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
          Confirmed Root Causes in recompute_creator_stats()
        </div>
        <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted-foreground">
          {report.rootCauses.map((rc) => (
            <li key={rc}>{rc}</li>
          ))}
        </ul>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold">
          <FileWarning className="h-3.5 w-3.5 text-primary" />
          Separately Reviewable Remediation Plan (No Automatic Writes)
        </div>
        <div className="space-y-2">
          {report.remediationPlan.map((item) => (
            <div key={item.step} className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold">
                  Step {item.step}: {item.title}
                </div>
                <AdminStatusBadge status="proposed for review" tone="neutral" />
              </div>
              <div className="text-[10px] font-mono text-muted-foreground">Scope: {item.scope}</div>
              <p className="text-[11px] text-muted-foreground">{item.description}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SummaryTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-3.5">
      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-1 text-base font-black tabular-nums">{value}</div>
    </div>
  );
}
