export type ScanPhase =
  | "submitting"
  | "queued"
  | "analyzing"
  | "reconnecting"
  | "recovering";

export type ActiveScanJobSnapshot = {
  jobId: string;
  pair: string;
  timeframe: string;
  tradeType: string;
  scanMode: "entry" | "management";
  savedAt: number;
};

const ACTIVE_SCAN_JOB_KEY = "njiko:active-scan-job";
const ACTIVE_SCAN_JOB_MAX_AGE_MS = 10 * 60_000;

export function selectReusableRecentJob<
  T extends {
    id: string;
    status: string;
    trade_id?: string | null;
    error_code?: string | null;
    input?: any;
  },
>(
  recentJobs: readonly T[],
  input: {
    pair: string;
    timeframe: string;
    trade_type: string;
    scan_mode: string;
    request_context?: string | null;
  },
): { action: "reuse" | "recover_then_reuse" | "new"; job: T | null } {
  const defaultReqCtx = (mode: string) =>
    mode === "management" ? "manage_positions" : "new_entry";
  const expectedReqCtx = input.request_context || defaultReqCtx(input.scan_mode);
  const matching = recentJobs.find((j) => {
    const inp = (j?.input && typeof j.input === "object" ? j.input : {}) as Record<string, any>;
    const inpMode = inp.scan_mode || "entry";
    const inpReqCtx = inp.request_context || defaultReqCtx(inpMode);
    return (
      inp.pair === input.pair &&
      inp.timeframe === input.timeframe &&
      inp.trade_type === input.trade_type &&
      inpMode === input.scan_mode &&
      inpReqCtx === expectedReqCtx
    );
  });

  if (!matching) return { action: "new", job: null };

  if (
    matching.status === "queued" ||
    matching.status === "running" ||
    (matching.status === "done" && Boolean(matching.trade_id))
  ) {
    return { action: "reuse", job: matching };
  }

  if (matching.status === "error" && matching.error_code === "timeout") {
    return { action: "recover_then_reuse", job: matching };
  }

  return { action: "new", job: null };
}

export function describeScanProgressHeader(phase: ScanPhase): string {
  switch (phase) {
    case "submitting":
      return "Submitting your chart";
    case "queued":
      return "Queued — waiting for a slot";
    case "reconnecting":
      return "Connection interrupted — checking saved result";
    case "recovering":
      return "Recovering completed scan result";
    case "analyzing":
    default:
      return "Analysing your chart";
  }
}

export type ScanErrorMeta = {
  refundConfirmed?: boolean;
  refundStatus?: string | null;
};

export const PENDING_SCAN_REQUEST_KEY = "njiko:pending-scan-request";
const PENDING_SCAN_REQUEST_MAX_AGE_MS = 10 * 60_000;

export type PendingScanRequestSnapshot = {
  clientRequestId: string;
  inputSignature: string;
  jobId?: string | null;
  savedAt: number;
};

export function matchesIdempotentScanInput(
  existingInput: unknown,
  nextInput: unknown,
): boolean {
  if (!existingInput || !nextInput || typeof existingInput !== "object" || typeof nextInput !== "object") {
    return false;
  }
  const ex = existingInput as Record<string, any>;
  const nx = nextInput as Record<string, any>;
  const normPair = (v: unknown) => String(v ?? "").trim().toUpperCase();
  const normStr = (v: unknown) => String(v ?? "").trim();
  const exMode = normStr(ex.scan_mode || "entry");
  const nxMode = normStr(nx.scan_mode || "entry");
  const exReqCtx = normStr(ex.request_context || (exMode === "management" ? "manage_positions" : "new_entry"));
  const nxReqCtx = normStr(nx.request_context || (nxMode === "management" ? "manage_positions" : "new_entry"));
  return (
    normPair(ex.pair) === normPair(nx.pair) &&
    normStr(ex.timeframe) === normStr(nx.timeframe) &&
    normStr(ex.trade_type) === normStr(nx.trade_type) &&
    exMode === nxMode &&
    exReqCtx === nxReqCtx &&
    normStr(ex.market) === normStr(nx.market) &&
    normStr(ex.image_path) === normStr(nx.image_path) &&
    normStr(ex.binary_timer) === normStr(nx.binary_timer) &&
    (ex.expected_cost ?? null) === (nx.expected_cost ?? null)
  );
}

