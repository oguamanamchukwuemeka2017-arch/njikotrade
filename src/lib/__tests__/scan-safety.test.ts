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
  it("refunds safety downgrades without deliverable levels down to review fee", () => {
    expect(safetyKeepsFullCharge(true, false)).toBe(false);
    expect(safetyKeepsFullCharge(false, false)).toBe(false);
    expect(safetyKeepsFullCharge(false, true)).toBe(true);
  });

  it("classifies missing-prices-only holds separately to preserve safe Check Back schedules while keeping execution blocked", () => {
    const missingOnly = cleanSafetyDowngrade(
      {
        trade_bias: "BUY",
        confidence_pct: 60,
        entry: null,
        stop_loss: null,
        take_profit: null,
        next_scan_suggestion: "Check in 60 minutes.",
        alert_text: "Enter now!",
        alerts: {
          alert_text: "Enter now!",
          copy_paste_alert: "BUY NOW",
          next_check: "60 minutes",
          next_check_schedule: [{ time: "22:00 WAT", action: "Reassess structure cleanly." }],
        },
      },
      { kind: "prices", reason: "prices missing/invalid: entry=null, SL=null, TP2=null" },
      { pair: "XAUUSD", config: DEFAULT_MIN_STOP },
    ) as Record<string, any>;

    expect(missingOnly.trade_bias).toBe("WAIT");
    expect(missingOnly.confidence_pct).toBe(45);
    expect(missingOnly.entry).toBeNull();
    expect(missingOnly.stop_loss).toBeNull();
    expect(missingOnly.take_profit).toBeNull();
    expect(missingOnly.execution_authorization).toBeNull();
    expect(missingOnly.invalidation_triggered).toBe(true);
    expect(missingOnly.hard_block_triggered).toBe(true);
    expect(missingOnly.reminder_safety_hold).toBe("missing_prices_only");
    expect(missingOnly.alert_text).toBeNull();
    expect(missingOnly.alerts.alert_text).toBeNull();
    expect(missingOnly.alerts.copy_paste_alert).toBeNull();
    expect(missingOnly.next_scan_suggestion).toBe("Check in 60 minutes.");
    expect(missingOnly.alerts.next_check_schedule).toEqual([
      { time: "22:00 WAT", action: "Reassess structure cleanly." },
    ]);

    // Missing prices coexisting with wrong-side partial SL or pre-existing hard block MUST stay hard_block.
    const coexistingGeom = cleanSafetyDowngrade(
      {
        trade_bias: "BUY",
        entry: 3700,
        stop_loss: 3710, // wrong side for BUY while tp2 missing
        tp2: null,
        next_scan_suggestion: "Check in 60 minutes.",
        alerts: { next_check_schedule: [{ time: "22:00 WAT", action: "Reassess." }] },
      },
      { kind: "prices", reason: "prices missing/invalid: entry=3700, SL=3710, TP2=null" },
      { pair: "XAUUSD", config: DEFAULT_MIN_STOP },
    ) as Record<string, any>;
    expect(coexistingGeom.reminder_safety_hold).toBe("hard_block");
    expect(coexistingGeom.next_scan_suggestion).toBeNull();
    expect(coexistingGeom.alerts.next_check_schedule).toBeNull();

    const preBlocked = cleanSafetyDowngrade(
      {
        trade_bias: "BUY",
        entry: null,
        stop_loss: null,
        tp2: null,
        hard_block_triggered: true,
        hard_block_reason: "News event hard block",
        next_scan_suggestion: "Check in 60 minutes.",
      },
      { kind: "prices", reason: "prices missing/invalid: entry=null, SL=null, TP2=null" },
      { pair: "XAUUSD", config: DEFAULT_MIN_STOP },
    ) as Record<string, any>;
    expect(preBlocked.reminder_safety_hold).toBe("hard_block");
    expect(preBlocked.next_scan_suggestion).toBeNull();
  });
});