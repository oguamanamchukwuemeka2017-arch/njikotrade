import {
  defaultSpreadPips,
  evaluateFloating,
  normalizePair,
  pipSize,
  PROFIT_ONLY_ACTIONS,
  type FloatingStatus,
} from "@/lib/scan-shared";

export type ManagementAction =
  | "HOLD"
  | "MOVE SL TO BREAKEVEN"
  | "TRAIL SL"
  | "CLOSE NOW"
  | "PARTIAL CLOSE";

export type ProtectionStatus =
  | "no_stop"
  | "initial_stop"
  | "protected_breakeven"
  | "protected_trailing";

export type PositionManagementMetrics = {
  entry: number | null;
  original_sl: number | null;
  current_sl: number | null;
  tp: number | null;
  current_price: number | null;
  initial_risk_points: number | null;
  initial_risk_source: "original_sl" | "current_initial_sl" | "unavailable";
  tp_distance_points: number | null;
  progress_to_tp_pct: number | null;
  unrealized_r: number | null;
  net_unrealized_r: number | null;
  realized_r: number | null;
  spread_pips: number;
  cost_offset_points: number | null;
  cost_adjusted_be_sl: number | null;
  protection_status: ProtectionStatus;
  eligibility: {
    no_stop: boolean;
    underwater_or_flat: boolean;
    breakeven_eligible: boolean;
    trail_eligible: boolean;
    partial_profit_eligible: boolean;
  };
  missing_verifications: string[];
};

const ACTION_ALIASES: Record<string, ManagementAction> = {
  HOLD: "HOLD",
  WAIT: "HOLD",
  MOVE_SL_TO_BREAKEVEN: "MOVE SL TO BREAKEVEN",
  "MOVE SL TO BREAKEVEN": "MOVE SL TO BREAKEVEN",
  BREAKEVEN: "MOVE SL TO BREAKEVEN",
  MOVE_TO_BREAKEVEN: "MOVE SL TO BREAKEVEN",
  "MOVE TO BREAKEVEN": "MOVE SL TO BREAKEVEN",
  TRAIL_SL: "TRAIL SL",
  "TRAIL SL": "TRAIL SL",
  TRAIL_STOP: "TRAIL SL",
  "TRAIL STOP": "TRAIL SL",
  CLOSE_NOW: "CLOSE NOW",
  "CLOSE NOW": "CLOSE NOW",
  EXIT_NOW: "CLOSE NOW",
  "EXIT NOW": "CLOSE NOW",
  PARTIAL_CLOSE: "PARTIAL CLOSE",
  "PARTIAL CLOSE": "PARTIAL CLOSE",
  TAKE_PARTIAL: "PARTIAL CLOSE",
};

export function canonicalizeManagementAction(raw: unknown): ManagementAction {
  if (typeof raw !== "string" || !raw.trim()) return "HOLD";
  const key = raw.trim().toUpperCase().replace(/\s+/g, " ");
  if (ACTION_ALIASES[key]) return ACTION_ALIASES[key];
  const underscored = key.replace(/\s+/g, "_");
  return ACTION_ALIASES[underscored] ?? "HOLD";
}

function priceDecimals(v: number): number {
  const s = String(v);
  const dot = s.indexOf(".");
  if (dot < 0) return 2;
  return Math.min(Math.max(s.length - dot - 1, 2), 6);
}

function roundPrice(value: number, reference: number, stepRef?: number | null): number {
  const dp = Math.max(priceDecimals(reference), stepRef != null ? priceDecimals(stepRef) : 2);
  return Number(value.toFixed(dp));
}

function finitePositive(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(/[^0-9.\-]/g, "")) : Number(v);
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function finiteNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(/[^0-9.\-]/g, "")) : Number(v);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function isSellDirection(direction?: string | null): boolean {
  return typeof direction === "string" && direction.trim().toLowerCase().startsWith("s");
}

/**
 * Computes Part 10 JOB B position metrics purely from supplied/detected
 * market coordinates without ever using a moved breakeven/trailing SL as the
 * trade's original risk or fabricating missing broker values.
 */
