import { buildSavedScanResultFromTradeRow } from "@/lib/scan-lifecycle";
import { normalizePair } from "@/lib/scan-shared";

export const SAVED_TRADE_RECOVERY_SELECT =
  "id,user_id,market,pair,timeframe,trade_type,scan_mode,scanned_at,created_at,score,gates,gates_passed,invalidation_triggered,invalidation_reason,confidence_pct,trade_bias,risk_reward_ratio,risk_assessment,prop_firm_notes,overall_rationale,flags,entry,sl,tp,tp1,tp2,tp3,direction,pending_order_type,pending_entry,pending_sl,pending_tp,pending_lot_size,management_action,management_new_sl,management_reasoning,management_invalidation,management_next_check,open_position,detected_position,scan_audit,image_url";

/** Must stay strictly above `geminiChat` bounded budget (140s + 40s repair) and `claim_scan_job` 3-minute sweep. */
export const STALE_RUNNING_JOB_MS = 210_000;

export type RecoverableJobRow = {
  id: string;
  user_id?: string;
  status: string;
  result?: any;
  trade_id?: string | null;
  error_code?: string | null;
  input?: any;
  created_at?: string | null;
  started_at?: string | null;
};

export type ScanRecoveryResult =
  | {
      recovered: true;
      status: "done";
      trade_id: string;
      result: Record<string, any>;
      error_code: null;
      scanned_at: string | null;
    }
  | {
      recovered: true;
      status: "error";
      trade_id: null;
      result: null;
      error_code: "timeout";
      scanned_at: null;
    }
  | {
      recovered: false;
    };

/** Ensures an image-path fallback match cannot attach a different scan of the same chart. */
export function matchesScanJobInputsAndIdentity(
  trade: Record<string, any> | null | undefined,
  job: RecoverableJobRow,
): boolean {
  if (!trade) return false;
  const auditJobId =
    trade.scan_audit && typeof trade.scan_audit === "object"
      ? (trade.scan_audit as Record<string, any>).scan_job_id
      : null;
  if (typeof auditJobId === "string" && auditJobId.length > 0 && auditJobId !== job.id) {
    return false;
  }

  const inp = job.input && typeof job.input === "object" ? (job.input as Record<string, any>) : null;
  if (!inp) return true;

  if (typeof inp.pair === "string" && inp.pair.trim()) {
    const jobPair = normalizePair(inp.pair) || inp.pair.trim().toUpperCase();
    const tradePair =
      typeof trade.pair === "string"
        ? normalizePair(trade.pair) || trade.pair.trim().toUpperCase()
        : "";
    if (tradePair !== jobPair) return false;
  }
  if (typeof inp.timeframe === "string" && trade.timeframe !== inp.timeframe) return false;
  if (typeof inp.trade_type === "string" && trade.trade_type !== inp.trade_type) return false;
  if (typeof inp.scan_mode === "string") {
    const expectedMode = inp.scan_mode === "management" ? "management" : "entry";
    if (trade.scan_mode !== expectedMode) return false;
  }
  return true;
}

/**
 * Reconciles stranded `running` or falsely `timeout`-marked `scan_jobs` against
 * already-saved `trades` rows so completed scans survive post-trade Worker
 * interruptions or client disconnects without charging the user again.
 */
