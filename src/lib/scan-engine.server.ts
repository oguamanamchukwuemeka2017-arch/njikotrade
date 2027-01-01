/**
 * Server-only AI grading engine. Shared by the synchronous scan server function
 * and the queued job worker so both paths behave identically.
 */
import {
  TRADE_TYPE_COSTS,
  WAIT_REVIEW_FEE,
  MANAGEMENT_SCAN_FEE,
  buildPositionKey,
  isActionableBias,
  evaluateFloating,
} from "@/lib/scan-shared";
import {
  binaryExpiryLabel,
  normalizeBinaryExpiryLabel,
  BINARY_MAX_INVEST_PCT,
  BINARY_RISK_NOTE,
  formatBinaryTimer,
  parseBinaryTimerMinutes,
  timeframeForBinaryTimer,
} from "@/lib/scan-shared";
import { estimateFloatingCash, normalizePair, pairCurrencies } from "@/lib/scan-shared";
import {
  AGGRESSIVE_CAP_FLAG,
  RISK_PROFILE_MULTIPLIER,
  resolveRiskProfile,
  type RiskProfile,
} from "@/lib/scan-shared";
import type { AnalyzeInputT } from "@/lib/scan-schemas";
import { tryParseJson } from "@/lib/json-utils";
import { geminiChat, GRADING_MODELS } from "@/lib/gemini-fetch.server";
import {
  createScanExecutionBudget,
  persistScanJobTelemetry,
  type ScanAttemptTelemetryEntry,
} from "@/lib/scan-durability.server";
import { localDayStart, scanTimeLocal, summarizeDailyRealizedLoss } from "@/lib/scan-prompt-input";
import {
  derivePendingRewardRatio,
  isNonActionableScanResult,
  parseRewardRatio,
} from "@/lib/result-display";
import {
  buildRiskAcknowledgementSpec,
  buildScanProfileContext,
  canAutoPostScanResult,
  enforceMandatoryConfirmationAndVerdictRules,
  extractBrokerPositionTicket,
  filterMatchingOpenPositionHistory,
  reconcilePostNormalizationScanResult,
  resolveLotSizingForScan,
} from "@/lib/scan-profile-context";
import {
  resolveInstrumentCurrencySpec,
  resolveSelfDerivedProfitToAccountRate,
} from "@/lib/currency-support";
import {
  buildAdditionalEntryExposureContext,
  computeCombinedExposureMetrics,
  applyOpenPositionAwarenessContract,
  buildPreviousMarketAssessmentContext,
  resolveVerifiedInstrumentSpec,
  reverifyChartPositionDetection,
  type RequestContext,
} from "@/lib/open-position-detection";
import { computeImageSha256, resolveVerifiedChartPositionDetection } from "@/lib/position-extraction.server";
import {
  buildManagementCoachAndExposureSummary,
  buildManagementInstruction,
  computePositionManagementMetrics,
  reconcilePositionManagementEntry,
} from "@/lib/trade-management";
import {
  isExecutionExplicitlyBlockedForBilling,
  repairScanSafety,
  safetyKeepsFullCharge,
} from "@/lib/scan-safety";
import { isOpenPositionAdvisoryResult } from "@/lib/open-position-detection";
import { buildReminderSourceSnapshot } from "@/lib/scan-reminders.server";


export type AnalyzeResult = {
  score?: number;
  gates?: Record<string, { pass?: boolean; passed?: boolean; detail?: string }>;
  gates_passed?: number;
  gates_total?: number;
  invalidation_triggered?: boolean;
  invalidation_reason?: string;
  confidence_pct?: number;
  trade_bias?: string;
  risk_reward_ratio?: number | string;
  risk_assessment?: string;
  prop_firm_notes?: string;
  overall_rationale?: string;
  flags?: any;
  next_scan_suggestion?: string;
  key_levels_watch?: string[] | string;
  no_entry_reason?: string | null;
  detected_pair?: string | null;
  detected_timeframe?: string | null;
  hard_block_triggered?: boolean;
  hard_block_reason?: string | null;
  active_model?: string | null;
  conditional_entry?: string | null;
  what_would_flip_it?: string | null;
  lot_size_recommendation?: string | null;
  youtube_hook?: string | null;
  alert_text?: string | null;
  entry?: number;
  stop_loss?: number;
  take_profit?: number;
  /** v24 multi-target + entry zone. `entry`/`take_profit` above are the bridge. */
  entry_zone_low?: number | null;
  entry_zone_high?: number | null;
  entry_order_type?: string | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  counter_trade?: {
    explanation?: string | null;
    entry?: number | null;
    stop_loss?: number | null;
    take_profit?: number | null;
  } | null;
  ai_summary?: string | null;
  signal_reasoning?: string | null;
  market_context?: string | null;
  candlestick_patterns?: string | null;
  break_even_trigger?: any;
  pending_order_type?: string | null;
  pending_entry?: number | null;
  pending_stop_loss?: number | null;
  pending_take_profit?: number | null;
  pending_lot_size?: number | null;
  pending_note?: string | null;
  auto_posted?: boolean;
  auto_post_unlock_cost?: number;
  stop_loss_pips?: number;
  pip_value_per_lot?: number;
  suggested_lot_size?: number;
  user_lot_size?: number;
  lot_sizing_mode?: string;
  charged_credits?: number;
  refunded_credits?: number;
  continuation_credit_applied?: number;
  continuation_source_charge_id?: string | null;
  management_continuation_eligible?: boolean;
  management_continuation_expires_at?: string | null;
  low_clarity_refund?: boolean;
  free_scan?: boolean;
  free_scans_remaining?: number;
  free_scans_used?: number;
  free_scans_limit?: number;
  mode?: "entry" | "trade_management" | "binary";
  request_context?: RequestContext | null;
  open_position_detected?: boolean;
  additional_entry_context?: Record<string, any> | null;
  binary_direction?: "UP" | "DOWN" | null;
  binary_expiry?: string | null;
  binary_invest_pct?: number | null;
  binary_note?: string | null;
  /** Sizing mode actually used for this scan (may differ if auto-downgraded). */
  risk_profile_applied?: RiskProfile;
  risk_profile_requested?: RiskProfile;
  risk_profile_auto_downgraded?: boolean;
  risk_profile_note?: string | null;
  risk_breakdown?: Record<string, any> | null;
  elevated_risk_confirmed?: boolean;
  detected_position?: {
    status?: string | null;
    direction?: string | null;
    entry?: number | null;
    sl?: number | null;
    tp?: number | null;
    lot_size?: number | null;
    floating_pnl?: string | null;
    source?: string | null;
    label?: string | null;
    reason?: string | null;
    advisory_message?: string | null;
  } | null;
  detected_positions?: Record<string, any>[];
  chart_detection_status?: "confirmed" | "suspected" | "none" | "unknown";
  market_opportunity?: Record<string, any> | null;
  execution_authorized?: boolean;
  execution_status?: string | null;
  open_position?: any;
  open_positions?: any[];
  positions?: {
    label?: string | null;
    direction?: string | null;
    entry?: number | null;
    sl?: number | null;
    tp?: number | null;
    lot_size?: number | null;
    source?: string | null;
    recommended_action?: string | null;
    new_sl?: number | null;
    management_reasoning?: string | null;
    invalidation_level?: string | null;
    next_check_trigger?: string | null;
    position_pnl_note?: string | null;
    confidence_pct?: number | null;
    current_price?: number | null;
    floating_status?: "profit" | "loss" | "flat" | "unknown";
    floating_pips?: number | null;
    floating_cash_est?: number | null;
    floating_cash_currency?: string | null;
    floating_cash_in_account_ccy?: boolean;
    floating_cash_converted?: boolean;
    within_cost_band?: boolean;
    cost_note?: string | null;
    hold_strength?: string | null;
    guardrail_note?: string | null;
    original_sl?: number | null;
    consistency_note?: string | null;
    progress_to_tp_pct?: number | null;
    unrealized_r?: number | null;
    net_unrealized_r?: number | null;
    realized_r?: number | null;
    initial_risk_points?: number | null;
    initial_risk_source?: string;
    protection_status?: string;
    cost_adjusted_be_sl?: number | null;
    eligibility?: Record<string, boolean>;
    missing_verifications?: string[];
    part10_note?: string | null;
    advisory_only?: boolean;
  }[];
  exposure_warning?: string | null;
  coach_notes?: string[];
  position_key?: string | null;
  recommended_action?: string | null;
  new_sl?: number | null;
  management_reasoning?: string | null;
  invalidation_level?: string | null;
  next_check_trigger?: string | null;
  position_pnl_note?: string | null;
  progress_to_tp_pct?: number | null;
  unrealized_r?: number | null;
  protection_status?: string;
  original_sl?: number | null;
  part10_note?: string | null;
  previous_actions?: { action: string; at: string }[];
};

export type EngineCtx = {
  supabase: any;
  userId: string;
  scanJobId?: string | null;
  executionToken?: string | null;
  clientRequestId?: string | null;
  claimStartedAtMs?: number;
  claimLeaseExpiresAtMs?: number;
  leaseMs?: number;
  now?: () => number;
  onAnalysisPersisted?: (out: {
    trade_id: string;
    result: AnalyzeResult;
    scanned_at: string;
  }) => Promise<void>;
};

const FENCING_ABORT_CODES = new Set([
  "job_already_refunded",
  "job_already_terminal",
  "job_already_done",
  "job_not_running",
  "missing_execution_token",
  "stale_execution_token",
  "direct_scan_in_progress",
  "missing_charge_id",
  "charge_job_mismatch_or_missing",
  "charge_not_authorized",
  "missing_authorized_charge",
  "charge_not_found",
  "charge_already_refunded",
  "job_already_error_or_refunded",
]);

function isMissingRpcError(err: any): boolean {
  return Boolean(
    err &&
      (err.code === "42883" ||
        err.code === "PGRST202" ||
        /authorize_scan_job_debit|persist_completed_scan_trade|refund_failed_scan_job|schema cache/i.test(
          err.message ?? "",
        )),
  );
}

async function authorizeScanDebit(args: {
  supabaseAdmin: any;
  userSupabase: any;
  jobId: string | null;
  userId: string;
  cost: number;
  description: string;
  executionToken: string | null;
  clientRequestId?: string | null;
  scanMode?: "entry" | "management";
  pair?: string | null;
  timeframe?: string | null;
  imageSha256?: string | null;
  expectedCost?: number | null;
  profile: any;
}): Promise<{
  alreadyCompleted?: boolean;
  completedTradeId?: string | null;
  chargeId: string | null;
  usedFreeScan: boolean;
  effectiveCost: number | null;
  continuationCreditApplied: number;
  continuationSourceChargeId: string | null;
  continuationExpiresAt: string | null;
  freeScansLeft: number | null;
  freeScansUsed: number | null;
  freeScansLimit: number | null;
}> {
  const { data: authRes, error: authErr } = await args.supabaseAdmin.rpc(
    "authorize_scan_job_debit",
    {
      _job_id: args.jobId,
      _user_id: args.userId,
      _cost: args.cost,
      _description: args.description,
      _execution_token: args.executionToken,
      _idempotency_key: args.jobId ? null : (args.clientRequestId ?? null),
      ...(args.scanMode ? { _scan_mode: args.scanMode } : {}),
      ...(args.pair ? { _pair: args.pair } : {}),
      ...(args.timeframe ? { _timeframe: args.timeframe } : {}),
      ...(args.imageSha256 ? { _image_sha256: args.imageSha256 } : {}),
      ...(typeof args.expectedCost === "number" ? { _expected_cost: args.expectedCost } : {}),
    },
  );

  if (!authErr && authRes && typeof authRes === "object") {
    if (authRes.already_completed && authRes.trade_id) {
      return {
        alreadyCompleted: true,
        completedTradeId: String(authRes.trade_id),
        chargeId: (authRes.charge_id as string | null) ?? null,
        usedFreeScan: false,
        effectiveCost: null,
        continuationCreditApplied: 0,
        continuationSourceChargeId: null,
        continuationExpiresAt: null,
        freeScansLeft: null,
        freeScansUsed: null,
        freeScansLimit: null,
      };
    }
    if (authRes.blocked) {
      if (authRes.reason === "job_already_done" && authRes.trade_id) {
        return {
          alreadyCompleted: true,
          completedTradeId: String(authRes.trade_id),
          chargeId: (authRes.charge_id as string | null) ?? null,
          usedFreeScan: false,
          effectiveCost: null,
          continuationCreditApplied: 0,
          continuationSourceChargeId: null,
          continuationExpiresAt: null,
          freeScansLeft: null,
          freeScansUsed: null,
          freeScansLimit: null,
        };
      }
      throw new Error(authRes.reason || "job_already_terminal");
    }
    if (authRes.ok) {
      return {
        chargeId: (authRes.charge_id as string | null) ?? null,
        usedFreeScan: Boolean(authRes.used_free_scan),
        effectiveCost:
          typeof authRes.effective_cost === "number" ? Number(authRes.effective_cost) : null,
        continuationCreditApplied:
          typeof authRes.continuation_credit_applied === "number"
            ? Number(authRes.continuation_credit_applied)
            : 0,
        continuationSourceChargeId:
          (authRes.continuation_source_charge_id as string | null) ?? null,
        continuationExpiresAt: (authRes.continuation_expires_at as string | null) ?? null,
        freeScansLeft: authRes.remaining != null ? Number(authRes.remaining) : null,
        freeScansUsed: authRes.used != null ? Number(authRes.used) : null,
        freeScansLimit: authRes.limit != null ? Number(authRes.limit) : null,
      };
    }
  }

  if (authErr && !isMissingRpcError(authErr)) {
    if (/insufficient_credits/i.test(authErr.message ?? "")) {
      throw new Error("subscription_required");
    }
    throw authErr;
  }

  // Legacy/mock compatibility fallback when 0021 RPC is absent.
  let usedFreeScan = false;
  let freeScansLeft: number | null = null;
  let freeScansUsed: number | null = null;
  let freeScansLimit: number | null = null;

  const { data: freeRes, error: freeErr } = await args.supabaseAdmin.rpc(
    "consume_onboarding_free_scan",
    { _user_id: args.userId },
  );
  if (freeErr) throw freeErr;
  const freePayload = freeRes as { ok?: boolean; remaining?: number; used?: number; limit?: number } | null;
  if (freePayload?.ok) {
    usedFreeScan = true;
    freeScansLeft = Number(freePayload.remaining ?? 0);
    freeScansUsed = Number(freePayload.used ?? 1);
    freeScansLimit = Number(freePayload.limit ?? 3);
  }

  if (!usedFreeScan) {
    if (typeof args.expectedCost === "number" && args.cost > args.expectedCost) {
      throw new Error("continuation_price_changed");
    }
    if ((args.profile as any)?.subscription_plan || (args.profile as any)?.subscription_expires_at) {
      const { error: syncErr } = await args.supabaseAdmin.rpc("sync_subscription_refill", {
        _user_id: args.userId,
      });
      if (
        syncErr &&
        syncErr.code !== "42883" &&
        syncErr.code !== "PGRST202" &&
        !/sync_subscription_refill|schema cache/i.test(syncErr.message ?? "")
      ) {
        console.error("sync_subscription_refill error", syncErr.message);
      }
    }
    const { error: deductErr } = await args.userSupabase.rpc("deduct_scan_credits", {
      _amount: args.cost,
      _description: args.description,
    });
    if (deductErr) {
      if (/insufficient_credits/i.test(deductErr.message)) {
        throw new Error("subscription_required");
      }
      throw deductErr;
    }
  }

  return {
    chargeId: null,
    usedFreeScan,
    effectiveCost: usedFreeScan ? 0 : args.cost,
    continuationCreditApplied: 0,
    continuationSourceChargeId: null,
    continuationExpiresAt: null,
    freeScansLeft,
    freeScansUsed,
    freeScansLimit,
  };
}