export function computePositionManagementMetrics(args: {
  pair: string;
  direction?: string | null;
  entry?: number | null;
  currentSl?: number | null;
  originalSl?: number | null;
  tp?: number | null;
  lotSize?: number | null;
  currentPrice?: number | null;
  realizedR?: number | null;
  floating?: {
    status: FloatingStatus;
    pips: number | null;
    signedMove: number | null;
    withinCostBand: boolean;
  };
}): PositionManagementMetrics {
  const entry = finitePositive(args.entry);
  const currentSl = finitePositive(args.currentSl);
  const originalSl = finitePositive(args.originalSl);
  const tp = finitePositive(args.tp);
  const currentPrice = finitePositive(args.currentPrice);
  const realizedR = finiteNumber(args.realizedR);
  const lotSize = finitePositive(args.lotSize);
  const spreadPips = defaultSpreadPips(args.pair);
  const isSell = isSellDirection(args.direction);

  const floating =
    args.floating ??
    evaluateFloating({
      pair: args.pair,
      direction: args.direction,
      entry,
      currentPrice,
    });

  const costOffsetPoints =
    entry != null ? Number((spreadPips * pipSize(args.pair, entry)).toFixed(6)) : null;

  const costAdjustedBeSl =
    entry != null && costOffsetPoints != null && args.direction
      ? roundPrice(isSell ? entry - costOffsetPoints : entry + costOffsetPoints, entry, costOffsetPoints)
      : null;

  const protectionStatus: ProtectionStatus = (() => {
    if (currentSl == null || entry == null || !args.direction) {
      return currentSl == null ? "no_stop" : "initial_stop";
    }
    const trailThreshold = (costOffsetPoints ?? 0) * 2;
    if (isSell) {
      if (currentSl < entry - trailThreshold) return "protected_trailing";
      if (currentSl <= entry) return "protected_breakeven";
      return "initial_stop";
    }
    if (currentSl > entry + trailThreshold) return "protected_trailing";
    if (currentSl >= entry) return "protected_breakeven";
    return "initial_stop";
  })();

  let initialRiskPoints: number | null = null;
  let initialRiskSource: PositionManagementMetrics["initial_risk_source"] = "unavailable";
  if (entry != null && args.direction) {
    if (
      originalSl != null &&
      (isSell ? originalSl > entry : originalSl < entry)
    ) {
      initialRiskPoints = Number(Math.abs(entry - originalSl).toFixed(6));
      initialRiskSource = "original_sl";
    } else if (
      currentSl != null &&
      protectionStatus === "initial_stop" &&
      (isSell ? currentSl > entry : currentSl < entry)
    ) {
      initialRiskPoints = Number(Math.abs(entry - currentSl).toFixed(6));
      initialRiskSource = "current_initial_sl";
    }
  }

  let tpDistancePoints: number | null = null;
  if (entry != null && tp != null && args.direction) {
    const validTp = isSell ? tp < entry : tp > entry;
    if (validTp) {
      tpDistancePoints = Number(Math.abs(tp - entry).toFixed(6));
    }
  }

  const signedMove = floating.signedMove;
  const progressToTpPct =
    signedMove != null && tpDistancePoints != null && tpDistancePoints > 0
      ? Math.round((signedMove / tpDistancePoints) * 1000) / 10
      : null;

  const unrealizedR =
    signedMove != null && initialRiskPoints != null && initialRiskPoints > 0
      ? Math.round((signedMove / initialRiskPoints) * 100) / 100
      : null;

  const netUnrealizedR =
    signedMove != null &&
    costOffsetPoints != null &&
    initialRiskPoints != null &&
    initialRiskPoints > 0
      ? Math.round(((signedMove - costOffsetPoints) / initialRiskPoints) * 100) / 100
      : null;

  const missingVerifications: string[] = [];
  if (entry == null) missingVerifications.push("Entry price is missing — exact floating math and targets cannot be verified.");
  if (currentPrice == null) missingVerifications.push("Current market price is missing — floating profit/loss, R-multiple, and TP progress cannot be verified.");
  if (currentSl == null) missingVerifications.push("Current SL is missing — initial risk and stop protection cannot be verified.");
  else if (initialRiskSource === "unavailable") {
    missingVerifications.push("Current SL is already at/beyond entry and Original SL was not provided — initial risk and unrealized R-multiple cannot be verified.");
  }
  if (tp == null) missingVerifications.push("Current TP is not set — progress toward TP% is unavailable.");

  const inProfit = floating.status === "profit";
  const alreadyProtected =
    protectionStatus === "protected_breakeven" || protectionStatus === "protected_trailing";

  const beThresholdMet =
    (progressToTpPct != null && progressToTpPct >= 50) ||
    (unrealizedR != null && unrealizedR >= 1.0);

  const trailThresholdMet = progressToTpPct != null && progressToTpPct >= 75;

  return {
    entry,
    original_sl: originalSl ?? (initialRiskSource === "current_initial_sl" ? currentSl : null),
    current_sl: currentSl,
    tp,
    current_price: currentPrice,
    initial_risk_points: initialRiskPoints,
    initial_risk_source: initialRiskSource,
    tp_distance_points: tpDistancePoints,
    progress_to_tp_pct: progressToTpPct,
    unrealized_r: unrealizedR,
    net_unrealized_r: netUnrealizedR,
    realized_r: realizedR,
    spread_pips: spreadPips,
    cost_offset_points: costOffsetPoints,
    cost_adjusted_be_sl: costAdjustedBeSl,
    protection_status: protectionStatus,
    eligibility: {
      no_stop: currentSl == null && entry != null,
      underwater_or_flat: floating.status === "loss" || floating.status === "flat",
      breakeven_eligible: inProfit && !alreadyProtected && beThresholdMet,
      trail_eligible: inProfit && trailThresholdMet,
      // Broker execution constraint only: standard 0.01-lot minimum order size cannot split a 0.01 position by 50%.
      partial_profit_eligible:
        inProfit &&
        unrealizedR != null &&
        unrealizedR >= 1.0 &&
        (lotSize == null || lotSize >= 0.02),
    },
    missing_verifications: missingVerifications,
  };
}

