/**
 * Schema-flexible scan rendering.
 *
 * Two halves live here, both client-safe:
 *
 * 1. `applyFieldMap` — admin-configurable aliasing. If a master prompt renames
 *    `trade_bias` to `direction_call`, the admin maps it once and every piece of
 *    downstream logic (refunds, auto-post, polished renderers) keeps working
 *    without a code change.
 * 2. `collectExtraFields` — everything the hand-built renderers do NOT already
 *    show is surfaced generically, so brand-new prompt fields appear instead of
 *    being silently dropped.
 */

/** Canonical keys the app's logic and polished renderers depend on. */
export const CANONICAL_FIELDS = [
  "score",
  "trade_bias",
  "confidence_pct",
  "gates",
  "gates_passed",
  "entry",
  "stop_loss",
  "take_profit",
  "risk_reward_ratio",
  "risk_assessment",
  "overall_rationale",
  "no_entry_reason",
  "key_levels_watch",
  "detected_pair",
  "detected_timeframe",
  "active_model",
  "conditional_entry",
  "what_would_flip_it",
  "alert_text",
  "pending_order_type",
  "pending_entry",
  "pending_stop_loss",
  "pending_take_profit",
  "binary_direction",
  "binary_expiry",
  "binary_invest_pct",
  "recommended_action",
  "new_sl",
  "management_reasoning",
] as const;

export type CanonicalField = (typeof CANONICAL_FIELDS)[number];

/** Short human hints shown next to each canonical field in the admin editor. */
export const CANONICAL_FIELD_HELP: Record<string, string> = {
  score: "0-100 setup quality. Drives the big ring.",
  trade_bias: "BUY / SELL / WAIT. Drives WAIT refunds and share eligibility.",
  confidence_pct: "0-100. Below 30 triggers the low-clarity full refund.",
  gates: "Object of gate name → { pass, detail }. Any number of gates is fine.",
  gates_passed: "Number of gates passed. Drives auto-post thresholds.",
  entry: "Live entry price.",
  stop_loss: "Live stop loss price.",
  take_profit: "Live take profit price.",
  risk_reward_ratio: "Reward multiple, e.g. 1.8.",
  risk_assessment: "Short risk sentence.",
  overall_rationale: "Main written reasoning.",
  no_entry_reason: "Why there is no valid entry.",
  key_levels_watch: "Array (or comma string) of levels to watch.",
  detected_pair: "Instrument read off the chart.",
  detected_timeframe: "Timeframe read off the chart.",
  active_model: "Execution model / playbook name.",
  conditional_entry: "Entry that only becomes valid on a condition.",
  what_would_flip_it: "What invalidates the bias.",
  alert_text: "One-line alert copy.",
  pending_order_type: "Buy Limit / Sell Stop / etc.",
  pending_entry: "Pending order entry price.",
  pending_stop_loss: "Pending order stop loss.",
  pending_take_profit: "Pending order take profit.",
  binary_direction: "UP / DOWN / NO TRADE.",
  binary_expiry: "Expiry label, e.g. \"5 mins\".",
  binary_invest_pct: "Stake as % of balance.",
  recommended_action: "Trade-management verdict (HOLD / CLOSE / TRAIL).",
  new_sl: "Suggested new stop loss in management mode.",
  management_reasoning: "Management reasoning text.",
};

/** `{ canonical_key: "field_name_your_prompt_emits" }` */
export type FieldMap = Partial<Record<string, string>>;

function readPath(obj: any, path: string): any {
  if (!path) return undefined;
  return path
    .split(".")
    .reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), obj);
}

function isEmpty(v: any) {
  return (
    v === undefined ||
    v === null ||
    (typeof v === "string" && v.trim() === "") ||
    (Array.isArray(v) && v.length === 0)
  );
}

/**
 * Copies aliased fields onto their canonical names. Non-destructive for
 * anything already present: an existing canonical value always wins, so a v23
 * prompt is completely unaffected even if a stale mapping exists.
 */