export function loadOrCreatePendingScanRequest(
  inputSignature: string,
  nowMs = Date.now(),
): PendingScanRequestSnapshot {
  if (typeof window !== "undefined") {
    try {
      const raw = window.sessionStorage.getItem(PENDING_SCAN_REQUEST_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PendingScanRequestSnapshot>;
        if (
          parsed?.clientRequestId &&
          parsed.inputSignature === inputSignature &&
          typeof parsed.savedAt === "number" &&
          nowMs - parsed.savedAt <= PENDING_SCAN_REQUEST_MAX_AGE_MS
        ) {
          return {
            clientRequestId: parsed.clientRequestId,
            inputSignature,
            jobId: typeof parsed.jobId === "string" ? parsed.jobId : null,
            savedAt: parsed.savedAt,
          };
        }
      }
    } catch {
      /* ignore storage errors */
    }
  }
  const created: PendingScanRequestSnapshot = {
    clientRequestId: createClientRequestId(),
    inputSignature,
    jobId: null,
    savedAt: nowMs,
  };
  savePendingScanRequest(created);
  return created;
}

export function savePendingScanRequest(snapshot: PendingScanRequestSnapshot) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(PENDING_SCAN_REQUEST_KEY, JSON.stringify(snapshot));
  } catch {
    /* ignore storage errors */
  }
}

export function clearPendingScanRequest(expectedClientRequestId?: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (expectedClientRequestId) {
      const raw = window.sessionStorage.getItem(PENDING_SCAN_REQUEST_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PendingScanRequestSnapshot>;
        if (parsed?.clientRequestId && parsed.clientRequestId !== expectedClientRequestId) return;
      }
    }
    window.sessionStorage.removeItem(PENDING_SCAN_REQUEST_KEY);
  } catch {
    /* ignore */
  }
}

export function createClientRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function formatScanErrorMessage(
  codeOrMessage: string,
  cost = 0,
  meta?: ScanErrorMeta,
): string {
  const msg = String(codeOrMessage || "");
  if (msg.includes("continuation_price_changed")) {
    return "Your 25 CR continuation window expired or was already claimed. Tap again to confirm a standard 40 CR management check.";
  }
  if (msg.includes("subscription_required")) {
    return "All 3 free onboarding scans used — subscribe or fund your wallet to continue";
  }
  if (msg.includes("insufficient_credits")) {
    return cost > 0
      ? `Not enough credits (${cost} CR needed) — top up in Wallet`
      : "Not enough credits — top up in Wallet";
  }

  const confirmed = meta?.refundConfirmed === true;
  const refundStatus = meta?.refundStatus ?? null;
  let restoredNote: string;
  if (refundStatus === "free_scan_not_restored") {
    restoredNote = " Your prior free onboarding scan allowance is expired or no longer eligible for restoration.";
  } else if (refundStatus === "sub_expired_not_restored") {
    restoredNote = " No wallet credits were deducted, and the prior daily subscription allowance has already expired or rolled over.";
  } else if (!confirmed) {
    restoredNote = " If credits or a free scan were deducted for this attempt, restoration is pending reconciliation — check Wallet before retrying.";
  } else if (refundStatus === "free_scan_restored") {
    restoredNote = " Your free onboarding scan was restored.";
  } else if (refundStatus === "partial_wallet_only_sub_expired") {
    restoredNote = " Your refundable wallet credits were restored (the prior daily subscription allowance has already rolled over or expired).";
  } else if (refundStatus === "partial_sub_capped") {
    restoredNote = " A partial refund was applied up to your active daily subscription cap.";
  } else {
    restoredNote = " Your credits were restored.";
  }

  if (msg.includes("idempotency_key_input_mismatch")) {
    return "Your scan inputs changed before submission completed. Please submit again.";
  }

  if (msg.includes("ai_overloaded")) {
    return `The AI service is temporarily overloaded and could not complete this scan.${restoredNote} Please try again in a minute.`;
  }
  if (msg.includes("ai_credits_exhausted")) {
    return `The AI service is temporarily unavailable.${restoredNote} Please try again later.`;
  }
  if (msg.includes("ai_rate_limited")) {
    return `The AI service is temporarily busy.${restoredNote} Please try again in a moment.`;
  }
  if (msg.includes("connection_interrupted")) {
    return "Your connection dropped while awaiting the result. Reopen Scan or check your journal — any completed result or credit restoration will reconcile automatically.";
  }
  if (msg.includes("timeout") || msg.includes("scan_timeout")) {
    return confirmed || refundStatus === "sub_expired_not_restored" || refundStatus === "free_scan_not_restored"
      ? `This scan timed out before completing.${restoredNote} Please try again.`
      : "This scan took longer than expected and is awaiting reconciliation. Check your journal or Wallet before retrying.";
  }
  if (msg.includes("analysis_failed")) {
    return `Analysis could not be completed.${restoredNote} Please try again.`;
  }
  if (msg.includes("chart_unavailable")) {
    return "Your chart upload expired before analysis started. No credits were spent — please re-attach the chart and try again.";
  }
  // Avoid leaking raw stack traces or internal upstream diagnostics.
  if (/(fetch|network|econn|502|503|504|syntaxerror|unexpected token|postgres|pgrst)/i.test(msg)) {
    return "Something went wrong while checking this scan. Please try again.";
  }
  return msg || "Something went wrong";
}

