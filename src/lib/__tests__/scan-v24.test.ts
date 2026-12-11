import { describe, expect, it } from "vitest";
import { normalizeV24 } from "@/lib/scan-v24";
import { collectExtraFields } from "@/lib/scan-field-map";

const v24 = {
  gates: {
    gate_1: { name: "Objective Trend", pass: true, detail: "a" },
    gate_2: { name: "Liquidity Sweep", pass: true, detail: "b" },
    gate_3: { name: "Displacement", pass: true, detail: "c" },
    gate_4: { name: "Premium/Discount", pass: false, detail: "d" },
    gate_5: { name: "Correlation", pass: true, detail: "e" },
    gates_passed: 4,
  },
  confidence: { bias: "Bullish", model: "Model C", score: 4 },
  rationale: { verdict: "BUY", confidence_pct: 72 },
  execution: {
    entry_zone_low: 4603.5,
    entry_zone_high: 4607,
    order_type: "Buy Limit",
    stop_loss: 4596,
    tp1: 4615,
    tp2: 4628,
    tp3: null,
    lot_size: "0.05 lots",
  },
  counter_trade: { explanation: "if 4603 fails", entry: 4600, stop_loss: 4610, take_profit: 4580 },
  ai_summary: "I would focus on the buy limit.",
  reasoning: { signal_reasoning: "s", market_context: "m", candlestick_patterns: "c" },
  alerts: { alert_text: "watch 4603", next_check: "15 minutes" },
};

describe("v24 normalisation", () => {
  it("bridges entry/stop_loss/take_profit for the feed card + settlement", () => {
    const n = normalizeV24(v24 as any);
    expect(n.entry).toBe(4605.25); // midpoint of the zone
    expect(n.stop_loss).toBe(4596);
    expect(n.take_profit).toBe(4628); // tp2 = primary target
    expect(n.tp1).toBe(4615);
    expect(n.tp3 ?? null).toBe(null);
    expect(n.trade_bias).toBe("BUY");
    expect(n.confidence_pct).toBe(72);
    expect(n.active_model).toBe("Model C");
    expect(n.alert_text).toBe("watch 4603");
    expect(Number(n.risk_reward_ratio)).toBeGreaterThan(1);
  });

  it("counts real gates only (no phantom gate from nested gates_passed)", () => {
    const n = normalizeV24(v24 as any);
    expect(Object.keys(n.gates)).toHaveLength(5);
    expect(n.gates_passed).toBe(4);
  });

  it("does not re-dump flattened containers as generic fields", () => {
    const extras = collectExtraFields(normalizeV24(v24 as any)).map((f) => f.key);
    for (const k of ["execution", "confidence", "rationale", "reasoning", "alerts", "gates_total"]) {
      expect(extras).not.toContain(k);
    }
  });

  it("leaves flat v23 output untouched", () => {
    const v23 = { entry: 1.085, stop_loss: 1.08, take_profit: 1.095, trade_bias: "BUY" };
    expect(normalizeV24({ ...v23 } as any)).toMatchObject(v23);
  });
});

describe("pending order derivation", () => {
  it("derives pending_* from a PENDING ORDER bias with an entry zone", () => {
    const out = normalizeV24({
      trade_bias: "PENDING ORDER",
      execution: {
        entry_order_type: "BUY LIMIT",
        entry_zone_low: 3345.5,
        entry_zone_high: 3347.5,
        stop_loss: 3338.5,
        tp1: 3352,
        tp2: 3356.5,
      },
    } as any) as any;
    expect(out.pending_order_type).toBe("BUY LIMIT");
    expect(out.pending_entry).toBe(3346.5);
    expect(out.pending_stop_loss).toBe(3338.5);
    expect(out.pending_take_profit).toBe(3356.5);
  });

  it("leaves pending_* null on a plain WAIT with no levels", () => {
    const out = normalizeV24({ trade_bias: "WAIT" } as any) as any;
    expect(out.pending_order_type).toBeUndefined();
  });

  it("normalizes numeric and string execution.risk_to_reward onto risk_reward_ratio", () => {
    const numOut = normalizeV24({
      rationale: { verdict: "PENDING ORDER", confidence_pct: 74 },
      execution: { risk_to_reward: 2.4 },
      pending_order: { order_type: "BUY LIMIT", trigger_price: 3340, stop_loss: 3330, take_profit: 3364 },
    } as any) as any;
    expect(numOut.risk_reward_ratio).toBe(2.4);

    const strOut = normalizeV24({
      rationale: { verdict: "SELL", confidence_pct: 70 },
      risk_reward_ratio: null,
      execution: { risk_to_reward: "1:2.2" },
    } as any) as any;
    expect(strOut.risk_reward_ratio).toBe(2.2);
  });

  it("derives risk_reward_ratio from pending_order when execution has no levels or R:R", () => {
    const out = normalizeV24({
      rationale: { verdict: "PENDING ORDER", confidence_pct: 75 },
      execution: { risk_to_reward: null },
      pending_order: {
        order_type: "SELL LIMIT",
        trigger_price: 3360,
        stop_loss: 3370,
        take_profit: 3335,
      },
    } as any) as any;
    expect(out.pending_order_type).toBe("SELL LIMIT");
    expect(out.risk_reward_ratio).toBe(2.5);
  });

  it("never derives R:R on WAIT or CONDITIONAL even when pre-planned order prices are present", () => {
    const waitOut = normalizeV24({
      rationale: { verdict: "WAIT", confidence_pct: 45 },
      execution: { risk_to_reward: 2.4 },
      pending_order: {
        order_type: "BUY LIMIT",
        trigger_price: 3340,
        stop_loss: 3330,
        take_profit: 3365,
      },
    } as any) as any;
    expect(waitOut.risk_reward_ratio).toBeUndefined();

    const condOut = normalizeV24({
      trade_bias: "CONDITIONAL",
      risk_reward_ratio: 2.1,
      pending_order: {
        order_type: "SELL STOP",
        trigger_price: 100,
        stop_loss: 110,
        take_profit: 75,
      },
    } as any) as any;
    expect(condOut.risk_reward_ratio).toBeNull();
  });
});
