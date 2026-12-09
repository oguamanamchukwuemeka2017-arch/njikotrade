import { isActionableBias } from "@/lib/scan-shared";
import { MIN_RR, PENDING_MIN_RR, minStopFor, type MinStopConfig } from "@/lib/stop-rr";

export type SafetyIssue = { reason: string; kind: "prices" | "geometry" | "rr" | "stop" };
const price = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const fmt = (n: number) => Number(n.toFixed(8));

/**
 * Validates advertised orders only. Price checks run solely for BUY/SELL and
 * PENDING ORDER verdicts — WAIT and CONDITIONAL never fail on null prices,
 * never show "prices missing" and never get a gate marked failed here.
 */
export function checkScanSafety(result: Record<string, any>, pair: string, config?: MinStopConfig): SafetyIssue | null {
  const pending = !!result.pending_order_type;
  if (!pending && !isActionableBias(result.trade_bias)) return null;
  const order = `${result.pending_order_type ?? ""} ${result.entry_order_type ?? ""} ${result.trade_bias ?? ""}`.toUpperCase();
  const entry = price(pending ? result.pending_entry : result.entry);
  const stop = price(pending ? result.pending_stop_loss : result.stop_loss);
  const target = price(pending ? result.pending_take_profit : result.tp2 ?? result.take_profit);
  if (entry == null || stop == null || target == null) {
    return { kind: "prices", reason: `prices missing/invalid: entry=${entry ?? "null"}, SL=${stop ?? "null"}, TP2=${target ?? "null"}` };
  }
  const sell = /SELL|SHORT|BEAR/.test(order);
  const low = pending ? entry : price(result.entry_zone_low) ?? entry;
  const high = pending ? entry : price(result.entry_zone_high) ?? entry;
  const fill = sell ? low : high;
  const risk = sell ? stop - fill : fill - stop;
  const reward = sell ? fill - target : target - fill;
  const badTarget = !pending && [result.tp1, result.tp3].some(v => {
    if (v == null) return false;
    const n = price(v);
    return n == null || (sell ? n >= fill : n <= fill);
  });
  if (low > high || entry < low || entry > high || risk <= 0 || reward <= 0 || badTarget ||
      (sell ? stop <= high : stop >= low)) {
    return { kind: "geometry", reason: `${sell ? "SELL" : "BUY"} geometry: entry=${entry}, zone=${low}–${high}, SL=${stop}, TP2=${target}, risk=${fmt(risk)}, reward=${fmt(reward)}` };
  }
  const floor = minStopFor(pair, config);
  // Retain the established floor edge (closest zone edge to the stop).
  const distance = sell ? stop - high : low - stop;
  if (floor != null && distance + 1e-8 < floor) {
    return { kind: "stop", reason: `stop distance=${fmt(distance)} from ${sell ? high : low}, SL=${stop}; minimum=${floor} points` };
  }
  const minRr = pending ? PENDING_MIN_RR : MIN_RR;
  const rr = reward / risk;
  if (rr + 1e-8 < minRr) {
    return { kind: "rr", reason: `R:R=${fmt(rr)} (reward=${fmt(reward)}, risk=${fmt(risk)}, worst fill=${fill}, SL=${stop}, TP2=${target}); minimum=${minRr}` };
  }
  return null;
}

const unsafeText = /bias\s+(?:was\s+)?upgraded|check\s+(?:again\s+)?at\s+TP\s*1|(?:great|excellent|perfect|clean|strong|ideal|ready|confident|good|valid|safe|high.quality)\s+(?:\w+\s+){0,2}(?:execution|entry|setup)|(?:execute|enter|take (?:the|this) trade)\s+(?:now|at market|with confidence)/i;
function cleanText(value: any): any {
  if (typeof value === "string") return value.split(/(?<=[.!?\n])\s+/).filter(s => !unsafeText.test(s)).join(" ").trim() || null;
  if (Array.isArray(value)) return value.map(cleanText).filter(v => v != null);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanText(v)]));
  return value;
}

