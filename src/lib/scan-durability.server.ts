/**
 * Durable Background AI Scan Foundation & Queues Cost Diagnostics (C14).
 *
 * CRITICAL PROTECTION: Does NOT modify Master Prompt v39.0, AI models,
 * trading intelligence, scoring/gates, SL/TP/lot sizing, or pricing.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireAdminStepUp } from "@/lib/admin-security.server";

export const DEFAULT_SCAN_LEASE_MS = 180_000;
export const PERSIST_AND_REFUND_RESERVE_MS = 15_000;
export const DETECTION_MAX_BUDGET_MS = 28_000;
export const GRADING_MAX_BUDGET_MS = 115_000;
export const REPAIR_MAX_BUDGET_MS = 40_000;
export const REPAIR_MIN_REMAINING_MS = 12_000;
export const GRADING_MIN_RESERVE_FOR_EXTRACTION_MS = 45_000;

export type ScanExecutionBudget = {
  scanStartedMs: number;
  leaseMs: number;
  reserveMs: number;
  leaseExpiresAtMs: number;
  aiDeadlineMs: number;
  remainingAiMs: () => number;
  remainingLeaseMs: () => number;
  hasPersistenceReserve: () => boolean;
  allocateExtractionBudgetMs: () => number;
  allocateGradingBudgetMs: () => number;
  allocateRepairBudgetMs: () => number;
};

/**
 * Single end-to-end execution budget aligned below STALE_RUNNING_JOB_MS (210s)
 * and matching claim_scan_job's 180s lease while reserving 15s for trade persistence or refund.
 */
export function createScanExecutionBudget(opts?: {
  scanStartedMs?: number;
  leaseMs?: number;
  reserveMs?: number;
  now?: () => number;
}): ScanExecutionBudget {
  const now = opts?.now ?? Date.now;
  const scanStartedMs = opts?.scanStartedMs ?? now();
  const leaseMs = Math.max(30_000, opts?.leaseMs ?? DEFAULT_SCAN_LEASE_MS);
  const reserveMs = Math.min(Math.floor(leaseMs / 3), Math.max(5_000, opts?.reserveMs ?? PERSIST_AND_REFUND_RESERVE_MS));
  const leaseExpiresAtMs = scanStartedMs + leaseMs;
  const aiDeadlineMs = leaseExpiresAtMs - reserveMs;

  const remainingAiMs = () => Math.max(0, aiDeadlineMs - now());
  const remainingLeaseMs = () => Math.max(0, leaseExpiresAtMs - now());

  return {
    scanStartedMs,
    leaseMs,
    reserveMs,
    leaseExpiresAtMs,
    aiDeadlineMs,
    remainingAiMs,
    remainingLeaseMs,
    hasPersistenceReserve: () => now() < leaseExpiresAtMs,
    allocateExtractionBudgetMs: () => {
      const usableForExtract = remainingAiMs() - GRADING_MIN_RESERVE_FOR_EXTRACTION_MS;
      if (usableForExtract < 2_000) return 0;
      return Math.min(DETECTION_MAX_BUDGET_MS, usableForExtract);
    },
    allocateGradingBudgetMs: () => Math.min(GRADING_MAX_BUDGET_MS, remainingAiMs()),
    allocateRepairBudgetMs: () => {
      const rem = remainingAiMs();
      if (rem < REPAIR_MIN_REMAINING_MS) return 0;
      return Math.min(REPAIR_MAX_BUDGET_MS, rem);
    },
  };
}

export function computeScanLeaseExpiryIso(nowMs = Date.now(), leaseMs = DEFAULT_SCAN_LEASE_MS): string {
  return new Date(nowMs + Math.max(15_000, leaseMs)).toISOString();
}

export function isScanLeaseExpired(
  leaseExpiresAt: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!leaseExpiresAt) return false;
  const ts = Date.parse(leaseExpiresAt);
  return Number.isFinite(ts) && ts < nowMs;
}

export function classifyScanExecutionFailure(input: {
  errorCode?: string | null;
  errorMessage?: string | null;
  attemptCount: number;
  maxAttempts?: number;
  nowMs?: number;
}): {
  category: "timeout" | "ai_overloaded" | "network_transient" | "permanent_validation";
  retryable: boolean;
  nextRetryAt: string | null;
} {
  const raw = `${input.errorCode ?? ""} ${input.errorMessage ?? ""}`.toLowerCase();
  const maxAttempts = Math.max(1, Math.min(5, input.maxAttempts ?? 3));
  const nowMs = input.nowMs ?? Date.now();

  let category: "timeout" | "ai_overloaded" | "network_transient" | "permanent_validation" =
    "permanent_validation";
  if (/timeout|timed_out|deadline|abort/.test(raw)) category = "timeout";
  else if (/overload|429|rate_limit|resource_exhausted/.test(raw)) category = "ai_overloaded";
  else if (/5\d\d|network|fetch failed|econnreset|etimedout/.test(raw)) category = "network_transient";

  const retryable = category !== "permanent_validation" && input.attemptCount < maxAttempts;
  const backoffSec = Math.min(120, 10 * Math.pow(2, Math.max(0, input.attemptCount - 1)));
  return {
    category,
    retryable,
    nextRetryAt: retryable ? new Date(nowMs + backoffSec * 1000).toISOString() : null,
  };
}

