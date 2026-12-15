import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ChevronLeft, ChevronRight, Loader2, RefreshCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AdminCardErrorBoundary,
  AdminQueryErrorBanner,
  AdminStatusBadge,
  AdminSubNav,
} from "@/components/admin/AdminUiShared";
import {
  getRetentionOverview,
  getRetentionSegmentPreview,
  type RetentionSegmentKey,
} from "@/lib/admin-retention.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { cn } from "@/lib/utils";

type RetentionTab = "activity" | "cohorts" | "segments";

function MetricTile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string | number;
  sub?: string;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-background/50 p-3">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-black tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-[10px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

function fmtPct(val: number | null): string {
  return val === null ? "Insufficient data" : `${val}%`;
}

function RetentionCenterInner() {
  const { token, handleStepUpError } = useAdminStepUp();
  const [tab, setTab] = useState<RetentionTab>("activity");
  const [selectedSegment, setSelectedSegment] = useState<RetentionSegmentKey>("newly_registered");
  const [segmentPage, setSegmentPage] = useState(1);

  const overviewQ = useQuery({
    queryKey: ["admin", "retention", "overview", token],
    queryFn: async () => {
      try {
        return await getRetentionOverview({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const segmentQ = useQuery({
    queryKey: ["admin", "retention", "segment", selectedSegment, segmentPage, token],
    enabled: tab === "segments",
    queryFn: async () => {
      try {
        return await getRetentionSegmentPreview({
          data: {
            stepUpToken: token ?? undefined,
            segmentKey: selectedSegment,
            page: segmentPage,
            pageSize: 15,
          },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const data = overviewQ.data && !Array.isArray(overviewQ.data) ? overviewQ.data : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black tracking-tight">Customer Retention Center</h2>
          <p className="text-xs text-muted-foreground">
            Meaningful-event DAU/WAU/MAU (excluding admins &amp; automated jobs), cohort retention, churn &amp; 16-segment explorer.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => overviewQ.refetch()}
          disabled={overviewQ.isFetching}
          className="gap-1.5 text-xs"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", overviewQ.isFetching && "animate-spin")} />
          Refresh
        </Button>
      </div>

      <AdminSubNav
        activeId={tab}
        onSelect={setTab}
        ariaLabel="Retention center tabs"
        items={[
          { id: "activity", label: "Activity & Stickiness" },
          { id: "cohorts", label: "Retention & Churn" },
          { id: "segments", label: "Segments (16)", badge: data?.segments?.length ?? 16 },
        ]}
      />

      {overviewQ.error && (
        <AdminQueryErrorBanner
          message={overviewQ.error instanceof Error ? overviewQ.error.message : "Failed to load retention overview"}
          onRetry={() => overviewQ.refetch()}
          retrying={overviewQ.isFetching}
        />
      )}

      {overviewQ.isLoading && (
        <div className="flex h-32 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      )}

      {data && tab === "activity" && (
        <AdminCardErrorBoundary title="Activity & Stickiness">
          <div className="space-y-4 rounded-2xl border border-border/60 bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold">Meaningful Event Activity</div>
              <span className="text-[11px] text-muted-foreground">
                Excluded {data.activity.excludedAdminCount} admin account(s)
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              <MetricTile label="Total Registered" value={data.activity.totalRegistered} sub="Non-admin profiles" />
              <MetricTile
                label="New Registrations"
                value={data.activity.newRegistrations7d}
                sub={`24h: ${data.activity.newRegistrations24h} · 30d: ${data.activity.newRegistrations30d}`}
              />
              <MetricTile label="DAU (24h)" value={data.activity.dau} sub="Scans, trades, comments, checkouts" />
              <MetricTile label="WAU (7d)" value={data.activity.wau} sub="Meaningful events" />
              <MetricTile label="MAU (30d)" value={data.activity.mau} sub="Meaningful events" />
              <MetricTile
                label="DAU / MAU Stickiness"
                value={fmtPct(data.activity.stickinessDauMauPct)}
                sub="Active engagement ratio"
              />
              <MetricTile label="Returning Customers" value={data.activity.returningCustomers} sub="Active on >=2 days" />
              <MetricTile label="Scan Completers" value={data.activity.scanCompleters} sub=">=1 scan or trade" />
              <MetricTile
                label="Community Participants"
                value={data.activity.communityParticipants}
                sub="Comments or shared trades (30d)"
              />
              <MetricTile
                label="Subscribers (Active / Expired)"
                value={`${data.activity.activeSubscribers} / ${data.activity.expiredSubscribers}`}
              />
              <MetricTile
                label="Buyers (1st-Time / Repeat)"
                value={`${data.activity.firstTimeBuyers} / ${data.activity.repeatBuyers}`}
                sub="Confirmed payment intents"
              />
              <MetricTile
                label="Unused Free Scans"
                value={data.activity.totalUnusedFreeScans}
                sub={`Across ${data.activity.usersWithUnusedFreeScans} user(s)`}
              />
            </div>
          </div>
        </AdminCardErrorBoundary>
      )}

      {data && tab === "cohorts" && (
        <AdminCardErrorBoundary title="Retention & Churn">
          <div className="space-y-4 rounded-2xl border border-border/60 bg-card p-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricTile
                label="Day 1 Retention"
                value={fmtPct(data.retention.day1RetentionPct)}
                sub={`Eligible cohort sample: ${data.retention.day1CohortSample}`}
              />
              <MetricTile
                label="Day 7 Retention"
                value={fmtPct(data.retention.day7RetentionPct)}
                sub={`Eligible cohort sample: ${data.retention.day7CohortSample}`}
              />
              <MetricTile
                label="Day 30 Retention"
                value={fmtPct(data.retention.day30RetentionPct)}
                sub={`Eligible cohort sample: ${data.retention.day30CohortSample}`}
              />
              <MetricTile
                label="LTV Estimate (NGN)"
                value={data.retention.ltvEstimateNgn !== null ? `₦${data.retention.ltvEstimateNgn.toLocaleString()}` : "Insufficient data"}
                sub={`Across ${data.retention.payingUsersCount} paying user(s)`}
              />
              <MetricTile
                label="Expiring <=7d / Expired 30d"
                value={`${data.retention.expiring7dCount} / ${data.retention.expired30dCount}`}
              />
              <MetricTile
                label="Renewals vs Manual Repurchases"
                value={`${data.retention.renewalsCount} / ${data.retention.manualRepurchasesCount}`}
                sub="<=35d gap vs >35d gap"
              />
              <MetricTile
                label="Repeat Purchase Rate"
                value={fmtPct(data.retention.repeatPurchaseRatePct)}
              />
              <MetricTile
                label="Subscription Churn Rate"
                value={fmtPct(data.retention.churnRatePct)}
                sub={`Inactive 7d/14d/30d/60d: ${data.retention.inactive7dCount}/${data.retention.inactive14dCount}/${data.retention.inactive30dCount}/${data.retention.inactive60dCount}`}
              />
            </div>

            {data.retention.caveats.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                <div className="flex items-center gap-1.5 font-bold text-amber-400">
                  <AlertCircle className="h-3.5 w-3.5" />
                  Data &amp; Sample Caveats
                </div>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
                  {data.retention.caveats.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-border/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border/60 bg-muted/40 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Cohort Week</th>
                    <th className="px-3 py-2 font-semibold">Size</th>
                    <th className="px-3 py-2 font-semibold">Day 1</th>
                    <th className="px-3 py-2 font-semibold">Day 7</th>
                    <th className="px-3 py-2 font-semibold">Day 30</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {data.retention.cohorts.map((c) => (
                    <tr key={c.cohortWeek} className="hover:bg-muted/20">
                      <td className="px-3 py-2 font-mono font-semibold">{c.cohortWeek}</td>
                      <td className="px-3 py-2 tabular-nums">{c.cohortSize}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {c.day1Pct === null ? "—" : `${c.day1Pct}% (${c.day1Retained}/${c.day1Eligible})`}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {c.day7Pct === null ? "—" : `${c.day7Pct}% (${c.day7Retained}/${c.day7Eligible})`}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {c.day30Pct === null ? "—" : `${c.day30Pct}% (${c.day30Retained}/${c.day30Eligible})`}
                      </td>
                    </tr>
                  ))}
                  {data.retention.cohorts.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                        No cohorts available yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </AdminCardErrorBoundary>
      )}

      {data && tab === "segments" && (
        <AdminCardErrorBoundary title="Retention Segments">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
              {data.segments.map((seg) => {
                const active = seg.key === selectedSegment;
                return (
                  <button
                    key={seg.key}
                    type="button"
                    onClick={() => {
                      setSelectedSegment(seg.key);
                      setSegmentPage(1);
                    }}
                    className={cn(
                      "rounded-xl border p-3 text-left transition-colors",
                      active
                        ? "border-primary bg-primary/10"
                        : "border-border/60 bg-card hover:border-primary/40",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-bold">{seg.label}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-black tabular-nums">
                        {seg.count}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground">{seg.description}</p>
                  </button>
                );
              })}
            </div>

            <div className="space-y-3 rounded-2xl border border-border/60 bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-primary" />
                  <span className="text-sm font-bold">
                    {segmentQ.data?.segment.label ?? selectedSegment}
                  </span>
                  {segmentQ.data && (
                    <AdminStatusBadge status="info" label={`${segmentQ.data.total} users`} />
                  )}
                </div>
                {segmentQ.data && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={segmentPage <= 1 || segmentQ.isFetching}
                      onClick={() => setSegmentPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>
                    <span className="px-2 tabular-nums text-muted-foreground">
                      Page {segmentQ.data.page} / {segmentQ.data.totalPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={segmentPage >= segmentQ.data.totalPages || segmentQ.isFetching}
                      onClick={() => setSegmentPage((p) => p + 1)}
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>

              {segmentQ.data?.segment.caveat && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-muted-foreground">
                  Caveat: {segmentQ.data.segment.caveat}
                </div>
              )}

              {segmentQ.error && (
                <AdminQueryErrorBanner
                  message={segmentQ.error instanceof Error ? segmentQ.error.message : "Failed to load segment preview"}
                  onRetry={() => segmentQ.refetch()}
                />
              )}

              {segmentQ.isLoading ? (
                <div className="flex h-24 items-center justify-center text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border/60">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border/60 bg-muted/40 text-[11px] text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Handle</th>
                        <th className="px-3 py-2 font-semibold">Registered</th>
                        <th className="px-3 py-2 font-semibold">Last Activity</th>
                        <th className="px-3 py-2 font-semibold">Free Scans</th>
                        <th className="px-3 py-2 font-semibold">Plan</th>
                        <th className="px-3 py-2 font-semibold">Payments</th>
                        <th className="px-3 py-2 font-semibold">Opt-out</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/40">
                      {(segmentQ.data?.rows ?? []).map((u) => (
                        <tr key={u.userId} className="hover:bg-muted/20">
                          <td className="px-3 py-2 font-mono font-semibold">@{u.handle}</td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {new Date(u.createdAt).toLocaleDateString()}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {u.lastActivityAt ? new Date(u.lastActivityAt).toLocaleDateString() : "Never"}
                          </td>
                          <td className="px-3 py-2 tabular-nums">{u.freeScansRemaining}</td>
                          <td className="px-3 py-2">{u.subscriptionPlan ?? "Free"}</td>
                          <td className="px-3 py-2 tabular-nums">{u.confirmedPayments}</td>
                          <td className="px-3 py-2">
                            <AdminStatusBadge
                              status={u.marketingOptOut ? "warning" : "neutral"}
                              label={u.marketingOptOut ? "Opted out" : "Subscribed"}
                            />
                          </td>
                        </tr>
                      ))}
                      {(segmentQ.data?.rows.length ?? 0) === 0 && (
                        <tr>
                          <td colSpan={7} className="px-3 py-4 text-center text-muted-foreground">
                            No users match this segment.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

export function RetentionCenterSection() {
  return (
    <AdminCardErrorBoundary title="Customer Retention Center">
      <RetentionCenterInner />
    </AdminCardErrorBoundary>
  );
}