export function buildManagementInstruction(
  priorScans: { action: string; at: string; new_sl?: number | null }[],
): string {
  return (
    "TRADE MANAGEMENT MODE (PART 10 - JOB B). The user is ALREADY IN one or more trades — NEVER re-judge whether the entry should exist and NEVER run the 5-gate entry breakdown. " +
    "The user may hold MULTIPLE SIMULTANEOUS OPEN POSITIONS listed in open_positions in Context. Evaluate EVERY position independently; if open_positions is empty or incomplete, read EVERY distinct open position marker directly off the chart image.\n" +
    "PART 10 JOB B ADVISORY RULES (apply faithfully, never hold out of inertia when milestones or structure change):\n" +
    "- HOLD: Thesis remains intact and BE/Trail milestones or invalidation are not active (set hold_strength: Strong | Moderate | Weak, and name the invalidation_level that would flip the call).\n" +
    "- MOVE_SL_TO_BREAKEVEN: Eligible under Part 10 once price reaches >= 50% of the way to TP OR >= 1.0R while still on an initial/unprotected stop (suggested_new_sl = entry +/- estimated spread offset from floating_check.cost_adjusted_be_sl; estimated spread only — commissions, swaps, and slippage vary by broker; optionally note taking up to 50% partial profit where broker minimum lot size >= 0.02 allows). Prefer MOVE_SL_TO_BREAKEVEN when eligible unless specific price structure justifies holding with the original stop.\n" +
    "- TRAIL_SL: Price has passed >= 75% to TP OR formed a qualifying new swing in favor (never loosen existing protection).\n" +
    "- CLOSE_NOW: Original thesis invalidated (closed back through entry structure, hard correlation divergence, or confirmed opposite MSS — name the exact structural break).\n" +
    "- BREAKEVEN & TRAIL GUARDRAIL: Buy requires current_price strictly ABOVE entry; Sell requires current_price strictly BELOW entry. If flat or underwater (or floating_check.verified_status is loss/flat), MOVE_SL_TO_BREAKEVEN and TRAIL_SL are strictly FORBIDDEN — output HOLD or CLOSE_NOW and explain that breakeven/trailing repositioning does not apply while flat or underwater. Price math beats any supplied P&L text.\n" +
    "- ORIGINAL RISK INTEGRITY: Never treat a moved breakeven/trailing SL as original trade risk when original_sl is unavailable, and never recommend an SL that loosens existing protection or sits on the wrong side of current_price.\n" +
    "- NO STOP FLAG: When a position has no stop loss, include coach note \"no_stop_flag\" telling the user to set a protective stop beyond structural invalidation.\n" +
    "- CONSISTENCY VS PROGRESSION: Only repeat a prior HOLD when both structure AND Part 10 milestone eligibility are unchanged. Whenever price has reached >= 50% TP / >= 1.0R / >= 75% TP or structure invalidates, update the recommendation accordingly and explain why.\n" +
    "Respond with STRICT JSON only (no markdown fences) matching Part 10 JOB B / app schema: " +
    '{"mode":"trade_management","exposure_warning":string|null,"coach_notes":[string],"positions":[{"position_id":string,"label":string,"direction":"Buy"|"Sell"|null,"entry":number|null,"original_sl":number|null,"sl":number|null,"tp":number|null,"lot_size":number|null,"source":"user_input"|"chart_detected"|"none","action":"HOLD"|"MOVE_SL_TO_BREAKEVEN"|"TRAIL_SL"|"CLOSE_NOW","recommended_action":"HOLD"|"MOVE SL TO BREAKEVEN"|"TRAIL SL"|"CLOSE NOW"|"PARTIAL CLOSE","suggested_new_sl":number|null,"new_sl":number|null,"reasoning":string,"management_reasoning":string,"invalidation_level":string,"next_check":string,"next_check_trigger":string,"consistency_note":string|null,"position_pnl_note":string,"confidence_pct":number,"current_price":number|null,"floating_status":"profit"|"loss"|"flat"|"unknown","hold_strength":"Strong"|"Moderate"|"Weak"|null,"progress_to_tp_pct":number|null,"unrealized_r":number|null}],"risk_assessment":string,"key_levels_watch":[string],"alert_text":string}.\n\n' +
    "Previous checks for THIS verified position only (empty if unverified): " +
    JSON.stringify(priorScans) +
    "\n\nContext:\n"
  );
}