async function refundScanCharge(args: {
  supabaseAdmin: any;
  jobId: string | null;
  chargeId: string | null;
  userId: string;
  cost: number;
  usedFreeScan: boolean;
  reason: string;
  errorCode?: string | null;
}): Promise<{ refundConfirmed: boolean; refundStatus: string | null }> {
  try {
    const { data: rpcRes, error: rpcErr } = await args.supabaseAdmin.rpc(
      "refund_failed_scan_job",
      {
        _job_id: args.jobId,
        _user_id: args.userId,
        _reason: args.reason,
        _charge_id: args.chargeId,
        _mark_error_code: args.errorCode ?? null,
        _force_stale_timeout: false,
      },
    );
    if (!rpcErr && rpcRes && typeof rpcRes === "object") {
      return {
        refundConfirmed: Boolean(rpcRes.confirmed),
        refundStatus: (rpcRes.refund_status as string | null) ?? (rpcRes.reason as string | null) ?? null,
      };
    }
    if (rpcErr && !isMissingRpcError(rpcErr)) {
      console.error("refund_failed_scan_job error", rpcErr);
      return { refundConfirmed: false, refundStatus: null };
    }
    if (args.usedFreeScan) {
      const { error } = await args.supabaseAdmin.rpc("restore_free_scan", { _user_id: args.userId });
      return { refundConfirmed: !error, refundStatus: !error ? "free_scan_restored" : null };
    }
    const inTestRuntime = Boolean(typeof process !== "undefined" && process.env?.VITEST);
    if (!args.chargeId && !inTestRuntime) {
      console.error("refund_failed_scan_job missing and no chargeId; refusing untracked legacy refund");
      return { refundConfirmed: false, refundStatus: null };
    }
    const { error } = await args.supabaseAdmin.rpc("refund_scan_credits", {
      _user_id: args.userId,
      _amount: args.cost,
      _description: `Refund · ${args.reason}`,
      ...(args.chargeId ? { _charge_id: args.chargeId } : {}),
    });
    return { refundConfirmed: !error, refundStatus: !error ? "refunded" : null };
  } catch (e) {
    console.error("refund failed", e);
    return { refundConfirmed: false, refundStatus: null };
  }
}

async function persistCompletedTradeAtomically(args: {
  supabaseAdmin: any;
  jobId: string | null;
  chargeId: string | null;
  userId: string;
  executionToken: string | null;
  tradeRow: Record<string, any>;
  jobResult: any;
  partialRefundTargetRetained?: number | null;
  partialRefundReason?: string | null;
  imageSha256?: string | null;
}): Promise<{
  tradeId: string;
  jobCompletedAtomically: boolean;
  partialRefundSettled: boolean;
  chargedCredits?: number;
  refundedCredits?: number;
  refundRequestedCredits?: number;
  refundNonRestorableCredits?: number;
  partialRefundStatus?: string;
  walletRefunded?: number;
  subscriptionRefunded?: number;
  continuationCreditApplied?: number;
  continuationSourceChargeId?: string | null;
  managementContinuationEligible?: boolean;
  managementContinuationExpiresAt?: string | null;
}> {
  const baseParams: Record<string, any> = {
    _job_id: args.jobId,
    _charge_id: args.chargeId,
    _user_id: args.userId,
    _execution_token: args.executionToken,
    _trade: args.tradeRow,
    _job_result: args.jobResult,
  };
  const withPartialParams: Record<string, any> = {
    ...baseParams,
    ...(args.partialRefundTargetRetained != null
      ? {
          _partial_refund_target_retained: args.partialRefundTargetRetained,
          _partial_refund_reason: args.partialRefundReason ?? null,
        }
      : {}),
    ...(args.imageSha256 ? { _image_sha256: args.imageSha256 } : {}),
  };

  let { data: rpcRes, error: rpcErr } = await args.supabaseAdmin.rpc(
    "persist_completed_scan_trade",
    withPartialParams,
  );
  const inTestRuntime = Boolean(typeof process !== "undefined" && process.env?.VITEST);
  if (rpcErr && (args.partialRefundTargetRetained != null || args.imageSha256) && isMissingRpcError(rpcErr) && inTestRuntime) {
    const fb = await args.supabaseAdmin.rpc("persist_completed_scan_trade", baseParams);
    rpcRes = fb.data;
    rpcErr = fb.error;
  }
  if (!rpcErr && rpcRes && typeof rpcRes === "object") {
    if (rpcRes.aborted) {
      throw new Error(rpcRes.reason || "job_already_refunded");
    }
    if (rpcRes.ok && rpcRes.trade_id) {
      return {
        tradeId: rpcRes.trade_id as string,
        jobCompletedAtomically: Boolean(args.jobId),
        partialRefundSettled: Boolean(rpcRes.partial_refund_settled),
        chargedCredits:
          typeof rpcRes.charged_credits === "number" ? rpcRes.charged_credits : undefined,
        refundedCredits:
          typeof rpcRes.refunded_credits === "number" ? rpcRes.refunded_credits : undefined,
        refundRequestedCredits:
          typeof rpcRes.refund_requested_credits === "number"
            ? rpcRes.refund_requested_credits
            : undefined,
        refundNonRestorableCredits:
          typeof rpcRes.refund_non_restorable_credits === "number"
            ? rpcRes.refund_non_restorable_credits
            : undefined,
        partialRefundStatus:
          typeof rpcRes.partial_refund_status === "string"
            ? rpcRes.partial_refund_status
            : undefined,
        walletRefunded:
          typeof rpcRes.wallet_refunded === "number" ? rpcRes.wallet_refunded : undefined,
        subscriptionRefunded:
          typeof rpcRes.subscription_refunded === "number"
            ? rpcRes.subscription_refunded
            : undefined,
        continuationCreditApplied:
          typeof rpcRes.continuation_credit_applied === "number"
            ? rpcRes.continuation_credit_applied
            : undefined,
        continuationSourceChargeId:
          (rpcRes.continuation_source_charge_id as string | null) ?? undefined,
        managementContinuationEligible:
          typeof rpcRes.management_continuation_eligible === "boolean"
            ? rpcRes.management_continuation_eligible
            : undefined,
        managementContinuationExpiresAt:
          (rpcRes.management_continuation_expires_at as string | null) ?? undefined,
      };
    }
  }
  if (rpcErr && !isMissingRpcError(rpcErr)) {
    throw rpcErr;
  }

  const { data: inserted, error: insertErr } = await args.supabaseAdmin
    .from("trades")
    .insert(args.tradeRow)
    .select("id")
    .single();
  if (insertErr) throw insertErr;
  return {
    tradeId: inserted.id as string,
    jobCompletedAtomically: false,
    partialRefundSettled: false,
  };
}

/**
 * Binary-options grading instruction. These platforms (Quotex, IQ Option,
 * Expert Option, Pocket Option) have no stop loss or take profit, so the model
 * is asked for a pure directional call plus an expiry and a stake cap.
 */
function binaryInstruction(timeframe: string, timerLabel?: string | null, readTf?: string | null) {
  const timerRule = timerLabel
    ? `THE USER'S PLATFORM EXPIRY TIMER IS SET TO ${timerLabel.toUpperCase()}. This is non-negotiable: analyse the ${readTf ?? timeframe} candle structure that decides a ${timerLabel} contract and give the call for EXACTLY that expiry. binary_expiry MUST be "${timerLabel}" verbatim — never a generic or different window. If the ${timerLabel} horizon has no readable edge, return "NO TRADE" rather than answering for a different expiry. `
    : `No platform timer was detected, so recommend an expiry suited to the ${timeframe} chart (M1 = "3 mins", M5 = "5 mins", M15 = "15 mins"), never below 3 minutes. `;
  return (
    "BINARY OPTIONS MODE. The user trades on a binary platform (Quotex, IQ Option, Expert Option, Pocket Option). " +
    "These platforms have NO stop loss and NO take profit and NO lot sizes — the trade is a single directional call that expires after a fixed time. " +
    "Do NOT calculate entry, stop_loss, take_profit, risk_reward_ratio or lot sizes, and do not withhold a call because levels are missing. " +
    "Focus purely on DIRECTIONAL BIAS over the contract's expiry horizon on the attached chart: trend, momentum, candle displacement, exhaustion/rejection wicks, support/resistance proximity and any liquidity sweep. " +
    "The screenshot may come from a binary platform rather than MetaTrader: on Quotex the asset name sits at the BOTTOM-LEFT (e.g. \"USD/PHP\") and the expiry timer in the bottom-left timer field; on IQ Option / Expert Option / Pocket Option the asset is a top-left selector and the purchase time sits on the right trade panel. Read those labels for detected_pair and the timer. " +
    "Respond with STRICT JSON only, no markdown fences, using exactly these keys: " +
    '{"mode":"binary","detected_pair":string|null,"detected_timeframe":string|null,"detected_timer":string|null,"binary_direction":"UP"|"DOWN"|"NO TRADE","confidence_pct":number,' +
    '"score":number,"binary_expiry":string,"binary_invest_pct":number,"trade_bias":string,"overall_rationale":string,' +
    '"key_levels_watch":[string],"what_would_flip_it":string,"risk_assessment":string,"alert_text":string,"no_entry_reason":string|null}. ' +
    "detected_timer = the expiry duration printed on the platform, or null if none is visible. " +
    "When you suggest an expiry (no platform timer detected), binary_expiry must ALWAYS be a whole number of minutes, minimum 3, never seconds — e.g. \"3 mins\", \"5 mins\", \"15 mins\", never \"30 secs\" or \"0:30\". " +
    timerRule +
    `binary_invest_pct is the suggested stake as a percent of the user's balance and must NEVER exceed ${BINARY_MAX_INVEST_PCT} — scale it down below that when confidence is low. ` +
    'Use "NO TRADE" for binary_direction only when the chart genuinely gives no readable directional edge, and then explain it in no_entry_reason. ' +
    "\n\nContext:\n"
  );
}

async function computePromptHash(content: string): Promise<string | null> {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const bytes = new TextEncoder().encode(content);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Non-critical telemetry hashing must never block scan execution.
  }
  return null;
}

export function buildEntryUserPromptText(opts: {
  requestContext: "new_entry" | "additional_entry";
  isPropFirm: boolean;
}): string {
  const minRrLabel = opts.isPropFirm ? "1:2.0 (Prop Firm)" : "1:1.5";
  return (
    "Analyze the attached chart against Master Prompt v39.0 above. Respond with STRICT JSON only, no markdown fences and no prose, using the exact PART 14 OUTPUT SCHEMA defined in the master prompt (detected_pair, detected_timeframe, account_automation, throttle, session_status, gates{gate_1_structure, gate_2_poi, gate_3_trigger, gate_4_location, gate_5_rr, gates_passed, veto_notes}, gate4_pass_type, hard_block_triggered, hard_block_reason, confidence_pct, execution_authorization, direction_authority, direction_coherence, trade_bias, active_model, execution{entry_zone_low, entry_zone_high, order_type, stop_loss, tp1, tp2, tp3, risk_pips, risk_usd, reward_pips, reward_usd, risk_to_reward, lot_size, break_even_trigger, direction}, pending_order{order_type, trigger_price, stop_loss, take_profit, trigger_condition}, conditional_entry, no_entry_reason, counter_trade, ai_summary, reasoning, prop_firm_notes, key_levels_watch, what_would_flip_it, alerts, coach_notes, consistency_note, total_open_positions_context, flags, rationale). Emit ONLY those exact Part 14 gate keys. Include stop_loss_pips (numeric distance from entry to stop in pips, or null), pip_value_per_lot (USD value per pip per 1.0 standard lot; omit if unknown), and next_scan_suggestion (one short re-check recommendation). key_levels_watch must always be populated.\n" +
    `STOP FLOORS & MINIMUM R:R (v39.0 Part 5 & Part 15): Never place a stop tighter than the timeframe floor for the chart (Gold XAUUSD: M5 6.0, M15 12.0, M30 18.0, H1 25.0, H4 50.0; Silver: M5 0.15, M15 0.20, M30 0.25, H1 0.30, H4 0.60; BTCUSD: M5 60, M15 100, M30 150, H1 250, H4 500) plus the last-10-candle wick/liquidity buffer. Every actionable BUY, SELL, or PENDING ORDER must achieve worst-fill risk:reward of at least ${minRrLabel} to TP2 on genuine structural liquidity pools; if structure does not support ${minRrLabel}, output CONDITIONAL or WAIT with all execution and pending prices null.\n` +
    "PENDING vs CONDITIONAL vs WAIT (v39.0 R2/R2b/R5/R6): Even when current price sits near mid-range equilibrium (35%-65%) or Gate 3 trigger at current price is false, DO NOT stop at Gate 4/WAIT if Gate 1 confirms structural BOS and Gate 2 identifies a clear unmitigated OB, FVG, or S/R flip POI in Premium (for Sells) or Discount (for Buys) >= 0.5x average range away: anchor gate_4_location on that planned Limit entry zone (pass: true), set trade_bias to \"Buy\" or \"Sell\" (NEVER \"Lean Buy\"/\"Lean Sell\" on a Pending Order), and populate BOTH pending_order{order_type, trigger_price, stop_loss, take_profit, trigger_condition} AND execution{...} with SL >= timeframe floor and TP2 >= " + minRrLabel + ". If price is already at the POI without Gate 3 confirmation (or a trigger must be awaited before placing an order), set trade_bias: \"CONDITIONAL\", execution_authorization: \"conditional\", all execution/pending prices null, and populate conditional_entry (\"IF [trigger], THEN [order]\") — NEVER output \"Lean Buy\" or \"Lean Sell\" with null prices. Output WAIT only when structure genuinely conflicts or clarity is <50%.\n" +
    (opts.requestContext === "additional_entry"
      ? 'ADDITIONAL ENTRY CONTEXT: request_context is "additional_entry" — the trader explicitly requested evaluating an additional setup alongside their existing position(s) in open_positions or chart_detected_positions. Preserve full 5-gate grading on current price structure; NEVER copy an existing position\'s filled entry and stop loss as a new prospective setup or satisfy prospective entry/trigger/R:R gates using existing position levels. Return detected_position / detected_positions for all visible open positions, and incorporate combined exposure, same-direction stacking, or opposite-direction conflict into risk_assessment without inventing missing open-position fields.\n'
      : 'OPEN POSITION CHECK (POSITION MARKER PRIORITY): inspect the chart screenshot for live MT4/MT5 open-position markers (e.g. a floating order badge like "BUY 0.06, -48.72 USD" or "SELL 0.15, +6.90 USD" plus active entry/SL/TP position lines) and reconcile against chart_detected_positions. Preserve full 5-gate market assessment independently. When an open position IS visible: populate detected_position and detected_positions [{"status":"confirmed","direction":"Buy"|"Sell","lot_size":number|null,"entry":number|null,"sl":number|null,"tp":number|null,"floating_pnl":string|null,"label":string|null}] and flag "open_position_detected". NEVER copy or recycle an existing open position\'s filled entry and stop-loss as a new trade setup. However, if the chart shows a genuine, independent additional setup (e.g., an un-triggered pending pullback or separate structure with distinct entry, SL, and >= min R:R passing all gates), grade that legitimate new setup cleanly while factoring existing exposure into risk_assessment; if NO valid independent setup exists, return CONDITIONAL or WAIT with null order prices and never force a trade. If platform lines appear ambiguous without confirmation of a filled trade, set detected_position {"status":"suspected",...}, flag "open_position_uncertain", verdict WAIT, and ask the trader to clarify. Resting pending orders and historical closed-trade arrows are NOT open positions — grade normally.\n') +
    "CONTEXT AWARENESS: use `previous_market_assessment` for prior-scan context (when available); it separates prior market direction (`previous_market_bias`, `previous_market_score`, `previous_gates_passed`) from prior execution holds (`previous_execution_status`, `previous_position_restriction`) and stale/uncertain history. Never treat a prior execution-withheld WAIT as neutral chart structure, and never anchor on stale or conflicting verdicts—always evaluate the current chart freshly so new evidence can change bias or confidence freely. The context also includes prior_trade_outcome (how the user's last call on this pair actually resolved, or null), throttle_active with throttle_reason (true only when 3+ of the user's last 5 closed trades are losses or their drawdown has reached the account's max overall drawdown; otherwise false with reason null) and upcoming_news_events (null when no calendar data is available — handle that gracefully). Use prior_trade_outcome to adjust tone and risk, and when throttle_active is true add one short pacing note inside risk_assessment about stepping back after repeated losses or breached drawdown.\n\nContext:\n"
  );
}