export function applyFieldMap<T extends Record<string, any>>(raw: T, map?: FieldMap | null): T {
  if (!raw || typeof raw !== "object" || !map) return raw;
  const out: Record<string, any> = { ...raw };
  const consumed: string[] = [];
  for (const [canonical, source] of Object.entries(map)) {
    if (!source || typeof source !== "string") continue;
    const src = source.trim();
    if (!src || src === canonical) continue;
    if (!isEmpty(out[canonical])) continue;
    const value = readPath(raw, src);
    if (isEmpty(value)) continue;
    out[canonical] = value;
    consumed.push(src.split(".")[0]!);
  }
  if (consumed.length) {
    out._mapped_from = Array.from(new Set(consumed));
  }
  return out as T;
}

/**
 * Counts gates from whatever shape the prompt emits, so thresholds can be
 * expressed as a ratio instead of a hardcoded "3 of 5".
 *
 * Accepts: `gates` as an object of name → { pass | passed | boolean }, or as an
 * array of the same. Falls back to `gates_passed` / `gates_total` numbers when
 * no gate collection is present. Run this AFTER `applyFieldMap`, so a renamed
 * gate field has already been aliased onto `gates`.
 */
export function countGates(parsed: any): { passed: number; total: number; ratio: number } {
  let passed = 0;
  let total = 0;
  const gates = parsed?.gates;
  const entries: any[] = Array.isArray(gates)
    ? gates
    : gates && typeof gates === "object"
      ? Object.values(gates)
      : [];
  for (const g of entries) {
    if (g === null || g === undefined) continue;
    if (typeof g === "boolean") {
      total++;
      if (g) passed++;
      continue;
    }
    if (typeof g !== "object") continue;
    total++;
    if (g.pass === true || g.passed === true) passed++;
  }
  if (total === 0) {
    const np = Number(parsed?.gates_passed);
    const nt = Number(parsed?.gates_total);
    if (Number.isFinite(np)) passed = np;
    total = Number.isFinite(nt) && nt > 0 ? nt : Number.isFinite(np) ? 5 : 0;
  }
  const ratio = total > 0 ? passed / total : 0;
  return { passed, total, ratio };
}

/** Auto-post thresholds as ratios of the gates the prompt actually defines. */
export const AUTO_POST_GATE_RATIO = 0.6; // 3/5 on the v23 five-gate system
export const PENDING_AUTO_POST_GATE_RATIO = 0.4; // 2/5

/**
 * Keys already rendered by the polished views, or used purely for bookkeeping.
 * Anything NOT in here is auto-rendered by <DynamicScanFields />.
 */
export const RENDERED_KEYS = new Set<string>([
  ...CANONICAL_FIELDS,
  // bookkeeping / plumbing
  "mode",
  "flags",
  "positions",
  "detected_position",
  "detected_positions",
  "chart_detection_status",
  "market_opportunity",
  "execution_authorized",
  "execution_status",
  "account_automation",
  "risk_breakdown",
  "throttle",
  "total_open_positions_context",
  "scan_audit",
  "safety_downgraded",
  "elevated_risk_confirmed",
  "open_position",
  "open_positions",
  "open_position_detected",
  "request_context",
  "additional_entry_context",
  "position_key",
  "previous_actions",
  "exposure_warning",
  "invalidation_triggered",
  "invalidation_reason",
  "hard_block_triggered",
  "hard_block_reason",
  "charged_credits",
  "refunded_credits",
  "low_clarity_refund",
  "free_scan",
  "free_scans_remaining",
  "auto_posted",
  "auto_post_unlock_cost",
  "stop_loss_pips",
  "pip_value_per_lot",
  "suggested_lot_size",
  "user_lot_size",
  "lot_sizing_mode",
  "lot_size_recommendation",
  "pending_lot_size",
  "pending_note",
  "prop_firm_notes",
  "next_scan_suggestion",
  "youtube_hook",
  "risk_profile_applied",
  "risk_profile_requested",
  "risk_profile_auto_downgraded",
  "risk_profile_note",
  "invalidation_level",
  "next_check_trigger",
  "position_pnl_note",
  "detected_timer",
  "_mapped_from",
  // v24 fields rendered by dedicated cards in the scan result view
  "gates_total",
  "entry_zone_low",
  "entry_zone_high",
  "entry_order_type",
  "tp1",
  "tp2",
  "tp3",
  "counter_trade",
  "ai_summary",
  "signal_reasoning",
  "market_context",
  "candlestick_patterns",
  "break_even_trigger",
  "recommended_stake",
  "binary_note",
]);