function isNewSlInvalidForDirectionAndCurrent(args: {
  newSl: number;
  direction: "Buy" | "Sell";
  currentPrice: number | null;
  currentSl: number | null;
  action: ManagementAction;
}): { invalid: boolean; reason: string | null } {
  const isSell = args.direction === "Sell";
  if (args.currentPrice != null) {
    if (isSell && args.newSl <= args.currentPrice) {
      return {
        invalid: true,
        reason: `Suggested SL ${args.newSl} is at or below current price ${args.currentPrice} for a Sell position.`,
      };
    }
    if (!isSell && args.newSl >= args.currentPrice) {
      return {
        invalid: true,
        reason: `Suggested SL ${args.newSl} is at or above current price ${args.currentPrice} for a Buy position.`,
      };
    }
  }
  if (args.currentSl != null) {
    const loosens = isSell ? args.newSl > args.currentSl : args.newSl < args.currentSl;
    if (loosens) {
      return {
        invalid: true,
        reason: `Suggested SL ${args.newSl} would loosen existing stop protection (${args.currentSl}).`,
      };
    }
    if (args.action === "TRAIL SL" && Math.abs(args.newSl - args.currentSl) <= 1e-8) {
      return {
        invalid: true,
        reason: `Suggested trailing SL ${args.newSl} does not improve existing stop ${args.currentSl}.`,
      };
    }
  }
  return { invalid: false, reason: null };
}

export type ReconciledManagedPosition = {
  label: string;
  direction: "Buy" | "Sell" | null;
  entry: number | null;
  original_sl: number | null;
  sl: number | null;
  tp: number | null;
  lot_size: number | null;
  source: string;
  recommended_action: ManagementAction;
  new_sl: number | null;
  management_reasoning: string | null;
  invalidation_level: string | null;
  next_check_trigger: string | null;
  consistency_note: string | null;
  position_pnl_note: string | null;
  confidence_pct: number | null;
  current_price: number | null;
  floating_status: FloatingStatus;
  floating_pips: number | null;
  floating_cash_est: number | null;
  floating_cash_currency: string | null;
  floating_cash_in_account_ccy: boolean;
  floating_cash_converted: boolean;
  within_cost_band: boolean;
  cost_note: string | null;
  hold_strength: "Strong" | "Moderate" | "Weak" | null;
  guardrail_note: string | null;
  progress_to_tp_pct: number | null;
  unrealized_r: number | null;
  net_unrealized_r: number | null;
  realized_r: number | null;
  initial_risk_points: number | null;
  initial_risk_source: PositionManagementMetrics["initial_risk_source"];
  protection_status: ProtectionStatus;
  cost_adjusted_be_sl: number | null;
  eligibility: PositionManagementMetrics["eligibility"];
  missing_verifications: string[];
  part10_note: string | null;
  advisory_only: true;
};

/**
 * Reconciles a single position's raw AI management output (supporting both Part 10
 * JOB B and legacy keys) with deterministic floating math, spread/cost-adjusted
 * breakeven calculation, protection-non-loosening guards, and Part 10 milestone
 * restoration while preserving user control and legitimate HOLD verdicts.
 */
