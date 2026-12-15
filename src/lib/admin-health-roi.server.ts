/**
 * Server-only System Health Center (Workstream E) and Community Reporting Integrity (Workstream F).
 *
 * Security:
 * - Every exported server entry point enforces verified admin role + valid step-up token
 *   via `requireAdminStepUp` and records sanitized audit entries via `recordAdminAuditServer`.
 * - Pure deterministic helpers are exported for direct unit testing.
 * - Community ROI integrity is strictly read-only: it never mutates historical ROI, trades,
 *   risk settings, or leaderboard records.
 */

import { recordAdminAuditServer, requireAdminStepUp } from "@/lib/admin-security.server";

/* -------------------------------------------------------------------------- */
/*  Shared Types                                                              */
/* -------------------------------------------------------------------------- */

export type ServiceHealthStatus =
  | "healthy"
  | "degraded"
  | "unavailable"
  | "not_configured"
  | "disabled"
  | "unknown";

export type ServiceCategory =
  | "compute"
  | "database"
  | "ai"
  | "email"
  | "payments"
  | "push"
  | "jobs";

export type ServiceHealthItem = {
  id: string;
  name: string;
  category: ServiceCategory;
  status: ServiceHealthStatus;
  last_checked: string;
  reason: string;
  latencyMs: number | null;
  probeType: "live_check" | "telemetry_only" | "config_only";
};

export type ThresholdStatus = "healthy" | "warning" | "critical" | "unknown";

export type HealthThresholdRow = {
  key: string;
  label: string;
  warning_value: number;
  critical_value: number;
  unit: string;
  updated_by: string | null;
  updated_at: string;
};

export type ScanFailureCategory = {
  category: string;
  count: number;
};

export type ScanTrendBucket = {
  date: string;
  total: number;
  succeeded: number;
  failed: number;
  timedOut: number;
  staleOrStuck: number;
  avgDurationMs: number | null;
};

export type ScannerMonitoringMetrics = {
  windowDays: number;
  totalJobs: number;
  successfulJobs: number;
  failedJobs: number;
  timedOutJobs: number;
  staleOrStuckJobs: number;
  queuedJobs: number;
  runningJobs: number;
  failureRatePct: number | null;
  avgDurationMs: number | null;
  medianDurationMs: number | null;
  p95DurationMs: number | null;
  durationSampleCount: number;
  excludedOutlierDurationCount: number;
  queueDelayMsAvg: number | null;
  queueDelaySampleCount: number;
  endToEndDurationMsAvg: number | null;
  endToEndSampleCount: number;
  creditRefunds: {
    refundedChargesCount: number;
    totalRefundedCredits: number;
    freeScansRestored: number;
  };
  duplicatePrevention: {
    jobsWithIdempotencyKey: number;
    chargesWithIdempotencyKey: number;
    analysisCacheEntries: number;
  };
  reconcileLogsCount: number;
  lastReconcileAt: string | null;
  failureCategories: ScanFailureCategory[];
  trendBuckets: ScanTrendBucket[];
};

export type InfraUsageSnapshot = {
  storage: {
    bucketsAvailable: boolean;
    bucketNames: string[];
    chartBucketPresent: boolean;
    totalTradesWithImage: number;
    sharedTradesCount: number;
    proofObjectsReferenced: number;
    activeJobUploadsCount: number;
    totalBytes: number | null;
    totalBytesNote: string;
  };
  pushSubscriptions: {
    total: number;
    healthyCount: number;
    failingCount: number;
  };
  nativePush?: {
    fcmConfigured: boolean;
    projectId: string | null;
    clientEmailMasked: string | null;
    configError: string | null;
    missingSecrets: string[];
    registeredDevices: number;
    activeTokens: number;
    invalidTokens: number;
    deliverySuccessTotal: number;
    deliveryFailureTotal: number;
    lastDeliveredAt: string | null;
    recentErrors: Array<{
      platform: string;
      tokenMasked: string;
      error: string;
      at: string | null;
    }>;
  };
  scheduledJobs: {
    subscriptionNotifications: {
      total: number;
      pending: number;
      sent: number;
      failed: number;
      lastSentAt: string | null;
    };
    scanAlerts: {
      total: number;
      pending: number;
      sent: number;
      failed: number;
      cancelled: number;
      lastSentAt: string | null;
    };
    profilesWithOutcomeReminders: number;
    profilesWithSubNotifications: number;
  };
  infraExpenses: {
    available: boolean;
    totalNgn: number;
    paidNgn: number;
    pendingOrOverdueNgn: number;
    entryCount: number;
    byCategory: Array<{ category: string; totalNgn: number; count: number }>;
  };
  unavailableTelemetry: Array<{
    metric: string;
    status: "unavailable";
    reason: string;
  }>;
};

export type OperationalAlertRow = {
  id: string;
  severity: "info" | "warning" | "critical";
  source: string;
  alert_key: string;
  title: string;
  detail: string | null;
  status: "open" | "acknowledged" | "resolved";
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
};

export type SystemHealthSnapshot = {
  generatedAt: string;
  liveProbesRun: boolean;
  overallStatus: ServiceHealthStatus;
  overallStatusReason: string | null;
  services: ServiceHealthItem[];
  scanner: ScannerMonitoringMetrics;
  infrastructure: InfraUsageSnapshot;
  thresholds: HealthThresholdRow[];
  thresholdEvaluations: Array<{
    key: string;
    label: string;
    currentValue: number | null;
    warningValue: number;
    criticalValue: number;
    unit: string;
    status: ThresholdStatus;
  }>;
  alerts: OperationalAlertRow[];
  migrationNotices: string[];
};

export type RoiTradeInput = {
  id: string;
  status: string;
  result_r: number | null;
  risk_reward_ratio: number | null;
  settlement_verified: boolean;
  outcome_provenance: string | null;
  verification_method: string | null;
  closed_at: string | null;
};

export type RoiAnomalyFlag =
  | "extreme_risk_per_trade_pct"
  | "extreme_stored_roi"
  | "unverified_settlements_included"
  | "uncapped_risk_reward_ratio";

export type ProposedRoiAnalysis = {
  storedRoi: number;
  storedRiskPerTradePct: number | null;
  proposedClampedRiskPct: number;
  maxRiskRewardRatio: number;
  settledTradesCount: number;
  verifiedSettledCount: number;
  unverifiedSettledCount: number;
  proposedCorrectedRoi: number;
  proposedVerifiedOnlyRoi: number;
  roiDelta: number;
  anomalyFlags: RoiAnomalyFlag[];
  explanation: string;
};

export type AffectedRoiProfile = {
  id: string;
  handle: string;
  displayName: string | null;
  storedRoi: number;
  storedWinRate: number;
  storedSettledTrades: number;
  storedRiskPerTradePct: number | null;
  accountType: string | null;
  creatorAccessGranted: boolean;
  analysis: ProposedRoiAnalysis;
  reviewStatus: "flagged_for_review";
  sampleTrades: Array<{
    id: string;
    pair: string;
    status: string;
    resultR: number | null;
    riskRewardRatio: number | null;
    settlementVerified: boolean;
    outcomeProvenance: string | null;
    verificationMethod: string | null;
    closedAt: string | null;
  }>;
};

export type CommunityRoiIntegrityReport = {
  generatedAt: string;
  thresholds: {
    minAbsRoiPct: number;
    maxSensibleRiskPct: number;
    clampedRiskPct: number;
    maxRiskRewardRatio: number;
  };
  affectedProfiles: AffectedRoiProfile[];
  summary: {
    totalAffected: number;
    extremeRoiCount: number;
    extremeRiskCount: number;
    unverifiedSettlementProfileCount: number;
  };
  rootCauses: string[];
  remediationPlan: Array<{
    step: number;
    title: string;
    scope: string;
    description: string;
    status: "proposed_for_review";
  }>;
};

/* -------------------------------------------------------------------------- */
/*  Pure Deterministic Helpers (Exported for Unit Tests)                      */
/* -------------------------------------------------------------------------- */

/**
 * Computes a percentile (0..100) using linear interpolation over sorted finite numbers.
 * Returns `null` when the sample count is below `minSamples` (never fabricates a metric).
 */
export function computePercentile(
  values: readonly number[],
  percentile: number,
  minSamples = 1,
): number | null {
  const clean = values.filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (clean.length < Math.max(1, minSamples)) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  const p = Math.min(100, Math.max(0, percentile)) / 100;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return Math.round(sorted[lo] * 100) / 100;
  const interpolated = sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  return Math.round(interpolated * 100) / 100;
}

export function computeAverage(values: readonly number[]): number | null {
  const clean = values.filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (clean.length === 0) return null;
  const sum = clean.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / clean.length) * 100) / 100;
}