/**
 * Reconstructs the UI scan result object from a persisted `trades` row when a
 * scan_jobs record missed its completion write or recovered from a disconnect.
 */
export function buildSavedScanResultFromTradeRow(trade: Record<string, any>): Record<string, any> {
  const audit =
    trade.scan_audit && typeof trade.scan_audit === "object"
      ? (trade.scan_audit as Record<string, any>)
      : {};
  const sources =
    audit.reminder_sources && typeof audit.reminder_sources === "object"
      ? (audit.reminder_sources as Record<string, any>)
      : {};
  const openPos =
    trade.open_position && typeof trade.open_position === "object"
      ? (trade.open_position as Record<string, any>)
      : null;
  const isMgmt = trade.scan_mode === "management";

  return {
    ...sources,
    mode: isMgmt
      ? "trade_management"
      : (sources.mode ?? (trade.trade_type === "Binary" ? "binary" : "entry")),
    score: trade.score,
    gates: trade.gates,
    gates_passed: trade.gates_passed,
    invalidation_triggered: Boolean(trade.invalidation_triggered),
    invalidation_reason: trade.invalidation_reason,
    safety_downgraded: Boolean(audit.safety_downgraded),
    reminder_safety_hold: sources.reminder_safety_hold ?? audit.reminder_safety_hold ?? null,
    confidence_pct: trade.confidence_pct,
    trade_bias: trade.trade_bias,
    risk_reward_ratio: trade.risk_reward_ratio,
    risk_assessment: trade.risk_assessment,
    prop_firm_notes: trade.prop_firm_notes,
    overall_rationale: trade.overall_rationale,
    flags: trade.flags,
    entry: trade.entry,
    stop_loss: trade.sl,
    take_profit: trade.tp,
    entry_zone_low: audit.entry_zone_low ?? null,
    entry_zone_high: audit.entry_zone_high ?? null,
    entry_order_type: audit.entry_order_type ?? null,
    tp1: audit.tp1 ?? trade.tp1 ?? null,
    tp2: audit.tp2 ?? trade.tp2 ?? null,
    tp3: audit.tp3 ?? trade.tp3 ?? null,
    direction: trade.direction ?? sources.direction ?? undefined,
    detected_position: trade.detected_position ?? sources.detected_position ?? undefined,
    detected_positions: audit.detected_positions ?? sources.detected_positions ?? undefined,
    chart_detection_status: audit.chart_detection_status ?? sources.chart_detection_status ?? undefined,
    market_opportunity: audit.market_opportunity ?? sources.market_opportunity ?? undefined,
    execution_authorized:
      typeof audit.execution_authorized === "boolean"
        ? audit.execution_authorized
        : typeof sources.execution_authorized === "boolean"
          ? sources.execution_authorized
          : undefined,
    execution_status: audit.execution_status ?? sources.execution_status ?? undefined,
    request_context: audit.request_context ?? sources.request_context ?? undefined,
    open_position_detected: Boolean(audit.open_position_detected ?? sources.open_position_detected),
    additional_entry_context: sources.additional_entry_context ?? undefined,
    suggested_lot_size:
      typeof sources.suggested_lot_size === "number" ? sources.suggested_lot_size : undefined,
    suggested_lot_below_min: Boolean(sources.suggested_lot_below_min),
    lot_sizing_note: typeof sources.lot_sizing_note === "string" ? sources.lot_sizing_note : null,
    lot_sizing_mode: typeof sources.lot_sizing_mode === "string" ? sources.lot_sizing_mode : undefined,
    risk_breakdown:
      sources.risk_breakdown && typeof sources.risk_breakdown === "object"
        ? sources.risk_breakdown
        : undefined,
    risk_profile_applied:
      typeof sources.risk_profile_applied === "string" ? sources.risk_profile_applied : undefined,
    risk_profile_note:
      typeof sources.risk_profile_note === "string" ? sources.risk_profile_note : undefined,
    account_automation:
      sources.account_automation && typeof sources.account_automation === "object"
        ? sources.account_automation
        : undefined,
    charged_credits:
      typeof sources.charged_credits === "number" ? sources.charged_credits : undefined,
    refunded_credits:
      typeof sources.refunded_credits === "number" ? sources.refunded_credits : undefined,
    refund_requested_credits:
      typeof sources.refund_requested_credits === "number"
        ? sources.refund_requested_credits
        : undefined,
    refund_non_restorable_credits:
      typeof sources.refund_non_restorable_credits === "number"
        ? sources.refund_non_restorable_credits
        : undefined,
    partial_refund_status:
      typeof sources.partial_refund_status === "string" ? sources.partial_refund_status : undefined,
    partial_refund_wallet_credits:
      typeof sources.partial_refund_wallet_credits === "number"
        ? sources.partial_refund_wallet_credits
        : undefined,
    partial_refund_subscription_credits:
      typeof sources.partial_refund_subscription_credits === "number"
        ? sources.partial_refund_subscription_credits
        : undefined,
    continuation_credit_applied:
      typeof audit.continuation_credit_applied === "number"
        ? audit.continuation_credit_applied
        : typeof sources.continuation_credit_applied === "number"
          ? sources.continuation_credit_applied
          : undefined,
    continuation_source_charge_id:
      audit.continuation_source_charge_id ?? sources.continuation_source_charge_id ?? undefined,
    pending_order_type: trade.pending_order_type,
    pending_entry: trade.pending_entry,
    pending_stop_loss: trade.pending_sl,
    pending_take_profit: trade.pending_tp,
    pending_lot_size: trade.pending_lot_size,
    recommended_action: trade.management_action,
    new_sl: trade.management_new_sl,
    management_reasoning: trade.management_reasoning,
    invalidation_level: trade.management_invalidation,
    next_check_trigger: sources.next_check_trigger ?? trade.management_next_check,
    open_position: openPos,
    positions: Array.isArray(openPos?.positions) ? openPos.positions : undefined,
  };
}

