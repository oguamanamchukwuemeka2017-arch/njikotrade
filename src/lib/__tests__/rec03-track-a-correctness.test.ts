import { describe, expect, it } from "vitest";
import {
  applyStopAndRr,
  DEFAULT_MIN_STOP,
  minRrForAccount,
  minStopFor,
  normalizeTimeframeFloorKey,
} from "@/lib/stop-rr";
import { checkScanSafety } from "@/lib/scan-safety";
import { latestEntryLine } from "@/lib/latest-entry";
import { buildEntryUserPromptText } from "@/lib/scan-engine.server";

describe("REC-03 Track A: Correctness Candidate Safeguards", () => {
  it("keeps Gold M5 at 6 points, enforces exact Part 5 floors (M5/M15/M30/H1/H4), and never invents M1", () => {
    expect(minStopFor("XAUUSD", DEFAULT_MIN_STOP, "M5")).toBe(6);
    expect(minStopFor("XAUUSD", DEFAULT_MIN_STOP, "M15")).toBe(12);
    expect(minStopFor("XAUUSD", DEFAULT_MIN_STOP, "M30")).toBe(18);
    expect(minStopFor("XAUUSD", DEFAULT_MIN_STOP, "H1")).toBe(25);
    expect(minStopFor("XAUUSD", DEFAULT_MIN_STOP, "H4")).toBe(50);

    // No unspecified M1 or D1 floor invented: returns null from normalizeTimeframeFloorKey
    expect(normalizeTimeframeFloorKey("M1")).toBeNull();
    expect(normalizeTimeframeFloorKey("D1")).toBeNull();
    expect(minStopFor("XAUUSD", DEFAULT_MIN_STOP, "M1")).toBe(6); // falls back cleanly to configured M5 default

    expect(minStopFor("XAGUSD", DEFAULT_MIN_STOP, "M5")).toBe(0.15);
    expect(minStopFor("XAGUSD", DEFAULT_MIN_STOP, "H1")).toBe(0.3);
    expect(minStopFor("BTCUSD", DEFAULT_MIN_STOP, "M5")).toBe(60);
    expect(minStopFor("BTCUSD", DEFAULT_MIN_STOP, "H1")).toBe(250);
    expect(minStopFor("BTCUSD", DEFAULT_MIN_STOP, "H4")).toBe(500);
  });

  it("enforces account-aware minimum R:R (2.0 Prop Firm, 1.5 Personal/Standard) across live and pending orders", () => {
    expect(minRrForAccount({ isPropFirm: true, strictV39: true })).toBe(2.0);
    expect(minRrForAccount({ isPropFirm: false, strictV39: true })).toBe(1.5);

    const setup18R = {
      trade_bias: "Sell",
      detected_timeframe: "H1",
      entry: 3600,
      stop_loss: 3625,
      take_profit: 3555,
      tp2: 3555, // 45 / 25 = 1.8R
    };
    expect(
      checkScanSafety(setup18R, "XAUUSD", DEFAULT_MIN_STOP, {
        timeframe: "H1",
        isPropFirm: false,
        strictV39: true,
      }),
    ).toBeNull();
    expect(
      checkScanSafety(setup18R, "XAUUSD", DEFAULT_MIN_STOP, {
        timeframe: "H1",
        isPropFirm: true,
        strictV39: true,
      })?.kind,
    ).toBe("rr");
  });

  it("does NOT silently widen stops or extend targets in strictV39 Track A mode", () => {
    const res = applyStopAndRr(
      {
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        isSell: true,
        entry: 3598.5,
        stop: 3615, // 16.5pt < 25pt H1 floor
        tp2: 3564,
        score: 85,
      },
      DEFAULT_MIN_STOP,
      { strictV39: true, allowSilentWiden: false },
    );
    expect(res.widened).toBe(false);
    expect(res.stop).toBe(3615);
    expect(res.tier).toBe("wait");
  });

  it("aligns buildEntryUserPromptText strictly with v39.0 Part 14 gates and account R:R", () => {
    const propPrompt = buildEntryUserPromptText({ requestContext: "new_entry", isPropFirm: true });
    expect(propPrompt).toContain("gate_1_structure");
    expect(propPrompt).toContain("gate_5_rr");
    expect(propPrompt).toContain("1:2.0 (Prop Firm)");
    expect(propPrompt).toContain("Gold XAUUSD: M5 6.0, M15 12.0, M30 18.0, H1 25.0, H4 50.0");
    expect(propPrompt).not.toContain("trend_ema_sync");
    expect(propPrompt).not.toContain("1:1.3");
  });

  it("calculates latestEntryLine deadline using account-aware Prop 2.0R vs Personal 1.5R in v39 mode", () => {
    const propLine = latestEntryLine({
      bias: "BUY",
      scannedAt: "2026-12-22T08:30:00Z",
      entry: 3625,
      stop: 3600,
      tp2: 3675,
      isPropFirm: true,
      strictV39: true,
    });
    expect(propLine).toContain("below 2x the risk");
    const stdLine = latestEntryLine({
      bias: "BUY",
      scannedAt: "2026-12-22T08:30:00Z",
      entry: 3625,
      stop: 3600,
      tp2: 3675,
      isPropFirm: false,
      strictV39: true,
    });
    expect(stdLine).toContain("below 1.5x the risk");
  });
});