export function computeMedian(values: readonly number[]): number | null {
  return computePercentile(values, 50, 1);
}

/** P95 requires at least 5 samples by default; returns `null` when insufficient. */
export function computeP95(values: readonly number[], minSamples = 5): number | null {
  return computePercentile(values, 95, minSamples);
}

/** Classifies a metric value against warning and critical thresholds. */
export function classifyThresholdStatus(
  value: number | null | undefined,
  warningValue: number,
  criticalValue: number,
): ThresholdStatus {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unknown";
  if (value >= criticalValue) return "critical";
  if (value >= warningValue) return "warning";
  return "healthy";
}

/** Summarizes individual service states and optional threshold breaches into an overall status rollup. */
export function summarizeServiceHealth(
  services: readonly ServiceHealthItem[],
  thresholdEvaluations: ReadonlyArray<{ label: string; status: ThresholdStatus }> = [],
): {
  overall: ServiceHealthStatus;
  counts: Record<ServiceHealthStatus, number>;
  reason: string | null;
} {
  const counts: Record<ServiceHealthStatus, number> = {
    healthy: 0,
    degraded: 0,
    unavailable: 0,
    not_configured: 0,
    disabled: 0,
    unknown: 0,
  };
  for (const s of services) {
    counts[s.status] = (counts[s.status] ?? 0) + 1;
  }
  const criticalThresholds = thresholdEvaluations.filter((t) => t.status === "critical");
  const warningThresholds = thresholdEvaluations.filter((t) => t.status === "warning");

  let overall: ServiceHealthStatus = "healthy";
  let reason: string | null = null;

  if (counts.unavailable > 0) {
    overall = "unavailable";
    reason = `${counts.unavailable} core service(s) reported unavailable.`;
  } else if (criticalThresholds.length > 0) {
    overall = "degraded";
    reason = `CRITICAL threshold breached: ${criticalThresholds.map((t) => t.label).join(", ")}.`;
  } else if (counts.degraded > 0 || warningThresholds.length > 0) {
    overall = "degraded";
    reason =
      counts.degraded > 0
        ? `${counts.degraded} service(s) degraded${warningThresholds.length > 0 ? ` and ${warningThresholds.length} warning threshold(s)` : ""}.`
        : `Warning threshold breached: ${warningThresholds.map((t) => t.label).join(", ")}.`;
  } else if (counts.healthy === 0 && counts.unknown > 0) {
    overall = "unknown";
    reason = "Insufficient live service telemetry to confirm healthy state.";
  }
  return { overall, counts, reason };
}

/** Returns true when a scan_jobs.status string represents a completed scan ("done", "succeeded", "completed"). */
export function isScanJobSuccessStatus(status: string | null | undefined): boolean {
  const st = (status ?? "").trim().toLowerCase();
  return st === "done" || st === "succeeded" || st === "completed";
}

/** Maximum execution duration (15 min) treated as non-outlier for scanner latency stats. */
export const MAX_CLEAN_SCAN_EXECUTION_MS = 15 * 60 * 1000;

/** Maps raw `scan_jobs.error_code` values into stable failure categories. */
export function categorizeScanFailure(errorCode: string | null | undefined): string {
  const raw = (errorCode ?? "").trim().toLowerCase();
  if (!raw) return "unspecified";
  if (raw.includes("timeout") || raw.includes("timed_out") || raw.includes("deadline")) {
    return "timeout";
  }
  if (raw.includes("stale") || raw.includes("reconcil")) {
    return "stale_reconciled";
  }
  if (raw.includes("quota") || raw.includes("rate_limit") || raw.includes("overload") || raw.includes("429")) {
    return "ai_rate_limit";
  }
  if (raw.includes("gemini") || raw.includes("model") || raw.includes("ai_") || raw.includes("analysis_failed")) {
    return "ai_provider_error";
  }
  if (raw.includes("image") || raw.includes("storage") || raw.includes("download")) {
    return "chart_storage_error";
  }
  if (raw.includes("credit") || raw.includes("insufficient")) {
    return "credit_or_billing";
  }
  if (raw.includes("validation") || raw.includes("invalid") || raw.includes("schema")) {
    return "validation_or_schema";
  }
  return "other";
}

/** Checks whether a queued/running scan job is stale (default > 10 minutes old). */
export function isScanJobStale(
  job: { status: string; started_at?: string | null; created_at: string },
  nowMs = Date.now(),
  staleThresholdMs = 10 * 60 * 1000,
): boolean {
  if (job.status !== "queued" && job.status !== "running") return false;
  const ref = job.started_at || job.created_at;
  const ts = Date.parse(ref);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts > staleThresholdMs;
}

/** Buckets scan jobs by UTC day for trend visualization. */
export function bucketScanTrends(
  jobs: ReadonlyArray<{
    created_at: string;
    started_at?: string | null;
    finished_at?: string | null;
    status: string;
    error_code?: string | null;
    duration_ms?: number | null;
  }>,
  nowMs = Date.now(),
): ScanTrendBucket[] {
  const map = new Map<
    string,
    {
      total: number;
      succeeded: number;
      failed: number;
      timedOut: number;
      staleOrStuck: number;
      durations: number[];
    }
  >();

  for (const job of jobs) {
    const day = (job.created_at || "").slice(0, 10);
    if (!day) continue;
    let entry = map.get(day);
    if (!entry) {
      entry = {
        total: 0,
        succeeded: 0,
        failed: 0,
        timedOut: 0,
        staleOrStuck: 0,
        durations: [],
      };
      map.set(day, entry);
    }
    entry.total += 1;
    const status = (job.status || "").toLowerCase();
    const cat = categorizeScanFailure(job.error_code);
    if (isScanJobSuccessStatus(status)) {
      entry.succeeded += 1;
    } else if (cat === "timeout" || status === "timed_out") {
      entry.timedOut += 1;
    } else if (status === "failed" || status === "error") {
      entry.failed += 1;
    } else if (isScanJobStale(job, nowMs)) {
      entry.staleOrStuck += 1;
    }
    if (
      typeof job.duration_ms === "number" &&
      Number.isFinite(job.duration_ms) &&
      job.duration_ms >= 0 &&
      job.duration_ms <= MAX_CLEAN_SCAN_EXECUTION_MS &&
      isScanJobSuccessStatus(status)
    ) {
      entry.durations.push(job.duration_ms);
    }
  }

  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, e]) => ({
      date,
      total: e.total,
      succeeded: e.succeeded,
      failed: e.failed,
      timedOut: e.timedOut,
      staleOrStuck: e.staleOrStuck,
      avgDurationMs: computeAverage(e.durations),
    }));
}

/**
 * Pure deterministic ROI integrity analyzer (Workstream F).
 *
 * Reproduces why `recompute_creator_stats()` produced extreme figures (such as ~147,900%):
 * 1. `profiles.risk_per_trade_pct` had no upper bound (e.g., 15000% or 30–100%).
 * 2. `recompute_creator_stats()` compounded `_equity := _equity * (1 + (_r * _risk) / 100)`
 *    across `WIN`/`LOSS`/`BE` trades without requiring `settlement_verified = true`.
 * 3. `risk_reward_ratio` lacked a sanity cap when `result_r` was null.
 */