/**
 * Saved-result precedence rule:
 * Once a trade analysis is persisted (`trade_id != null` or status is `done`/`completed`/`succeeded`),
 * refund recovery MUST be blocked so late downstream notification/referral/heartbeat errors
 * never grant free duplicate refunds on top of a valid delivered analysis.
 */
export function shouldSuppressRefundBecauseResultPersisted(job: {
  status: string;
  trade_id?: string | null;
}): boolean {
  const st = (job.status || "").trim().toLowerCase();
  if (st === "done" || st === "completed" || st === "succeeded") return true;
  if (job.trade_id && job.trade_id.trim().length > 0) return true;
  return false;
}

export function estimateCloudflareQueuesCostUsd(monthlyScanJobs: number): {
  monthlyScanJobs: number;
  estimatedQueueOperations: number;
  workersPaidBaseUsd: number;
  estimatedOverageUsd: number;
  totalEstimatedUsd: number;
  prerequisites: string[];
} {
  // Each queued scan consumes roughly ~3 queue operations (produce + consume + ack/retry).
  const estimatedQueueOperations = Math.max(0, Math.round(monthlyScanJobs)) * 3;
  const includedMonthlyOps = 1_000_000;
  const billableMillions = Math.max(0, (estimatedQueueOperations - includedMonthlyOps) / 1_000_000);
  const estimatedOverageUsd = Math.round(billableMillions * 0.4 * 100) / 100;
  const workersPaidBaseUsd = 5;
  return {
    monthlyScanJobs,
    estimatedQueueOperations,
    workersPaidBaseUsd,
    estimatedOverageUsd,
    totalEstimatedUsd: Math.round((workersPaidBaseUsd + estimatedOverageUsd) * 100) / 100,
    prerequisites: [
      "Cloudflare Workers Paid plan ($5/month includes 1,000,000 queue operations).",
      "Add [[queues.producers]] and [[queues.consumers]] bindings in wrangler.jsonc once activated.",
      "Apply migration 0029 durability columns (`lease_expires_at`, `last_heartbeat_at`, `attempt_count`, `next_retry_at`).",
    ],
  };
}

export async function getScanDurabilityDiagnosticsServer(input: {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
}): Promise<{
  recent14dJobs: number;
  recent14dDone: number;
  recent14dErrors: number;
  activeOrExpiredLeases: number;
  savedResultRefundGuards: number;
  costEstimateForCurrentVolume: ReturnType<typeof estimateCloudflareQueuesCostUsd>;
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_scan_durability.read",
    resourceType: "scan_jobs",
  });

  const sinceIso = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await supabaseAdmin
    .from("scan_jobs")
    .select("id,status,trade_id,created_at,finished_at")
    .gte("created_at", sinceIso)
    .limit(2000);

  const rows = (data ?? []) as Array<{
    id: string;
    status: string;
    trade_id: string | null;
    created_at: string;
    finished_at: string | null;
  }>;

  const recent14dDone = rows.filter((r) =>
    ["done", "succeeded", "completed"].includes((r.status || "").toLowerCase()),
  ).length;
  const recent14dErrors = rows.filter((r) =>
    ["error", "failed", "timed_out"].includes((r.status || "").toLowerCase()),
  ).length;
  const savedResultRefundGuards = rows.filter((r) =>
    shouldSuppressRefundBecauseResultPersisted(r),
  ).length;

  const projectedMonthlyScans = Math.round((rows.length / 14) * 30);

  return {
    recent14dJobs: rows.length,
    recent14dDone,
    recent14dErrors,
    activeOrExpiredLeases: rows.filter((r) =>
      ["queued", "running"].includes((r.status || "").toLowerCase()),
    ).length,
    savedResultRefundGuards,
    costEstimateForCurrentVolume: estimateCloudflareQueuesCostUsd(projectedMonthlyScans),
  };
}

export type ScanAttemptStage = "extract" | "grade" | "repair";
export type ScanAttemptClassification =
  | "ok"
  | "overload"
  | "rate_limit"
  | "timeout"
  | "auth_or_quota"
  | "error";

export type ScanAttemptTelemetryEntry = {
  stage: ScanAttemptStage;
  model: string;
  attempt: number;
  http_status: number;
  duration_ms: number;
  fallback_used: boolean;
  classification: ScanAttemptClassification;
};

const VALID_STAGES = new Set<ScanAttemptStage>(["extract", "grade", "repair"]);
const VALID_CLASSES = new Set<ScanAttemptClassification>([
  "ok",
  "overload",
  "rate_limit",
  "timeout",
  "auth_or_quota",
  "error",
]);

