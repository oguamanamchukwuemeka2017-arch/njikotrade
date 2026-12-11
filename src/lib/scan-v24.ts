/**
 * v24 shape normaliser (client-safe, pure).
 *
 * The v24 master prompt emits a NESTED JSON structure (execution{}, confidence{},
 * rationale{}, reasoning{}, alerts{}, counter_trade{}) plus multi-target levels
 * (entry_zone_low/high, tp1/tp2/tp3). The rest of the app — trades table, feed
 * signal card, settlement verification — reads flat canonical keys.
 *
 * This flattens v24 onto those canonical keys WITHOUT overwriting anything a
 * prompt already supplied flat, so v23 output passes through untouched.
 *
 * Compatibility bridge (agreed with the product owner):
 *   entry       = midpoint(entry_zone_low, entry_zone_high)
 *   stop_loss   = unchanged
 *   take_profit = tp2 (primary target); tp1/tp3 are scan-view detail only.
 */

import {
  derivePendingRewardRatio,
  isNonActionableScanResult,
  parseRewardRatio,
} from "@/lib/result-display";

const num = (v: any): number | null => {
  const n = typeof v === "string" ? Number(v.replace(/[^0-9.\-]/g, "")) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

const isEmpty = (v: any) =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0);

/** Round a derived midpoint to the precision of the widest input. */
function midpoint(low: number, high: number) {
  const decimals = Math.max(
    (String(low).split(".")[1] ?? "").length,
    (String(high).split(".")[1] ?? "").length,
  );
  const mid = (low + high) / 2;
  // Keep one extra digit so a 0.5-wide zone doesn't round the midpoint away.
  return Number(mid.toFixed(Math.min(decimals + 1, 8)));
}