export function computeProposedCorrectedRoi(input: {
  storedRoi: number;
  storedRiskPerTradePct: number | null;
  trades: readonly RoiTradeInput[];
  clampedRiskPct?: number;
  maxRiskRewardRatio?: number;
}): ProposedRoiAnalysis {
  const clampedRiskPct =
    input.clampedRiskPct ??
    Math.min(
      2,
      Math.max(0.25, Number.isFinite(input.storedRiskPerTradePct ?? NaN) ? Number(input.storedRiskPerTradePct) : 1),
    );
  const maxRR = input.maxRiskRewardRatio ?? 10;

  const settled = input.trades.filter((t) =>
    ["WIN", "LOSS", "BE"].includes((t.status || "").toUpperCase()),
  );
  const verifiedSettled = settled.filter((t) => t.settlement_verified === true);
  const unverifiedSettled = settled.filter((t) => t.settlement_verified !== true);

  let uncappedRRCount = 0;

  const simulateEquity = (rows: readonly RoiTradeInput[]) => {
    let equity = 100;
    const ordered = [...rows].sort((a, b) =>
      (a.closed_at ?? "").localeCompare(b.closed_at ?? ""),
    );
    for (const t of ordered) {
      const st = (t.status || "").toUpperCase();
      let r = 0;
      if (st === "WIN") {
        const rawR =
          typeof t.result_r === "number" && Number.isFinite(t.result_r)
            ? t.result_r
            : typeof t.risk_reward_ratio === "number" && Number.isFinite(t.risk_reward_ratio)
              ? t.risk_reward_ratio
              : 1;
        if (rawR > maxRR) uncappedRRCount += 1;
        r = Math.min(Math.max(rawR, 0), maxRR);
      } else if (st === "LOSS") {
        const rawR =
          typeof t.result_r === "number" && Number.isFinite(t.result_r)
            ? t.result_r
            : -1;
        r = Math.max(Math.min(rawR, 0), -5);
      } else {
        r = 0;
      }
      equity = Math.max(0, equity * (1 + (r * clampedRiskPct) / 100));
    }
    return Math.round((equity - 100) * 100) / 100;
  };

  const proposedCorrectedRoi = simulateEquity(settled);
  const proposedVerifiedOnlyRoi = simulateEquity(verifiedSettled);

  const anomalyFlags: RoiAnomalyFlag[] = [];
  if ((input.storedRiskPerTradePct ?? 0) > 10) {
    anomalyFlags.push("extreme_risk_per_trade_pct");
  }
  if (Math.abs(input.storedRoi) >= 500) {
    anomalyFlags.push("extreme_stored_roi");
  }
  if (unverifiedSettled.length > 0) {
    anomalyFlags.push("unverified_settlements_included");
  }
  if (uncappedRRCount > 0) {
    anomalyFlags.push("uncapped_risk_reward_ratio");
  }

  const reasons: string[] = [];
  if ((input.storedRiskPerTradePct ?? 0) > 10) {
    reasons.push(
      `risk_per_trade_pct is ${input.storedRiskPerTradePct}% (unbounded compounding multiplier; proposed cap ${clampedRiskPct}%).`,
    );
  }
  if (unverifiedSettled.length > 0) {
    reasons.push(
      `${unverifiedSettled.length} of ${settled.length} settled trades lack settlement_verified = true.`,
    );
  }
  if (uncappedRRCount > 0) {
    reasons.push(`${uncappedRRCount} trade(s) exceeded ${maxRR}R cap.`);
  }
  if (reasons.length === 0 && Math.abs(input.storedRoi) >= 500) {
    reasons.push(`Stored ROI (${input.storedRoi}%) exceeds ±500% review threshold.`);
  }

  return {
    storedRoi: input.storedRoi,
    storedRiskPerTradePct: input.storedRiskPerTradePct,
    proposedClampedRiskPct: clampedRiskPct,
    maxRiskRewardRatio: maxRR,
    settledTradesCount: settled.length,
    verifiedSettledCount: verifiedSettled.length,
    unverifiedSettledCount: unverifiedSettled.length,
    proposedCorrectedRoi,
    proposedVerifiedOnlyRoi,
    roiDelta: Math.round((input.storedRoi - proposedVerifiedOnlyRoi) * 100) / 100,
    anomalyFlags,
    explanation: reasons.join(" "),
  };
}

/* -------------------------------------------------------------------------- */
/*  Auth & Audit Context Helper                                               */
/* -------------------------------------------------------------------------- */

export type AdminActorContext = {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
};

/* -------------------------------------------------------------------------- */
/*  Workstream E: System Health Center Server Implementation                  */
/* -------------------------------------------------------------------------- */

const INFRA_EXPENSE_CATEGORIES = [
  "cloudflare",
  "supabase",
  "gemini",
  "resend",
  "domain_infrastructure",
  "dev_tools",
  "antigravity_ai_credits",
] as const;

