import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Link2, Loader2, ShieldAlert, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
} from "@/components/admin/AdminUiShared";
import {
  getReferralAffiliateOverview,
  reviewAffiliateCommission,
  saveAffiliateProfile,
  saveReferralProgramSettings,
} from "@/lib/admin-retention.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

type ReferralTab = "referrals" | "affiliates" | "commissions";

function ReferralAffiliateInner() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [tab, setTab] = useState<ReferralTab>("referrals");
  const [page, setPage] = useState(1);

  const [proposedPct, setProposedPct] = useState("10");
  const [confirmSettingsOpen, setConfirmSettingsOpen] = useState(false);

  const [affCode, setAffCode] = useState("");
  const [affName, setAffName] = useState("");
  const [affStatus, setAffStatus] = useState<"draft" | "active" | "paused">("draft");
  const [affPct, setAffPct] = useState("10");
  const [affNotes, setAffNotes] = useState("");

  const [reviewTarget, setReviewTarget] = useState<{
    id: string;
    status: "approved" | "rejected" | "void";
    note: string;
  } | null>(null);

  const overviewQ = useQuery({
    queryKey: ["admin", "referrals-affiliates", page, token],
    queryFn: async () => {
      try {
        const res = await getReferralAffiliateOverview({
          data: { stepUpToken: token ?? undefined, page, pageSize: 20 },
        });
        setProposedPct(String(res.settings.proposed_affiliate_commission_pct));
        return res;
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const saveSettingsM = useMutation({
    mutationFn: async () => {
      return saveReferralProgramSettings({
        data: {
          stepUpToken: token ?? undefined,
          proposedAffiliateCommissionPct: Number(proposedPct) || 0,
          affiliateRulesActive: false,
        },
      });
    },
    onSuccess: () => {
      toast.success("Updated affiliate rule settings (referral rewards preserved at 5 / 50)");
      setConfirmSettingsOpen(false);
      qc.invalidateQueries({ queryKey: ["admin", "referrals-affiliates"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to save settings");
    },
  });

  const createAffM = useMutation({
    mutationFn: async () => {
      return saveAffiliateProfile({
        data: {
          stepUpToken: token ?? undefined,
          affiliateCode: affCode,
          displayName: affName,
          status: affStatus,
          proposedCommissionPct: Number(affPct) || 10,
          notes: affNotes || null,
        },
      });
    },
    onSuccess: (created) => {
      toast.success(`Created affiliate foundation: ${created.affiliate_code}`);
      setAffCode("");
      setAffName("");
      setAffNotes("");
      qc.invalidateQueries({ queryKey: ["admin", "referrals-affiliates"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to create affiliate profile");
    },
  });

  const reviewCommM = useMutation({
    mutationFn: async (vars: { id: string; status: "approved" | "rejected" | "void"; note: string }) => {
      await reviewAffiliateCommission({
        data: {
          stepUpToken: token ?? undefined,
          commissionId: vars.id,
          status: vars.status,
          reviewNote: vars.note || null,
        },
      });
    },
    onSuccess: () => {
      toast.success("Commission review status updated (no automatic payout issued)");
      setReviewTarget(null);
      qc.invalidateQueries({ queryKey: ["admin", "referrals-affiliates"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to review commission");
    },
  });

  const data = overviewQ.data && !Array.isArray(overviewQ.data) ? overviewQ.data : undefined;
  const pendingCommissions = (data?.commissions ?? []).filter((c) => c.status === "pending_review").length;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-black tracking-tight">Referral &amp; Affiliate Center</h2>
        <p className="text-xs text-muted-foreground">
          Bounded referral ledger with fraud flags, plus affiliate foundations &amp; manual commission review.
        </p>
      </div>

      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 font-bold text-amber-400">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          Manual Review Foundation — No Automatic Payouts
        </div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          Standard referral rewards remain preserved (<span className="font-mono font-semibold">REFERRER_REWARD=5</span>,{" "}
          <span className="font-mono font-semibold">REFERRED_REWARD=50</span>). Affiliate commission rules default to{" "}
          <span className="font-mono font-semibold">inactive</span>, and this console NEVER auto-issues credits, cash, or payouts.
        </p>
      </div>

      <AdminSubNav
        activeId={tab}
        onSelect={setTab}
        ariaLabel="Referral and affiliate tabs"
        items={[
          { id: "referrals", label: "Referrals Ledger", badge: data?.summary?.totalReferrals ?? 0 },
          { id: "affiliates", label: "Affiliate Foundations", badge: data?.affiliates?.length ?? 0 },
          { id: "commissions", label: "Commissions & Fraud", badge: pendingCommissions },
        ]}
      />

      {overviewQ.error && (
        <AdminQueryErrorBanner
          message={overviewQ.error instanceof Error ? overviewQ.error.message : "Failed to load referral overview"}
          onRetry={() => overviewQ.refetch()}
        />
      )}

      {overviewQ.isLoading && (
        <div className="flex h-28 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      )}

      {data && tab === "referrals" && (
        <AdminCardErrorBoundary title="Referrals Ledger">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-xl border border-border/60 bg-card p-3">
                <div className="text-[11px] text-muted-foreground">Total Referrals</div>
                <div className="mt-1 text-lg font-black tabular-nums">{data.summary.totalReferrals}</div>
              </div>
              <div className="rounded-xl border border-border/60 bg-card p-3">
                <div className="text-[11px] text-muted-foreground">Rewarded / Paying</div>
                <div className="mt-1 text-lg font-black tabular-nums">
                  {data.summary.paidReferrals} / {data.summary.payingCustomerReferrals ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Reward bonus vs confirmed purchase
                </div>
              </div>
              <div className="rounded-xl border border-border/60 bg-card p-3">
                <div className="text-[11px] text-muted-foreground">Reward / Paid Rate</div>
                <div className="mt-1 text-lg font-black tabular-nums">
                  {data.summary.conversionRatePct === null
                    ? "Insufficient data"
                    : `${data.summary.conversionRatePct}% / ${data.summary.payingConversionRatePct ?? 0}%`}
                </div>
              </div>
              <div className="rounded-xl border border-border/60 bg-card p-3">
                <div className="text-[11px] text-muted-foreground">Self-Referral Flags</div>
                <div className="mt-1 text-lg font-black tabular-nums">{data.summary.selfReferralCount}</div>
              </div>
              <div className="rounded-xl border border-border/60 bg-card p-3">
                <div className="text-[11px] text-muted-foreground">Duplicate Reward Flags</div>
                <div className="mt-1 text-lg font-black tabular-nums">{data.summary.duplicateRewardCount}</div>
              </div>
            </div>

            <div className="space-y-2 rounded-2xl border border-border/60 bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold">Bounded Referrals Ledger</span>
                <div className="flex items-center gap-1.5 text-xs">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1 || overviewQ.isFetching}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <span className="px-2 tabular-nums text-muted-foreground">
                    Page {data.ledger.page} / {data.ledger.totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= data.ledger.totalPages || overviewQ.isFetching}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-border/60">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border/60 bg-muted/40 text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Code / Referrer</th>
                      <th className="px-3 py-2 font-semibold">Referred</th>
                      <th className="px-3 py-2 font-semibold">Attribution</th>
                      <th className="px-3 py-2 font-semibold">1st Scan</th>
                      <th className="px-3 py-2 font-semibold">1st Purchase</th>
                      <th className="px-3 py-2 font-semibold">Rewards</th>
                      <th className="px-3 py-2 font-semibold">Status / Flags</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/40">
                    {data.ledger.rows.map((r) => (
                      <tr key={r.id} className="hover:bg-muted/20">
                        <td className="px-3 py-2 font-mono font-semibold">@{r.referrerHandle}</td>
                        <td className="px-3 py-2 font-mono">@{r.referredHandle}</td>
                        <td className="px-3 py-2 text-muted-foreground">{r.attributionSource ?? "direct/ref"}</td>
                        <td className="px-3 py-2">
                          <AdminStatusBadge
                            status={r.qualifiedFirstScan ? "completed" : "neutral"}
                            label={r.qualifiedFirstScan ? "Yes" : "No"}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <AdminStatusBadge
                            status={r.firstPurchaseConfirmed ? "paid" : "neutral"}
                            label={r.firstPurchaseConfirmed ? "Yes" : "No"}
                          />
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {r.referrerReward} / {r.referredReward}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            <AdminStatusBadge status={r.status} />
                            {r.flags.map((f) => (
                              <AdminStatusBadge key={f} status="danger" label={f} />
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {data.ledger.rows.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                          No referral records found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </AdminCardErrorBoundary>
      )}

      {data && tab === "affiliates" && (
        <AdminCardErrorBoundary title="Affiliate Foundations & Rules">
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-border/60 bg-card p-4">
              <div className="text-sm font-bold">Program &amp; Proposed Commission Rules</div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
                  <div className="text-[10px] text-muted-foreground">Referrer Reward (Preserved)</div>
                  <div className="font-mono text-sm font-black">{data.settings.referrer_reward} credits</div>
                </div>
                <div className="rounded-xl border border-border/60 bg-background/40 p-2.5">
                  <div className="text-[10px] text-muted-foreground">Referred Reward (Preserved)</div>
                  <div className="font-mono text-sm font-black">{data.settings.referred_reward} credits</div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-[11px] font-semibold text-muted-foreground">
                    Proposed Affiliate Commission (%)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    max={50}
                    value={proposedPct}
                    onChange={(e) => setProposedPct(e.target.value)}
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={false}
                      disabled
                      readOnly
                    />
                    affiliate_rules_active locked false in this release
                  </label>
                </div>
              </div>

              <Button
                type="button"
                size="sm"
                onClick={() => setConfirmSettingsOpen(true)}
                className="text-xs"
              >
                Save Proposed Rules
              </Button>
            </div>

            <div className="space-y-3 rounded-2xl border border-border/60 bg-card p-4">
              <div className="flex items-center gap-2 text-sm font-bold">
                <UserPlus className="h-4 w-4 text-primary" />
                Create Affiliate Profile Foundation
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <Input
                  placeholder="Code (e.g. partner01)"
                  value={affCode}
                  onChange={(e) => setAffCode(e.target.value)}
                  className="h-8 text-xs"
                />
                <Input
                  placeholder="Display name"
                  value={affName}
                  onChange={(e) => setAffName(e.target.value)}
                  className="h-8 text-xs"
                />
                <select
                  value={affStatus}
                  onChange={(e) => setAffStatus(e.target.value as "draft" | "active" | "paused")}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="draft">Draft</option>
                  <option value="active">Active (Tracking Only)</option>
                  <option value="paused">Paused</option>
                </select>
                <Input
                  type="number"
                  min={0}
                  max={50}
                  placeholder="Proposed %"
                  value={affPct}
                  onChange={(e) => setAffPct(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <Input
                placeholder="Notes (optional)"
                value={affNotes}
                onChange={(e) => setAffNotes(e.target.value)}
                className="h-8 text-xs"
              />
              <Button
                type="button"
                size="sm"
                disabled={createAffM.isPending || !affCode.trim() || !affName.trim()}
                onClick={() => createAffM.mutate()}
                className="text-xs"
              >
                {createAffM.isPending ? "Creating…" : "Create Affiliate Foundation"}
              </Button>
            </div>

            <div className="space-y-2 rounded-2xl border border-border/60 bg-card p-4 lg:col-span-2">
              <div className="text-sm font-bold">Affiliate Profiles &amp; Campaign Links</div>
              <div className="space-y-2">
                {data.affiliates.map((a) => (
                  <div
                    key={a.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/40 p-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold">{a.display_name}</span>
                        <span className="font-mono text-muted-foreground">({a.affiliate_code})</span>
                        <AdminStatusBadge status={a.status} />
                        <AdminStatusBadge
                          status={a.commission_active ? "warning" : "neutral"}
                          label={a.commission_active ? "Commission Active" : "Commission Inactive"}
                        />
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <Link2 className="h-3 w-3" />
                        <span className="font-mono">{a.campaignLink}</span>
                        <span>· Proposed {a.proposed_commission_pct}%</span>
                      </div>
                    </div>
                  </div>
                ))}
                {data.affiliates.length === 0 && (
                  <div className="py-4 text-center text-xs text-muted-foreground">No affiliate profiles created yet.</div>
                )}
              </div>
            </div>
          </div>
        </AdminCardErrorBoundary>
      )}

      {data && tab === "commissions" && (
        <AdminCardErrorBoundary title="Pending Commissions & Fraud Review">
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border/60 bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-semibold">Affiliate</th>
                  <th className="px-3 py-2 font-semibold">Basis (NGN)</th>
                  <th className="px-3 py-2 font-semibold">Commission</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 font-semibold">Fraud Flags</th>
                  <th className="px-3 py-2 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {data.commissions.map((c) => (
                  <tr key={c.id} className="hover:bg-muted/20">
                    <td className="px-3 py-2 font-mono font-semibold">{c.affiliate_code}</td>
                    <td className="px-3 py-2 tabular-nums">₦{Number(c.basis_amount_ngn).toLocaleString()}</td>
                    <td className="px-3 py-2 tabular-nums">
                      ₦{Number(c.commission_amount_ngn).toLocaleString()} ({c.commission_pct}%)
                    </td>
                    <td className="px-3 py-2">
                      <AdminStatusBadge status={c.status} />
                    </td>
                    <td className="px-3 py-2">
                      {c.fraudFlags.length === 0 ? (
                        <span className="text-muted-foreground">None</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {c.fraudFlags.map((f) => (
                            <AdminStatusBadge key={f} status="danger" label={f} />
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {c.status === "pending_review" ? (
                        <div className="flex gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setReviewTarget({ id: c.id, status: "approved", note: "" })}
                            className="h-7 px-2 text-[11px]"
                          >
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setReviewTarget({ id: c.id, status: "rejected", note: "" })}
                            className="h-7 px-2 text-[11px] text-destructive"
                          >
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          {c.review_note ?? "Reviewed"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
                {data.commissions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                      No affiliate commission records yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </AdminCardErrorBoundary>
      )}

      <AdminActionConfirmDialog
        open={confirmSettingsOpen}
        onOpenChange={setConfirmSettingsOpen}
        title="Save Referral & Affiliate Rule Settings"
        actionDescription="Updates proposed affiliate commission percentage and rule activation flag. Standard referral rewards remain 5 / 50 and no payouts are issued."
        confirmLabel="Save Settings"
        pending={saveSettingsM.isPending}
        onConfirm={() => saveSettingsM.mutate()}
      />

      <AdminActionConfirmDialog
        open={Boolean(reviewTarget)}
        onOpenChange={(open) => !open && setReviewTarget(null)}
        title={`Mark Commission as ${reviewTarget?.status ?? ""}`}
        targetLabel={reviewTarget?.id}
        actionDescription="Updates the commission review status only. Credits, cash, and payouts are NEVER auto-issued."
        confirmLabel="Confirm Review"
        destructive={reviewTarget?.status === "rejected"}
        pending={reviewCommM.isPending}
        onConfirm={() => {
          if (reviewTarget) reviewCommM.mutate(reviewTarget);
        }}
      >
        {reviewTarget && (
          <Input
            placeholder="Optional review note"
            value={reviewTarget.note}
            onChange={(e) => setReviewTarget({ ...reviewTarget, note: e.target.value })}
            className="mt-2 h-8 text-xs"
          />
        )}
      </AdminActionConfirmDialog>
    </div>
  );
}

export function ReferralAffiliateSection() {
  return (
    <AdminCardErrorBoundary title="Referral & Affiliate Center">
      <ReferralAffiliateInner />
    </AdminCardErrorBoundary>
  );
}