export function reconcilePositionManagementEntry(args: {
  rawDet: Record<string, any> | null | undefined;
  userInput: Record<string, any> | null | undefined;
  index: number;
  pair: string;
  market?: string | null;
  accountCurrency: string;
  suppliedCurrentPrice: number | null;
  quoteToAccountRate: number | null;
  cashEstimate: {
    amount: number;
    currency: string | null;
    inAccountCurrency: boolean;
    accountCurrency: string | null;
    converted: boolean;
  } | null;
  floating: {
    status: FloatingStatus;
    pips: number | null;
    signedMove: number | null;
    withinCostBand: boolean;
  };
  quoteCcy: string | null;
}): ReconciledManagedPosition {
  const det = args.rawDet ?? {};
  const nestedDet =
    det.detected_position && typeof det.detected_position === "object"
      ? (det.detected_position as Record<string, any>)
      : {};
  const user = args.userInput ?? null;

  const rawDir = user?.direction ?? det.direction ?? nestedDet.direction;
  const direction: "Buy" | "Sell" | null =
    typeof rawDir === "string" && rawDir.trim()
      ? rawDir.trim().toLowerCase().startsWith("s")
        ? "Sell"
        : "Buy"
      : null;

  const entry = finitePositive(user?.entry) ?? finitePositive(det.entry) ?? finitePositive(nestedDet.entry);
  const currentSl =
    finitePositive(user?.sl) ??
    finitePositive(det.sl) ??
    finitePositive(det.current_sl) ??
    finitePositive(nestedDet.current_sl) ??
    finitePositive(nestedDet.sl);
  const originalSl =
    finitePositive(user?.original_sl) ??
    finitePositive(det.original_sl) ??
    finitePositive(nestedDet.original_sl);
  const tp =
    finitePositive(user?.tp) ??
    finitePositive(det.tp) ??
    finitePositive(det.current_tp) ??
    finitePositive(nestedDet.current_tp) ??
    finitePositive(nestedDet.tp);
  const lotSize =
    finitePositive(user?.lot_size) ??
    finitePositive(det.lot_size) ??
    finitePositive(nestedDet.lot_size);
  const currentPrice =
    args.suppliedCurrentPrice ??
    finitePositive(det.current_price) ??
    finitePositive(nestedDet.current_price);
  const realizedR = finiteNumber(user?.realized_r) ?? finiteNumber(det.realized_r);

  const metrics = computePositionManagementMetrics({
    pair: args.pair,
    direction,
    entry,
    currentSl,
    originalSl,
    tp,
    lotSize,
    currentPrice,
    realizedR,
    floating: args.floating,
  });

  const rawActionValue = det.recommended_action ?? det.action;
  let action: ManagementAction = canonicalizeManagementAction(rawActionValue);
  let newSl = finitePositive(det.new_sl) ?? finitePositive(det.suggested_new_sl);
  let guardrailNote: string | null = null;
  let part10Note: string | null = null;
  let reasoning: string | null =
    typeof (det.management_reasoning ?? det.reasoning) === "string" &&
    String(det.management_reasoning ?? det.reasoning).trim()
      ? String(det.management_reasoning ?? det.reasoning).trim()
      : null;
  let pnlNote: string | null =
    typeof det.position_pnl_note === "string" && det.position_pnl_note.trim()
      ? det.position_pnl_note.trim()
      : null;
  let confidence = finiteNumber(det.confidence_pct);

  // 1. Breakeven / Trail guardrail for flat or underwater positions (Part 10).
  if (args.floating.status === "loss" || args.floating.status === "flat") {
    if (PROFIT_ONLY_ACTIONS.includes(action)) {
      guardrailNote =
        `Safety override: the AI suggested "${action}", but at ${currentPrice} this ` +
        `${direction ?? "position"} entered at ${entry} is ` +
        `${args.floating.status === "loss" ? "in floating loss" : "flat"}, so a breakeven/trail move is not valid. ` +
        `Downgraded to HOLD — Position is currently unfavorable relative to entry - breakeven/trailing repositioning does not apply.`;
      action = "HOLD";
      newSl = null;
      confidence = null;
    }
    if (pnlNote && /profit|winning|in the green/i.test(pnlNote)) pnlNote = null;
  }

  // 2. Normalize/validate SL on BE / TRAIL actions; never loosen protection or use invalid SL.
  if (direction && PROFIT_ONLY_ACTIONS.includes(action)) {
    if (action === "MOVE SL TO BREAKEVEN") {
      if (metrics.protection_status === "protected_breakeven" || metrics.protection_status === "protected_trailing") {
        // Already protected at BE or better — cannot "move to BE" if it loosens or duplicates BE.
        if (metrics.eligibility.trail_eligible && newSl != null) {
          const slCheck = isNewSlInvalidForDirectionAndCurrent({
            newSl,
            direction,
            currentPrice,
            currentSl,
            action: "TRAIL SL",
          });
          if (!slCheck.invalid) {
            action = "TRAIL SL";
          } else {
            guardrailNote =
              guardrailNote ??
              `Existing stop (${currentSl}) already protects breakeven or better — keeping current protection.`;
            action = "HOLD";
            newSl = null;
          }
        } else {
          guardrailNote =
            guardrailNote ??
            `Existing stop (${currentSl}) already protects breakeven or better — no breakeven adjustment needed.`;
          action = "HOLD";
          newSl = null;
        }
      } else {
        // Unprotected trade moving to BE: apply cost-adjusted BE if AI omitted or left inside cost band.
        const fallbackBe = metrics.cost_adjusted_be_sl ?? entry;
        let chosenSl = newSl ?? fallbackBe;
        if (
          entry != null &&
          metrics.cost_adjusted_be_sl != null &&
          chosenSl != null &&
          (direction === "Sell" ? chosenSl > metrics.cost_adjusted_be_sl : chosenSl < metrics.cost_adjusted_be_sl)
        ) {
          chosenSl = metrics.cost_adjusted_be_sl;
        }
        if (chosenSl != null) {
          const check = isNewSlInvalidForDirectionAndCurrent({
            newSl: chosenSl,
            direction,
            currentPrice,
            currentSl,
            action: "MOVE SL TO BREAKEVEN",
          });
          if (check.invalid) {
            guardrailNote =
              guardrailNote ??
              `Cannot apply breakeven SL ${chosenSl}: ${check.reason} Holding current stop instead.`;
            action = "HOLD";
            newSl = null;
          } else {
            newSl = chosenSl;
          }
        } else {
          action = "HOLD";
          newSl = null;
        }
      }
    } else if (action === "TRAIL SL") {
      if (newSl == null && metrics.protection_status === "initial_stop" && metrics.cost_adjusted_be_sl != null) {
        newSl = metrics.cost_adjusted_be_sl;
      }
      if (newSl == null) {
        guardrailNote =
          guardrailNote ??
          "Trailing stop requested without a valid protective stop level — keeping HOLD until a specific swing stop is confirmed.";
        action = "HOLD";
      } else {
        const check = isNewSlInvalidForDirectionAndCurrent({
          newSl,
          direction,
          currentPrice,
          currentSl,
          action: "TRAIL SL",
        });
        if (check.invalid) {
          guardrailNote =
            guardrailNote ??
            `Trailing SL rejected: ${check.reason} Keeping current position management intact.`;
          action = "HOLD";
          newSl = null;
        }
      }
    }
  }

  // 3. Surface Part 10 break-even / partial-profit eligibility without overriding legitimate HOLD reasoning,
  //    and strip false confidence when current market price or open position details cannot be verified.
  if (
    action === "HOLD" &&
    direction &&
    args.floating.status === "profit" &&
    metrics.eligibility.breakeven_eligible &&
    metrics.cost_adjusted_be_sl != null
  ) {
    const check = isNewSlInvalidForDirectionAndCurrent({
      newSl: metrics.cost_adjusted_be_sl,
      direction,
      currentPrice,
      currentSl,
      action: "MOVE SL TO BREAKEVEN",
    });
    if (!check.invalid) {
      const reasons: string[] = [];
      if (metrics.progress_to_tp_pct != null && metrics.progress_to_tp_pct >= 50) {
        reasons.push(`${metrics.progress_to_tp_pct}% progress toward TP`);
      }
      if (metrics.unrealized_r != null && metrics.unrealized_r >= 1.0) {
        reasons.push(`+${metrics.unrealized_r}R on initial risk`);
      }
      const partialSuffix = metrics.eligibility.partial_profit_eligible
        ? " Partial 50% profit protection may also be considered where your broker's minimum lot step allows (>= 0.02 lot)."
        : "";
      part10Note =
        `Part 10 Break-Even Eligible (${reasons.join(" and ")}): HOLD thesis is preserved as an advisory view, and you may optionally move your stop toward estimated spread-adjusted breakeven (${metrics.cost_adjusted_be_sl}, using ~${metrics.spread_pips} pips estimated spread only — unverified commissions, swaps, and slippage can still cause a small net loss, so break-even is not guaranteed protection).${partialSuffix}`;
    }
  } else if (action === "MOVE SL TO BREAKEVEN") {
    const spreadDisclaimer =
      newSl != null
        ? `Estimated spread-adjusted level (${newSl}) uses an estimated ~${metrics.spread_pips}-pip spread only; broker commissions, swaps, and slippage are unverified and can still leave a net loss (not guaranteed protection).`
        : null;
    const partialText = metrics.eligibility.partial_profit_eligible
      ? `At ${metrics.unrealized_r != null ? `+${metrics.unrealized_r}R` : "1R / TP1"} milestone, Part 10 also permits taking up to 50% partial profit where broker lot size allows.`
      : null;
    const combined = [spreadDisclaimer, partialText].filter(Boolean).join(" ");
    if (combined) part10Note = combined;
  } else if (action === "HOLD" && metrics.missing_verifications.length > 0 && !guardrailNote) {
    part10Note = metrics.missing_verifications.join(" ");
  }

  // Missing market price or missing position identity/entry cannot support a high-confidence call.
  if (args.floating.status === "unknown" || entry == null || currentPrice == null) {
    confidence = null;
  }

  if (action === "HOLD" || action === "CLOSE NOW") {
    newSl = null;
  }

  if (!pnlNote && args.floating.status !== "unknown" && typeof args.floating.pips === "number") {
    const abs = Math.abs(args.floating.pips);
    pnlNote =
      args.floating.status === "flat"
        ? `Around breakeven — price ${currentPrice} is essentially at the ${entry} entry (inside the ~${metrics.spread_pips}-pip estimated spread band).`
        : `Price ${currentPrice} is ${abs} pips ${args.floating.status === "profit" ? "in favour of" : "against"} this ${direction ?? ""} entry at ${entry} — currently in floating ${args.floating.status}${metrics.unrealized_r != null ? ` (${metrics.unrealized_r >= 0 ? "+" : ""}${metrics.unrealized_r}R on initial risk)` : ""}.`;
  } else if (!pnlNote && metrics.missing_verifications.length > 0) {
    pnlNote = metrics.missing_verifications[0] ?? null;
  }

  const costNote =
    args.floating.status === "unknown"
      ? null
      : args.floating.withinCostBand
        ? `Raw price move is inside the typical ${metrics.spread_pips}-pip spread/commission band, so your broker P&L is likely still negative even if the pip figure reads positive. Treat as breakeven.`
        : args.cashEstimate?.inAccountCurrency
          ? args.cashEstimate.converted
            ? `Pips are mid-price math. The cash figure is ≈ converted from ${args.quoteCcy ?? "the quote currency"} to your account currency (${args.cashEstimate.currency}) at the live rate — spread/commission/swap not included, so your broker's P&L will differ slightly.`
            : `Pips are mid-price math; the cash figure is a gross estimate in your account currency (${args.cashEstimate.currency}) and excludes spread, commission and swap, so your broker's P&L will differ slightly.`
          : `Pips are mid-price math; the cash figure is a gross estimate in ${args.cashEstimate?.currency ?? "the quote currency"} (no live ${args.accountCurrency} rate is derivable from this chart) and excludes spread, commission and swap.`;

  const strengthRaw =
    typeof det.hold_strength === "string" ? det.hold_strength.trim().toLowerCase() : "";
  const holdStrength: "Strong" | "Moderate" | "Weak" | null =
    action === "HOLD"
      ? args.floating.status === "unknown" || entry == null || currentPrice == null
        ? "Weak"
        : strengthRaw.startsWith("str")
          ? "Strong"
          : strengthRaw.startsWith("weak")
            ? "Weak"
            : strengthRaw.startsWith("mod")
              ? "Moderate"
              : guardrailNote || args.floating.status === "loss"
                ? "Weak"
                : typeof confidence === "number"
                  ? confidence >= 75
                    ? "Strong"
                    : confidence >= 55
                      ? "Moderate"
                      : "Weak"
                  : "Moderate"
      : null;

  const invalidationLevel =
    typeof det.invalidation_level === "string" && det.invalidation_level.trim()
      ? det.invalidation_level.trim()
      : currentSl != null
        ? `${currentSl} (current stop level)`
        : null;
  const nextCheckTrigger =
    typeof (det.next_check_trigger ?? det.next_check) === "string" &&
    String(det.next_check_trigger ?? det.next_check).trim()
      ? String(det.next_check_trigger ?? det.next_check).trim()
      : null;

  return {
    label:
      typeof (det.label ?? user?.label) === "string" && String(det.label ?? user?.label).trim()
        ? String(det.label ?? user?.label).trim()
        : `Position ${args.index + 1}`,
    direction,
    entry,
    original_sl: metrics.original_sl,
    sl: currentSl,
    tp,
    lot_size: lotSize,
    source: user ? "user_input" : (det.source ?? "chart_detected"),
    recommended_action: action,
    new_sl: newSl,
    management_reasoning: reasoning,
    invalidation_level: invalidationLevel,
    next_check_trigger: nextCheckTrigger,
    consistency_note:
      typeof det.consistency_note === "string" && det.consistency_note.trim()
        ? det.consistency_note.trim()
        : null,
    position_pnl_note: pnlNote,
    confidence_pct: confidence,
    current_price: currentPrice,
    floating_status: args.floating.status,
    floating_pips: args.floating.pips,
    floating_cash_est: args.cashEstimate?.amount ?? null,
    floating_cash_currency: args.cashEstimate?.currency ?? null,
    floating_cash_in_account_ccy: args.cashEstimate?.inAccountCurrency ?? false,
    floating_cash_converted: args.cashEstimate?.converted ?? false,
    within_cost_band: args.floating.withinCostBand,
    cost_note: costNote,
    hold_strength: holdStrength,
    guardrail_note: guardrailNote,
    progress_to_tp_pct: metrics.progress_to_tp_pct,
    unrealized_r: metrics.unrealized_r,
    net_unrealized_r: metrics.net_unrealized_r,
    realized_r: metrics.realized_r,
    initial_risk_points: metrics.initial_risk_points,
    initial_risk_source: metrics.initial_risk_source,
    protection_status: metrics.protection_status,
    cost_adjusted_be_sl: metrics.cost_adjusted_be_sl,
    eligibility: metrics.eligibility,
    missing_verifications: metrics.missing_verifications,
    part10_note: part10Note,
    advisory_only: true,
  };
}