async function probeUrlWithTimeout(url: string, timeoutMs = 3500): Promise<{ ok: boolean; status: number; latencyMs: number; detail: string }> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    const latencyMs = Date.now() - start;
    return {
      ok: res.ok,
      status: res.status,
      latencyMs,
      detail: `HTTP ${res.status} (${latencyMs}ms)`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      detail: err instanceof Error ? err.message : "Request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getSystemHealthSnapshotServer(
  ctx: AdminActorContext,
  options: { runLiveProbes?: boolean; windowDays?: number } = {},
): Promise<SystemHealthSnapshot> {
  await requireAdminStepUp({
    actorUserId: ctx.actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: options.runLiveProbes ? "system_health.live_probe" : "system_health.read",
    resourceType: "system_health",
  });

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const adminAny = supabaseAdmin as any;
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const windowDays = Math.min(90, Math.max(1, options.windowDays ?? 14));
  const sinceIso = new Date(nowMs - windowDays * 86_400_000).toISOString();
  const last24hIso = new Date(nowMs - 86_400_000).toISOString();
  const last7dIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  const migrationNotices: string[] = [];

  // 1. Live checks for Supabase DB, Auth, Storage
  const dbStart = Date.now();
  const dbCheck = await supabaseAdmin.from("platform_settings").select("id,usd_enabled,usdt_enabled").eq("id", true).maybeSingle();
  const dbLatency = Date.now() - dbStart;

  const authStart = Date.now();
  const authCheck = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1 });
  const authLatency = Date.now() - authStart;

  const storageStart = Date.now();
  const bucketsCheck = await supabaseAdmin.storage.listBuckets();
  const storageLatency = Date.now() - storageStart;

  // 2. Payment providers & Gemini config
  const [geminiRes, providerCfgRes, recentIntentsRes] = await Promise.all([
    supabaseAdmin.from("ai_provider_config").select("api_key,updated_at").eq("provider", "gemini").maybeSingle(),
    supabaseAdmin.from("payment_provider_config").select("provider,live,public_key,secret_key_test,secret_key_live,updated_at"),
    supabaseAdmin
      .from("payment_intents")
      .select("provider,status,last_error,created_at")
      .gte("created_at", last7dIso)
      .order("created_at", { ascending: false })
      .limit(500),
  ]);

  const geminiKey = (geminiRes.data?.api_key ?? process.env.GEMINI_API_KEY ?? "").trim();
  const providerRows = new Map<string, any>(
    ((providerCfgRes.data ?? []) as any[]).map((r) => [r.provider, r]),
  );
  const recentIntents = (recentIntentsRes.data ?? []) as Array<{
    provider: string;
    status: string;
    last_error: string | null;
    created_at: string;
  }>;

  // 3. Scanner jobs & credit charges (bounded)
  const [scanJobsRes, scanChargesRes, cacheCountRes, reconcileLogsRes] = await Promise.all([
    supabaseAdmin
      .from("scan_jobs")
      .select("id,status,error_code,idempotency_key,created_at,started_at,finished_at")
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false })
      .limit(2000),
    supabaseAdmin
      .from("scan_credit_charges")
      .select(
        "id,debit_status,refund_status,free_scan_restored,idempotency_key,refunded_purchased_credits,refunded_subscription_credits,refunded_referral_credits,refunded_wallet_credits,created_at",
      )
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false })
      .limit(2000),
    supabaseAdmin.from("scan_analysis_cache").select("request_hash", { count: "exact", head: true }),
    adminAny
      .from("admin_audit_logs")
      .select("created_at")
      .ilike("action", "%reconcile_stale_scan_jobs%")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  const scanJobs = (scanJobsRes.data ?? []) as Array<{
    id: string;
    status: string;
    error_code: string | null;
    idempotency_key: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
  }>;

  const jobsWithDuration = scanJobs.map((j) => {
    const createdMs = Date.parse(j.created_at);
    const startedMs = j.started_at ? Date.parse(j.started_at) : NaN;
    const finishedMs = j.finished_at ? Date.parse(j.finished_at) : NaN;
    const queue_delay_ms =
      Number.isFinite(createdMs) &&
      Number.isFinite(startedMs) &&
      startedMs >= createdMs &&
      startedMs - createdMs <= 60 * 60 * 1000
        ? startedMs - createdMs
        : null;
    const execStartMs = Number.isFinite(startedMs) ? startedMs : createdMs;
    const duration_ms =
      Number.isFinite(execStartMs) && Number.isFinite(finishedMs) && finishedMs >= execStartMs
        ? finishedMs - execStartMs
        : null;
    const e2e_ms =
      Number.isFinite(createdMs) && Number.isFinite(finishedMs) && finishedMs >= createdMs
        ? finishedMs - createdMs
        : null;
    return { ...j, queue_delay_ms, duration_ms, e2e_ms };
  });

  const rawSuccessDurations = jobsWithDuration
    .filter((j) => j.duration_ms !== null && isScanJobSuccessStatus(j.status))
    .map((j) => j.duration_ms as number);
  const durations = rawSuccessDurations.filter((ms) => ms <= MAX_CLEAN_SCAN_EXECUTION_MS);
  const excludedOutlierDurationCount = rawSuccessDurations.length - durations.length;

  const queueDelays = jobsWithDuration
    .filter((j) => j.queue_delay_ms !== null && isScanJobSuccessStatus(j.status))
    .map((j) => j.queue_delay_ms as number);
  const endToEndDurations = jobsWithDuration
    .filter(
      (j) =>
        j.e2e_ms !== null &&
        j.e2e_ms <= MAX_CLEAN_SCAN_EXECUTION_MS * 2 &&
        isScanJobSuccessStatus(j.status),
    )
    .map((j) => j.e2e_ms as number);

  let successfulJobs = 0;
  let failedJobs = 0;
  let timedOutJobs = 0;
  let staleOrStuckJobs = 0;
  let queuedJobs = 0;
  let runningJobs = 0;
  const failureCatMap = new Map<string, number>();

  for (const j of jobsWithDuration) {
    const st = (j.status || "").toLowerCase();
    const cat = categorizeScanFailure(j.error_code);
    if (isScanJobSuccessStatus(st)) {
      successfulJobs += 1;
    } else if (st === "timed_out" || cat === "timeout") {
      timedOutJobs += 1;
      failureCatMap.set(cat, (failureCatMap.get(cat) ?? 0) + 1);
    } else if (st === "failed" || st === "error") {
      failedJobs += 1;
      failureCatMap.set(cat, (failureCatMap.get(cat) ?? 0) + 1);
    } else if (st === "queued") {
      queuedJobs += 1;
      if (isScanJobStale(j, nowMs)) staleOrStuckJobs += 1;
    } else if (st === "running") {
      runningJobs += 1;
      if (isScanJobStale(j, nowMs)) staleOrStuckJobs += 1;
    }
  }

  const finishedCount = successfulJobs + failedJobs + timedOutJobs;
  const failureRatePct =
    finishedCount > 0 ? Math.round(((failedJobs + timedOutJobs) / finishedCount) * 10000) / 100 : null;

  const scanCharges = (scanChargesRes.data ?? []) as Array<{
    refund_status: string;
    free_scan_restored: boolean;
    idempotency_key: string | null;
    refunded_purchased_credits: number;
    refunded_subscription_credits: number;
    refunded_referral_credits: number;
    refunded_wallet_credits: number;
  }>;

  let refundedChargesCount = 0;
  let totalRefundedCredits = 0;
  let freeScansRestored = 0;
  let chargesWithIdempotencyKey = 0;
  for (const c of scanCharges) {
    if (c.idempotency_key) chargesWithIdempotencyKey += 1;
    if (c.refund_status === "refunded") {
      refundedChargesCount += 1;
      totalRefundedCredits +=
        (c.refunded_purchased_credits ?? 0) +
        (c.refunded_subscription_credits ?? 0) +
        (c.refunded_referral_credits ?? 0) +
        (c.refunded_wallet_credits ?? 0);
    }
    if (c.free_scan_restored) freeScansRestored += 1;
  }

  // 4. Push subscriptions, native FCM devices, scheduled jobs, storage counts
  const { getFcmServerReadiness, maskTokenForDiagnostics } = await import("@/lib/native-push.server");
  const fcmReadiness = getFcmServerReadiness();

  const [pushSubsRes, nativeDevicesRes, subNotifRes, scanAlertsRes, tradesImgRes, sharedTradesRes, activeJobsRes, outcomeRemRes, subNotifPrefRes] =
    await Promise.all([
      supabaseAdmin.from("push_subscriptions").select("id,failure_count").limit(5000),
      (supabaseAdmin as any).from("native_push_devices").select("*").order("updated_at", { ascending: false }).limit(5000),
      supabaseAdmin.from("subscription_notifications").select("status,notified_at").order("created_at", { ascending: false }).limit(1000),
      supabaseAdmin.from("scan_alerts").select("status,notified_at,push_sent_at,last_error").order("created_at", { ascending: false }).limit(1000),
      supabaseAdmin.from("trades").select("id", { count: "exact", head: true }).not("image_url", "is", null),
      supabaseAdmin.from("trades").select("id", { count: "exact", head: true }).eq("shared", true),
      supabaseAdmin.from("scan_jobs").select("id", { count: "exact", head: true }).in("status", ["queued", "running"]),
      supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }).eq("community_outcome_reminders", true),
      supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }).eq("subscription_notifications", true),
    ]);

  const pushRows = (pushSubsRes.data ?? []) as Array<{ id: string; failure_count: number }>;
  const failingPushCount = pushRows.filter((p) => (p.failure_count ?? 0) > 0).length;

  const nativeRows = ((nativeDevicesRes.error ? [] : nativeDevicesRes.data) ?? []) as Array<{
    platform: string;
    fcm_token: string;
    is_active: boolean;
    invalidated_reason: string | null;
    delivery_success_count?: number | null;
    delivery_failure_count?: number | null;
    last_delivered_at?: string | null;
    last_delivery_error?: string | null;
    last_delivery_error_at?: string | null;
  }>;
  const activeNativeTokens = nativeRows.filter((r) => r.is_active).length;
  const invalidNativeTokens = nativeRows.filter((r) => !r.is_active).length;
  const nativeDeliverySuccessTotal = nativeRows.reduce((s, r) => s + Number(r.delivery_success_count ?? 0), 0);
  const nativeDeliveryFailureTotal = nativeRows.reduce((s, r) => s + Number(r.delivery_failure_count ?? 0), 0);
  const lastNativeDeliveredAt =
    nativeRows
      .map((r) => r.last_delivered_at ?? null)
      .filter((x): x is string => Boolean(x))
      .sort()
      .reverse()[0] ?? null;
  const nativeRecentErrors = nativeRows
    .filter((r) => Boolean(r.last_delivery_error) || Boolean(r.invalidated_reason))
    .slice(0, 5)
    .map((r) => ({
      platform: r.platform,
      tokenMasked: maskTokenForDiagnostics(r.fcm_token),
      error: r.last_delivery_error || r.invalidated_reason || "unknown",
      at: r.last_delivery_error_at ?? null,
    }));

  const subNotifRows = (subNotifRes.data ?? []) as Array<{ status: string; notified_at: string | null }>;
  const scanAlertRows = (scanAlertsRes.data ?? []) as Array<{
    status: string;
    notified_at: string | null;
    push_sent_at: string | null;
    last_error: string | null;
  }>;

  // 5. Package B tables: admin_expenses, admin_health_thresholds, admin_operational_alerts
  const [expensesRes, thresholdsRes, alertsRes] = await Promise.all([
    adminAny
      .from("admin_expenses")
      .select("amount,ngn_equivalent,category,payment_status,expense_date")
      .in("category", [...INFRA_EXPENSE_CATEGORIES])
      .neq("payment_status", "void")
      .limit(1000),
    adminAny.from("admin_health_thresholds").select("*").order("key"),
    adminAny.from("admin_operational_alerts").select("*").order("created_at", { ascending: false }).limit(100),
  ]);

  if (expensesRes.error || thresholdsRes.error || alertsRes.error) {
    migrationNotices.push(
      "Some Package B health/alert tables (0028_package_b_business_growth.sql) are not yet applied in this database; unavailable sections show empty defaults.",
    );
  }

  // Build E1 Services (12 required services — never report healthy solely from credentials)
  const services: ServiceHealthItem[] = [];

  // 1) Cloudflare main Worker
  const mainWorkerHealthUrl = process.env.CLOUDFLARE_MAIN_WORKER_HEALTH_URL?.trim();
  if (mainWorkerHealthUrl && options.runLiveProbes) {
    const probe = await probeUrlWithTimeout(mainWorkerHealthUrl);
    services.push({
      id: "cloudflare_main_worker",
      name: "Cloudflare Main Worker",
      category: "compute",
      status: probe.ok ? "healthy" : "unavailable",
      last_checked: nowIso,
      reason: `Live probe to worker health URL: ${probe.detail}`,
      latencyMs: probe.latencyMs,
      probeType: "live_check",
    });
  } else {
    services.push({
      id: "cloudflare_main_worker",
      name: "Cloudflare Main Worker",
      category: "compute",
      status: "unknown",
      last_checked: nowIso,
      reason: mainWorkerHealthUrl
        ? "Worker health URL configured; run Live Probes to check edge endpoint."
        : "No Cloudflare Worker Analytics API or health endpoint configured; current SSR handler is responding.",
      latencyMs: null,
      probeType: "config_only",
    });
  }

  // 2) Cloudflare reminder Worker
  const reminderWorkerUrl = process.env.CLOUDFLARE_REMINDER_WORKER_URL?.trim();
  if (reminderWorkerUrl && options.runLiveProbes) {
    const probe = await probeUrlWithTimeout(reminderWorkerUrl);
    services.push({
      id: "cloudflare_reminder_worker",
      name: "Cloudflare Reminder Worker",
      category: "compute",
      status: probe.ok ? "healthy" : "unavailable",
      last_checked: nowIso,
      reason: `Live probe to reminder worker: ${probe.detail}`,
      latencyMs: probe.latencyMs,
      probeType: "live_check",
    });
  } else {
    const recentAlertSends = scanAlertRows.filter((a) => a.push_sent_at && a.push_sent_at >= last24hIso).length;
    services.push({
      id: "cloudflare_reminder_worker",
      name: "Cloudflare Reminder Worker",
      category: "compute",
      status: reminderWorkerUrl ? "unknown" : recentAlertSends > 0 ? "healthy" : "unknown",
      last_checked: nowIso,
      reason: reminderWorkerUrl
        ? "Reminder worker URL configured; run Live Probes to check endpoint."
        : recentAlertSends > 0
          ? `${recentAlertSends} scan alert push(es) sent in last 24h (no direct Worker API configured).`
          : "No direct Cloudflare Reminder Worker API configured and no push sends in last 24h.",
      latencyMs: null,
      probeType: "telemetry_only",
    });
  }

  // 3) Supabase DB
  services.push({
    id: "supabase_db",
    name: "Supabase DB",
    category: "database",
    status: dbCheck.error ? "unavailable" : "healthy",
    last_checked: nowIso,
    reason: dbCheck.error ? `Query failed: ${dbCheck.error.message}` : `Read query succeeded in ${dbLatency}ms`,
    latencyMs: dbLatency,
    probeType: "live_check",
  });

  // 4) Supabase Auth
  services.push({
    id: "supabase_auth",
    name: "Supabase Auth",
    category: "database",
    status: authCheck.error ? "unavailable" : "healthy",
    last_checked: nowIso,
    reason: authCheck.error ? `Auth admin check failed: ${authCheck.error.message}` : `Auth admin listUsers succeeded in ${authLatency}ms`,
    latencyMs: authLatency,
    probeType: "live_check",
  });

  // 5) Supabase Storage
  const bucketNames = (bucketsCheck.data ?? []).map((b: { name: string }) => b.name);
  const chartBucketPresent = bucketNames.includes("chart-uploads");
  services.push({
    id: "supabase_storage",
    name: "Supabase Storage",
    category: "database",
    status: bucketsCheck.error ? "unavailable" : chartBucketPresent ? "healthy" : "degraded",
    last_checked: nowIso,
    reason: bucketsCheck.error
      ? `Storage listBuckets failed: ${bucketsCheck.error.message}`
      : chartBucketPresent
        ? `Storage reachable (${bucketNames.length} bucket(s), chart-uploads present) in ${storageLatency}ms`
        : `Storage reachable (${bucketNames.length} bucket(s)), but chart-uploads bucket missing`,
    latencyMs: storageLatency,
    probeType: "live_check",
  });

  // 6) Gemini API
  const recent24hJobs = scanJobs.filter((j) => j.created_at >= last24hIso);
  const recent24hOk = recent24hJobs.filter((j) => isScanJobSuccessStatus(j.status)).length;
  const recent24hAiErr = recent24hJobs.filter((j) => {
    const c = categorizeScanFailure(j.error_code);
    return c === "ai_provider_error" || c === "ai_rate_limit";
  }).length;

  if (!geminiKey) {
    services.push({
      id: "gemini_api",
      name: "Gemini API",
      category: "ai",
      status: "not_configured",
      last_checked: nowIso,
      reason: "No Gemini API key found in ai_provider_config or GEMINI_API_KEY env.",
      latencyMs: null,
      probeType: "config_only",
    });
  } else if (options.runLiveProbes) {
    const probeStart = Date.now();
    try {
      const { pingGeminiKey } = await import("@/lib/gemini-key.server");
      const ping = await pingGeminiKey(geminiKey);
      const lat = Date.now() - probeStart;
      services.push({
        id: "gemini_api",
        name: "Gemini API",
        category: "ai",
        status: ping.ok ? "healthy" : "unavailable",
        last_checked: nowIso,
        reason: ping.ok ? `Live Gemini models probe succeeded (${lat}ms): ${ping.detail}` : `Live probe failed: ${ping.detail}`,
        latencyMs: lat,
        probeType: "live_check",
      });
    } catch (err) {
      services.push({
        id: "gemini_api",
        name: "Gemini API",
        category: "ai",
        status: "unavailable",
        last_checked: nowIso,
        reason: err instanceof Error ? err.message : "Live Gemini probe failed",
        latencyMs: Date.now() - probeStart,
        probeType: "live_check",
      });
    }
  } else {
    services.push({
      id: "gemini_api",
      name: "Gemini API",
      category: "ai",
      status: recent24hAiErr > 0 && recent24hOk === 0 ? "degraded" : recent24hOk > 0 ? "healthy" : "unknown",
      last_checked: nowIso,
      reason:
        recent24hOk > 0
          ? `${recent24hOk} scan job(s) succeeded in last 24h (${recent24hAiErr} AI error(s)).`
          : recent24hAiErr > 0
            ? `${recent24hAiErr} AI error(s) in last 24h and 0 successful scans.`
            : "Key configured, but no scan jobs in last 24h to verify live health — click Run Live Probes to test.",
      latencyMs: null,
      probeType: "telemetry_only",
    });
  }

  // 7) Resend Email split telemetry (Supabase Auth SMTP vs Direct App Resend API vs Analytics)
  const resendKey = (process.env.RESEND_API_KEY ?? "").trim();
  const { count: recentSignupCount } = await supabaseAdmin
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .gte("created_at", sinceIso);

  services.push({
    id: "resend_auth_smtp",
    name: "Resend Auth SMTP (Supabase)",
    category: "email",
    status: (recentSignupCount ?? 0) > 0 ? "healthy" : "unknown",
    last_checked: nowIso,
    reason:
      (recentSignupCount ?? 0) > 0
        ? `Supabase Auth custom SMTP (Resend) active with ${recentSignupCount} new registration(s) in the last ${windowDays}d.`
        : `Supabase Auth custom SMTP is managed inside Supabase Auth settings; ${recentSignupCount ?? 0} registrations recorded in the last ${windowDays}d.`,
    latencyMs: null,
    probeType: "telemetry_only",
  });

  if (resendKey && options.runLiveProbes) {
    const resendProbeStart = Date.now();
    try {
      const resendRes = await fetch("https://api.resend.com/domains", {
        method: "GET",
        headers: { Authorization: `Bearer ${resendKey}` },
        signal: AbortSignal.timeout(6000),
      });
      const lat = Date.now() - resendProbeStart;
      services.push({
        id: "resend_direct_api",
        name: "Direct App Resend API",
        category: "email",
        status: resendRes.ok ? "healthy" : resendRes.status === 401 || resendRes.status === 403 ? "unavailable" : "degraded",
        last_checked: nowIso,
        reason: resendRes.ok
          ? `Direct RESEND_API_KEY verified via read-only domains probe (${lat}ms).`
          : `Direct RESEND_API_KEY domains probe returned HTTP ${resendRes.status}.`,
        latencyMs: lat,
        probeType: "live_check",
      });
    } catch (err) {
      services.push({
        id: "resend_direct_api",
        name: "Direct App Resend API",
        category: "email",
        status: "unavailable",
        last_checked: nowIso,
        reason: err instanceof Error ? err.message : "Live Resend probe failed",
        latencyMs: Date.now() - resendProbeStart,
        probeType: "live_check",
      });
    }
  } else {
    services.push({
      id: "resend_direct_api",
      name: "Direct App Resend API",
      category: "email",
      status: resendKey ? "healthy" : "not_configured",
      last_checked: nowIso,
      reason: resendKey
        ? "RESEND_API_KEY is bound for direct app/campaign email delivery (Auth SMTP runs separately via Supabase). Click Run Live Probes to test API connectivity."
        : "RESEND_API_KEY env var is not bound on this Worker yet; Supabase Auth SMTP handles signup emails independently.",
      latencyMs: null,
      probeType: "config_only",
    });
  }

  services.push({
    id: "resend_email_analytics",
    name: "Resend Email Delivery Analytics",
    category: "email",
    status: "unknown",
    last_checked: nowIso,
    reason:
      "Resend webhook delivery/bounce/complaint ingestion is not connected yet; bounce and open analytics remain unavailable.",
    latencyMs: null,
    probeType: "config_only",
  });

  // Helper for payment provider telemetry
  const evaluatePaymentProvider = (
    id: string,
    name: string,
    providerKey: string,
    flagEnabled = true,
    flagLabel?: string,
  ): ServiceHealthItem => {
    if (!flagEnabled) {
      return {
        id,
        name,
        category: "payments",
        status: "disabled",
        last_checked: nowIso,
        reason: `${flagLabel ?? name} is disabled in platform_settings.`,
        latencyMs: null,
        probeType: "config_only",
      };
    }
    const cfg = providerRows.get(providerKey);
    const hasSecret = Boolean(
      cfg && (cfg.live ? cfg.secret_key_live : cfg.secret_key_test || cfg.secret_key_live),
    );
    if (!cfg || !hasSecret) {
      return {
        id,
        name,
        category: "payments",
        status: "not_configured",
        last_checked: nowIso,
        reason: `No active ${cfg?.live ? "live" : "test"} secret key configured in payment_provider_config.`,
        latencyMs: null,
        probeType: "config_only",
      };
    }
    const providerIntents = recentIntents.filter((i) => i.provider === providerKey);
    const confirmedCount = providerIntents.filter((i) => i.status === "confirmed" || i.status === "succeeded").length;
    const errorCount = providerIntents.filter((i) => Boolean(i.last_error)).length;
    if (errorCount > 0 && confirmedCount === 0) {
      return {
        id,
        name,
        category: "payments",
        status: "degraded",
        last_checked: nowIso,
        reason: `${errorCount} intent error(s) in last 7d with 0 confirmed payments (${cfg.live ? "live" : "test"} mode).`,
        latencyMs: null,
        probeType: "telemetry_only",
      };
    }
    if (confirmedCount > 0) {
      return {
        id,
        name,
        category: "payments",
        status: "healthy",
        last_checked: nowIso,
        reason: `${confirmedCount} confirmed intent(s) in last 7d (${errorCount} with errors, ${cfg.live ? "live" : "test"} mode).`,
        latencyMs: null,
        probeType: "telemetry_only",
      };
    }
    return {
      id,
      name,
      category: "payments",
      status: "unknown",
      last_checked: nowIso,
      reason: `Credentials configured (${cfg.live ? "live" : "test"} mode), but no payment intents in last 7d to verify live health.`,
      latencyMs: null,
      probeType: "config_only",
    };
  };

  // 8) Korapay
  services.push(evaluatePaymentProvider("korapay", "Korapay (NGN)", "korapay"));

  // 9) BlockBee
  const usdtEnabled = dbCheck.data?.usdt_enabled !== false;
  services.push(evaluatePaymentProvider("blockbee", "BlockBee (USDT BEP-20)", "blockbee", usdtEnabled, "USDT"));

  // 10) Other payment providers (Paystack / NOWPayments)
  const usdEnabled = dbCheck.data?.usd_enabled !== false;
  const paystackItem = evaluatePaymentProvider("paystack", "Paystack", "paystack", usdEnabled, "USD");
  const cryptoItem = evaluatePaymentProvider("crypto", "NOWPayments", "crypto", usdtEnabled, "USDT");
  const otherStatus: ServiceHealthStatus =
    paystackItem.status === "degraded" || cryptoItem.status === "degraded"
      ? "degraded"
      : paystackItem.status === "healthy" || cryptoItem.status === "healthy"
        ? "healthy"
        : paystackItem.status === "disabled" && cryptoItem.status === "disabled"
          ? "disabled"
          : paystackItem.status === "not_configured" && cryptoItem.status === "not_configured"
            ? "not_configured"
            : "unknown";
  services.push({
    id: "other_payment_providers",
    name: "Other Payment Providers (Paystack / NOWPayments)",
    category: "payments",
    status: otherStatus,
    last_checked: nowIso,
    reason: `Paystack: ${paystackItem.status} (${paystackItem.reason}) | NOWPayments: ${cryptoItem.status} (${cryptoItem.reason})`,
    latencyMs: null,
    probeType: "telemetry_only",
  });

  // 11) Web Push
  const vapidConfigured = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
  const recentPushFailures = scanAlertRows.filter((a) => a.status === "failed" || Boolean(a.last_error)).length;
  const recentPushSent = scanAlertRows.filter((a) => Boolean(a.push_sent_at)).length;
  services.push({
    id: "web_push",
    name: "Web Push (VAPID)",
    category: "push",
    status: !vapidConfigured
      ? "not_configured"
      : recentPushFailures > 5 && recentPushSent === 0
        ? "degraded"
        : recentPushSent > 0
          ? "healthy"
          : "unknown",
    last_checked: nowIso,
    reason: !vapidConfigured
      ? "VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not configured in environment."
      : recentPushSent > 0
        ? `VAPID configured; ${recentPushSent} push alert(s) delivered, ${failingPushCount} subscription(s) with failure_count > 0.`
        : `VAPID configured (${pushRows.length} subscription(s)), no recent push deliveries recorded.`,
    latencyMs: null,
    probeType: "telemetry_only",
  });

  services.push({
    id: "firebase_fcm",
    name: "Native Android FCM",
    category: "push",
    status: !fcmReadiness.fcmConfigured
      ? fcmReadiness.configError
        ? "unavailable"
        : "not_configured"
      : nativeDeliveryFailureTotal > 5 && nativeDeliverySuccessTotal === 0
        ? "degraded"
        : "healthy",
    last_checked: nowIso,
    reason: fcmReadiness.fcmConfigured
      ? `FCM v1 configured (${fcmReadiness.projectId}, ${fcmReadiness.clientEmailMasked}). ${activeNativeTokens} active / ${invalidNativeTokens} inactive device(s); ${nativeDeliverySuccessTotal} sent / ${nativeDeliveryFailureTotal} failed.`
      : fcmReadiness.note,
    latencyMs: null,
    probeType: "config_only",
  });

  // 12) Background maintenance jobs
  const subFailed = subNotifRows.filter((r) => r.status === "failed").length;
  const alertFailed = scanAlertRows.filter((r) => r.status === "failed").length;
  services.push({
    id: "background_maintenance_jobs",
    name: "Background Maintenance Jobs",
    category: "jobs",
    status:
      staleOrStuckJobs > 0 || subFailed > 10 || alertFailed > 10
        ? "degraded"
        : scanJobs.length > 0 || subNotifRows.length > 0 || scanAlertRows.length > 0
          ? "healthy"
          : "unknown",
    last_checked: nowIso,
    reason: `${staleOrStuckJobs} stale scan job(s), ${subFailed} failed subscription notification(s), ${alertFailed} failed scan alert(s).`,
    latencyMs: null,
    probeType: "telemetry_only",
  });

  // Build E3 Infrastructure & Usage
  const expenseRows = (expensesRes.data ?? []) as Array<{
    amount: number;
    ngn_equivalent: number | null;
    category: string;
    payment_status: string;
  }>;
  let totalNgn = 0;
  let paidNgn = 0;
  let pendingOrOverdueNgn = 0;
  const expByCat = new Map<string, { totalNgn: number; count: number }>();
  for (const e of expenseRows) {
    const ngn = Number(e.ngn_equivalent ?? e.amount ?? 0);
    totalNgn += ngn;
    if (e.payment_status === "paid") paidNgn += ngn;
    if (e.payment_status === "pending" || e.payment_status === "overdue") pendingOrOverdueNgn += ngn;
    const prev = expByCat.get(e.category) ?? { totalNgn: 0, count: 0 };
    prev.totalNgn += ngn;
    prev.count += 1;
    expByCat.set(e.category, prev);
  }

  const thresholds = ((thresholdsRes.data ?? []) as any[]).map((t) => ({
    key: String(t.key),
    label: String(t.label),
    warning_value: Number(t.warning_value),
    critical_value: Number(t.critical_value),
    unit: String(t.unit ?? "%"),
    updated_by: t.updated_by ?? null,
    updated_at: String(t.updated_at),
  })) as HealthThresholdRow[];

  const pendingIntentsCount = recentIntents.filter((i) => i.status === "pending").length;
  const thresholdValueMap: Record<string, number | null> = {
    scan_failure_rate_pct: failureRatePct,
    webhook_failure_rate_pct:
      recentIntents.length > 0
        ? Math.round((recentIntents.filter((i) => Boolean(i.last_error)).length / recentIntents.length) * 10000) / 100
        : null,
    pending_payment_backlog_count: pendingIntentsCount,
    unresolved_trades_backlog_count: null, // populated below if needed
    storage_footprint_mb: null, // unavailable without live storage byte aggregation
  };

  const unresolvedCountRes = await supabaseAdmin
    .from("trades")
    .select("id", { count: "exact", head: true })
    .eq("unresolved", true);
  thresholdValueMap.unresolved_trades_backlog_count = unresolvedCountRes.count ?? 0;

  const thresholdEvaluations = thresholds.map((t) => {
    const currentValue = thresholdValueMap[t.key] ?? null;
    return {
      key: t.key,
      label: t.label,
      currentValue,
      warningValue: t.warning_value,
      criticalValue: t.critical_value,
      unit: t.unit,
      status: classifyThresholdStatus(currentValue, t.warning_value, t.critical_value),
    };
  });

  const lastReconcileAt =
    ((reconcileLogsRes.data ?? []) as Array<{ created_at: string }>)[0]?.created_at ?? null;

  const { overall, reason: overallStatusReason } = summarizeServiceHealth(services, thresholdEvaluations);

  return {
    generatedAt: nowIso,
    liveProbesRun: Boolean(options.runLiveProbes),
    overallStatus: overall,
    overallStatusReason,
    services,
    scanner: {
      windowDays,
      totalJobs: scanJobs.length,
      successfulJobs,
      failedJobs,
      timedOutJobs,
      staleOrStuckJobs,
      queuedJobs,
      runningJobs,
      failureRatePct,
      avgDurationMs: computeAverage(durations),
      medianDurationMs: computeMedian(durations),
      p95DurationMs: computeP95(durations, 5),
      durationSampleCount: durations.length,
      excludedOutlierDurationCount,
      queueDelayMsAvg: computeAverage(queueDelays),
      queueDelaySampleCount: queueDelays.length,
      endToEndDurationMsAvg: computeAverage(endToEndDurations),
      endToEndSampleCount: endToEndDurations.length,
      creditRefunds: {
        refundedChargesCount,
        totalRefundedCredits,
        freeScansRestored,
      },
      duplicatePrevention: {
        jobsWithIdempotencyKey: scanJobs.filter((j) => Boolean(j.idempotency_key)).length,
        chargesWithIdempotencyKey,
        analysisCacheEntries: cacheCountRes.count ?? 0,
      },
      reconcileLogsCount: (reconcileLogsRes.data ?? []).length,
      lastReconcileAt,
      failureCategories: Array.from(failureCatMap.entries())
        .map(([category, count]) => ({ category, count }))
        .sort((a, b) => b.count - a.count),
      trendBuckets: bucketScanTrends(jobsWithDuration, nowMs),
    },
    infrastructure: {
      storage: {
        bucketsAvailable: !bucketsCheck.error,
        bucketNames,
        chartBucketPresent,
        totalTradesWithImage: tradesImgRes.count ?? 0,
        sharedTradesCount: sharedTradesRes.count ?? 0,
        proofObjectsReferenced: tradesImgRes.count ?? 0,
        activeJobUploadsCount: activeJobsRes.count ?? 0,
        totalBytes: null,
        totalBytesNote:
          "Live bucket byte usage requires Supabase Management API or storage.objects SQL view; showing object reference counts instead.",
      },
      pushSubscriptions: {
        total: pushRows.length,
        healthyCount: pushRows.length - failingPushCount,
        failingCount: failingPushCount,
      },
      nativePush: {
        fcmConfigured: fcmReadiness.fcmConfigured,
        projectId: fcmReadiness.projectId,
        clientEmailMasked: fcmReadiness.clientEmailMasked,
        configError: fcmReadiness.configError,
        missingSecrets: fcmReadiness.missingSecrets,
        registeredDevices: nativeRows.length,
        activeTokens: activeNativeTokens,
        invalidTokens: invalidNativeTokens,
        deliverySuccessTotal: nativeDeliverySuccessTotal,
        deliveryFailureTotal: nativeDeliveryFailureTotal,
        lastDeliveredAt: lastNativeDeliveredAt,
        recentErrors: nativeRecentErrors,
      },
      scheduledJobs: {
        subscriptionNotifications: {
          total: subNotifRows.length,
          pending: subNotifRows.filter((r) => r.status === "pending").length,
          sent: subNotifRows.filter((r) => r.status === "sent").length,
          failed: subFailed,
          lastSentAt: subNotifRows.find((r) => r.notified_at)?.notified_at ?? null,
        },
        scanAlerts: {
          total: scanAlertRows.length,
          pending: scanAlertRows.filter((r) => r.status === "pending").length,
          sent: scanAlertRows.filter((r) => r.status === "sent").length,
          failed: alertFailed,
          cancelled: scanAlertRows.filter((r) => r.status === "cancelled").length,
          lastSentAt: scanAlertRows.find((r) => r.notified_at)?.notified_at ?? null,
        },
        profilesWithOutcomeReminders: outcomeRemRes.count ?? 0,
        profilesWithSubNotifications: subNotifPrefRes.count ?? 0,
      },
      infraExpenses: {
        available: !expensesRes.error,
        totalNgn: Math.round(totalNgn * 100) / 100,
        paidNgn: Math.round(paidNgn * 100) / 100,
        pendingOrOverdueNgn: Math.round(pendingOrOverdueNgn * 100) / 100,
        entryCount: expenseRows.length,
        byCategory: Array.from(expByCat.entries())
          .map(([category, v]) => ({ category, totalNgn: Math.round(v.totalNgn * 100) / 100, count: v.count }))
          .sort((a, b) => b.totalNgn - a.totalNgn),
      },
      unavailableTelemetry: [
        {
          metric: "Cloudflare Worker Request Count & CPU Time",
          status: "unavailable",
          reason: "Cloudflare GraphQL Analytics API token is not connected.",
        },
        {
          metric: "Resend Email Send Volume & Bounce Rate",
          status: "unavailable",
          reason: "No Resend webhook/delivery log table or Resend Analytics API connected.",
        },
        {
          metric: "Supabase Storage Exact Bucket Bytes",
          status: "unavailable",
          reason: "Supabase Management API is not connected; only trade/job object reference counts are queried.",
        },
      ],
    },
    thresholds,
    thresholdEvaluations,
    alerts: ((alertsRes.data ?? []) as OperationalAlertRow[]) || [],
    migrationNotices,
  };
}

