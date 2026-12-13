import type { ReportTradeOutcomeResult } from "@/lib/settlement.functions";
import type { OutcomePlatform, OutcomeReportAction, OutcomeTarget } from "@/lib/trade-outcomes";

export type EvidencePayload = {
  base64: string;
  mime: string;
};

export type CachedUploadedProof = {
  key: string;
  proofPath: string;
};

export type SubmitOutcomeResult =
  | {
      ok: true;
      recoveredFromCommit: boolean;
      result: Extract<ReportTradeOutcomeResult, { ok: true }>;
    }
  | {
      ok: false;
      reason: string;
      uploadedProof: CachedUploadedProof | null;
    };

export type SubmitOutcomeDeps = {
  uploadEvidence: (args: {
    tradeId: string;
    image_base64: string;
    image_mime: string;
  }) => Promise<{ ok: true; proof_path: string } | { ok: false; reason: string }>;
  reportOutcome: (args: {
    tradeId: string;
    action: OutcomeReportAction;
    note?: string;
    proof_path?: string;
    outcomeTarget?: OutcomeTarget;
    outcomePlatform?: OutcomePlatform;
  }) => Promise<ReportTradeOutcomeResult>;
  checkOutcomeStatus: (tradeId: string) => Promise<
    | {
        ok: true;
        is_final: boolean;
        execution_state: "OPEN" | "IN_TRADE";
        status: string;
        user_outcome: "WIN" | "LOSS" | "BE" | "VOID" | null;
        outcome_target: OutcomeTarget | null;
        outcome_platform: OutcomePlatform | null;
        outcome_provenance: "user_reported" | null;
        outcome_reported_at: string | null;
        settlement_proof_path: string | null;
        settlement_verified: false;
      }
    | { ok: false; reason: string }
  >;
  deleteAbandonedProof?: (args: { tradeId: string; proof_path: string }) => Promise<unknown>;
};

export function buildEvidenceCacheKey(tradeId: string, evidence: EvidencePayload): string {
  return `${tradeId}:${evidence.mime}:${evidence.base64.length}:${evidence.base64.slice(0, 64)}:${evidence.base64.slice(-32)}`;
}

/**
 * Coordinates optional proof upload + outcome submission with idempotent proof reuse
 * across retries and authoritative server-state checks after ambiguous failures.
 */
export async function submitTradeOutcomeWithRetry(
  params: {
    tradeId: string;
    action: OutcomeReportAction;
    note?: string;
    outcomeTarget?: OutcomeTarget | null;
    outcomePlatform?: OutcomePlatform | null;
    evidence?: EvidencePayload | null;
    cachedProof?: CachedUploadedProof | null;
    onUploadedProof?: (cached: CachedUploadedProof) => void;
  },
  deps: SubmitOutcomeDeps,
): Promise<SubmitOutcomeResult> {
  let activeCache = params.cachedProof ?? null;
  let uploadedThisAttemptPath: string | undefined = activeCache?.proofPath;

  if (params.evidence) {
    const key = buildEvidenceCacheKey(params.tradeId, params.evidence);
    if (activeCache?.key === key) {
      uploadedThisAttemptPath = activeCache.proofPath;
    } else {
      const up = await deps.uploadEvidence({
        tradeId: params.tradeId,
        image_base64: params.evidence.base64,
        image_mime: params.evidence.mime,
      });
      if (!up.ok) {
        return { ok: false, reason: up.reason, uploadedProof: activeCache };
      }
      activeCache = { key, proofPath: up.proof_path };
      uploadedThisAttemptPath = up.proof_path;
      params.onUploadedProof?.(activeCache);
    }
  } else {
    uploadedThisAttemptPath = undefined;
  }

  let reportErrMessage = "Could not record trade outcome.";
  try {
    const res = await deps.reportOutcome({
      tradeId: params.tradeId,
      action: params.action,
      note: params.note?.trim() || undefined,
      proof_path: uploadedThisAttemptPath,
      outcomeTarget: params.action === "WIN" ? params.outcomeTarget ?? undefined : undefined,
      outcomePlatform: params.outcomePlatform ?? undefined,
    });
    if (res.ok) {
      return { ok: true, recoveredFromCommit: false, result: res };
    }
    reportErrMessage = res.reason;
  } catch (err) {
    reportErrMessage = err instanceof Error ? err.message : "Network error while saving trade outcome.";
  }

  // Reconcile ambiguous network or already-settled errors against authoritative DB state before retrying or cleaning up.
  try {
    const statusRes = await deps.checkOutcomeStatus(params.tradeId);
    if (statusRes.ok && statusRes.is_final) {
      // Only remove an unused upload if this trade was finalized earlier WITHOUT this proof path.
      if (
        uploadedThisAttemptPath &&
        statusRes.settlement_proof_path !== uploadedThisAttemptPath &&
        deps.deleteAbandonedProof
      ) {
        await deps.deleteAbandonedProof({
          tradeId: params.tradeId,
          proof_path: uploadedThisAttemptPath,
        }).catch(() => undefined);
      }

      return {
        ok: true,
        recoveredFromCommit: true,
        result: {
          ok: true,
          trade_id: params.tradeId,
          execution_state: statusRes.execution_state,
          status: statusRes.status,
          user_outcome: statusRes.user_outcome,
          outcome_target: statusRes.outcome_target,
          outcome_platform: statusRes.outcome_platform,
          outcome_provenance: statusRes.outcome_provenance,
          outcome_reported_at: statusRes.outcome_reported_at,
          settlement_proof_path: statusRes.settlement_proof_path,
          settlement_verified: false,
        },
      };
    }
  } catch {
    // Authoritative check unavailable — retain activeCache so the next Confirm reuses the uploaded object.
  }

  return {
    ok: false,
    reason: reportErrMessage,
    uploadedProof: activeCache,
  };
}
