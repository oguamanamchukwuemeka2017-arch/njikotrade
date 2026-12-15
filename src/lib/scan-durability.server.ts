/**
 * Durable Background AI Scan Foundation & Queues Cost Diagnostics (C14).
 *
 * CRITICAL PROTECTION: Does NOT modify Master Prompt v39.0, AI models,
 * trading intelligence, scoring/gates, SL/TP/lot sizing, or pricing.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireAdminStepUp } from "@/lib/admin-security.server";

export const DEFAULT_SCAN_LEASE_MS = 90_000;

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