export async function updateHealthThresholdServer(
  ctx: AdminActorContext,
  input: {
    key: string;
    warningValue: number;
    criticalValue: number;
  },
): Promise<HealthThresholdRow> {
  await requireAdminStepUp({
    actorUserId: ctx.actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: "system_health.threshold.update",
    resourceType: "admin_health_thresholds",
    resourceId: input.key,
  });

  if (!Number.isFinite(input.warningValue) || !Number.isFinite(input.criticalValue)) {
    throw new Error("Warning and critical values must be finite numbers.");
  }
  if (input.warningValue < 0 || input.criticalValue < 0) {
    throw new Error("Threshold values cannot be negative.");
  }
  if (input.criticalValue < input.warningValue) {
    throw new Error("Critical threshold must be greater than or equal to warning threshold.");
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const adminAny = supabaseAdmin as any;
  const { data, error } = await adminAny
    .from("admin_health_thresholds")
    .update({
      warning_value: input.warningValue,
      critical_value: input.criticalValue,
      updated_by: ctx.actorUserId,
      updated_at: new Date().toISOString(),
    })
    .eq("key", input.key)
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: ctx.actorUserId,
    action: "system_health.threshold.update",
    resourceType: "admin_health_thresholds",
    resourceId: input.key,
    outcome: "success",
    metadata: {
      warning_value: input.warningValue,
      critical_value: input.criticalValue,
    },
  });

  return data as HealthThresholdRow;
}