export type ExtraField =
  | { key: string; label: string; kind: "text"; value: string }
  | { key: string; label: string; kind: "number"; value: string }
  | { key: string; label: string; kind: "bool"; value: boolean }
  | { key: string; label: string; kind: "chips"; value: string[] }
  | { key: string; label: string; kind: "gates"; value: { name: string; pass: boolean | null; detail?: string }[] }
  | { key: string; label: string; kind: "json"; value: string };

export function humanizeKey(key: string) {
  return key
    .replace(/[_\-.]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\bpct\b/gi, "%")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

function looksLikeGateSet(v: any) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const vals = Object.values(v);
  if (!vals.length) return false;
  return vals.every(
    (g: any) =>
      g && typeof g === "object" && ("pass" in g || "passed" in g || "status" in g || "result" in g),
  );
}

function toGateRows(v: any) {
  return Object.entries(v).map(([name, g]: [string, any]) => {
    const rawPass = g?.pass ?? g?.passed ?? g?.status ?? g?.result;
    const pass =
      typeof rawPass === "boolean"
        ? rawPass
        : typeof rawPass === "string"
          ? /^(pass|true|ok|yes)/i.test(rawPass.trim())
            ? true
            : /^(fail|false|no)/i.test(rawPass.trim())
              ? false
              : null
          : null;
    const detail =
      typeof g?.detail === "string"
        ? g.detail
        : typeof g?.reason === "string"
          ? g.reason
          : typeof g?.note === "string"
            ? g.note
            : undefined;
    return { name: humanizeKey(name), pass, detail };
  });
}

/**
 * Walks the raw AI JSON and returns everything the polished renderers don't
 * already display, classified so it can be shown sensibly.
 */
export function collectExtraFields(
  data: any,
  opts?: { skip?: Iterable<string> },
): ExtraField[] {
  if (!data || typeof data !== "object") return [];
  const skip = new Set<string>([...RENDERED_KEYS, ...(opts?.skip ?? [])]);
  const mappedAway: string[] = Array.isArray(data._mapped_from) ? data._mapped_from : [];
  for (const k of mappedAway) skip.add(k);

  const out: ExtraField[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (skip.has(key) || key.startsWith("_")) continue;
    if (isEmpty(value)) continue;
    const label = humanizeKey(key);

    if (typeof value === "boolean") {
      out.push({ key, label, kind: "bool", value });
      continue;
    }
    if (typeof value === "number") {
      out.push({ key, label, kind: "number", value: String(value) });
      continue;
    }
    if (typeof value === "string") {
      const s = value.trim();
      if (!s) continue;
      const numeric = Number(s);
      if (s.length <= 24 && Number.isFinite(numeric) && /^-?[\d.,]+$/.test(s)) {
        out.push({ key, label, kind: "number", value: s });
      } else {
        out.push({ key, label, kind: "text", value: s });
      }
      continue;
    }
    if (Array.isArray(value)) {
      const flat = value.filter((v) => ["string", "number", "boolean"].includes(typeof v));
      if (flat.length === value.length) {
        out.push({ key, label, kind: "chips", value: flat.map((v) => String(v)) });
      } else {
        out.push({ key, label, kind: "json", value: JSON.stringify(value, null, 2) });
      }
      continue;
    }
    if (typeof value === "object") {
      if (looksLikeGateSet(value)) {
        out.push({ key, label, kind: "gates", value: toGateRows(value) });
      } else {
        out.push({ key, label, kind: "json", value: JSON.stringify(value, null, 2) });
      }
    }
  }
  return out;
}