export async function recoverCompletedScanJob(args: {
  job: RecoverableJobRow;
  userId: string;
  nowMs?: number;
  findTradeByJobId: (jobId: string, userId: string) => Promise<Record<string, any> | null>;
  findTradeByImagePath: (
    imagePath: string,
    userId: string,
    createdAt?: string | null,
  ) => Promise<Record<string, any> | null>;
  persistReconciliation: (patch: {
    status: "done" | "error";
    trade_id: string | null;
    result: Record<string, any> | null;
    error_code: string | null;
  }) => Promise<void>;
}): Promise<ScanRecoveryResult> {
  const { job, userId } = args;
  const shouldInspectSavedTrade =
    job.status === "running" ||
    (job.status === "error" && job.error_code === "timeout" && !job.trade_id) ||
    (job.status === "done" && !job.trade_id);

  if (!shouldInspectSavedTrade) {
    return { recovered: false };
  }

  let matchedTrade = await args.findTradeByJobId(job.id, userId);
  if (!matchedTrade) {
    const imagePath =
      job.input && typeof job.input === "object" && typeof job.input.image_path === "string"
        ? job.input.image_path
        : null;
    if (imagePath) {
      const candidate = await args.findTradeByImagePath(imagePath, userId, job.created_at ?? null);
      if (matchesScanJobInputsAndIdentity(candidate, job)) {
        matchedTrade = candidate;
      }
    }
  }

  if (matchedTrade && matchedTrade.id) {
    const reconstructed =
      job.result && typeof job.result === "object"
        ? (job.result as Record<string, any>)
        : buildSavedScanResultFromTradeRow(matchedTrade);
    const scannedAt =
      (matchedTrade.scanned_at as string | null) ??
      (matchedTrade.created_at as string | null) ??
      null;

    await args
      .persistReconciliation({
        status: "done",
        trade_id: matchedTrade.id as string,
        result: reconstructed,
        error_code: null,
      })
      .catch(() => undefined);

    return {
      recovered: true,
      status: "done",
      trade_id: matchedTrade.id as string,
      result: reconstructed,
      error_code: null,
      scanned_at: scannedAt,
    };
  }

  if (job.status === "running" && job.started_at) {
    const startedMs = Date.parse(job.started_at);
    const nowMs = args.nowMs ?? Date.now();
    if (Number.isFinite(startedMs) && nowMs - startedMs > STALE_RUNNING_JOB_MS) {
      await args
        .persistReconciliation({
          status: "error",
          trade_id: null,
          result: null,
          error_code: "timeout",
        })
        .catch(() => undefined);
      return {
        recovered: true,
        status: "error",
        trade_id: null,
        result: null,
        error_code: "timeout",
        scanned_at: null,
      };
    }
  }

  return { recovered: false };
}

/** Builds Supabase lookup/reconciliation callbacks scoped strictly to the owning user. */
export async function recoverScanJobWithAdmin(
  job: RecoverableJobRow,
  userId: string,
): Promise<ScanRecoveryResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return recoverCompletedScanJob({
    job,
    userId,
    findTradeByJobId: async (jobId, uid) => {
      const { data } = await supabaseAdmin
        .from("trades")
        .select(SAVED_TRADE_RECOVERY_SELECT)
        .eq("user_id", uid)
        .filter("scan_audit->>scan_job_id", "eq", jobId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return (data as Record<string, any> | null) ?? null;
    },
    findTradeByImagePath: async (imagePath, uid, createdAt) => {
      const inp = job.input && typeof job.input === "object" ? (job.input as Record<string, any>) : {};
      let query = supabaseAdmin
        .from("trades")
        .select(SAVED_TRADE_RECOVERY_SELECT)
        .eq("user_id", uid)
        .eq("image_url", imagePath);
      if (typeof inp.pair === "string" && inp.pair.trim()) {
        query = query.eq("pair", normalizePair(inp.pair) || inp.pair.trim().toUpperCase());
      }
      if (typeof inp.timeframe === "string") {
        query = query.eq("timeframe", inp.timeframe);
      }
      if (typeof inp.trade_type === "string") {
        query = query.eq("trade_type", inp.trade_type);
      }
      if (typeof inp.scan_mode === "string") {
        query = query.eq("scan_mode", inp.scan_mode === "management" ? "management" : "entry");
      }
      if (createdAt) {
        query = query.gte("created_at", createdAt);
      }
      const { data } = await query
        .order("created_at", { ascending: false })
        .limit(5);
      const rows = (data as Record<string, any>[] | null) ?? [];
      return rows.find((row) => matchesScanJobInputsAndIdentity(row, job)) ?? null;
    },
    persistReconciliation: async (patch) => {
      let query = supabaseAdmin
        .from("scan_jobs")
        .update({
          status: patch.status,
          trade_id: patch.trade_id,
          result: patch.result,
          error_code: patch.error_code,
          finished_at: new Date().toISOString(),
        })
        .eq("id", job.id)
        .eq("user_id", userId);
      if (patch.status === "error") {
        query = query.eq("status", "running");
      }
      await query;
    },
  });
}