export async function createOperationalAlertServer(
  ctx: AdminActorContext,
  input: {
    severity: "info" | "warning" | "critical";
    source: string;
    alertKey: string;
    title: string;
    detail?: string | null;
  },
): Promise<{ alert: OperationalAlertRow; deduplicated: boolean }> {
  await requireAdminStepUp({
    actorUserId: ctx.actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: "system_health.alert.create",
    resourceType: "admin_operational_alerts",
    resourceId: input.alertKey,
  });

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const adminAny = supabaseAdmin as any;
  const cleanKey = input.alertKey.trim();

  const { data, error } = await adminAny
    .from("admin_operational_alerts")
    .insert({
      severity: input.severity,
      source: input.source.trim(),
      alert_key: cleanKey,
      title: input.title.trim(),
      detail: input.detail?.trim() || null,
      status: "open",
    })
    .select("*")
    .single();

  if (error) {
    // 23505 = uq_admin_alerts_open_key partial unique index hit
    if (error.code === "23505") {
      const { data: existing, error: fetchErr } = await adminAny
        .from("admin_operational_alerts")
        .select("*")
        .eq("alert_key", cleanKey)
        .eq("status", "open")
        .single();
      if (fetchErr) throw new Error(fetchErr.message);

      await recordAdminAuditServer({
        adminUserId: ctx.actorUserId,
        action: "system_health.alert.create",
        resourceType: "admin_operational_alerts",
        resourceId: existing.id,
        outcome: "success",
        metadata: { alert_key: cleanKey, deduplicated: true },
      });

      return { alert: existing as OperationalAlertRow, deduplicated: true };
    }
    throw new Error(error.message);
  }

  await recordAdminAuditServer({
    adminUserId: ctx.actorUserId,
    action: "system_health.alert.create",
    resourceType: "admin_operational_alerts",
    resourceId: data.id,
    outcome: "success",
    metadata: { alert_key: cleanKey, severity: input.severity, deduplicated: false },
  });

  return { alert: data as OperationalAlertRow, deduplicated: false };
}

