import { describe, expect, it, vi } from "vitest";
import { checkScanSafety, cleanSafetyDowngrade, repairScanSafety, safetyKeepsFullCharge } from "@/lib/scan-safety";
import { DEFAULT_MIN_STOP } from "@/lib/stop-rr";
const valid = { trade_bias: "BUY", entry: 100, stop_loss: 90, take_profit: 120, tp2: 120, confidence_pct: 88, score: 80,
  gates: { candle_displacement: { pass: true, detail: "Passed" } } };
describe("scan safety", () => {
  it("rejects missing advertised prices", () => expect(checkScanSafety({ ...valid, stop_loss: null }, "EURUSD")?.kind).toBe("prices"));
  it("rejects wrong-direction targets", () => expect(checkScanSafety({ ...valid, tp2: 80 }, "EURUSD")?.kind).toBe("geometry"));
  it("uses SELL bias when order type is market", () => expect(checkScanSafety({ ...valid, trade_bias: "SELL", entry_order_type: "market", stop_loss: 110, tp2: 80, take_profit: 80 }, "EURUSD")).toBeNull());
  it("rejects live RR below 1.2 at worst fill", () => expect(checkScanSafety({ ...valid, entry_zone_high: 105, entry_zone_low: 100 }, "EURUSD")?.kind).toBe("rr"));
  it("rejects gold stops under 6 points", () => expect(checkScanSafety({ ...valid, stop_loss: 95 }, "XAUUSD")?.kind).toBe("stop"));
  it("rejects pending RR below 1.3", () => expect(checkScanSafety({ trade_bias: "WAIT", pending_order_type: "SELL LIMIT", pending_entry: 100, pending_stop_loss: 110, pending_take_profit: 88 }, "EURUSD")?.kind).toBe("rr"));
  it("does not retry ordinary WAIT", async () => {
    const repair = vi.fn();
    expect((await repairScanSafety({ trade_bias: "WAIT" }, "EURUSD", DEFAULT_MIN_STOP, repair)).retryUsed).toBe(false);
    expect(repair).not.toHaveBeenCalled();
  });
  it("never price-checks WAIT or CONDITIONAL, even with null prices", () => {
    expect(checkScanSafety({ trade_bias: "WAIT", entry: null, stop_loss: null, take_profit: null }, "EURUSD")).toBeNull();
    expect(checkScanSafety({ trade_bias: "CONDITIONAL", conditional_entry: "Buy above 2050", entry: null, stop_loss: null }, "XAUUSD")).toBeNull();
  });
  it("keeps a repaired CONDITIONAL as CONDITIONAL, not a WAIT downgrade", async () => {
    const conditional = { trade_bias: "CONDITIONAL", conditional_entry: "Buy stop above 2050", confidence_pct: 52 };
    const repair = vi.fn().mockResolvedValue(conditional);
    const result = await repairScanSafety({ ...valid, stop_loss: null }, "EURUSD", DEFAULT_MIN_STOP, repair);
    expect(result.result.trade_bias).toBe("CONDITIONAL");
    expect(result.downgraded).toBe(false);
    expect(result.retryUsed).toBe(true);
  });
  it("uses one passing repair", async () => {
    const repair = vi.fn().mockResolvedValue(valid);
    const result = await repairScanSafety({ ...valid, tp2: 101 }, "EURUSD", DEFAULT_MIN_STOP, repair);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(result.result.tp2).toBe(120);
    expect(result.downgraded).toBe(false);
  });
  it("keeps original gate analysis after failed repair, confidence at most 45", async () => {
    const repair = vi.fn().mockResolvedValue({ ...valid, tp2: 101, score: 2 });
    const result = await repairScanSafety({ ...valid, tp2: 101 }, "EURUSD", DEFAULT_MIN_STOP, repair);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(result.result.score).toBe(80);
    expect(result.result.confidence_pct).toBe(45);
    expect(result.result.gates.candle_displacement.pass).toBe(false);
    expect(result.result.entry).toBeNull();
    expect((result.result as Record<string, any>).no_entry_reason).toContain("minimum=1.2");
  });
  it("clears nested execution/counter prices and unsafe coaching", () => {
    const out = cleanSafetyDowngrade({ ...valid, execution: { entry_zone_low: 100, tp1: 110 }, counter_trade: { entry: 80, stop_loss: 90, take_profit: 70 }, coach_notes: ["Excellent execution now.", "Check at TP1.", "Wait for a fresh chart."], consistency: "Bias upgraded.", confidence: { verdict: "BUY", confidence_pct: 90 } }, { kind: "rr", reason: "R:R=1; minimum=1.2" });
    expect(out.execution.tp1).toBeNull();
    expect(out.counter_trade.entry).toBeNull();
    expect(out.coach_notes).toEqual(["Wait for a fresh chart."]);
    expect(out.consistency).toBeNull();
    expect(out.confidence.verdict).toBe("WAIT");
  });
  it("does not refund safety downgrades", () => {
    expect(safetyKeepsFullCharge(true, false)).toBe(true);
    expect(safetyKeepsFullCharge(false, false)).toBe(false);
  });
});