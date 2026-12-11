import { describe, expect, test } from "vitest";
import {
  MISSING_RISK_ASSESSMENT_LABEL,
  derivePendingRewardRatio,
  parseRewardRatio,
  resolveDisplayRewardRatio,
  resolveRiskAssessmentText,
  resultRewardRatio,
  showPendingResult,
} from "../result-display";

test("WAIT results never offer a pending order", () => {
  expect(showPendingResult("WAIT")).toBe(false);
});
test("CONDITIONAL results never offer a pending order", () => {
  expect(showPendingResult("CONDITIONAL")).toBe(false);
});
test("directional results may offer a pending order", () => {
  expect(showPendingResult("BUY")).toBe(true);
});

describe("parseRewardRatio and resultRewardRatio", () => {
  test("parses numeric and string R:R values including 1:x", () => {
    expect(parseRewardRatio(2.4)).toBe(2.4);
    expect(parseRewardRatio("1:2.2")).toBe(2.2);
    expect(parseRewardRatio(" 1 : 3.05 ")).toBe(3.05);
    expect(parseRewardRatio("2.5")).toBe(2.5);
    expect(resultRewardRatio("1:2.2")).toBe("1:2.20");
    expect(resultRewardRatio(2.4)).toBe("1:2.40");
  });

  test("rejects null, empty, sentinel, zero and negative values", () => {
    for (const bad of [null, undefined, "", "—", "null", 0, "0", -1.5, "abc", Number.NaN]) {
      expect(parseRewardRatio(bad)).toBeNull();
      expect(resultRewardRatio(bad)).toBe("—");
    }
  });
});

describe("resolveDisplayRewardRatio", () => {
  test("reads nested execution.risk_to_reward as number or string", () => {
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "BUY",
        execution: { risk_to_reward: 2.4 },
      }),
    ).toBe(2.4);
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "SELL",
        execution: { risk_to_reward: "1:2.2" },
      }),
    ).toBe(2.2);
  });

  test("preserves valid R:R when another R:R field is null", () => {
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "BUY",
        risk_to_reward: null,
        risk_reward_ratio: 2.1,
      }),
    ).toBe(2.1);
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "SELL",
        risk_reward_ratio: null,
        execution: { risk_to_reward: "1:2.35" },
      }),
    ).toBe(2.35);
  });

  test("derives R:R from valid actionable pending order levels", () => {
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3340,
        pending_stop_loss: 3330,
        pending_take_profit: 3365,
      }),
    ).toBe(2.5);
    expect(
      derivePendingRewardRatio({
        trade_bias: "SELL",
        pending_order_type: "SELL STOP",
        pending_entry: 1.09,
        pending_stop_loss: 1.095,
        pending_take_profit: 1.08,
      }),
    ).toBe(2);
  });

  test("rejects invalid pending geometry", () => {
    expect(
      derivePendingRewardRatio({
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3340,
        pending_stop_loss: 3350, // invalid BUY SL above trigger
        pending_take_profit: 3365,
      }),
    ).toBeNull();
  });

  test("never fabricates R:R for WAIT, CONDITIONAL, or safety-downgraded results", () => {
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "WAIT",
        risk_reward_ratio: 2.4,
        execution: { risk_to_reward: "1:2.2" },
        pending_order_type: "BUY LIMIT",
        pending_entry: 3340,
        pending_stop_loss: 3330,
        pending_take_profit: 3365,
      }),
    ).toBeNull();
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "CONDITIONAL",
        execution: { risk_to_reward: 2.5 },
        pending_order: { order_type: "SELL LIMIT", trigger_price: 100, stop_loss: 110, take_profit: 80 },
      }),
    ).toBeNull();
    expect(
      resolveDisplayRewardRatio({
        trade_bias: "BUY",
        invalidation_reason: "Safety check: R:R=0.8; minimum=1.2",
        risk_reward_ratio: 1.5,
      }),
    ).toBeNull();
  });
});

describe("resolveRiskAssessmentText", () => {
  test("preserves existing assessment text verbatim when supplied", () => {
    const assessment = "Prop firm Phase 1 rules enforce effective risk capped at 0.5%.";
    expect(resolveRiskAssessmentText(assessment)).toBe(assessment);
  });

  test("falls back to Not provided by analysis when missing or sentinel", () => {
    for (const empty of [null, undefined, "", "   ", "—", "null", "undefined"]) {
      expect(resolveRiskAssessmentText(empty)).toBe(MISSING_RISK_ASSESSMENT_LABEL);
    }
  });
});