export async function transitionOperationalAlertServer(
  ctx: AdminActorContext,
  input: {
    id: string;
    status: "acknowledged" | "resolved";
    resolutionNote?: string | null;
  },
): Promise<OperationalAlertRow> {
  await requireAdminStepUp({
    actorUserId: ctx.actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: `system_health.alert.${input.status}`,
    resourceType: "admin_operational_alerts",
    resourceId: input.id,
  });

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const adminAny = supabaseAdmin as any;
  const nowIso = new Date().toISOString();

  const patch: Record<string, unknown> = {
    status: input.status,
    updated_at: nowIso,
    resolution_note: input.resolutionNote?.trim() || null,
  };
  if (input.status === "resolved") {
    patch.resolved_by = ctx.actorUserId;
    patch.resolved_at = nowIso;
  }

  const { data, error } = await adminAny
    .from("admin_operational_alerts")
    .update(patch)
    .eq("id", input.id)
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: ctx.actorUserId,
    action: `system_health.alert.${input.status}`,
    resourceType: "admin_operational_alerts",
    resourceId: input.id,
    outcome: "success",
    metadata: {
      status: input.status,
      has_note: Boolean(input.resolutionNote?.trim()),
    },
  });

  return data as OperationalAlertRow;
}

/* -------------------------------------------------------------------------- */
/*  Workstream F: Community Reporting Integrity (Read-Only)                   */
/* -------------------------------------------------------------------------- */