export async function runAnalysis(
  data: AnalyzeInputT,
  ctx: EngineCtx,
): Promise<{ trade_id: string; result: AnalyzeResult; scanned_at: string }> {
    const nowFn = ctx.now ?? Date.now;
    const scanStarted = nowFn();
    const scannedAt = new Date(scanStarted).toISOString();
    const authoritativeStart =
      typeof ctx.claimStartedAtMs === "number" && Number.isFinite(ctx.claimStartedAtMs)
        ? ctx.claimStartedAtMs
        : scanStarted;
    const authoritativeLeaseMs =
      typeof ctx.claimLeaseExpiresAtMs === "number" &&
      Number.isFinite(ctx.claimLeaseExpiresAtMs) &&
      ctx.claimLeaseExpiresAtMs > authoritativeStart
        ? ctx.claimLeaseExpiresAtMs - authoritativeStart
        : ctx.leaseMs;
    const executionBudget = createScanExecutionBudget({
      scanStartedMs: authoritativeStart,
      leaseMs: authoritativeLeaseMs,
      now: nowFn,
    });
    const allAttemptTelemetry: ScanAttemptTelemetryEntry[] = [];
    let overloadDetectedInRun = false;
    let lastRespondingModel: string | null = null;
    let lastFallbackUsed = false;
    let safetyDowngraded = false;
    let safetyRetryUsed = false;
    let safetyReason: string | null = null;
    let originalSafetyReason: string | null = null;
    const isManagement = data.scan_mode === "management";
    const cost = isManagement ? MANAGEMENT_SCAN_FEE : TRADE_TYPE_COSTS[data.trade_type];
    // Direct Google Gemini API (OpenAI-compatible endpoint) — no Lovable AI Gateway.
    // Admin-managed key wins; falls back to the GEMINI_API_KEY environment variable.
    const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
    const { key: geminiKey, keys: geminiKeys } = await resolveGeminiKey();
    if (!geminiKey) throw new Error("No Gemini API key configured");

    // Profile settings and the active master prompt are independent reads —
    // fetch them concurrently instead of paying two serial round-trips.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [
      { data: profRows, error: profErr },
      { data: promptRow, error: promptErr },
    ] = await Promise.all([
      ctx.supabase.rpc("get_my_profile"),
      supabaseAdmin
        .from("ai_prompts")
        .select("content, version_label")
        .eq("active", true)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    if (profErr) throw profErr;
    if (promptErr) throw promptErr;
    if (!promptRow?.content) throw new Error("No active AI prompt configured");
    // Prompt version stored on every scan record: the version label, else the
    // prompt's first line (which carries the version in the master prompt).
    const promptVersion: string | null =
      (promptRow.version_label as string | null) ??
      String(promptRow.content).split("\n")[0]?.trim().slice(0, 120) ??
      null;
    const promptHash = await computePromptHash(String(promptRow.content));
    const profile = (profRows as any[])?.[0] ?? {};
    const account_type =
      profile.account_type === "prop_firm"
        ? "prop_firm"
        : profile.account_type === "binary"
          ? "binary"
          : "personal";
    // Binary options mode: applies when trade_type is Binary OR the saved account_type is binary.
    const isBinary = !isManagement && (data.trade_type === "Binary" || account_type === "binary");
    const requestContext: RequestContext = isManagement
      ? "manage_positions"
      : !isBinary && data.request_context === "additional_entry"
        ? "additional_entry"
        : "new_entry";
    const binaryTimerMinutes = isBinary ? parseBinaryTimerMinutes(data.binary_timer) : null;
    const binaryTimerLabel = binaryTimerMinutes != null ? formatBinaryTimer(binaryTimerMinutes) : null;
    const binaryReadTimeframe =
      binaryTimerMinutes != null ? timeframeForBinaryTimer(binaryTimerMinutes) : null;
    const user_timezone = profile.timezone || "WAT";

    const normalizedPair = normalizePair(data.pair) || data.pair.trim().toUpperCase();
    const serverImageSha256 = await computeImageSha256(data.image_base64);

    // Phase 2 + 8D-2 onboarding/paid authorization: atomically consume 1 eligible
    // onboarding free scan or deduct subscription/wallet credits under job lock.
    const debit = await authorizeScanDebit({
      supabaseAdmin,
      userSupabase: ctx.supabase,
      jobId: ctx.scanJobId ?? null,
      userId: ctx.userId,
      cost,
      description: `AI ${data.trade_type} scan · ${data.pair} ${data.timeframe}`,
      executionToken: ctx.executionToken ?? null,
      clientRequestId: ctx.clientRequestId ?? null,
      scanMode: isManagement ? "management" : "entry",
      pair: normalizedPair,
      timeframe: data.timeframe.trim().toUpperCase(),
      imageSha256: serverImageSha256,
      expectedCost:
        typeof (data as any).expected_cost === "number" && Number.isFinite((data as any).expected_cost)
          ? Math.trunc((data as any).expected_cost)
          : null,
      profile,
    });
    if (debit.alreadyCompleted && debit.completedTradeId) {
      const { SAVED_TRADE_RECOVERY_SELECT } = await import("@/lib/scan-recovery.server");
      const { buildSavedScanResultFromTradeRow } = await import("@/lib/scan-lifecycle");
      const { data: savedTrade } = await supabaseAdmin
        .from("trades")
        .select(SAVED_TRADE_RECOVERY_SELECT)
        .eq("id", debit.completedTradeId)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (savedTrade) {
        return {
          trade_id: debit.completedTradeId,
          result: buildSavedScanResultFromTradeRow(savedTrade) as AnalyzeResult,
          scanned_at: (savedTrade as any).scanned_at ?? scannedAt,
        };
      }
      throw new Error("job_already_done");
    }
    const { chargeId, usedFreeScan, freeScansLeft, freeScansUsed, freeScansLimit } = debit;
    const effectiveCost =
      usedFreeScan
        ? 0
        : typeof debit.effectiveCost === "number" && debit.effectiveCost > 0
          ? debit.effectiveCost
          : cost;
    const continuationCreditApplied = usedFreeScan ? 0 : debit.continuationCreditApplied;
    const continuationSourceChargeId = usedFreeScan ? null : debit.continuationSourceChargeId;


    const rawChartPos = isBinary
      ? null
      : await resolveVerifiedChartPositionDetection({
          userId: ctx.userId,
          imageBase64: data.image_base64,
          imageMime: data.image_mime,
          pair: normalizePair(data.pair) || data.pair.trim().toUpperCase(),
          geminiKeys,
          clientDetection: (data as any).chart_position_detection,
          clientToken: (data as any).chart_position_detection_token,
          budgetMs: executionBudget.allocateExtractionBudgetMs(),
        });
    if (Array.isArray(rawChartPos?.attempts)) {
      for (const a of rawChartPos.attempts) {
        allAttemptTelemetry.push({ stage: "extract", ...a });
        if (a.classification === "overload") overloadDetectedInRun = true;
      }
    }
    let verifiedChartPos = rawChartPos;
    if (verifiedChartPos && verifiedChartPos.detection.positions.length > 0) {
      const fxNeeded = new Map<string, { quote: string; pnlCcy: string }>();
      for (const pos of verifiedChartPos.detection.positions) {
        const spec = resolveVerifiedInstrumentSpec(pos.instrument, data.market);
        const pnlCcy = pos.floating_pnl_currency?.trim().toUpperCase() || spec.quote;
        if (
          spec.contractSize != null &&
          spec.quote &&
          pnlCcy &&
          pnlCcy !== spec.quote &&
          pnlCcy !== spec.base
        ) {
          fxNeeded.set(`${spec.quote}:${pnlCcy}`, { quote: spec.quote, pnlCcy });
        }
      }
      const fxRateByPair: Record<string, number> = {};
      if (fxNeeded.size > 0) {
        const { getFxRate } = await import("@/lib/fx-rate.server");
        await Promise.all(
          Array.from(fxNeeded.entries()).map(async ([k, pairInfo]) => {
            const r = await getFxRate(pairInfo.quote, pairInfo.pnlCcy).catch(() => null);
            if (typeof r === "number" && Number.isFinite(r) && r > 0) {
              fxRateByPair[k] = r;
            }
          }),
        );
      }
      verifiedChartPos = {
        ...verifiedChartPos,
        detection: reverifyChartPositionDetection(verifiedChartPos.detection, {
          market: data.market,
          fxRateByPair,
        }),
      };
    }

    // Multiple simultaneous open positions are supported; a single legacy
    // open_position is normalised into a one-item list. In Trade Management mode,
    // fall back automatically to server-verified chart-extracted positions when
    // no manual form positions were supplied.
    const manualInputPositions: any[] =
      (Array.isArray(data.open_positions) && data.open_positions.length
        ? data.open_positions
        : data.open_position
          ? [data.open_position]
          : []) as any[];
    const autoExtractedMgmtPositions: any[] =
      isManagement &&
      manualInputPositions.length === 0 &&
      verifiedChartPos?.detection.status === "confirmed"
        ? verifiedChartPos.detection.positions.map((p) => ({
            direction: p.direction ?? null,
            entry: typeof p.entry === "number" ? p.entry : null,
            sl: p.sl ?? null,
            tp: p.tp ?? null,
            lot_size: p.lot_size ?? null,
            ticket: null,
            label: p.label ?? null,
          }))
        : [];
    const inputPositions: any[] =
      manualInputPositions.length > 0 ? manualInputPositions : autoExtractedMgmtPositions;
    const primaryInput = inputPositions[0] ?? null;

    // Live price at scan time — the guardrail input. Prefer the value the user
    // supplied; otherwise use the focused chart extraction price when available.
    const suppliedCurrentPrice =
      typeof (data as any).current_price === "number" && Number.isFinite((data as any).current_price)
        ? ((data as any).current_price as number)
        : !isBinary && typeof verifiedChartPos?.detection.current_price === "number"
          ? verifiedChartPos.detection.current_price
          : null;

    // Direction-aware profit/loss verdict computed here, not by the model.
    const inputFloating = inputPositions.map((p) =>
      evaluateFloating({
        pair: data.pair,
        direction: p?.direction,
        entry: p?.entry,
        currentPrice: suppliedCurrentPrice,
      }),
    );

    // Throttle + memory context: derived from CLOSED trades only (trades the
    // user settled via the Close trade form). Scans, scan volume and scan
    // frequency are never counted anywhere in the throttle.
    const promptNow = new Date();
    const dayStart = localDayStart(promptNow, user_timezone);
    const [{ data: lastClosedRows }, { data: lastOutcomeRows }] = await Promise.all([
      ctx.supabase
        .from("trades")
        .select("status, result_r, closed_at")
        .eq("user_id", ctx.userId)
        .not("closed_at", "is", null)
        .order("closed_at", { ascending: false })
        .limit(5),
      ctx.supabase
        .from("scan_outcomes")
        .select("outcome, verdict_kind, trade_bias, scanned_at, detail")
        .eq("user_id", ctx.userId)
        .eq("pair", normalizedPair)
        .neq("outcome", "pending")
        .order("scanned_at", { ascending: false })
        .limit(1),
    ]);
    const recordedOutcome = (lastOutcomeRows as any[])?.[0] ?? null;
    const priorTradeOutcome =
      (data as any).prior_trade_outcome ?? (recordedOutcome?.outcome as string | undefined) ?? null;
    const lastClosed = (lastClosedRows as any[]) ?? [];
    const closedLosses = lastClosed.filter(
      (t) =>
        String(t?.status ?? "").toLowerCase() === "loss" ||
        (typeof t?.result_r === "number" && t.result_r < 0),
    ).length;

    // Section 5B: risk profile affects SIZING ONLY. The auto-downgrade circuit
    // breaker is mandatory and cannot be disabled by the user's setting.
    let consecutiveLossesToday = (data as any).consecutive_losses_today ?? null;
    if (consecutiveLossesToday == null) {
      const { data: todayOutcomes } = await ctx.supabase
        .from("scan_outcomes")
        .select("outcome, scanned_at")
        .eq("user_id", ctx.userId)
        .neq("outcome", "pending")
        .gte("scanned_at", dayStart.toISOString())
        .order("scanned_at", { ascending: false })
        .limit(20);
      let streak = 0;
      for (const row of ((todayOutcomes as any[]) ?? [])) {
        if (String(row?.outcome).toLowerCase() === "loss") streak += 1;
        else break;
      }
      consecutiveLossesToday = streak;
    }

    const [{ data: dailyClosedRows }, { data: previousScanRows }] = await Promise.all([
      ctx.supabase.from("trades")
        .select("closed_at, status, result_currency")
        .eq("user_id", ctx.userId)
        .gte("closed_at", new Date(promptNow.getTime() - 48 * 60 * 60_000).toISOString())
        .lte("closed_at", promptNow.toISOString()),
      ctx.supabase.from("trades")
        .select("pair, timeframe, trade_type, scan_mode, trade_bias, pending_order_type, score, gates, gates_passed, invalidation_triggered, invalidation_reason, open_position, flags, scan_audit, scanned_at, created_at")
        .eq("user_id", ctx.userId)
        .eq("pair", normalizedPair)
        .eq("timeframe", data.timeframe)
        .eq("trade_type", isBinary ? "Binary" : data.trade_type)
        .eq("scan_mode", isManagement ? "management" : "entry")
        .not("score", "is", null)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);
    const previousMarketMemory = buildPreviousMarketAssessmentContext({
      rows: (previousScanRows as any[]) ?? [],
      pair: normalizedPair || data.pair,
      timeframe: data.timeframe,
      tradeType: isBinary ? "Binary" : data.trade_type,
      scanMode: isManagement ? "management" : "entry",
      now: promptNow,
    });
    const closedLossesToday = ((dailyClosedRows as any[]) ?? []).filter((t) => {
      if (!t?.closed_at) return false;
      const c = new Date(t.closed_at);
      if (!Number.isFinite(c.getTime()) || c < dayStart || c > promptNow) return false;
      return String(t.status ?? "").toLowerCase() === "loss" || (typeof t.result_currency === "number" && t.result_currency < 0);
    }).length;
    const rawAccountSize =
      profile.account_size != null && Number.isFinite(Number(profile.account_size))
        ? Number(profile.account_size)
        : 10000;
    const rawCurrentBalance =
      profile.current_balance != null && Number.isFinite(Number(profile.current_balance))
        ? Number(profile.current_balance)
        : rawAccountSize;
    const currentDrawdownPct =
      rawAccountSize > 0
        ? Math.max(0, ((rawAccountSize - rawCurrentBalance) / rawAccountSize) * 100)
        : 0;
    const maxOverallDd =
      account_type === "prop_firm" ? (profile.max_overall_drawdown_pct ?? null) : null;
    const drawdownBreached =
      maxOverallDd != null && Number(maxOverallDd) > 0 && currentDrawdownPct >= Number(maxOverallDd);
    const throttleActive = closedLosses >= 3 || drawdownBreached;
    const throttleReason = !throttleActive
      ? null
      : closedLosses >= 3 && drawdownBreached
        ? `${closedLosses} of the last 5 closed trades are losses and drawdown (${currentDrawdownPct.toFixed(1)}%) has reached the max overall drawdown limit (${maxOverallDd}%)`
        : closedLosses >= 3
          ? `${closedLosses} of the last 5 closed trades are losses`
          : `Drawdown (${currentDrawdownPct.toFixed(1)}%) has reached the max overall drawdown limit (${maxOverallDd}%)`;

    const dailyLossSummary = summarizeDailyRealizedLoss(dailyClosedRows ?? [], user_timezone, promptNow);
    const dailyDrawdownPct =
      rawCurrentBalance > 0 &&
      dailyLossSummary.status === "verified_logged_closes" &&
      dailyLossSummary.amount != null
        ? Math.max(0, (dailyLossSummary.amount / rawCurrentBalance) * 100)
        : 0;
    const rawAccountCurrency =
      typeof profile.account_currency === "string" && profile.account_currency.trim()
        ? profile.account_currency.trim().toUpperCase()
        : "USD";

    // Pre-resolve FX conversion quote once when instrument profit currency differs from account currency.
    const sizingSpec = resolveInstrumentCurrencySpec(normalizedPair || data.pair, data.market);
    let resolvedFxQuote: import("@/lib/fx-rate.server").FxRateQuote | null = null;
    let resolvedFxStale = false;
    let resolvedFxStatusMsg: string | null = null;
    if (
      !isBinary &&
      !isManagement &&
      sizingSpec.profitCurrency &&
      sizingSpec.profitCurrency !== rawAccountCurrency &&
      sizingSpec.baseCurrency !== rawAccountCurrency
    ) {
      try {
        const fxMod = await import("@/lib/fx-rate.server");
        if (typeof fxMod.getFxQuote === "function") {
          const quoteRes = await fxMod.getFxQuote(sizingSpec.profitCurrency, rawAccountCurrency);
          if (quoteRes.ok) {
            resolvedFxQuote = quoteRes.quote;
          } else {
            resolvedFxStale = quoteRes.reason === "stale_fx_rate";
            resolvedFxStatusMsg = quoteRes.message;
          }
        } else if (typeof fxMod.getFxRate === "function") {
          const r = await fxMod.getFxRate(sizingSpec.profitCurrency, rawAccountCurrency);
          if (typeof r === "number" && Number.isFinite(r) && r > 0) {
            resolvedFxQuote = {
              from: sizingSpec.profitCurrency,
              to: rawAccountCurrency,
              rate: r,
              provider: "injected",
              fetchedAtIso: promptNow.toISOString(),
              rateTimestampIso: promptNow.toISOString(),
              ageMs: 0,
              fresh: true,
              indicative: false,
            };
          } else {
            resolvedFxStatusMsg = `Live ${sizingSpec.profitCurrency}->${rawAccountCurrency} conversion rate unavailable — automatic sizing withheld.`;
          }
        }
      } catch {
        resolvedFxStatusMsg = `Live ${sizingSpec.profitCurrency}->${rawAccountCurrency} conversion lookup failed — automatic sizing withheld.`;
      }
    }

    // Compute verified existing open-position exposure % on Prop Firm accounts so remaining DD reflects stacking risk.
    let existingExposureRiskPct = 0;
    if (
      account_type === "prop_firm" &&
      !isBinary &&
      !isManagement &&
      (manualInputPositions.length > 0 || verifiedChartPos?.detection.status === "confirmed")
    ) {
      const preExp = computeCombinedExposureMetrics({
        pair: normalizedPair || data.pair,
        market: data.market,
        userPositions: manualInputPositions,
        chartPositions: verifiedChartPos?.detection.positions ?? [],
        accountBalance: rawCurrentBalance,
        accountCurrency: rawAccountCurrency,
        profitToAccountRate: resolvedFxQuote?.rate ?? null,
      });
      if (preExp.existing_nominal_risk_pct != null && Number.isFinite(preExp.existing_nominal_risk_pct)) {
        existingExposureRiskPct = Math.max(0, preExp.existing_nominal_risk_pct);
      }
    }

    const profileContext = buildScanProfileContext({
      profile,
      requestedRiskProfile: (data as any).risk_profile,
      isBinaryScan: isBinary,
      consecutiveLossesToday,
      closedLosses,
      currentDrawdownPct,
      dailyDrawdownPct,
      existingExposureRiskPct,
      throttleActive,
      throttleReason,
      dailyRealizedLoss: dailyLossSummary.amount,
      dailyRealizedLossStatus: dailyLossSummary.status,
    });
    const {
      account_size,
      current_balance,
      account_currency,
      risk_per_trade_pct,
      lot_sizing_mode,
      riskProfile,
      prop_firm_stage,
      prop_firm_rules,
    } = profileContext;

    const structuredInput = {
      scan_time_local: scanTimeLocal(new Date(scanStarted), user_timezone),
      ...profileContext.structuredProfileFields,
      previous_scan_verdict: previousMarketMemory.available
        ? previousMarketMemory.previous_market_bias
        : null,
      previous_market_assessment: previousMarketMemory,
      market: data.market,
      pair: normalizePair(data.pair) || data.pair,
      broker_symbol: data.pair,
      symbol_note:
        "broker_symbol is the raw MT4/MT5 symbol including any broker suffix (e.g. EURNZDm, XAUUSDm); pair is the normalized instrument. Treat them as the same instrument and never let a suffix change your read.",
      timeframe: data.timeframe,
      trade_type: isBinary ? "Binary" : data.trade_type,
      session_context: data.session_context ?? null,
      strategy: data.strategy ?? null,
      platform_type: isBinary ? "binary_options" : "spot_cfd",
      binary_platform: isBinary ? (data.platform ?? null) : undefined,
      binary_platform_timer: isBinary ? binaryTimerLabel : undefined,
      binary_read_timeframe: isBinary ? (binaryReadTimeframe ?? data.timeframe) : undefined,
      binary_expiry_guide: isBinary ? (binaryTimerLabel ?? binaryExpiryLabel(data.timeframe)) : undefined,
      risk_profile_note:
        "risk_profile modifies POSITION SIZING ONLY (Safe 0.5x, Balanced 1.0x, Custom 1.0x, Aggressive 1.5x of baseline). Prop Firm accounts respect the user's configured risk % bounded by remaining daily & overall drawdown allowance; Binary stake capped at 2%. Never let risk_profile influence gate scoring, confidence, hard-blocks, entry/SL/TP levels, or trade bias.",
      current_time: new Date().toISOString(),
      /**
       * No economic-calendar provider is wired up yet, so this is intentionally
       * null — the master prompt handles a null calendar gracefully.
       */
      upcoming_news_events: null,
      prior_trade_outcome: priorTradeOutcome,
      prior_trade_context: recordedOutcome
        ? {
            verdict_kind: recordedOutcome.verdict_kind ?? null,
            trade_bias: recordedOutcome.trade_bias ?? null,
            scanned_at: recordedOutcome.scanned_at ?? null,
          }
        : null,
      throttle_active: throttleActive,
      throttle_reason: throttleReason,
      scan_mode: isManagement ? "trade_management" : "entry",
      request_context: requestContext,
      chart_position_detection_status:
        verifiedChartPos?.detection.status ?? (isBinary ? "none" : "unknown"),
      chart_detected_positions: verifiedChartPos?.detection.positions ?? [],
      chart_position_ignored_markers: [
        ...(verifiedChartPos?.detection.ignored_pending_orders ?? []),
        ...(verifiedChartPos?.detection.ignored_historical_markers ?? []),
      ],
      open_positions_state:
        manualInputPositions.length > 0
          ? "user_supplied"
          : verifiedChartPos?.detection.status === "confirmed"
            ? "chart_detected_confirmed"
            : "unknown_no_broker_connection",
      open_positions:
        isManagement || manualInputPositions.length > 0
          ? inputPositions
          : verifiedChartPos?.detection.status === "confirmed" &&
              verifiedChartPos.detection.positions.length > 0
            ? verifiedChartPos.detection.positions
            : "not provided",
      open_position: primaryInput ?? verifiedChartPos?.detection.positions[0] ?? null,
      ...(requestContext === "additional_entry"
        ? {
            existing_position_exposure: buildAdditionalEntryExposureContext({
              pair: normalizedPair || data.pair,
              userPositions: manualInputPositions,
              chartPositions: verifiedChartPos?.detection.positions ?? [],
            }),
          }
        : {}),
      current_price: suppliedCurrentPrice,
      floating_check: isManagement
        ? inputPositions.map((p, i) => {
            const metrics = computePositionManagementMetrics({
              pair: data.pair,
              direction: p?.direction ?? null,
              entry: p?.entry ?? null,
              currentSl: p?.sl ?? null,
              originalSl: p?.original_sl ?? null,
              tp: p?.tp ?? null,
              lotSize: p?.lot_size ?? null,
              currentPrice: suppliedCurrentPrice,
              realizedR: p?.realized_r ?? null,
              floating: inputFloating[i],
            });
            return {
              direction: p?.direction ?? null,
              entry: p?.entry ?? null,
              original_sl: metrics.original_sl,
              current_sl: metrics.current_sl,
              tp: metrics.tp,
              current_price: suppliedCurrentPrice,
              verified_status: inputFloating[i]?.status ?? "unknown",
              verified_pips: inputFloating[i]?.pips ?? null,
              cost_band_pips: metrics.spread_pips,
              within_cost_band: inputFloating[i]?.withinCostBand ?? false,
              initial_risk_points: metrics.initial_risk_points,
              initial_risk_source: metrics.initial_risk_source,
              progress_to_tp_pct: metrics.progress_to_tp_pct,
              unrealized_r: metrics.unrealized_r,
              net_unrealized_r: metrics.net_unrealized_r,
              realized_r: metrics.realized_r,
              protection_status: metrics.protection_status,
              cost_adjusted_be_sl: metrics.cost_adjusted_be_sl,
              part10_eligibility: metrics.eligibility,
              missing_verifications: metrics.missing_verifications,
            };
          })
        : undefined,
    };

    // Consistency context: prior management verdicts ONLY for the exact position
    // identity — never grouped loosely by symbol across unrelated historical trades.
    const providedKey =
      primaryInput && primaryInput.direction && typeof primaryInput.entry === "number"
        ? buildPositionKey(
            data.pair,
            primaryInput.direction,
            primaryInput.entry,
            primaryInput.lot_size ?? null,
          )
        : null;
    let priorScans: { action: string; at: string; new_sl: number | null }[] = [];
    const providedTicket = extractBrokerPositionTicket({
      ticket: primaryInput?.ticket,
      label: primaryInput?.label,
    });
    const providedTradeId =
      typeof primaryInput?.trade_id === "string" && primaryInput.trade_id.trim()
        ? primaryInput.trade_id.trim()
        : null;
    if (isManagement && providedKey && (providedTicket || providedTradeId)) {
      const { data: rows } = await ctx.supabase
        .from("trades")
        .select("id, management_action, management_new_sl, created_at, position_key, closed_at, sl, tp, open_position")
        .eq("user_id", ctx.userId)
        .eq("scan_mode", "management")
        .eq("position_key", providedKey)
        .order("created_at", { ascending: false })
        .limit(10);
      priorScans = filterMatchingOpenPositionHistory((rows ?? []) as any[], {
        verifiedPositionTicket: providedTicket,
        explicitTradeId: providedTradeId,
        sl: primaryInput?.sl ?? null,
        tp: primaryInput?.tp ?? null,
      });
    }

    const managementInstruction = buildManagementInstruction(priorScans);

    let tradePersisted = false;
    const refund = async (reason: string, errorCode?: string | null) => {
      if (tradePersisted) {
        return { refundConfirmed: false, refundStatus: "not_eligible_completed" };
      }
      return refundScanCharge({
        supabaseAdmin,
        jobId: ctx.scanJobId ?? null,
        chargeId,
        userId: ctx.userId,
        cost: effectiveCost,
        usedFreeScan,
        reason,
        errorCode,
      });
    };

    const emitRunTelemetry = async (finalStatus: "done" | "error", errorCode: string | null) => {
      try {
        let actorCohort: "customer" | "admin_or_owner" = "customer";
        const { data: roleRow } = await supabaseAdmin
          .from("user_roles")
          .select("role")
          .eq("user_id", ctx.userId)
          .eq("role", "admin")
          .maybeSingle();
        if (roleRow?.role === "admin") actorCohort = "admin_or_owner";
        await persistScanJobTelemetry({
          supabaseAdmin,
          scanJobId: ctx.scanJobId ?? null,
          actorCohort,
          finalStatus,
          errorCode,
          respondingModel: lastRespondingModel,
          fallbackUsed: lastFallbackUsed,
          overloadDetected: overloadDetectedInRun,
          totalDurationMs: nowFn() - scanStarted,
          attempts: allAttemptTelemetry,
        });
      } catch {
        // Non-critical telemetry must never affect scan results or refunds.
      }
    };

    try {
    let parsed: AnalyzeResult | null = null;
    const requestedModel: string | null = GRADING_MODELS[0] ?? null;
    let geminiModel: string | null = null;
    let fallbackUsed = false;
    let repairRequestedModel: string | null = null;
    let repairRespondingModel: string | null = null;
    let repairFallbackUsed = false;
    let rawTradeBias: string | null = null;
    try {
      const gradingBudgetMs = executionBudget.allocateGradingBudgetMs();
      if (gradingBudgetMs < 2_000) {
        const ref = await refund("Scan execution budget exhausted before grading", "timeout");
        const e = new Error("timeout");
        Object.assign(e, ref);
        throw e;
      }
      const dataUrl = `data:${data.image_mime};base64,${data.image_base64}`;
      const gradeMessages = [
        { role: "system", content: promptRow.content },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: isManagement
                ? managementInstruction + JSON.stringify(structuredInput, null, 2)
                : isBinary
                ? binaryInstruction(data.timeframe, binaryTimerLabel, binaryReadTimeframe) +
                  JSON.stringify(structuredInput, null, 2)
                :
                buildEntryUserPromptText({
                  requestContext: requestContext === "additional_entry" ? "additional_entry" : "new_entry",
                  isPropFirm: account_type === "prop_firm",
                }) + JSON.stringify(structuredInput, null, 2),
            },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ];
      const call = await geminiChat(
        {
          messages: gradeMessages,
          response_format: { type: "json_object" },
        },
        // Retries + model fallback: bounded strictly inside the shared execution deadline
        // so extraction + grading + repair + persistence/refund fit inside the scan lease.
        {
          apiKey: geminiKeys,
          models: GRADING_MODELS,
          timeoutMs: Math.min(60_000, gradingBudgetMs),
          attemptsPerModel: 3,
          totalBudgetMs: gradingBudgetMs,
        },
      );
      if (Array.isArray(call?.attempts)) {
        for (const a of call.attempts) {
          allAttemptTelemetry.push({ stage: "grade", ...a });
          if (a.classification === "overload") overloadDetectedInRun = true;
        }
      }
      if (call?.overloadDetected) overloadDetectedInRun = true;

      if (!call?.ok && call?.status === 402) {
        const ref = await refund("AI quota exhausted", "ai_credits_exhausted");
        const e = new Error("ai_credits_exhausted");
        Object.assign(e, ref);
        throw e;
      }
      if (!call?.ok && call?.status === 429) {
        const ref = await refund("AI rate-limited", "ai_rate_limited");
        const e = new Error("ai_rate_limited");
        Object.assign(e, ref);
        throw e;
      }
      if (!call?.ok) {
        const status = call?.status ?? 0;
        const detail = call?.detail ?? "empty provider response";
        console.error("Gemini API error after retries", status, detail);
        const code =
          status === 0 || status === 408 || status >= 500 || call?.overloadDetected
            ? "ai_overloaded"
            : "analysis_failed";
        const ref = await refund(`Gemini API ${status}`, code);
        // 5xx/timeouts are upstream capacity, not a bad chart — tell the user
        // that so they retry instead of re-cropping their screenshot.
        const e = new Error(code);
        Object.assign(e, ref);
        throw e;
      }
      const body = call.body as any;
      geminiModel = call.model ?? (typeof body?.model === "string" ? body.model : null);
      fallbackUsed =
        typeof call.fallbackUsed === "boolean"
          ? call.fallbackUsed
          : Boolean(geminiModel && requestedModel && geminiModel !== requestedModel);
      lastRespondingModel = geminiModel;
      lastFallbackUsed = fallbackUsed;
      const content = body?.choices?.[0]?.message?.content ?? "";
      parsed = tryParseJson(typeof content === "string" ? content : JSON.stringify(content));
      if (!parsed || typeof parsed !== "object") {
        // One bounded technical fallback on malformed JSON (Stage 4A showed ~6% edge cases on HTTP 200)
        // when fallback models and execution budget remain.
        const jsonFallbackModels = GRADING_MODELS.filter((m) => m !== geminiModel);
        const remainingJsonBudgetMs = executionBudget.allocateGradingBudgetMs();
        if (jsonFallbackModels.length > 0 && remainingJsonBudgetMs >= 5_000) {
          const jsonRetryCall = await geminiChat(
            {
              messages: gradeMessages,
              response_format: { type: "json_object" },
            },
            {
              apiKey: geminiKeys,
              models: jsonFallbackModels,
              timeoutMs: Math.min(35_000, remainingJsonBudgetMs),
              attemptsPerModel: 1,
              totalBudgetMs: remainingJsonBudgetMs,
            },
          );
          if (Array.isArray(jsonRetryCall?.attempts)) {
            for (const a of jsonRetryCall.attempts) {
              allAttemptTelemetry.push({ stage: "grade", ...a, fallback_used: true });
              if (a.classification === "overload") overloadDetectedInRun = true;
            }
          }
          if (jsonRetryCall?.ok) {
            const retryContent = jsonRetryCall.body?.choices?.[0]?.message?.content ?? "";
            const retryParsed = tryParseJson(
              typeof retryContent === "string" ? retryContent : JSON.stringify(retryContent),
            );
            if (retryParsed && typeof retryParsed === "object") {
              parsed = retryParsed;
              geminiModel = jsonRetryCall.model ?? jsonFallbackModels[0] ?? geminiModel;
              fallbackUsed = Boolean(geminiModel && requestedModel && geminiModel !== requestedModel);
              lastRespondingModel = geminiModel;
              lastFallbackUsed = fallbackUsed;
            }
          }
        }
      }
      if (!parsed || typeof parsed !== "object") {
        const ref = await refund("Malformed AI response", "analysis_failed");
        const e = new Error("analysis_failed");
        Object.assign(e, ref);
        throw e;
      }
      rawTradeBias = typeof parsed.trade_bias === "string" ? parsed.trade_bias : null;
      // Admin-configured aliasing: lets a custom master prompt emit its own
      // field names while the app's logic keeps reading canonical keys.
      // Empty mapping (the default) is a no-op, so v23 output is untouched.
      try {
        const { resolveFieldMap } = await import("@/lib/scan-field-map.server");
        const { applyFieldMap } = await import("@/lib/scan-field-map");
        parsed = applyFieldMap(parsed, await resolveFieldMap());
      } catch (e) {
        console.error("[scan] field map skipped:", e);
      }
      // v24 emits a nested shape (execution/confidence/rationale/reasoning) plus
      // entry zone + TP1/TP2/TP3. Flatten onto the canonical keys the trades
      // table, feed signal card and settlement verification already read.
      try {
        const { normalizeV24 } = await import("@/lib/scan-v24");
        parsed = normalizeV24(parsed);
      } catch (e) {
        console.error("[scan] v24 normalise skipped:", e);
      }


    } catch (err: any) {
      if (err?.message === "insufficient_credits") throw err;
      if (err?.message === "ai_credits_exhausted") throw err;
      if (err?.message === "ai_rate_limited") throw err;
      if (err?.message === "ai_overloaded") throw err;
      if (err?.message === "timeout") throw err;
      if (err?.message === "analysis_failed") throw err;
      console.error("analyze exception", err);
      const ref = await refund("Unexpected error", "analysis_failed");
      const wrapped = new Error("analysis_failed");
      Object.assign(wrapped, ref);
      throw wrapped;
    }

    // Normalise v14.2 output shape into the fields the app renders/persists.
    const numOrUndef = (v: any) => {
      const n = typeof v === "string" ? Number(v.replace(/[^0-9.\-]/g, "")) : v;
      return typeof n === "number" && Number.isFinite(n) ? n : undefined;
    };
    if (parsed.gates && typeof parsed.gates === "object") {
      for (const g of Object.values(parsed.gates) as any[]) {
        if (g && typeof g === "object" && typeof g.pass !== "boolean") g.pass = g.passed === true;
      }
      const total = Object.values(parsed.gates).filter((g: any) => g && typeof g === "object").length;
      if (total > 0) {
        parsed.gates_passed = Object.values(parsed.gates).filter((g: any) => g?.pass === true).length;
        parsed.gates_total = total;
      }
    }
    parsed.entry = numOrUndef(parsed.entry);
    parsed.stop_loss = numOrUndef(parsed.stop_loss);
    parsed.take_profit = numOrUndef(parsed.take_profit);
    parsed.stop_loss_pips = numOrUndef(parsed.stop_loss_pips);
    parsed.pip_value_per_lot = numOrUndef(parsed.pip_value_per_lot);
    // Pending (resting) order: a valid setup whose entry price is not live yet.
    const pendingTypeRaw = String((parsed as any).pending_order_type ?? "").trim().toUpperCase();
    const pendingType = /^(BUY|SELL) (LIMIT|STOP)$/.test(pendingTypeRaw) ? pendingTypeRaw : null;
    parsed.pending_order_type = pendingType;
    parsed.pending_entry = pendingType ? (numOrUndef((parsed as any).pending_entry) ?? null) : null;
    parsed.pending_stop_loss = pendingType ? (numOrUndef((parsed as any).pending_stop_loss) ?? null) : null;
    parsed.pending_take_profit = pendingType ? (numOrUndef((parsed as any).pending_take_profit) ?? null) : null;
    parsed.pending_lot_size = pendingType ? (numOrUndef((parsed as any).pending_lot_size) ?? null) : null;
    parsed.pending_note = pendingType
      ? (typeof (parsed as any).pending_note === "string" && (parsed as any).pending_note.trim()
          ? (parsed as any).pending_note.trim()
          : null)
      : null;
    if (parsed.risk_reward_ratio !== undefined) {
      parsed.risk_reward_ratio = parseRewardRatio(parsed.risk_reward_ratio) ?? undefined;
    }
    if (parsed.hard_block_triggered && !parsed.invalidation_triggered) {
      parsed.invalidation_triggered = true;
      parsed.invalidation_reason = parsed.hard_block_reason ?? "Hard-block condition — no trade.";
    }
    if (!parsed.next_scan_suggestion && parsed.alert_text) {
      parsed.next_scan_suggestion = parsed.alert_text;
    }

    // Enforce Master Prompt v39.0 POSITION MARKER PRIORITY contract BEFORE safety repair,
    // sizing, billing, and auto-post so detected live positions never spawn silent opposite
    // or duplicate entries or waste a safety repair pass on platform lines.
    const openPosContract = applyOpenPositionAwarenessContract(parsed, {
      isBinary,
      isManagement,
      requestContext,
      pair: normalizedPair || data.pair,
      userPositions: manualInputPositions,
      verifiedChartDetection: verifiedChartPos?.detection ?? null,
      accountHedgingMode: profileContext.account_hedging_mode,
      accountBalance: current_balance,
      accountCurrency: account_currency,
      configuredRiskPerTradePct: profileContext.effective_risk_pct ?? risk_per_trade_pct,
      maxDailyDrawdownPct: prop_firm_rules?.max_daily_drawdown_pct ?? null,
      maxOverallDrawdownPct: prop_firm_rules?.max_overall_drawdown_pct ?? null,
      dailyDdRemainingPct: profileContext.prop_daily_dd_remaining_pct,
      overallDdRemainingPct: profileContext.prop_overall_dd_remaining_pct,
      accountLeverage: profileContext.account_leverage,
      profitToAccountRate: resolvedFxQuote?.rate ?? null,
    });
    if (openPosContract.enforcedOpenPositionWait && !safetyReason) {
      safetyReason =
        (openPosContract.result as any)?.execution_status === "reused_position_levels_blocked"
          ? "Prospective entry and stop-loss levels replicated an existing open position"
          : openPosContract.detectionStatus === "unknown"
            ? "Chart open position detection could not verify whether a position is open"
            : openPosContract.detectedPosition.status === "suspected"
              ? "Possible open position marker requires clarification before entry"
              : "Existing open position detected on chart (POSITION MARKER PRIORITY)";
    }

    // Enforce mandatory confirmation BEFORE safety repair so unconfirmed/conditional setups
    // are converted cleanly before stop/target checks.
    const preRepairConfirmation = enforceMandatoryConfirmationAndVerdictRules(parsed, {
      isBinary,
      isManagement,
      safetyDowngraded: false,
    });
    if (preRepairConfirmation.blockedForConfirmation && !safetyReason) {
      safetyReason = `Confirmation required before execution (${preRepairConfirmation.enforcedVerdict ?? "CONDITIONAL"})`;
    }

    // One semantic repair attempt, separate from transport retries and billing.
    const safetyOpts = {
      timeframe: parsed.detected_timeframe ?? data.timeframe ?? null,
      isPropFirm: account_type === "prop_firm",
      strictV39: true,
    };
    if (!isBinary && !isManagement) {
      const { DEFAULT_MIN_STOP } = await import("@/lib/stop-rr");
      const { data: ms, error: msError } = await supabaseAdmin.from("monetization_settings")
        .select("min_stop_xauusd,min_stop_btcusd").maybeSingle();
      if (msError) console.error("[scan] minimum stop settings unavailable; using defaults");
      const cfg = {
        xauusd: Number(ms?.min_stop_xauusd ?? DEFAULT_MIN_STOP.xauusd),
        btcusd: Number(ms?.min_stop_btcusd ?? DEFAULT_MIN_STOP.btcusd),
      };
      const safety = await repairScanSafety(parsed, normalizedPair || data.pair, cfg, async (issue) => {
        const repairModel = GRADING_MODELS[0];
        if (!repairModel) return null;
        const remainingForRepair = executionBudget.allocateRepairBudgetMs();
        if (remainingForRepair <= 0) return null;
        repairRequestedModel = repairModel;
        const repairCall = await geminiChat({
          messages: [
            { role: "system", content: promptRow.content },
            { role: "user", content: [
              { type: "text", text: `Safety check failed: ${issue.reason}. Fix the stop/targets or return CONDITIONAL. Return the same JSON output format without adding fields. Original analysis: ${JSON.stringify(parsed)}\nContext: ${JSON.stringify(structuredInput)}` },
              { type: "image_url", image_url: { url: `data:${data.image_mime};base64,${data.image_base64}` } },
            ] },
          ], response_format: { type: "json_object" },
        }, {
          apiKey: geminiKey,
          models: [repairModel],
          attemptsPerModel: 1,
          timeoutMs: remainingForRepair,
          totalBudgetMs: remainingForRepair,
        });
        if (Array.isArray(repairCall.attempts)) {
          for (const a of repairCall.attempts) {
            allAttemptTelemetry.push({ stage: "repair", ...a });
            if (a.classification === "overload") overloadDetectedInRun = true;
          }
        }
        if (!repairCall.ok) return null;
        repairRespondingModel = repairCall.model ?? repairModel;
        repairFallbackUsed = Boolean(repairRespondingModel && repairRespondingModel !== repairModel);
        const content = repairCall.body?.choices?.[0]?.message?.content;
        const raw = tryParseJson(typeof content === "string" ? content : JSON.stringify(content));
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
        const { applyFieldMap } = await import("@/lib/scan-field-map");
        const { resolveFieldMap } = await import("@/lib/scan-field-map.server");
        const { normalizeV24 } = await import("@/lib/scan-v24");
        return normalizeV24(applyFieldMap(raw, await resolveFieldMap())) as AnalyzeResult;
      }, safetyOpts);
      parsed = safety.result;
      safetyDowngraded = safety.downgraded;
      safetyRetryUsed = safety.retryUsed;
      safetyReason = safety.reason;
      originalSafetyReason = safety.originalReason;
      // Repairs can return numeric strings; retain canonical normalization.
      for (const key of ["entry", "stop_loss", "take_profit", "pending_entry", "pending_stop_loss", "pending_take_profit"] as const) {
        (parsed as any)[key] = numOrUndef(parsed[key]) ?? null;
      }
      if (parsed.gates) {
        const gates = Object.values(parsed.gates).filter(g => g && typeof g === "object");
        for (const gate of gates) gate.pass = gate.pass === true || gate.passed === true;
        parsed.gates_total = gates.length;
        parsed.gates_passed = gates.filter(g => g.pass).length;
      }
      if (safetyDowngraded || isNonActionableScanResult(parsed)) {
        parsed.risk_reward_ratio = undefined;
      } else {
        const rr =
          parseRewardRatio(parsed.risk_reward_ratio) ??
          parseRewardRatio((parsed as any).risk_to_reward) ??
          parseRewardRatio((parsed as any).execution?.risk_to_reward) ??
          (parsed.pending_order_type ? derivePendingRewardRatio(parsed) : null);
        if (rr !== null) parsed.risk_reward_ratio = rr;
      }
      const isPendingOrder =
        !safetyDowngraded &&
        !isNonActionableScanResult(parsed) &&
        Boolean(parsed.pending_order_type) &&
        typeof parsed.pending_entry === "number" &&
        typeof parsed.pending_stop_loss === "number" &&
        typeof parsed.pending_take_profit === "number";
      const isLiveOrder =
        !safetyDowngraded &&
        !isPendingOrder &&
        !isNonActionableScanResult(parsed) &&
        typeof parsed.entry === "number" &&
        typeof parsed.stop_loss === "number" &&
        typeof (parsed.tp2 ?? parsed.take_profit) === "number";
      if (isPendingOrder || isLiveOrder) {
        const { applyStopAndRr } = await import("@/lib/stop-rr");
        const { cleanSafetyDowngrade, checkScanSafety } = await import("@/lib/scan-safety");
        const activeEntry = isPendingOrder ? (parsed.pending_entry as number) : (parsed.entry as number);
        const activeStop = isPendingOrder ? (parsed.pending_stop_loss as number) : (parsed.stop_loss as number);
        const activeTarget = isPendingOrder
          ? (parsed.pending_take_profit as number)
          : ((parsed.tp2 ?? parsed.take_profit) as number);
        // Never silently widen SL or extend TP without full structural revalidation.
        const r = applyStopAndRr({
          pair: normalizedPair || data.pair,
          timeframe: safetyOpts.timeframe,
          isPropFirm: safetyOpts.isPropFirm,
          isSell: /SELL|SHORT|BEAR/i.test(`${parsed.pending_order_type ?? ""} ${parsed.trade_bias ?? ""}`),
          entry: activeEntry,
          stop: activeStop,
          tp2: activeTarget,
          zoneLow: isPendingOrder ? null : numOrUndef(parsed.entry_zone_low),
          zoneHigh: isPendingOrder ? null : numOrUndef(parsed.entry_zone_high),
          score: parsed.score,
        }, cfg, { strictV39: true, allowSilentWiden: false });
        const postIssue = r.tier === "wait"
          ? checkScanSafety(parsed, normalizedPair || data.pair, cfg, safetyOpts) ?? {
              kind: "rr" as const,
              reason: r.notes.join("; ") || "R:R or stop distance below v39.0 minimum",
            }
          : checkScanSafety({ ...parsed, risk_reward_ratio: r.rr }, normalizedPair || data.pair, cfg, safetyOpts);
        if (postIssue) {
          parsed = cleanSafetyDowngrade(parsed, postIssue, { pair: normalizedPair || data.pair, config: cfg, opts: safetyOpts });
          safetyDowngraded = true;
          safetyReason = postIssue.reason;
        } else {
          parsed.risk_reward_ratio = r.rr ?? undefined;
          if (r.tier === "capped" && typeof r.score === "number") parsed.score = r.score;
          if (r.notes.length) parsed.flags = Array.isArray(parsed.flags) ? [...parsed.flags, ...r.notes] : [parsed.flags, ...r.notes].filter(Boolean);
        }
      }
    }

    if (isBinary) {
      parsed.mode = "binary";
      const rawDir = String((parsed as any).binary_direction ?? parsed.trade_bias ?? "")
        .trim()
        .toUpperCase();
      const dir =
        /^UP|BUY|LONG|CALL|BULL/.test(rawDir)
          ? "UP"
          : /^DOWN|SELL|SHORT|PUT|BEAR/.test(rawDir)
            ? "DOWN"
            : null;
      parsed.binary_direction = dir;
      // The user's own platform timer always wins over a generic suggestion.
      const modelTimer =
        typeof (parsed as any).detected_timer === "string" ? (parsed as any).detected_timer : null;
      const modelTimerMinutes = parseBinaryTimerMinutes(modelTimer);
      const effectiveTimer =
        binaryTimerLabel ?? (modelTimerMinutes != null ? formatBinaryTimer(modelTimerMinutes) : null);
      const rawExpiry =
        effectiveTimer ??
        (typeof parsed.binary_expiry === "string" && parsed.binary_expiry.trim()
          ? parsed.binary_expiry.trim()
          : binaryExpiryLabel(data.timeframe));
      // Hard floor: whole minutes, minimum 3 — applies to platform-detected
      // timers as well, which is where the "1 min" regression leaked through.
      parsed.binary_expiry = normalizeBinaryExpiryLabel(rawExpiry, data.timeframe);
      // The stake cap is enforced here, never left to the model.
      const pct = numOrUndef(parsed.binary_invest_pct);
      const baselinePct = Math.min(
        BINARY_MAX_INVEST_PCT,
        Math.max(0.5, pct != null && pct > 0 ? pct : 1),
      );
      // Section 5B: sizing-only multiplier, hard-capped by the stake ceiling.
      const scaledPct = baselinePct * RISK_PROFILE_MULTIPLIER[riskProfile.applied];
      parsed.binary_invest_pct =
        Math.round(Math.min(BINARY_MAX_INVEST_PCT, Math.max(0.5, scaledPct)) * 100) / 100;
      if (riskProfile.applied === "Aggressive" && scaledPct > BINARY_MAX_INVEST_PCT) {
        (parsed as any).__risk_cap_flag = true;
      }
      parsed.binary_note = BINARY_RISK_NOTE;
      if (!parsed.trade_bias) parsed.trade_bias = dir === "UP" ? "Buy" : dir === "DOWN" ? "Sell" : "WAIT";
      // Binary contracts have no price levels — drop anything the model invented.
      parsed.entry = undefined;
      parsed.stop_loss = undefined;
      parsed.take_profit = undefined;
      parsed.risk_reward_ratio = undefined;
    }

    if (isManagement) {
      parsed.mode = "trade_management";
      const dir = (v: any) =>
        typeof v === "string" && v.trim()
          ? v.trim().toLowerCase().startsWith("s")
            ? "Sell"
            : "Buy"
          : null;
      // Support both Part 10 JOB B (`positions[]` with `detected_position`) and legacy flat single-position responses.
      const rawPositions: any[] = Array.isArray((parsed as any).positions)
        ? (parsed as any).positions
        : [
            {
              ...((parsed.detected_position ?? {}) as any),
              recommended_action: parsed.recommended_action ?? (parsed as any).action,
              new_sl: parsed.new_sl ?? (parsed as any).suggested_new_sl,
              management_reasoning: parsed.management_reasoning ?? (parsed as any).reasoning,
              invalidation_level: parsed.invalidation_level,
              next_check_trigger: parsed.next_check_trigger ?? (parsed as any).next_check,
              consistency_note: (parsed as any).consistency_note,
              position_pnl_note: parsed.position_pnl_note,
              confidence_pct: parsed.confidence_pct,
              hold_strength: (parsed as any).hold_strength,
            },
          ];
      const count = Math.max(rawPositions.length, inputPositions.length, 1);
      // Live quote -> account currency rate (cached, 3s timeout). Null on any
      // failure, in which case the cash figure stays gross in the quote currency.
      const { quote: quoteCcy } = pairCurrencies(data.pair);
      const quoteToAccountRate =
        quoteCcy && account_currency && quoteCcy !== account_currency
          ? await (await import("@/lib/fx-rate.server")).getFxRate(quoteCcy, account_currency)
          : null;
      const positions = Array.from({ length: count }, (_, i) => {
        const det = (rawPositions[i] ?? {}) as any;
        const nestedDet =
          det.detected_position && typeof det.detected_position === "object"
            ? (det.detected_position as Record<string, any>)
            : {};
        const user = (inputPositions[i] ?? null) as any;
        const direction = user?.direction ?? dir(det.direction ?? nestedDet.direction);
        const entry =
          user?.entry ?? numOrUndef(det.entry) ?? numOrUndef(nestedDet.entry) ?? null;
        // Trust the user's typed price first, then the price the model read
        // off the chart. Never a remembered/stale value.
        const currentPrice =
          suppliedCurrentPrice ??
          numOrUndef(det.current_price) ??
          numOrUndef(nestedDet.current_price) ??
          null;
        const floating = evaluateFloating({
          pair: data.pair,
          direction,
          entry,
          currentPrice,
        });
        const lotSize =
          user?.lot_size ?? numOrUndef(det.lot_size) ?? numOrUndef(nestedDet.lot_size) ?? null;
        const cash = estimateFloatingCash({
          pair: data.pair,
          market: data.market,
          signedMove: floating.signedMove,
          lotSize,
          accountCurrency: account_currency,
          currentPrice,
          quoteToAccountRate,
        });
        const reconciled = reconcilePositionManagementEntry({
          rawDet: det,
          userInput: user,
          index: i,
          pair: data.pair,
          market: data.market,
          accountCurrency: account_currency,
          suppliedCurrentPrice,
          quoteToAccountRate,
          cashEstimate: cash,
          floating,
          quoteCcy: quoteCcy ?? null,
        });
        const chartDet = !user ? verifiedChartPos?.detection.positions[i] : undefined;
        const chartNv = chartDet?.numeric_verification;
        if (chartNv && chartNv.status === "inconsistent" && chartNv.message) {
          const mv = Array.isArray(reconciled.missing_verifications)
            ? [...reconciled.missing_verifications]
            : [];
          if (!mv.includes(chartNv.message)) mv.push(chartNv.message);
          return {
            ...reconciled,
            numeric_verification: chartNv,
            missing_verifications: mv,
          };
        }
        return chartNv ? { ...reconciled, numeric_verification: chartNv } : reconciled;
      });
      const position = positions[0];
      const summary = buildManagementCoachAndExposureSummary({
        pair: data.pair,
        positions,
        aiExposureWarning: (parsed as any).exposure_warning,
        aiCoachNotes: (parsed as any).coach_notes,
      });
      parsed.positions = positions;
      parsed.exposure_warning = summary.exposure_warning;
      (parsed as any).coach_notes = summary.coach_notes;
      // Keep the legacy single-position fields populated from the primary position.
      parsed.open_position = { ...position, positions } as any;
      parsed.detected_position = position as any;
      parsed.new_sl = position.new_sl;
      parsed.recommended_action = position.recommended_action;
      parsed.management_reasoning = position.management_reasoning ?? parsed.management_reasoning ?? null;
      parsed.invalidation_level = position.invalidation_level ?? parsed.invalidation_level ?? null;
      parsed.next_check_trigger = position.next_check_trigger ?? parsed.next_check_trigger ?? null;
      parsed.position_pnl_note = position.position_pnl_note ?? parsed.position_pnl_note ?? null;
      (parsed as any).progress_to_tp_pct = position.progress_to_tp_pct;
      (parsed as any).unrealized_r = position.unrealized_r;
      (parsed as any).protection_status = position.protection_status;
      (parsed as any).original_sl = position.original_sl;
      (parsed as any).part10_note = position.part10_note;
      if (typeof parsed.confidence_pct !== "number" && typeof position.confidence_pct === "number") {
        parsed.confidence_pct = position.confidence_pct;
      }
      parsed.charged_credits = effectiveCost;
      parsed.refunded_credits = 0;
      if (continuationCreditApplied > 0) {
        parsed.continuation_credit_applied = continuationCreditApplied;
        parsed.continuation_source_charge_id = continuationSourceChargeId;
      }
      if (usedFreeScan) {
        parsed.charged_credits = 0;
        parsed.free_scan = true;
        parsed.free_scans_remaining = freeScansLeft ?? 0;
        parsed.free_scans_used = freeScansUsed ?? undefined;
        parsed.free_scans_limit = freeScansLimit ?? undefined;
      }
      const positionKey =
        providedKey ??
        buildPositionKey(data.pair, position.direction, position.entry, position.lot_size);
      parsed.position_key = positionKey;
      let resolvedPriorScans = priorScans;
      const detectedTicket =
        providedTicket ??
        extractBrokerPositionTicket({
          ticket: (rawPositions[0] as any)?.ticket ?? null,
          label: position.label,
        });
      if (!providedKey && positionKey && (detectedTicket || providedTradeId)) {
        const { data: exactRows } = await ctx.supabase
          .from("trades")
          .select("id, management_action, management_new_sl, created_at, position_key, closed_at, sl, tp, open_position")
          .eq("user_id", ctx.userId)
          .eq("scan_mode", "management")
          .eq("position_key", positionKey)
          .order("created_at", { ascending: false })
          .limit(10);
        resolvedPriorScans = filterMatchingOpenPositionHistory((exactRows ?? []) as any[], {
          verifiedPositionTicket: detectedTicket,
          explicitTradeId: providedTradeId,
          sl: position.sl,
          tp: position.tp,
        });
      }
      parsed.previous_actions = resolvedPriorScans.map((p) => ({ action: p.action, at: p.at }));

      parsed.detected_positions = verifiedChartPos?.detection.positions ?? [];
      parsed.chart_detection_status = verifiedChartPos?.detection.status ?? "unknown";
      const mgmtTradeRow = {
        user_id: ctx.userId,
        market: data.market,
        pair: data.pair,
        timeframe: data.timeframe,
        trade_type: data.trade_type,
        status: "OPEN",
        shared: false,
        scan_mode: "management",
        scanned_at: scannedAt,
        scan_duration_ms: Date.now() - scanStarted,
        scan_audit: {
          account_type,
          active_model: parsed.active_model ?? null,
          requested_model: requestedModel,
          responding_model: geminiModel,
          gemini_model: geminiModel,
          fallback_used: fallbackUsed,
          raw_trade_bias: rawTradeBias,
          normalized_verdict: parsed.recommended_action ?? parsed.trade_bias ?? null,
          retry_used: false,
          repair_used: false,
          safety_downgraded: false,
          safety_check_reason: null,
          safety_original_reason: null,
          prompt_version: promptVersion,
          prompt_hash: promptHash,
          chart_detection_status: verifiedChartPos?.detection.status ?? null,
          chart_detection_source: verifiedChartPos?.detection.source ?? null,
          chart_detection_fallback_used: Boolean(verifiedChartPos?.fallbackCalled),
          detected_positions: parsed.detected_positions,
          scan_job_id: ctx.scanJobId ?? null,
          ...(!ctx.scanJobId && chargeId ? { direct_charge_id: chargeId } : {}),
          image_sha256: serverImageSha256,
          ...(continuationCreditApplied > 0
            ? {
                continuation_credit_applied: continuationCreditApplied,
                continuation_source_charge_id: continuationSourceChargeId,
              }
            : {}),
          reminder_sources: buildReminderSourceSnapshot(parsed, "trade_management"),
        },
        position_key: positionKey,
        open_position: { ...position, positions } as any,
        detected_position: positions as any,
        direction:
          position.direction === "Sell"
            ? "short"
            : position.direction === "Buy"
              ? "long"
              : null,
        entry: typeof position.entry === "number" ? position.entry : null,
        sl: typeof position.sl === "number" ? position.sl : null,
        tp: typeof position.tp === "number" ? position.tp : null,
        confidence_pct: typeof parsed.confidence_pct === "number" ? parsed.confidence_pct : null,
        risk_assessment: parsed.risk_assessment ?? null,
        management_action: parsed.recommended_action,
        management_new_sl: parsed.new_sl,
        management_reasoning: parsed.management_reasoning ?? null,
        management_invalidation: parsed.invalidation_level ?? null,
        management_next_check: parsed.next_check_trigger ?? null,
        image_url: data.image_path ?? null,
      };
      if (ctx.scanJobId && !executionBudget.hasPersistenceReserve()) {
        // Late completion after lease window: only persist if job is still actively running with our token.
        const { data: liveJob } = await supabaseAdmin
          .from("scan_jobs")
          .select("status, execution_token")
          .eq("id", ctx.scanJobId)
          .eq("user_id", ctx.userId)
          .maybeSingle();
        if (
          liveJob &&
          (liveJob.status !== "running" ||
            (ctx.executionToken && liveJob.execution_token && liveJob.execution_token !== ctx.executionToken))
        ) {
          throw new Error(liveJob.status === "error" ? "job_already_error_or_refunded" : "stale_execution_token");
        }
      }
      const persistedMgmt = await persistCompletedTradeAtomically({
        supabaseAdmin,
        jobId: ctx.scanJobId ?? null,
        chargeId,
        userId: ctx.userId,
        executionToken: ctx.executionToken ?? null,
        tradeRow: mgmtTradeRow,
        jobResult: parsed,
        imageSha256: serverImageSha256,
      });
      if (typeof persistedMgmt.chargedCredits === "number") {
        parsed.charged_credits = persistedMgmt.chargedCredits;
      }
      if (typeof persistedMgmt.continuationCreditApplied === "number" && persistedMgmt.continuationCreditApplied > 0) {
        parsed.continuation_credit_applied = persistedMgmt.continuationCreditApplied;
        parsed.continuation_source_charge_id = persistedMgmt.continuationSourceChargeId ?? null;
      }
      tradePersisted = true;
      await emitRunTelemetry("done", null);
      if (ctx.onAnalysisPersisted) {
        await ctx.onAnalysisPersisted({
          trade_id: persistedMgmt.tradeId,
          result: parsed,
          scanned_at: scannedAt,
        });
      }
      try {
        const { settleReferralAfterScan } = await import("@/lib/referral.server");
        await settleReferralAfterScan(ctx.userId);
      } catch {
        // Non-critical referral settlement must never fail a persisted scan.
      }
      return { trade_id: persistedMgmt.tradeId, result: parsed, scanned_at: scannedAt };
    }

    // Enforce mandatory confirmation & low-confidence/gate rules BEFORE billing & sizing
    // so unresolved confirmation holds (e.g. missing structural break / displacement +
    // wait_for_confirmation) never bill or size as an executable pending/live order.
    const confirmationCheck = enforceMandatoryConfirmationAndVerdictRules(parsed, {
      isBinary,
      isManagement,
      safetyDowngraded,
    });
    if (confirmationCheck.blockedForConfirmation && !safetyReason) {
      safetyReason = `Confirmation required before execution (${confirmationCheck.enforcedVerdict ?? "CONDITIONAL"})`;
    }

    // Clear any spurious pending/spot fields on Binary or non-actionable outputs BEFORE billing & sizing.
    if (isBinary || isNonActionableScanResult(parsed) || safetyDowngraded) {
      parsed.pending_order_type = null;
      parsed.pending_entry = null;
      parsed.pending_stop_loss = null;
      parsed.pending_take_profit = null;
      parsed.pending_lot_size = null;
      parsed.pending_note = null;
    }

    // Deterministic lot-size math — computed in code, not taken from the AI's own recommendation.
    // Verdict-based pricing: full fee applies ONLY when the customer receives a
    // valid deliverable setup that is NOT explicitly blocked by safety,
    // confirmation, invalidation, hard block, or open-position restrictions.
    // Stray numeric order fields on an explicitly blocked result must never
    // count as deliverable. Non-actionable / blocked WAIT outcomes retain only
    // the flat 15 CR review fee and settle the excess atomically on completion.
    const posNum = (v: unknown): v is number =>
      typeof v === "number" && Number.isFinite(v) && v > 0;
    const explicitExecutionBlocked = isExecutionExplicitlyBlockedForBilling(parsed, {
      safetyDowngraded,
      blockedForConfirmation: confirmationCheck.blockedForConfirmation,
      openPositionAdvisory: isOpenPositionAdvisoryResult(parsed),
    });
    const liveLevels =
      posNum(parsed.entry) && posNum(parsed.stop_loss) && posNum(parsed.take_profit);
    const pendingLevels =
      posNum(parsed.pending_entry) &&
      posNum(parsed.pending_stop_loss) &&
      posNum(parsed.pending_take_profit);
    const actionable = isBinary
      ? !explicitExecutionBlocked &&
        (parsed.binary_direction === "UP" || parsed.binary_direction === "DOWN")
      : !explicitExecutionBlocked && isActionableBias(parsed.trade_bias) && liveLevels;
    const hasPending =
      !isBinary &&
      !isNonActionableScanResult(parsed) &&
      !explicitExecutionBlocked &&
      !!parsed.pending_order_type &&
      pendingLevels;
    const hasFullOrderLevels = !isBinary && !explicitExecutionBlocked && (liveLevels || pendingLevels);
    // Binary has no SL/TP — a directional UP/DOWN call is its deliverable.
    const deliverable = actionable || hasFullOrderLevels;
    const isLowClarity =
      !usedFreeScan &&
      !safetyKeepsFullCharge(safetyDowngraded, deliverable) &&
      typeof parsed.confidence_pct === "number" &&
      parsed.confidence_pct < 30;
    const diff = !usedFreeScan && !safetyKeepsFullCharge(safetyDowngraded, deliverable)
      ? Math.max(0, cost - WAIT_REVIEW_FEE)
      : 0;
    let partialRefundTargetRetained: number | null = null;
    let partialRefundReason: string | null = null;

    parsed.charged_credits = cost;
    parsed.refunded_credits = 0;
    if (usedFreeScan) {
      parsed.charged_credits = 0;
      parsed.free_scan = true;
      parsed.free_scans_remaining = freeScansLeft ?? 0;
      parsed.free_scans_used = freeScansUsed ?? undefined;
      parsed.free_scans_limit = freeScansLimit ?? undefined;
    } else if (safetyKeepsFullCharge(safetyDowngraded, deliverable)) {
      // Full deliverable (valid live/pending Entry + SL + TP, or binary UP/DOWN).
    } else if (diff > 0) {
      partialRefundTargetRetained = WAIT_REVIEW_FEE;
      partialRefundReason = isLowClarity
        ? `Unclear chart refund · flat ${WAIT_REVIEW_FEE} CR analysis fee`
        : `WAIT verdict refund · flat ${WAIT_REVIEW_FEE} CR analysis fee`;
      // Tentative values only until persist_completed_scan_trade returns authoritative
      // DB settlement amounts (wallet/subscription/cap-aware).
      parsed.charged_credits = WAIT_REVIEW_FEE;
      parsed.refunded_credits = diff;
      (parsed as any).refund_requested_credits = diff;
      if (isLowClarity) parsed.low_clarity_refund = true;
    } else {
      parsed.charged_credits = Math.min(cost, WAIT_REVIEW_FEE);
      if (isLowClarity) parsed.low_clarity_refund = true;
    }

    const aggressiveCapped = !!(parsed as any).__risk_cap_flag;
    const isPendingForLot =
      Boolean(parsed.pending_order_type) && typeof parsed.pending_entry === "number";
    const lotEntry = isPendingForLot ? (parsed.pending_entry as number) : (parsed.entry as number | null);
    const lotSl = isPendingForLot
      ? ((parsed.pending_stop_loss as number | null) ?? (parsed.stop_loss as number | null))
      : ((parsed.stop_loss as number | null) ?? (parsed.pending_stop_loss as number | null));
    const dirStr = String(
      parsed.pending_order_type ?? parsed.trade_bias ?? (parsed as any).direction ?? "",
    ).toUpperCase();
    const isSellForLot =
      dirStr.includes("SELL") ||
      dirStr.startsWith("S") ||
      (typeof lotEntry === "number" && typeof lotSl === "number" && lotSl > lotEntry);

    // Self-derived conversion if pair itself gives rate (e.g. EURUSD on EUR account -> 1 / entry)
    const selfRate =
      lotEntry != null && sizingSpec.profitCurrency && sizingSpec.baseCurrency === account_currency
        ? resolveSelfDerivedProfitToAccountRate({
            profitCurrency: sizingSpec.profitCurrency,
            baseCurrency: sizingSpec.baseCurrency,
            quoteCurrency: sizingSpec.quoteCurrency,
            accountCurrency: account_currency,
            referencePrice: lotEntry,
          })
        : null;
    const fxMetaForLot = resolvedFxQuote
      ? resolvedFxQuote
      : selfRate && sizingSpec.profitCurrency
        ? {
            from: sizingSpec.profitCurrency,
            to: account_currency,
            rate: selfRate.rate,
            provider: selfRate.source,
            rateTimestampIso: promptNow.toISOString(),
            fresh: true,
          }
        : null;

    const lotResolution = resolveLotSizingForScan({
      isBinary,
      isManagement,
      nonActionable: isNonActionableScanResult(parsed) || safetyDowngraded,
      lotSizingMode: lot_sizing_mode,
      pair: normalizedPair || data.pair,
      market: data.market,
      balance: current_balance,
      riskPct: risk_per_trade_pct,
      effectiveRiskPctOverride: profileContext.effective_risk_pct,
      maxAllowedRiskPct: profileContext.prop_max_allowed_risk_pct,
      riskProfileApplied: riskProfile.applied,
      isPropFirm: account_type === "prop_firm",
      throttleActive,
      accountCurrency: account_currency,
      entry: lotEntry,
      stopLoss: lotSl,
      isSell: isSellForLot,
      entryZoneLow: isPendingForLot ? null : (numOrUndef((parsed as any).entry_zone_low) ?? null),
      entryZoneHigh: isPendingForLot ? null : (numOrUndef((parsed as any).entry_zone_high) ?? null),
      isPending: isPendingForLot,
      fxQuote: fxMetaForLot,
      fxRateStale: resolvedFxStale,
      accountLeverage: profileContext.account_leverage,
    });
    const serverAckSpec = buildRiskAcknowledgementSpec({
      accountType: account_type,
      riskPerTradePct: risk_per_trade_pct,
      riskProfile: riskProfile.applied,
    });
    const callerConfirmedElevated = Boolean((data as any).confirm_higher_risk);
    const serverWithholdsElevatedLot =
      !isBinary &&
      !isManagement &&
      lot_sizing_mode === "automatic" &&
      !isNonActionableScanResult(parsed) &&
      !safetyDowngraded &&
      !callerConfirmedElevated &&
      (serverAckSpec.required ||
        (profileContext.effective_risk_pct != null &&
          profileContext.effective_risk_pct > risk_per_trade_pct + 1e-8));

    const suggested_lot_size = serverWithholdsElevatedLot
      ? undefined
      : lotResolution.suggested_lot_size;
    if (!serverWithholdsElevatedLot && lotResolution.suggested_lot_below_min) {
      (parsed as any).suggested_lot_below_min = true;
    }

    parsed.suggested_lot_size = suggested_lot_size;
    parsed.user_lot_size = data.user_lot_size;
    parsed.lot_sizing_mode = lot_sizing_mode;
    parsed.elevated_risk_confirmed = callerConfirmedElevated;
    delete (parsed as any).__risk_cap_flag;

    const effectiveLotNote = serverWithholdsElevatedLot
      ? `Automatic lot sizing withheld until elevated risk (${Number((profileContext.effective_risk_pct ?? 0).toFixed(2))}%) is explicitly confirmed.`
      : lotResolution.lot_sizing_note;

    const lotTp = isPendingForLot
      ? ((parsed.pending_take_profit as number | null) ?? (parsed.take_profit as number | null))
      : ((parsed.take_profit as number | null) ?? (parsed.tp2 as number | null));
    const lotRr =
      typeof lotEntry === "number" &&
      typeof lotSl === "number" &&
      typeof lotTp === "number" &&
      Math.abs(lotEntry - lotSl) > 0
        ? Math.abs(lotTp - lotEntry) / Math.abs(lotEntry - lotSl)
        : null;
    const actualPlannedCashReward =
      !serverWithholdsElevatedLot &&
      typeof lotResolution.actual_planned_cash_risk === "number" &&
      lotRr != null
        ? Math.round(lotResolution.actual_planned_cash_risk * lotRr * 100) / 100
        : null;

    reconcilePostNormalizationScanResult(parsed, {
      isBinary,
      isManagement,
      safetyDowngraded,
      profile: profileContext,
      suggestedLotSize: suggested_lot_size,
      suggestedLotBelowMin: serverWithholdsElevatedLot ? false : lotResolution.suggested_lot_below_min,
      lotSizingNote: effectiveLotNote,
      actualPlannedCashRisk: serverWithholdsElevatedLot ? null : lotResolution.actual_planned_cash_risk,
      actualPlannedCashReward,
      elevatedRiskWithheld: serverWithholdsElevatedLot,
      minLotCashRisk: lotResolution.min_lot_cash_risk,
      minLotRiskPct: lotResolution.min_lot_risk_pct,
      fxConversion:
        fxMetaForLot && fxMetaForLot.from !== account_currency
          ? {
              from: fxMetaForLot.from,
              to: account_currency,
              profitCurrency: fxMetaForLot.from,
              accountCurrency: account_currency,
              rate: fxMetaForLot.rate,
              provider: fxMetaForLot.provider,
              source: fxMetaForLot.provider,
              rate_timestamp_iso: fxMetaForLot.rateTimestampIso,
              fetchedAt: fxMetaForLot.rateTimestampIso,
              stale: !fxMetaForLot.fresh,
            }
          : null,
      fxStatusMessage: resolvedFxStatusMsg,
      brokerSpecStatus: lotResolution.broker_spec_status,
      marginAssessment: lotResolution.margin_assessment,
      closedLossesToday,
      throttleActive,
      dailyRealizedLossStatus: dailyLossSummary.status,
      openPositionsProvided:
        manualInputPositions.length > 0 || verifiedChartPos?.detection.status === "confirmed",
      requestContext,
      pair: normalizedPair || data.pair,
      userPositions: manualInputPositions,
      verifiedChartDetection: verifiedChartPos?.detection ?? null,
    });

    // Section 5B reporting: what was ACTUALLY used for sizing this scan.
    parsed.risk_profile_applied = riskProfile.applied;
    parsed.risk_profile_requested = riskProfile.requested;
    parsed.risk_profile_auto_downgraded = riskProfile.autoDowngraded;
    parsed.risk_profile_note = riskProfile.note;
    const riskFlags = [
      ...(riskProfile.note ? [riskProfile.note] : []),
      ...(aggressiveCapped ? [AGGRESSIVE_CAP_FLAG] : []),
    ];
    if (riskFlags.length) {
      const existing = parsed.flags;
      parsed.flags = Array.isArray(existing)
        ? [...existing, ...riskFlags]
        : existing == null
          ? riskFlags
          : typeof existing === "string"
            ? [existing, ...riskFlags]
            : { ...existing, risk_profile: riskFlags };
    }

    const tradeRow = {
      user_id: ctx.userId,
      market: data.market,
      pair: normalizedPair,
      timeframe: data.timeframe,
      trade_type: data.trade_type,
      status: "graded",
      scan_mode: "entry",
      scanned_at: scannedAt,
      scan_duration_ms: Date.now() - scanStarted,
      scan_audit: {
        account_type,
        active_model: parsed.active_model ?? null,
        requested_model: requestedModel,
        responding_model: geminiModel,
        gemini_model: geminiModel,
        fallback_used: fallbackUsed,
        raw_trade_bias: rawTradeBias,
        normalized_verdict: parsed.trade_bias ?? null,
        prompt_version: promptVersion,
        prompt_hash: promptHash,
        kill_zone: (parsed as any).kill_zone ?? (parsed as any).killzone ?? data.session_context ?? null,
        entry_order_type: parsed.entry_order_type ?? parsed.pending_order_type ?? null,
        entry_zone_low: parsed.entry_zone_low ?? parsed.entry ?? parsed.pending_entry ?? null,
        entry_zone_high: parsed.entry_zone_high ?? parsed.entry ?? parsed.pending_entry ?? null,
        tp1: parsed.tp1 ?? null,
        tp2: parsed.tp2 ?? parsed.take_profit ?? parsed.pending_take_profit ?? null,
        tp3: parsed.tp3 ?? null,
        safety_check_reason: safetyReason,
        safety_original_reason: originalSafetyReason,
        retry_used: safetyRetryUsed,
        repair_used: safetyRetryUsed,
        repair_requested_model: repairRequestedModel,
        repair_responding_model: repairRespondingModel,
        repair_fallback_used: repairFallbackUsed,
        safety_downgraded: safetyDowngraded,
        confirmation_downgraded:
          Boolean(preRepairConfirmation.blockedForConfirmation || confirmationCheck.blockedForConfirmation),
        reminder_safety_hold: (parsed as any).reminder_safety_hold ?? null,
        request_context: requestContext,
        open_position_detected: Boolean((parsed as any).open_position_detected),
        chart_detection_status: (parsed as any).chart_detection_status ?? verifiedChartPos?.detection.status ?? null,
        chart_detection_source: verifiedChartPos?.detection.source ?? null,
        chart_detection_fallback_used: Boolean(verifiedChartPos?.fallbackCalled),
        execution_authorized: (parsed as any).execution_authorized ?? null,
        execution_status: (parsed as any).execution_status ?? null,
        market_opportunity: (parsed as any).market_opportunity ?? null,
        detected_positions: (parsed as any).detected_positions ?? null,
        additional_entry_exposure_verified:
          requestContext === "additional_entry"
            ? Boolean((parsed as any).additional_entry_context?.has_verified_position_context)
            : null,
        scan_job_id: ctx.scanJobId ?? null,
        ...(!ctx.scanJobId && chargeId ? { direct_charge_id: chargeId } : {}),
        image_sha256: serverImageSha256,
        reminder_sources: buildReminderSourceSnapshot(parsed, isBinary ? "binary" : "entry"),
      },
      shared: false,
      detected_position: (parsed as any).detected_position ?? null,
      entry: typeof parsed.entry === "number" ? parsed.entry : null,
      sl: typeof parsed.stop_loss === "number" ? parsed.stop_loss : null,
      tp: typeof parsed.take_profit === "number" ? parsed.take_profit : null,
      tp1: typeof parsed.tp1 === "number" ? parsed.tp1 : null,
      tp2:
        typeof parsed.tp2 === "number"
          ? parsed.tp2
          : typeof parsed.take_profit === "number"
            ? parsed.take_profit
            : typeof parsed.pending_take_profit === "number"
              ? parsed.pending_take_profit
              : null,
      tp3: typeof parsed.tp3 === "number" ? parsed.tp3 : null,
      pending_order_type: parsed.pending_order_type ?? null,
      pending_entry: parsed.pending_entry ?? null,
      pending_sl: parsed.pending_stop_loss ?? null,
      pending_tp: parsed.pending_take_profit ?? null,
      pending_lot_size: parsed.pending_lot_size ?? null,
      direction: (() => {
        if (isBinary) return parsed.binary_direction === "DOWN" ? "short" : "long";
        const bias = String(parsed.trade_bias ?? "").toLowerCase();
        if (/sell|short|bear/.test(bias)) return "short";
        if (/buy|long|bull/.test(bias)) return "long";
        const e = parsed.entry, t = parsed.take_profit, s = parsed.stop_loss;
        if (typeof e === "number" && typeof t === "number") return t < e ? "short" : "long";
        if (typeof e === "number" && typeof s === "number") return s > e ? "short" : "long";
        return "long";
      })(),
      score: typeof parsed.score === "number" ? Math.round(parsed.score) : null,
      gates: parsed.gates ?? null,
      gates_passed: typeof parsed.gates_passed === "number" ? parsed.gates_passed : null,
      invalidation_triggered: !!parsed.invalidation_triggered,
      invalidation_reason: parsed.invalidation_reason ?? null,
      confidence_pct: typeof parsed.confidence_pct === "number" ? parsed.confidence_pct : null,
      trade_bias: parsed.trade_bias ?? null,
      risk_reward_ratio:
        typeof parsed.risk_reward_ratio === "number" ? parsed.risk_reward_ratio : null,
      risk_assessment: parsed.risk_assessment ?? null,
      prop_firm_notes: account_type === "prop_firm" ? parsed.prop_firm_notes ?? null : null,
      overall_rationale: parsed.overall_rationale ?? null,
      flags: (parsed.flags ?? null) as any,
      image_url: data.image_path ?? null,
      management_next_check:
        typeof (parsed as any).next_check_trigger === "string"
          ? (parsed as any).next_check_trigger
          : null,
    };

    if (ctx.scanJobId && !executionBudget.hasPersistenceReserve()) {
      const { data: liveJob } = await supabaseAdmin
        .from("scan_jobs")
        .select("status, execution_token")
        .eq("id", ctx.scanJobId)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (
        liveJob &&
        (liveJob.status !== "running" ||
          (ctx.executionToken && liveJob.execution_token && liveJob.execution_token !== ctx.executionToken))
      ) {
        throw new Error(liveJob.status === "error" ? "job_already_error_or_refunded" : "stale_execution_token");
      }
    }
    const persistedEntry = await persistCompletedTradeAtomically({
      supabaseAdmin,
      jobId: ctx.scanJobId ?? null,
      chargeId,
      userId: ctx.userId,
      executionToken: ctx.executionToken ?? null,
      tradeRow,
      jobResult: parsed,
      partialRefundTargetRetained,
      partialRefundReason,
      imageSha256: serverImageSha256,
    });
    if (persistedEntry.managementContinuationEligible) {
      parsed.management_continuation_eligible = true;
      parsed.management_continuation_expires_at =
        persistedEntry.managementContinuationExpiresAt ?? null;
    }
    tradePersisted = true;
    if (partialRefundTargetRetained != null) {
      if (persistedEntry.partialRefundSettled) {
        if (typeof persistedEntry.chargedCredits === "number") {
          parsed.charged_credits = persistedEntry.chargedCredits;
        }
        if (typeof persistedEntry.refundedCredits === "number") {
          parsed.refunded_credits = persistedEntry.refundedCredits;
        }
        if (typeof persistedEntry.refundRequestedCredits === "number") {
          (parsed as any).refund_requested_credits = persistedEntry.refundRequestedCredits;
        }
        if (typeof persistedEntry.refundNonRestorableCredits === "number") {
          (parsed as any).refund_non_restorable_credits = persistedEntry.refundNonRestorableCredits;
        }
        if (persistedEntry.partialRefundStatus) {
          (parsed as any).partial_refund_status = persistedEntry.partialRefundStatus;
        }
        if (typeof persistedEntry.walletRefunded === "number") {
          (parsed as any).partial_refund_wallet_credits = persistedEntry.walletRefunded;
        }
        if (typeof persistedEntry.subscriptionRefunded === "number") {
          (parsed as any).partial_refund_subscription_credits = persistedEntry.subscriptionRefunded;
        }
      } else {
        // Never invoke untracked partial refunds in production when `chargeId` is absent.
        // When `chargeId` is present, always bind `_charge_id` so 0046 enforces atomic
        // idempotent source restoration (and pre-0046 3-arg RPCs reject the 4th arg cleanly).
        if (!chargeId) {
          console.error("post-persist wait refund skipped: missing_charge_id");
          parsed.charged_credits = cost;
          parsed.refunded_credits = 0;
        } else {
          const fallbackAmount = Math.max(0, cost - partialRefundTargetRetained);
          const { error: refundErr } = await supabaseAdmin.rpc("refund_scan_credits", {
            _user_id: ctx.userId,
            _amount: fallbackAmount,
            _description: partialRefundReason ?? `WAIT verdict refund · flat ${WAIT_REVIEW_FEE} CR analysis fee`,
            _charge_id: chargeId,
          });
          if (refundErr) {
            console.error("post-persist wait refund fallback failed", refundErr);
            parsed.charged_credits = cost;
            parsed.refunded_credits = 0;
          } else {
            parsed.charged_credits = partialRefundTargetRetained;
            parsed.refunded_credits = fallbackAmount;
          }
        }
      }
    }
    await emitRunTelemetry("done", null);
    const tradeId = persistedEntry.tradeId;

    // Remember this call so the next scan on the same pair can ask the user
    // how it played out (and feed that back to the model).
    if (deliverable) {
      const { error: outcomeErr } = await ctx.supabase.from("scan_outcomes").insert({
        trade_id: tradeId,
        user_id: ctx.userId,
        pair: normalizedPair,
        timeframe: data.timeframe,
        trade_type: data.trade_type,
        verdict_kind: isBinary ? "binary" : liveLevels ? "live" : "pending",
        trade_bias: parsed.trade_bias ?? null,
        gates_passed: typeof parsed.gates_passed === "number" ? parsed.gates_passed : null,
        entry: (liveLevels ? parsed.entry : parsed.pending_entry) ?? null,
        sl: (liveLevels ? parsed.stop_loss : parsed.pending_stop_loss) ?? null,
        tp: (liveLevels ? parsed.take_profit : parsed.pending_take_profit) ?? null,
        outcome: "pending",
      });
      if (outcomeErr) console.error("scan_outcomes insert failed", outcomeErr);
    }

    // Auto-post: a live (non-pending, non-WAIT) call with 3+ gates goes straight
    // to the creator's profile and the community feed unless they opted out.
    //
    // HARD RULE: binary results never auto-publish, regardless of the toggle.
    // We treat a scan as binary if any signal says so — trade_type, the graded
    // result mode, the detected platform, or the creator's instrument type —
    // so a mislabelled trade_type can't slip a Higher/Lower call onto the feed.
    // Manual sharing of a binary result stays available (shareTradeToFeed /
    // manual signal flow).
    const binaryResult =
      isBinary ||
      (parsed as any).mode === "binary" ||
      data.trade_type === "Binary" ||
      (profile as any).instrument_type === "Binary" ||
      (profile as any).account_type === "binary" ||
      /quotex|iq ?option|expert ?option|pocket ?option|binary/i.test(data.platform ?? "");
    const autoPostEnabled = (profile as any).auto_post_enabled !== false && !binaryResult;
    // Thresholds are ratios of whatever gate system the active prompt defines
    // (5 gates, 9 gates, renamed gates via the admin field map) — never a
    // hardcoded count. countGates() runs after applyFieldMap, so aliases count.
    const { countGates, AUTO_POST_GATE_RATIO, PENDING_AUTO_POST_GATE_RATIO } = await import(
      "@/lib/scan-field-map"
    );
    const gateTally = countGates(parsed);
    const autoPostDecision = canAutoPostScanResult({
      autoPostEnabled,
      binaryResult,
      safetyDowngraded,
      parsed,
      actionable,
      hasPending,
      gateTally,
      liveThreshold: AUTO_POST_GATE_RATIO,
      pendingThreshold: PENDING_AUTO_POST_GATE_RATIO,
    });
    let shouldNotifyFollowers = false;
    if (autoPostDecision.live) {
      const AUTO_POST_UNLOCK_COST = 50;
      const { error: shareErr } = await ctx.supabase
        .from("trades")
        .update({ shared: true, unlock_cost: AUTO_POST_UNLOCK_COST })
        .eq("id", tradeId)
        .eq("user_id", ctx.userId);
      if (shareErr) console.error("auto-post failed", shareErr);
      else {
        parsed.auto_posted = true;
        parsed.auto_post_unlock_cost = AUTO_POST_UNLOCK_COST;
        shouldNotifyFollowers = true;
      }
    }

    // Auto-post pending setups (resting Buy/Sell Limit/Stop orders). Same
    // opt-out toggle as live calls, but cheaper to unlock since the level
    // hasn't triggered yet. Gate floor is 40% of gates (2/5 on v23) vs 60% for
    // live calls: a valid R:R alone isn't confluence, and viewers pay before
    // anything triggers.
    if (autoPostDecision.pending) {
      const PENDING_AUTO_POST_UNLOCK_COST = 20;
      const { error: pendShareErr } = await ctx.supabase
        .from("trades")
        .update({ shared: true, unlock_cost: PENDING_AUTO_POST_UNLOCK_COST })
        .eq("id", tradeId)
        .eq("user_id", ctx.userId);
      if (pendShareErr) console.error("pending auto-post failed", pendShareErr);
      else {
        parsed.auto_posted = true;
        parsed.auto_post_unlock_cost = PENDING_AUTO_POST_UNLOCK_COST;
        shouldNotifyFollowers = true;
      }
    }

    // Persist job completion BEFORE non-critical follower push fan-out and referral
    // settlement so downstream subrequest limits or timeouts cannot strand a finished job.
    if (ctx.onAnalysisPersisted) {
      await ctx.onAnalysisPersisted({ trade_id: tradeId, result: parsed, scanned_at: scannedAt });
    }

    if (shouldNotifyFollowers) {
      try {
        const { notifyFollowersOfNewTrade } = await import("@/lib/follower-alerts.server");
        await notifyFollowersOfNewTrade(ctx.userId, tradeId);
      } catch {
        // A failed fan-out must never fail the scan.
      }
    }

    {
      try {
        // First completed scan releases any pending referral reward.
        const { settleReferralAfterScan } = await import("@/lib/referral.server");
        await settleReferralAfterScan(ctx.userId);
      } catch {
        // Non-critical referral settlement must never trigger scan failure.
      }
    }
    return { trade_id: tradeId, result: parsed, scanned_at: scannedAt };
    } catch (postDebitErr: any) {
      if (tradePersisted) {
        throw postDebitErr;
      }
      const msg = typeof postDebitErr?.message === "string" ? postDebitErr.message : "analysis_failed";
      await emitRunTelemetry("error", msg);
      if (!FENCING_ABORT_CODES.has(msg) && postDebitErr?.refundConfirmed === undefined) {
        const ref = await refund(`Scan failed (${msg})`, msg);
        Object.assign(postDebitErr, ref);
      }
      throw postDebitErr;
    }
}

/**
 * Runs a queued job if a global grading slot is free, otherwise leaves it queued.
 * The chart image is pulled from storage so large base64 payloads never sit in
 * the job row or travel through the request that started the scan.
 */
export type ScanJobCompletionParams = {
  jobId: string;
  userId: string;
  status: "done" | "error" | "queued";
  result: any;
  tradeId: string | null;
  errorCode: string | null;
  rpcFinish: () => Promise<{ error?: { message?: string } | null }>;
  adminFallbackUpdate: (patch: {
    status: "done" | "error" | "queued";
    result?: any;
    trade_id?: string | null;
    error_code: string | null;
    finished_at: string | null;
    started_at?: null;
  }) => Promise<{ error?: { message?: string } | null }>;
  logger?: Pick<Console, "error" | "warn">;
};

/**
 * Persists scan_jobs completion with explicit RPC error checking and an
 * ownership-scoped admin fallback so a transient RPC failure after `trades`
 * persistence cannot strand a completed job in `running`.
 */
export async function persistScanJobCompletion(params: ScanJobCompletionParams): Promise<boolean> {
  const logger = params.logger ?? console;
  let rpcErrMsg: string | null = null;
  try {
    const res = await params.rpcFinish();
    if (!res?.error) return true;
    rpcErrMsg = res.error.message || "finish_scan_job_rpc_error";
  } catch (err) {
    rpcErrMsg = err instanceof Error ? err.message : "finish_scan_job_exception";
  }

  logger.warn("[scan_jobs] finish_scan_job failed; trying scoped fallback", {
    jobId: params.jobId,
    status: params.status,
    error: rpcErrMsg,
  });

  const patch: {
    status: "done" | "error" | "queued";
    result?: any;
    trade_id?: string | null;
    error_code: string | null;
    finished_at: string | null;
    started_at?: null;
  } = {
    status: params.status,
    error_code: params.errorCode,
    finished_at: params.status === "queued" ? null : new Date().toISOString(),
  };
  if (params.result != null) patch.result = params.result;
  if (params.tradeId != null) patch.trade_id = params.tradeId;
  if (params.status === "queued") patch.started_at = null;

  try {
    const fb = await params.adminFallbackUpdate(patch);
    if (!fb?.error) return true;
    logger.error("[scan_jobs] fallback completion update failed", {
      jobId: params.jobId,
      status: params.status,
      error: fb.error.message || "fallback_update_error",
    });
    return false;
  } catch (err) {
    logger.error("[scan_jobs] fallback completion threw", {
      jobId: params.jobId,
      status: params.status,
      error: err instanceof Error ? err.message : "fallback_exception",
    });
    return false;
  }
}

export async function processScanJob(jobId: string, ctx: EngineCtx) {
  const { data: job, error: jobErr } = await ctx.supabase
    .from("scan_jobs")
    .select("id,user_id,status,input,result,trade_id,error_code,created_at,started_at")
    .eq("id", jobId)
    .maybeSingle();
  if (jobErr) throw jobErr;
  if (!job) throw new Error("job_not_found");
  if (job.status === "done" && job.trade_id) {
    const { data: trade } = await ctx.supabase.from("trades").select("scanned_at").eq("id", job.trade_id).maybeSingle();
    return { status: "done" as const, result: job.result, trade_id: job.trade_id, error_code: null, scanned_at: trade?.scanned_at ?? null };
  }
  if (
    job.status === "running" ||
    (job.status === "error" && job.error_code === "timeout" && !job.trade_id) ||
    (job.status === "done" && !job.trade_id)
  ) {
    const { recoverScanJobWithAdmin } = await import("@/lib/scan-recovery.server");
    const recovered = await recoverScanJobWithAdmin(job, ctx.userId);
    if (recovered.recovered) {
      return {
        status: recovered.status,
        result: recovered.result,
        trade_id: recovered.trade_id,
        error_code: recovered.error_code,
        scanned_at: recovered.scanned_at,
      };
    }
  }
  if (job.status === "error") {
    return { status: "error" as const, result: job.result, trade_id: job.trade_id, error_code: job.error_code, scanned_at: null };
  }
  if (job.status === "running") return { status: "running" as const };

  const { data: claimed, error: claimErr } = await ctx.supabase.rpc("claim_scan_job", {
    _job_id: jobId,
    // Load test (2,000 concurrent scans, empirical 13–19s grading latency) showed
    // 25 slots drains the burst in ~29 min. 150 slots keeps p95 end-to-end under ~1 min.
    _max_running: 150,
  });
  if (claimErr) throw claimErr;
  if (claimed !== true) return { status: "queued" as const };

  let claimedRow: {
    execution_token?: string | null;
    started_at?: string | null;
    lease_expires_at?: string | null;
  } | null = null;
  const { data: fullClaimRow, error: tokErr } = await ctx.supabase
    .from("scan_jobs")
    .select("execution_token,started_at,lease_expires_at")
    .eq("id", jobId)
    .maybeSingle();
  if (tokErr && (tokErr.code === "42703" || /execution_token|lease_expires_at|schema cache/i.test(tokErr.message ?? ""))) {
    const { data: fbRow } = await ctx.supabase
      .from("scan_jobs")
      .select("execution_token,started_at")
      .eq("id", jobId)
      .maybeSingle();
    claimedRow = (fbRow as any) ?? null;
  } else {
    claimedRow = (fullClaimRow as any) ?? null;
  }
  const executionToken = (claimedRow?.execution_token as string | null) ?? null;
  const claimStartedAtMs =
    claimedRow?.started_at && Number.isFinite(Date.parse(claimedRow.started_at))
      ? Date.parse(claimedRow.started_at)
      : undefined;
  const claimLeaseExpiresAtMs =
    claimedRow?.lease_expires_at && Number.isFinite(Date.parse(claimedRow.lease_expires_at))
      ? Date.parse(claimedRow.lease_expires_at)
      : undefined;

  type PersistedScanResult = { result: any; trade_id: string; scanned_at: string };
  let persistedDone = false;
  let persistedOut: PersistedScanResult | null = null;
  const setPersistedOut = (saved: PersistedScanResult) => {
    persistedOut = saved;
  };
  const finish = async (status: "done" | "error", result: any, tradeId: string | null, code: string | null) => {
    const ok = await persistScanJobCompletion({
      jobId,
      userId: ctx.userId,
      status,
      result,
      tradeId,
      errorCode: code,
      rpcFinish: async () =>
        await ctx.supabase.rpc("finish_scan_job", {
          _job_id: jobId,
          _status: status,
          _result: result,
          _trade_id: tradeId,
          _error_code: code,
        }),
      adminFallbackUpdate: async (patch) => {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        let q = supabaseAdmin
          .from("scan_jobs")
          .update(patch)
          .eq("id", jobId)
          .eq("user_id", ctx.userId);
        if (patch.status !== "done") {
          q = q.neq("status", "done");
        }
        return await q;
      },
    });
    if (ok && status === "done") {
      persistedDone = true;
    }
    return ok;
  };

  try {
    const input = job.input as any;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: file, error: dlErr } = await supabaseAdmin.storage
      .from("chart-uploads")
      .download(input.image_path);
    if (dlErr || !file) throw new Error("chart_unavailable");
    const buf = Buffer.from(await file.arrayBuffer());
    const mime = input.image_mime || file.type || "image/jpeg";

    const out = await runAnalysis(
      { ...input, image_mime: mime, image_base64: buf.toString("base64") },
      {
        ...ctx,
        scanJobId: jobId,
        executionToken,
        claimStartedAtMs,
        claimLeaseExpiresAtMs,
        onAnalysisPersisted: async (saved) => {
          const marked = await finish("done", saved.result as any, saved.trade_id, null);
          if (marked) {
            setPersistedOut(saved);
          }
        },
      },
    );
    if (!persistedDone) {
      await finish("done", out.result as any, out.trade_id, null);
    }
    return { status: "done" as const, result: out.result, trade_id: out.trade_id, scanned_at: out.scanned_at };
  } catch (err: any) {
    const savedSnapshot = persistedOut as PersistedScanResult | null;
    if (persistedDone && savedSnapshot) {
      return {
        status: "done" as const,
        result: savedSnapshot.result,
        trade_id: savedSnapshot.trade_id,
        scanned_at: savedSnapshot.scanned_at,
      };
    }
    if (persistedDone) {
      const { recoverScanJobWithAdmin } = await import("@/lib/scan-recovery.server");
      const recovered = await recoverScanJobWithAdmin({ ...job, status: "running" }, ctx.userId);
      if (recovered.recovered && recovered.status === "done") {
        return {
          status: "done" as const,
          result: recovered.result,
          trade_id: recovered.trade_id,
          scanned_at: recovered.scanned_at,
        };
      }
      return { status: "done" as const, result: null, trade_id: null, scanned_at: null };
    }
    const code = typeof err?.message === "string" ? err.message : "analysis_failed";
    if (FENCING_ABORT_CODES.has(code)) {
      const { recoverScanJobWithAdmin } = await import("@/lib/scan-recovery.server");
      const recovered = await recoverScanJobWithAdmin(job, ctx.userId);
      if (recovered.recovered && recovered.status === "done") {
        return {
          status: "done" as const,
          result: recovered.result,
          trade_id: recovered.trade_id,
          scanned_at: recovered.scanned_at,
        };
      }
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: chargeRow } = await supabaseAdmin
        .from("scan_credit_charges")
        .select("debit_status, refund_status, free_scan_restored")
        .eq("scan_job_id", jobId)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      const verifiedRefundStatus =
        chargeRow?.debit_status === "refunded" ? ((chargeRow.refund_status as string | null) ?? null) : null;
      const verifiedRefundConfirmed = Boolean(
        chargeRow?.debit_status === "refunded" &&
          (chargeRow?.free_scan_restored ||
            verifiedRefundStatus === "refunded" ||
            verifiedRefundStatus === "free_scan_restored" ||
            verifiedRefundStatus === "partial_wallet_only_sub_expired" ||
            verifiedRefundStatus === "partial_sub_capped"),
      );
      return {
        status: "error" as const,
        error_code: "timeout",
        refund_confirmed: verifiedRefundConfirmed,
        refund_status: verifiedRefundStatus,
      };
    }

    let refundConfirmed = Boolean(err?.refundConfirmed);
    let refundStatus: string | null = (err?.refundStatus as string | null) ?? null;
    if (err?.refundConfirmed === undefined) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const ref = await refundScanCharge({
        supabaseAdmin,
        jobId,
        chargeId: null,
        userId: ctx.userId,
        cost: 0,
        usedFreeScan: false,
        reason: `Scan failed (${code})`,
        errorCode: code,
      });
      refundConfirmed = ref.refundConfirmed;
      refundStatus = ref.refundStatus;
    }

    await finish("error", null, null, code);
    // Only bin the upload when a retry could never help. Deleting it after a
    // transient upstream failure is what turned a single "Analysis failed"
    // into "chart_unavailable" on the very next attempt with the same image.
    const permanent = code === "insufficient_credits" || code === "subscription_required";
    if (permanent) {
      try {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { deleteScanImage } = await import("@/lib/chart-cleanup.server");
        await deleteScanImage(supabaseAdmin as any, (job.input as any)?.image_path);
      } catch {
        // cleanup is best-effort; the 5-minute sweep catches leftovers
      }
    }
    return {
      status: "error" as const,
      error_code: code,
      refund_confirmed: refundConfirmed,
      refund_status: refundStatus,
    };
  }
}
