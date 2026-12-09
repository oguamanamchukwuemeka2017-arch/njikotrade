import { expiresAt, pendingExpiresAt } from "@/lib/expiry";

export type AuditRow = Record<string, any>;
export function isExportableSetup(t: AuditRow, now: number): boolean {
  const terminal = ["WIN", "LOSS", "BE", "VOID"].includes(String(t.status).toUpperCase());
  if (terminal || t.settled_at) return true;
  const pending = !!t.pending_order_type && t.entry == null;
  const entry = pending ? t.pending_entry : t.entry;
  if (entry == null || (pending ? t.pending_sl : t.sl) == null || (pending ? t.pending_tp : t.tp) == null) return false;
  const end = t.entry_window_minutes > 0
    ? new Date(t.created_at).getTime() + t.entry_window_minutes * 60000
    : pending ? pendingExpiresAt(t.created_at, t.trade_type, t.timeframe, t.management_next_check)
    : expiresAt(t.created_at, t.trade_type, t.timeframe);
  return now >= end;
}

export function dailyDurations(rows: AuditRow[]) {
  const days = new Map<string, number[]>();
  for (const row of rows) {
    if (typeof row.scan_duration_ms !== "number" || row.scan_duration_ms < 0) continue;
    const day = String(row.scanned_at ?? row.created_at).slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), row.scan_duration_ms]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, values]) => {
    const sorted = [...values].sort((a, b) => b - a);
    const tail = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.05)));
    return { day, count: values.length, averageMs: values.reduce((a, b) => a + b, 0) / values.length,
      slowestFivePercentMs: tail.reduce((a, b) => a + b, 0) / tail.length };
  });
}

export const EXPORT_COLUMNS = ["anonymous_user_id", "date", "pair", "timeframe", "trade_type", "account_type", "verdict", "confidence", "gates_passed", "gates_failed", "active_model", "kill_zone", "order_type", "entry_low", "entry_high", "SL", "TP1", "TP2", "RR", "safety_check_reason", "retry_used", "result", "result_source", "time_to_settle_seconds"];
export function setupExportValues(t: AuditRow, anonymousId: string, outcome?: AuditRow) {
  const a = t.scan_audit ?? {};
  const pending = !!t.pending_order_type && t.entry == null;
  const status = String(t.status).toUpperCase();
  const terminal = ["WIN", "LOSS", "BE", "VOID"].includes(status);
  const mappedOutcome: Record<string, string> = { Win: "WIN", Loss: "LOSS", Breakeven: "BE", "Didn't take it": "VOID" };
  const result = terminal ? status : mappedOutcome[outcome?.outcome] ?? "";
  const failed = Object.entries(t.gates ?? {}).filter(([, v]: any) => v && typeof v === "object" && v.pass !== true && v.passed !== true).map(([k]) => k).join("; ");
  const settled = t.settled_at ?? (result ? outcome?.evaluated_at : null);
  const source = result ? t.verification_method === "admin_review" ? "admin" : t.settlement_verified ? "verified" : outcome && !outcome.manual && !t.settled_at ? "verified" : "user" : "";
  return [anonymousId, t.scanned_at ?? t.created_at, t.pair, t.timeframe, t.trade_type, a.account_type,
    t.trade_bias, t.confidence_pct, t.gates_passed, failed, a.active_model, a.kill_zone,
    a.entry_order_type ?? t.pending_order_type, a.entry_zone_low ?? (pending ? t.pending_entry : t.entry),
    a.entry_zone_high ?? (pending ? t.pending_entry : t.entry), pending ? t.pending_sl : t.sl,
    a.tp1, a.tp2 ?? (pending ? t.pending_tp : t.tp), t.risk_reward_ratio, a.safety_check_reason,
    a.retry_used, result, source, settled ? Math.max(0, Math.round((new Date(settled).getTime() - new Date(t.scanned_at ?? t.created_at).getTime()) / 1000)) : null];
}

export function csvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/* ------------------------------------------------------------------ */
/* Verdict stats (admin "Scan stats" tab)                              */
/* ------------------------------------------------------------------ */

export type VerdictBucket = "BUY" | "SELL" | "PENDING" | "CONDITIONAL" | "WAIT";
export const VERDICT_BUCKETS: VerdictBucket[] = ["BUY", "SELL", "PENDING", "CONDITIONAL", "WAIT"];

/** Single verdict classifier shared by the daily and per-version rollups. */
export function classifyVerdict(row: AuditRow): VerdictBucket {
  if (row.pending_order_type) return "PENDING";
  const bias = String(row.trade_bias ?? "").trim().toUpperCase();
  if (/CONDITIONAL/.test(bias)) return "CONDITIONAL";
  if (/\b(SELL|SHORT|STRONG SELL|LEAN SELL)\b/.test(bias)) return "SELL";
  if (/\b(BUY|LONG|STRONG BUY|LEAN BUY)\b/.test(bias)) return "BUY";
  return "WAIT";
}

export type VerdictStatsRow = {
  key: string;
  counts: Record<VerdictBucket, number>;
  total: number;
};

function emptyCounts(): Record<VerdictBucket, number> {
  return { BUY: 0, SELL: 0, PENDING: 0, CONDITIONAL: 0, WAIT: 0 };
}

/**
 * Roll up scan rows by day (UTC) and by prompt version, plus the most common
 * safety-downgrade reasons. Pure — the server function paginates the rows.
 */
export function verdictStats(rows: AuditRow[]): {
  byDay: VerdictStatsRow[];
  byVersion: VerdictStatsRow[];
  topSafetyReasons: { reason: string; count: number }[];
} {
  const days = new Map<string, VerdictStatsRow>();
  const versions = new Map<string, VerdictStatsRow>();
  const reasons = new Map<string, number>();
  for (const row of rows) {
    const bucket = classifyVerdict(row);
    const day = String(row.scanned_at ?? row.created_at ?? "").slice(0, 10) || "unknown";
    const version = String(row.scan_audit?.prompt_version ?? "").trim() || "unknown";
    for (const [map, key] of [[days, day], [versions, version]] as const) {
      const entry = map.get(key) ?? { key, counts: emptyCounts(), total: 0 };
      entry.counts[bucket] += 1;
      entry.total += 1;
      map.set(key, entry);
    }
    const reason = String(row.scan_audit?.safety_check_reason ?? "").trim();
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return {
    byDay: [...days.values()].sort((a, b) => b.key.localeCompare(a.key)),
    byVersion: [...versions.values()].sort((a, b) => b.total - a.total),
    topSafetyReasons: [...reasons.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason, count })),
  };
}