/** Strips any unexpected fields so no prompts, images, balances, positions, or user PII enter telemetry. */
export function sanitizeScanAttemptTelemetry(
  entries: readonly Partial<ScanAttemptTelemetryEntry>[],
): ScanAttemptTelemetryEntry[] {
  return entries.slice(0, 30).map((e) => ({
    stage: VALID_STAGES.has(e.stage as ScanAttemptStage) ? (e.stage as ScanAttemptStage) : "grade",
    model: String(e.model ?? "unknown").slice(0, 64),
    attempt: Math.max(1, Math.min(20, Math.round(Number(e.attempt ?? 1) || 1))),
    http_status: Math.max(0, Math.min(599, Math.round(Number(e.http_status ?? 0) || 0))),
    duration_ms: Math.max(0, Math.min(600_000, Math.round(Number(e.duration_ms ?? 0) || 0))),
    fallback_used: Boolean(e.fallback_used),
    classification: VALID_CLASSES.has(e.classification as ScanAttemptClassification)
      ? (e.classification as ScanAttemptClassification)
      : "error",
  }));
}

export async function persistScanJobTelemetry(args: {
  supabaseAdmin: any;
  scanJobId: string | null;
  actorCohort: "customer" | "admin_or_owner";
  finalStatus: "done" | "error";
  errorCode: string | null;
  respondingModel: string | null;
  fallbackUsed: boolean;
  overloadDetected: boolean;
  totalDurationMs: number;
  attempts: readonly Partial<ScanAttemptTelemetryEntry>[];
}): Promise<boolean> {
  try {
    const cleanAttempts = sanitizeScanAttemptTelemetry(args.attempts);
    const { error } = await args.supabaseAdmin.from("scan_job_telemetry").insert({
      scan_job_id: args.scanJobId ?? null,
      actor_cohort: args.actorCohort === "admin_or_owner" ? "admin_or_owner" : "customer",
      final_status: args.finalStatus === "done" ? "done" : "error",
      error_code: args.errorCode ? String(args.errorCode).slice(0, 64) : null,
      responding_model: args.respondingModel ? String(args.respondingModel).slice(0, 64) : null,
      fallback_used: Boolean(args.fallbackUsed),
      overload_detected: Boolean(args.overloadDetected),
      total_duration_ms: Math.max(0, Math.round(args.totalDurationMs || 0)),
      attempts: cleanAttempts,
    });
    if (error) {
      if (
        error.code === "42P01" ||
        error.code === "PGRST205" ||
        /scan_job_telemetry|schema cache/i.test(error.message ?? "")
      ) {
        return false;
      }
      console.error("[telemetry] scan_job_telemetry insert failed:", error.message);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function getAdminScanTelemetryServer(input: {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
  hours?: number;
}): Promise<{
  totalRuns: number;
  customerRuns: { total: number; done: number; error: number; overloaded: number };
  adminRuns: { total: number; done: number; error: number; overloaded: number };
  http503Attempts: number;
  http429Attempts: number;
  timeoutAttempts: number;
  fallbackCompletions: number;
  modelCounts: Record<string, number>;
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_scan_telemetry.read",
    resourceType: "scan_job_telemetry",
  });

  const hours = Math.max(1, Math.min(24 * 30, Math.round(input.hours ?? 24)));
  const sinceIso = new Date(Date.now() - hours * 3600_000).toISOString();
  const { data } = await (supabaseAdmin as any)
    .from("scan_job_telemetry")
    .select("actor_cohort,final_status,responding_model,fallback_used,overload_detected,attempts")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(5000);

  const rows = ((data ?? []) as unknown) as Array<{
    actor_cohort: string;
    final_status: string;
    responding_model: string | null;
    fallback_used: boolean;
    overload_detected: boolean;
    attempts: ScanAttemptTelemetryEntry[] | null;
  }>;

  const customerRuns = { total: 0, done: 0, error: 0, overloaded: 0 };
  const adminRuns = { total: 0, done: 0, error: 0, overloaded: 0 };
  const modelCounts: Record<string, number> = {};
  let http503Attempts = 0;
  let http429Attempts = 0;
  let timeoutAttempts = 0;
  let fallbackCompletions = 0;

  for (const r of rows) {
    const bucket = r.actor_cohort === "admin_or_owner" ? adminRuns : customerRuns;
    bucket.total += 1;
    if (r.final_status === "done") bucket.done += 1;
    else bucket.error += 1;
    if (r.overload_detected) bucket.overloaded += 1;
    if (r.fallback_used && r.final_status === "done") fallbackCompletions += 1;
    const m = r.responding_model || "none";
    modelCounts[m] = (modelCounts[m] ?? 0) + 1;

    for (const a of Array.isArray(r.attempts) ? r.attempts : []) {
      if (a.http_status === 503) http503Attempts += 1;
      else if (a.http_status === 429) http429Attempts += 1;
      if (a.classification === "timeout") timeoutAttempts += 1;
    }
  }

  return {
    totalRuns: rows.length,
    customerRuns,
    adminRuns,
    http503Attempts,
    http429Attempts,
    timeoutAttempts,
    fallbackCompletions,
    modelCounts,
  };
}