/** Cleans both canonical and nested aliases, so saved JSON cannot contradict WAIT. */
export function cleanSafetyDowngrade<T extends Record<string, any>>(raw: T, issue: SafetyIssue): T {
  const result: Record<string, any> = cleanText(structuredClone(raw));
  const reason = `Safety check: ${issue.reason}`;
  result.trade_bias = "WAIT";
  result.confidence_pct = Math.min(45, Math.max(0, Number(result.confidence_pct) || 0));
  result.no_entry_reason = reason;
  result.invalidation_triggered = true;
  result.invalidation_reason = reason;
  result.hard_block_triggered = true;
  result.hard_block_reason = reason;
  for (const key of ["entry", "stop_loss", "take_profit", "entry_zone_low", "entry_zone_high", "tp1", "tp2", "tp3", "pending_order_type", "pending_entry", "pending_stop_loss", "pending_take_profit", "pending_lot_size", "pending_note", "break_even_trigger", "conditional_entry", "next_scan_suggestion", "next_check_trigger", "alert_text", "ai_summary", "risk_reward_ratio", "execution_authorization", "direction_coherence"]) result[key] = null;
  if (result.coach_notes && typeof result.coach_notes === "object" && !Array.isArray(result.coach_notes)) {
    for (const key of Object.keys(result.coach_notes)) if (/praise|execution|consistency|tp1/i.test(key)) delete result.coach_notes[key];
  }
  if (result.execution && typeof result.execution === "object") {
    for (const key of Object.keys(result.execution)) result.execution[key] = null;
  }
  if (result.pending_order) for (const key of Object.keys(result.pending_order)) result.pending_order[key] = null;
  if (result.counter_trade) for (const key of Object.keys(result.counter_trade)) if (key !== "explanation") result.counter_trade[key] = null;
  for (const key of ["confidence", "rationale"]) {
    if (result[key] && typeof result[key] === "object") {
      if ("verdict" in result[key]) result[key].verdict = "WAIT";
      if ("confidence_pct" in result[key]) result[key].confidence_pct = result.confidence_pct;
      if ("pct" in result[key]) result[key].pct = result.confidence_pct;
    }
  }
  if (result.alerts) for (const key of Object.keys(result.alerts)) result.alerts[key] = null;
  const gates = result.gates ?? {};
  const keys = Object.keys(gates).filter(k => gates[k] && typeof gates[k] === "object");
  const key = keys.find(k => /risk|execution|reward|stop|geometry/i.test(k)) ??
    keys.find(k => k === "candle_displacement") ?? keys.at(-1);
  if (key) {
    gates[key] = { ...gates[key], pass: false, passed: false, detail: reason };
    result.gates_passed = keys.filter(k => gates[k].pass === true || gates[k].passed === true).length;
  }
  return result as T;
}

export function safetyKeepsFullCharge(safetyDowngraded: boolean, deliverable: boolean): boolean {
  return safetyDowngraded || deliverable;
}

/** Exactly one repair; failed, malformed or unavailable repairs keep the original analysis. */
export async function repairScanSafety<T extends Record<string, any>>(
  original: T, pair: string, config: MinStopConfig,
  repair: (issue: SafetyIssue) => Promise<T | null>,
): Promise<{ result: T; retryUsed: boolean; downgraded: boolean; reason: string | null; originalReason: string | null }> {
  const issue = checkScanSafety(original, pair, config);
  if (!issue) return { result: original, retryUsed: false, downgraded: false, reason: null, originalReason: null };
  let candidate: T | null = null;
  try { candidate = await repair(issue); } catch { /* repair outage must not refund or fail the completed analysis */ }
  if (candidate && !checkScanSafety(candidate, pair, config)) {
    // A repaired CONDITIONAL stays CONDITIONAL — an armed plan, not a WAIT downgrade.
    return { result: candidate, retryUsed: true, downgraded: false, reason: null, originalReason: issue.reason };
  }
  const finalIssue = candidate ? checkScanSafety(candidate, pair, config) ?? issue : issue;
  return { result: cleanSafetyDowngrade(original, finalIssue), retryUsed: true, downgraded: true, reason: finalIssue.reason, originalReason: issue.reason };
}