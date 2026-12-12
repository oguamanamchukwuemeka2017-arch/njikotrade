import { isActionableBias } from "@/lib/scan-shared";

/** Presentation-only guards; never mutate scan data or sizing inputs. */

export function hasResultValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const text = value.trim();
    return !!text && !/^(null|undefined|nan|—)$/i.test(text) && !(Number.isFinite(Number(text)) && Number(text) === 0);
  }
  return false;
}

export function resultValue(value: unknown): string {
  return hasResultValue(value) ? String(value).trim() : "—";
}

export function resultNumber(value: unknown): number | null {
  if (!hasResultValue(value) || !["number", "string"].includes(typeof value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Parses numeric or "1:x" risk:reward strings into a positive reward multiple. */
export function parseRewardRatio(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || /^(null|undefined|nan|—|-|n\/a)$/i.test(text)) return null;
  const ratioMatch = text.match(/^1\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
  const parsed = ratioMatch ? Number(ratioMatch[1]) : (/^[0-9]+(?:\.[0-9]+)?$/.test(text) ? Number(text) : NaN);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resultRewardRatio(value: unknown): string {
  const parsed = parseRewardRatio(value);
  return parsed != null ? `1:${parsed.toFixed(2)}` : "—";
}

export function showPendingResult(verdict: unknown): boolean {
  return !/^(WAIT|CONDITIONAL)$/i.test(String(verdict ?? "").trim());
}

const finitePositive = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value.replace(/[^0-9.\-]/g, "")) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Returns true when a scan verdict explicitly withholds execution (WAIT,
 * CONDITIONAL, Neutral, Weak Lean without a concrete pending order, or a
 * safety-downgraded result).
 */
export function isNonActionableScanResult(data: Record<string, any> | null | undefined): boolean {
  if (!data || typeof data !== "object") return true;
  if (typeof data.invalidation_reason === "string" && data.invalidation_reason.startsWith("Safety check:")) {
    return true;
  }
  const bias = String(data.trade_bias ?? "").trim();
  if (!bias) return false;
  if (!showPendingResult(bias)) return true;
  if (/^(?:neutral\b|no trade\b)/i.test(bias)) return true;
  const hasPendingOrder = /^(BUY|SELL)\s+(LIMIT|STOP)$/i.test(
    String(data.pending_order_type ?? data.pending_order?.order_type ?? data.pending_order?.type ?? data.entry_order_type ?? "").trim(),
  );
  if (!isActionableBias(bias) && !hasPendingOrder && !/pending/i.test(bias)) return true;
  return false;
}

/**
 * Derives reward:risk from pending order levels only when the setup is
 * actionable and trigger/SL/TP satisfy directional geometry.
 */
export function derivePendingRewardRatio(data: Record<string, any> | null | undefined): number | null {
  if (!data || isNonActionableScanResult(data)) return null;
  const orderType = String(
    data.pending_order_type ?? data.pending_order?.order_type ?? data.pending_order?.type ?? data.entry_order_type ?? "",
  ).trim().toUpperCase();
  const isPending = /^(BUY|SELL)\s+(LIMIT|STOP)$/.test(orderType) || /PENDING/i.test(String(data.trade_bias ?? ""));
  if (!isPending) return null;

  const pe = finitePositive(data.pending_entry ?? data.pending_order?.entry ?? data.pending_order?.trigger_price);
  const psl = finitePositive(data.pending_stop_loss ?? data.pending_order?.stop_loss);
  const ptp = finitePositive(
    data.pending_take_profit ?? data.pending_order?.take_profit ?? data.pending_order?.tp2 ?? data.pending_order?.tp1,
  );
  if (pe === null || psl === null || ptp === null) return null;

  const sideHint = `${orderType} ${String(data.trade_bias ?? "")}`.toUpperCase();
  const isSell = /SELL|SHORT|BEAR/.test(sideHint);
  const isBuy = /BUY|LONG|BULL/.test(sideHint);

  let risk = 0;
  let reward = 0;
  if (isSell && !isBuy) {
    if (!(psl > pe && pe > ptp)) return null;
    risk = psl - pe;
    reward = pe - ptp;
  } else if (isBuy && !isSell) {
    if (!(psl < pe && pe < ptp)) return null;
    risk = pe - psl;
    reward = ptp - pe;
  } else {
    if (!((ptp - pe) * (pe - psl) > 0)) return null;
    risk = Math.abs(pe - psl);
    reward = Math.abs(ptp - pe);
  }
  if (risk <= 0 || reward <= 0) return null;
  return Number((reward / risk).toFixed(2));
}

/** Resolves the displayable R:R across flat, nested execution, and valid pending levels. */
export function resolveDisplayRewardRatio(data: Record<string, any> | null | undefined): number | null {
  if (!data || isNonActionableScanResult(data)) return null;
  return (
    parseRewardRatio(data.risk_reward_ratio) ??
    parseRewardRatio(data.risk_to_reward) ??
    parseRewardRatio(data.execution?.risk_to_reward) ??
    parseRewardRatio(data.execution?.risk_reward_ratio) ??
    parseRewardRatio(data.pending_order?.risk_to_reward) ??
    derivePendingRewardRatio(data)
  );
}

/** Returns valid assessment text when supplied, otherwise null so UI hides the card. */
export function resolveRiskAssessmentText(value: unknown): string | null {
  if (typeof value !== "string" || !hasResultValue(value)) return null;
  const trimmed = value.trim();
  return /^(-|n\/a)$/i.test(trimmed) ? null : trimmed;
}