/**
 * Aggregates Part 10 coach notes (including `no_stop_flag` when any open
 * position lacks a stop loss) and stacked-position exposure warnings without
 * cross-contaminating individual position assessments.
 */
export function buildManagementCoachAndExposureSummary(args: {
  pair: string;
  positions: ReconciledManagedPosition[];
  aiExposureWarning?: string | null;
  aiCoachNotes?: unknown;
}): {
  exposure_warning: string | null;
  coach_notes: string[];
} {
  const coachNotes: string[] = [];
  if (Array.isArray(args.aiCoachNotes)) {
    for (const item of args.aiCoachNotes) {
      const s = typeof item === "string" ? item.trim() : "";
      if (s && !coachNotes.includes(s)) coachNotes.push(s);
    }
  }

  const missingStopLabels = args.positions
    .filter((p) => p.entry != null && p.eligibility.no_stop)
    .map((p) => p.label);
  if (
    missingStopLabels.length > 0 &&
    !coachNotes.some((n) => /no[_\s-]*stop|no stop|without a stop/i.test(n))
  ) {
    coachNotes.unshift(
      `no_stop_flag (${missingStopLabels.join(", ")}): This position has no stop. Set one beyond structural invalidation now; a position without a stop is not a trade, it is a hope.`,
    );
  }

  let exposureWarning =
    typeof args.aiExposureWarning === "string" && args.aiExposureWarning.trim()
      ? args.aiExposureWarning.trim()
      : null;

  // Check same-pair same-direction stacking where any earlier/sibling position is NOT yet protected/profitable.
  const pairUpper = normalizePair(args.pair) || args.pair.toUpperCase();
  for (const dir of ["Buy", "Sell"] as const) {
    const sameDir = args.positions.filter((p) => p.direction === dir && p.entry != null);
    if (sameDir.length >= 2) {
      const hasUnprotectedOrUnderwater = sameDir.some(
        (p) =>
          p.floating_status === "loss" ||
          p.floating_status === "flat" ||
          (p.protection_status !== "protected_breakeven" &&
            p.protection_status !== "protected_trailing" &&
            p.floating_status !== "profit"),
      );
      if (hasUnprotectedOrUnderwater && !exposureWarning) {
        exposureWarning = `${sameDir.length} stacked ${pairUpper} ${dir} positions detected while at least one leg is still flat, underwater, or unprotected — Part 10 warns against averaging/stacking before prior legs are safely protected.`;
      }
    }
  }

  return {
    exposure_warning: exposureWarning,
    coach_notes: coachNotes.slice(0, 4),
  };
}