export function saveActiveScanJob(snapshot: Omit<ActiveScanJobSnapshot, "savedAt">) {
  if (typeof window === "undefined") return;
  try {
    const payload: ActiveScanJobSnapshot = { ...snapshot, savedAt: Date.now() };
    window.sessionStorage.setItem(ACTIVE_SCAN_JOB_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
}

export function loadActiveScanJob(nowMs = Date.now()): ActiveScanJobSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_SCAN_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveScanJobSnapshot>;
    if (!parsed?.jobId || typeof parsed.savedAt !== "number") return null;
    if (nowMs - parsed.savedAt > ACTIVE_SCAN_JOB_MAX_AGE_MS) {
      window.sessionStorage.removeItem(ACTIVE_SCAN_JOB_KEY);
      return null;
    }
    return {
      jobId: parsed.jobId,
      pair: typeof parsed.pair === "string" ? parsed.pair : "",
      timeframe: typeof parsed.timeframe === "string" ? parsed.timeframe : "",
      tradeType: typeof parsed.tradeType === "string" ? parsed.tradeType : "",
      scanMode: parsed.scanMode === "management" ? "management" : "entry",
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function clearActiveScanJob(expectedJobId?: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (expectedJobId) {
      const existing = loadActiveScanJob();
      if (existing && existing.jobId !== expectedJobId) return;
    }
    window.sessionStorage.removeItem(ACTIVE_SCAN_JOB_KEY);
  } catch {
    /* ignore */
  }
}

export type QueuedJobPollResponse = {
  status?: string | null;
  trade_id?: string | null;
  result?: any;
  error_code?: string | null;
  scanned_at?: string | null;
  recovered?: boolean;
  refund_confirmed?: boolean;
  refund_status?: string | null;
};

export type QueuedScanLoopDeps = {
  jobId: string;
  startInPolling?: boolean;
  deadlineMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  runJob: (jobId: string) => Promise<QueuedJobPollResponse | null | undefined>;
  getJobStatus: (jobId: string) => Promise<QueuedJobPollResponse | null | undefined>;
  onPhaseChange?: (phase: ScanPhase) => void;
  onChartUnavailable?: () => Promise<{
    trade_id: string;
    result: any;
    scanned_at?: string;
    scan_job_id?: string | null;
  }>;
};

export class ScanLifecycleError extends Error {
  refundConfirmed?: boolean;
  refundStatus?: string | null;
  constructor(code: string, meta?: { refundConfirmed?: boolean; refundStatus?: string | null }) {
    super(code);
    this.refundConfirmed = meta?.refundConfirmed;
    this.refundStatus = meta?.refundStatus ?? null;
  }
}

/**
 * Coordinates queued scan execution + resilient polling across dropped HTTP
 * responses, running one final recovery lookup before throwing a bounded timeout
 * or connection-interrupted error.
 */
export async function runQueuedScanLoop(deps: QueuedScanLoopDeps): Promise<{
  trade_id: string;
  scan_job_id: string | null;
  result: any;
  scanned_at?: string;
  recovered?: boolean;
}> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = now() + (deps.deadlineMs ?? 4 * 60_000);
  let polling = Boolean(deps.startInPolling);
  let hadTransportDrop = false;
  let consecutivePollFailures = 0;

  while (now() < deadline) {
    let state: QueuedJobPollResponse | null | undefined;
    try {
      state = polling
        ? await deps.getJobStatus(deps.jobId)
        : await deps.runJob(deps.jobId);
      consecutivePollFailures = 0;
    } catch {
      polling = true;
      hadTransportDrop = true;
      consecutivePollFailures += 1;
      deps.onPhaseChange?.("reconnecting");
      if (consecutivePollFailures >= 8) {
        throw new ScanLifecycleError("connection_interrupted");
      }
      await sleep(3000);
      continue;
    }

    if (state?.status === "done" && state.trade_id && state.result) {
      return {
        trade_id: state.trade_id,
        scan_job_id: deps.jobId,
        result: state.result,
        scanned_at: state.scanned_at ?? undefined,
        recovered: Boolean(state.recovered || hadTransportDrop || deps.startInPolling),
      };
    }

    if (state?.status === "error") {
      if (state.error_code === "chart_unavailable" && deps.onChartUnavailable) {
        const inlineRes = await deps.onChartUnavailable();
        return {
          ...inlineRes,
          scan_job_id: inlineRes.scan_job_id ?? null,
        };
      }
      throw new ScanLifecycleError(state.error_code || "analysis_failed", {
        refundConfirmed: Boolean(state.refund_confirmed),
        refundStatus: state.refund_status ?? null,
      });
    }

    if (state?.status === "queued") {
      deps.onPhaseChange?.("queued");
      await sleep(4000);
    } else {
      polling = true;
      deps.onPhaseChange?.(hadTransportDrop ? "reconnecting" : "analyzing");
      await sleep(3000);
    }
  }

  // Run one final server-side recovery check before declaring timeout/interruption.
  deps.onPhaseChange?.("recovering");
  const finalState = await deps.getJobStatus(deps.jobId).catch(() => null);
  if (finalState?.status === "done" && finalState.trade_id && finalState.result) {
    return {
      trade_id: finalState.trade_id,
      scan_job_id: deps.jobId,
      result: finalState.result,
      scanned_at: finalState.scanned_at ?? undefined,
      recovered: true,
    };
  }
  if (finalState?.status === "error" && finalState.error_code) {
    throw new ScanLifecycleError(finalState.error_code, {
      refundConfirmed: Boolean(finalState.refund_confirmed),
      refundStatus: finalState.refund_status ?? null,
    });
  }
  throw new ScanLifecycleError(hadTransportDrop ? "connection_interrupted" : "timeout");
}