export function normalizeV24<T extends Record<string, any>>(raw: T): T {
  if (!raw || typeof raw !== "object") return raw;
  const out: Record<string, any> = { ...raw };
  const consumed = new Set<string>(Array.isArray(out._mapped_from) ? out._mapped_from : []);

  const set = (key: string, value: any) => {
    if (isEmpty(value)) return;
    if (!isEmpty(out[key])) return;
    out[key] = value;
  };

  // --- gates: v24 nests a `gates_passed` count inside the gates object ------
  if (out.gates && typeof out.gates === "object" && !Array.isArray(out.gates)) {
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(out.gates)) {
      if (v && typeof v === "object") clean[k] = v;
      else if (k === "gates_passed" && num(v) !== null) set("gates_passed", num(v));
      else if (k === "gates_total" && num(v) !== null) set("gates_total", num(v));
    }
    if (Object.keys(clean).length) out.gates = clean;
  }

  // --- confidence / rationale ----------------------------------------------
  const confidence = out.confidence && typeof out.confidence === "object" ? out.confidence : null;
  const rationale = out.rationale && typeof out.rationale === "object" ? out.rationale : null;
  if (rationale) {
    set("trade_bias", rationale.verdict);
    set("confidence_pct", num(rationale.confidence_pct));
    consumed.add("rationale");
  }
  if (confidence) {
    set("confidence_pct", num(confidence.confidence_pct ?? confidence.pct));
    set("trade_bias", confidence.verdict);
    set("active_model", confidence.model);
    consumed.add("confidence");
  }
  if (typeof out.score !== "number") {
    const pct = num(out.confidence_pct);
    if (pct !== null) out.score = pct;
  }

  // --- execution block ------------------------------------------------------
  const ex = out.execution && typeof out.execution === "object" ? out.execution : null;
  if (ex) {
    const low = num(ex.entry_zone_low);
    const high = num(ex.entry_zone_high);
    set("entry_zone_low", low);
    set("entry_zone_high", high);
    set("entry_order_type", ex.order_type);
    set("stop_loss", num(ex.stop_loss));
    set("tp1", num(ex.tp1));
    set("tp2", num(ex.tp2));
    set("tp3", num(ex.tp3));
    set("lot_size_recommendation", ex.lot_size);
    set("break_even_trigger", ex.break_even_trigger);
    // Binary fields (v24 §7)
    set("binary_direction", ex.direction);
    set("binary_expiry", ex.expiry_suggestion);
    set("binary_note", ex.binary_disclaimer);
    set("recommended_stake", ex.recommended_stake);
    consumed.add("execution");
  }

  const nonActionable = isNonActionableScanResult(out);
  if (nonActionable) {
    if ("risk_reward_ratio" in out && parseRewardRatio(out.risk_reward_ratio) !== null) {
      out.risk_reward_ratio = null;
    }
  } else {
    const normalizedRr =
      parseRewardRatio(out.risk_reward_ratio) ??
      parseRewardRatio(out.risk_to_reward) ??
      parseRewardRatio(ex?.risk_to_reward) ??
      parseRewardRatio(ex?.risk_reward_ratio);
    if (normalizedRr !== null) {
      out.risk_reward_ratio = normalizedRr;
    }
  }

  // --- compatibility bridge for feed card + settlement ----------------------
  const zLow = num(out.entry_zone_low);
  const zHigh = num(out.entry_zone_high);
  if (num(out.entry) === null) {
    if (zLow !== null && zHigh !== null) out.entry = midpoint(zLow, zHigh);
    else if (zLow !== null) out.entry = zLow;
  }
  if (num(out.take_profit) === null) {
    const tp = num(out.tp2) ?? num(out.tp1) ?? num(out.tp3);
    if (tp !== null) out.take_profit = tp;
  }

  // Derive R:R from the bridged levels when the prompt didn't state one.
  if (!nonActionable && parseRewardRatio(out.risk_reward_ratio) === null) {
    const e = num(out.entry);
    const s = num(out.stop_loss);
    const t = num(out.take_profit);
    if (e !== null && s !== null && t !== null) {
      const risk = Math.abs(e - s);
      const reward = Math.abs(t - e);
      if (risk > 0 && reward > 0) out.risk_reward_ratio = Number((reward / risk).toFixed(2));
    }
  }

  // --- reasoning / summary --------------------------------------------------
  const reasoning = out.reasoning && typeof out.reasoning === "object" ? out.reasoning : null;
  if (reasoning) {
    set("signal_reasoning", reasoning.signal_reasoning);
    set("market_context", reasoning.market_context);
    set("candlestick_patterns", reasoning.candlestick_patterns);
    consumed.add("reasoning");
  }
  set("overall_rationale", out.signal_reasoning);

  // --- alerts ---------------------------------------------------------------
  const alerts = out.alerts && typeof out.alerts === "object" ? out.alerts : null;
  if (alerts) {
    set("alert_text", alerts.alert_text);
    set("next_scan_suggestion", alerts.next_check ?? alerts.next_check_trigger);
    consumed.add("alerts");
  }

  // --- pending order block --------------------------------------------------
  const po = out.pending_order && typeof out.pending_order === "object" ? out.pending_order : null;
  if (po) {
    set("pending_order_type", po.order_type ?? po.type ?? po.pending_order_type);
    set("pending_entry", num(po.entry ?? po.trigger_price));
    set("pending_stop_loss", num(po.stop_loss));
    set("pending_take_profit", num(po.take_profit ?? po.tp2 ?? po.tp1));
    set("pending_lot_size", num(po.lot_size));
    set("pending_note", po.note ?? po.trigger_condition);
    consumed.add("pending_order");
  }

  // v24 doesn't emit a pending_order{} block — it signals a resting order via
  // execution.entry_order_type ("BUY LIMIT") and a "PENDING ORDER" bias. Derive
  // the canonical pending_* keys so the trade posts as a Pending Setup card and
  // settlement can track it, instead of silently degrading to a plain WAIT.
  {
    const orderType = String(out.entry_order_type ?? out.pending_order_type ?? "")
      .trim()
      .toUpperCase();
    const biasPending = String(out.trade_bias ?? "").toUpperCase().includes("PENDING");
    const e = num(out.entry);
    const s = num(out.stop_loss);
    const t = num(out.take_profit);
    if ((/(LIMIT|STOP)/.test(orderType) || biasPending) && e !== null && s !== null && t !== null) {
      const side = /SELL/.test(orderType) ? "SELL" : /BUY/.test(orderType) ? "BUY" : t < e ? "SELL" : "BUY";
      const kind = /STOP/.test(orderType) ? "STOP" : "LIMIT";
      if (isEmpty(out.pending_order_type)) out.pending_order_type = `${side} ${kind}`;
      // Backfill each level independently: v24 often names the order type but
      // leaves pending_entry/stop/target null, which used to fail the R:R floor
      // downstream and silently degrade a real pending setup into a WAIT.
      if (num(out.pending_entry) === null) out.pending_entry = e;
      if (num(out.pending_stop_loss) === null) out.pending_stop_loss = s;
      if (num(out.pending_take_profit) === null) out.pending_take_profit = t;
      if (isEmpty(out.pending_note) && !isEmpty(out.signal_reasoning)) {
        out.pending_note = out.signal_reasoning;
      }
    }
  }

  if (!nonActionable && parseRewardRatio(out.risk_reward_ratio) === null) {
    const pendingRr = derivePendingRewardRatio(out);
    if (pendingRr !== null) out.risk_reward_ratio = pendingRr;
  }



  // --- counter-trade (kept as an object, rendered by its own card) ----------
  const ct = out.counter_trade && typeof out.counter_trade === "object" ? out.counter_trade : null;
  if (ct) {
    out.counter_trade = {
      explanation: typeof ct.explanation === "string" ? ct.explanation : null,
      entry: num(ct.entry),
      stop_loss: num(ct.stop_loss),
      take_profit: num(ct.take_profit),
    };
  }

  if (consumed.size) out._mapped_from = Array.from(consumed);
  return out as T;
}
