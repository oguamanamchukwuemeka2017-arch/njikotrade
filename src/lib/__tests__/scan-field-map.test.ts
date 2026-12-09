import { expect, test } from "vitest";
import { applyFieldMap, collectExtraFields } from "../scan-field-map";

const v23 = { score: 82, trade_bias: "BUY", confidence_pct: 71, gates: { g1: { pass: true } }, entry: 1.1, stop_loss: 1.0, take_profit: 1.3, risk_reward_ratio: 2, charged_credits: 100 };

test("v23 untouched by empty map", () => {
  expect(applyFieldMap(v23, {})).toEqual(v23);
  expect(collectExtraFields(v23)).toEqual([]);
});

test("custom prompt maps + auto-renders", () => {
  const custom = {
    direction_call: "SELL", conviction: 64,
    checks: { liquidity_sweep: { passed: true, reason: "swept asia low" }, vol: { pass: false } },
    entry_zone: 2401.5, invalidation: 2410, target_1: 2380,
    session_bias_notes: "NY open continuation", volatility_regime: "expanding",
    watch_levels: ["2395", "2410"], atr_multiple: 1.8, news_risk: true,
  };
  const mapped = applyFieldMap(custom as any, {
    trade_bias: "direction_call", confidence_pct: "conviction", gates: "checks",
    entry: "entry_zone", stop_loss: "invalidation", take_profit: "target_1",
  });
  expect(mapped.trade_bias).toBe("SELL");
  expect(mapped.entry).toBe(2401.5);
  const extras = collectExtraFields(mapped);
  expect(extras.map((e) => e.key).sort()).toEqual(
    ["atr_multiple", "news_risk", "session_bias_notes", "volatility_regime", "watch_levels"],
  );
  expect(extras.find((e) => e.key === "watch_levels")!.kind).toBe("chips");
});

test("unmapped gate-shaped object renders as gates", () => {
  const extras = collectExtraFields({ score: 10, my_checks: { a: { pass: true, detail: "ok" } } });
  expect(extras[0].kind).toBe("gates");
});