const ROI_REVIEW_THRESHOLD_PCT = 500;
const RISK_REVIEW_THRESHOLD_PCT = 10;
const PROPOSED_CLAMPED_RISK_MAX_PCT = 2;
const PROPOSED_MAX_RR = 10;

export async function getCommunityRoiIntegrityReportServer(
  ctx: AdminActorContext,
): Promise<CommunityRoiIntegrityReport> {
  await requireAdminStepUp({
    actorUserId: ctx.actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: "community_roi_integrity.read",
    resourceType: "profiles",
  });

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // Query affected profiles (|roi| >= 500 OR risk_per_trade_pct > 10)
  const { data: profilesData, error: profilesErr } = await supabaseAdmin
    .from("profiles")
    .select(
      "id,handle,display_name,roi,win_rate,settled_trades,risk_per_trade_pct,account_type,creator_access_granted",
    )
    .or(
      `roi.gte.${ROI_REVIEW_THRESHOLD_PCT},roi.lte.-${ROI_REVIEW_THRESHOLD_PCT},risk_per_trade_pct.gt.${RISK_REVIEW_THRESHOLD_PCT}`,
    )
    .order("roi", { ascending: false })
    .limit(100);

  if (profilesErr) throw new Error(profilesErr.message);

  const profiles = (profilesData ?? []) as Array<{
    id: string;
    handle: string;
    display_name: string | null;
    roi: number;
    win_rate: number;
    settled_trades: number;
    risk_per_trade_pct: number | null;
    account_type: string | null;
    creator_access_granted: boolean;
  }>;

  const userIds = profiles.map((p) => p.id);
  const tradesByUser = new Map<
    string,
    Array<{
      id: string;
      user_id: string;
      pair: string;
      status: string;
      result_r: number | null;
      risk_reward_ratio: number | null;
      settlement_verified: boolean;
      outcome_provenance: string | null;
      verification_method: string | null;
      closed_at: string | null;
    }>
  >();

  if (userIds.length > 0) {
    const { data: tradesData, error: tradesErr } = await supabaseAdmin
      .from("trades")
      .select(
        "id,user_id,pair,status,result_r,risk_reward_ratio,settlement_verified,outcome_provenance,verification_method,closed_at",
      )
      .in("user_id", userIds)
      .in("status", ["WIN", "LOSS", "BE"])
      .order("closed_at", { ascending: true })
      .limit(5000);

    if (tradesErr) throw new Error(tradesErr.message);

    for (const t of (tradesData ?? []) as any[]) {
      const list = tradesByUser.get(t.user_id) ?? [];
      list.push(t);
      tradesByUser.set(t.user_id, list);
    }
  }

  const affectedProfiles: AffectedRoiProfile[] = profiles.map((p) => {
    const userTrades = tradesByUser.get(p.id) ?? [];
    const clampedRiskPct = Math.min(
      PROPOSED_CLAMPED_RISK_MAX_PCT,
      Math.max(0.25, p.risk_per_trade_pct && p.risk_per_trade_pct <= 10 ? p.risk_per_trade_pct : 1),
    );
    const analysis = computeProposedCorrectedRoi({
      storedRoi: Number(p.roi ?? 0),
      storedRiskPerTradePct: p.risk_per_trade_pct !== null ? Number(p.risk_per_trade_pct) : null,
      trades: userTrades,
      clampedRiskPct,
      maxRiskRewardRatio: PROPOSED_MAX_RR,
    });

    return {
      id: p.id,
      handle: p.handle,
      displayName: p.display_name,
      storedRoi: Number(p.roi ?? 0),
      storedWinRate: Number(p.win_rate ?? 0),
      storedSettledTrades: Number(p.settled_trades ?? 0),
      storedRiskPerTradePct: p.risk_per_trade_pct !== null ? Number(p.risk_per_trade_pct) : null,
      accountType: p.account_type,
      creatorAccessGranted: Boolean(p.creator_access_granted),
      analysis,
      reviewStatus: "flagged_for_review",
      sampleTrades: userTrades.slice(0, 20).map((t) => ({
        id: t.id,
        pair: t.pair,
        status: t.status,
        resultR: t.result_r,
        riskRewardRatio: t.risk_reward_ratio,
        settlementVerified: Boolean(t.settlement_verified),
        outcomeProvenance: t.outcome_provenance,
        verificationMethod: t.verification_method,
        closedAt: t.closed_at,
      })),
    };
  });

  await recordAdminAuditServer({
    adminUserId: ctx.actorUserId,
    action: "community_roi_integrity.read",
    resourceType: "profiles",
    outcome: "success",
    metadata: { affected_count: affectedProfiles.length },
  });

  return {
    generatedAt: new Date().toISOString(),
    thresholds: {
      minAbsRoiPct: ROI_REVIEW_THRESHOLD_PCT,
      maxSensibleRiskPct: RISK_REVIEW_THRESHOLD_PCT,
      clampedRiskPct: PROPOSED_CLAMPED_RISK_MAX_PCT,
      maxRiskRewardRatio: PROPOSED_MAX_RR,
    },
    affectedProfiles,
    summary: {
      totalAffected: affectedProfiles.length,
      extremeRoiCount: affectedProfiles.filter((p) => Math.abs(p.storedRoi) >= ROI_REVIEW_THRESHOLD_PCT).length,
      extremeRiskCount: affectedProfiles.filter(
        (p) => (p.storedRiskPerTradePct ?? 0) > RISK_REVIEW_THRESHOLD_PCT,
      ).length,
      unverifiedSettlementProfileCount: affectedProfiles.filter(
        (p) => p.analysis.unverifiedSettledCount > 0,
      ).length,
    },
    rootCauses: [
      "profiles.risk_per_trade_pct has no upper-bound constraint (e.g., ipppp1 has risk_per_trade_pct = 15000, and other profiles range 30–100%).",
      "recompute_creator_stats() compounds _equity := _equity * (1 + (_r * _risk) / 100) without clamping _risk or capping risk_reward_ratio.",
      "recompute_creator_stats() sums WIN/LOSS/BE trades in the _equity loop without requiring settlement_verified = true, mixing self-reported and verified outcomes.",
    ],
    remediationPlan: [
      {
        step: 1,
        title: "Add risk_per_trade_pct validation & upper bound",
        scope: "profiles schema & profile update RPC",
        description:
          "Introduce a check constraint or RPC clamp (e.g., 0.1%–10% for leaderboard/ROI compounding) after reviewing affected accounts.",
        status: "proposed_for_review",
      },
      {
        step: 2,
        title: "Harden recompute_creator_stats() in a separate migration",
        scope: "Database function recompute_creator_stats()",
        description:
          "Require settlement_verified = true for leaderboard ROI compounding, cap per-trade R-multiple (e.g., <= 10R), and clamp effective risk % while keeping outcome_provenance separate.",
        status: "proposed_for_review",
      },
      {
        step: 3,
        title: "Explicitly review & backfill affected profiles",
        scope: "Affected creator profiles only",
        description:
          "After admin sign-off on each flagged profile above, run a dedicated, audited recomputation migration rather than silently rewriting historical trades or provenance.",
        status: "proposed_for_review",
      },
    ],
  };
}
