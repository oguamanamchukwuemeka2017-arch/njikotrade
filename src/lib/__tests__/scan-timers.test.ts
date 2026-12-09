import { describe, expect, it } from "vitest";
import {
  binaryClock,
  checkBackAt,
  formatWat,
  hasOtcFlag,
  nextCandleClose,
  pendingValidUntil,
  timeframeMinutes,
} from "@/lib/scan-timers";

describe("timeframeMinutes", () => {
  it("parses common forms", () => {
    expect(timeframeMinutes("M1")).toBe(1);
    expect(timeframeMinutes("15m")).toBe(15);
    expect(timeframeMinutes("H1")).toBe(60);
    expect(timeframeMinutes("4H")).toBe(240);
    expect(timeframeMinutes("D1")).toBe(1440);
    expect(timeframeMinutes("bogus")).toBeNull();
  });
});

describe("checkBackAt", () => {
  // 2026-10-30T07:58:00Z — mid-candle on every timeframe.
  const scanned = "2026-10-30T07:58:00.000Z";
  it("uses the WAIT interval table and rounds up to the next candle close", () => {
    // M15 WAIT = +45 min -> 08:43 -> next M15 close 08:45.
    expect(checkBackAt({ scannedAt: scanned, timeframe: "M15", kind: "wait" })?.toISOString())
      .toBe("2026-10-30T08:45:00.000Z");
    // H1 WAIT = +120 -> 09:58 -> next H1 close 10:00.
    expect(checkBackAt({ scannedAt: scanned, timeframe: "H1", kind: "wait" })?.toISOString())
      .toBe("2026-10-30T10:00:00.000Z");
  });
  it("uses the manage table for CONDITIONAL / management checks", () => {
    // M5 manage = +10 -> 08:08 -> next M5 close 08:10.
    expect(checkBackAt({ scannedAt: scanned, timeframe: "M5", kind: "manage" })?.toISOString())
      .toBe("2026-10-30T08:10:00.000Z");
    // M1 manage = +3 -> 08:01 -> next M1 close 08:01.
    expect(checkBackAt({ scannedAt: scanned, timeframe: "M1", kind: "manage" })?.toISOString())
      .toBe("2026-10-30T08:01:00.000Z");
  });
  it("returns null for unknown timeframes", () => {
    expect(checkBackAt({ scannedAt: scanned, timeframe: "M2", kind: "wait" })).toBeNull();
  });
});

describe("pendingValidUntil", () => {
  const scanned = "2026-10-30T07:58:00.000Z";
  it("uses the limit table for limit orders", () => {
    expect(pendingValidUntil({ scannedAt: scanned, timeframe: "M15", orderType: "BUY LIMIT" })?.toISOString())
      .toBe("2026-10-30T09:28:00.000Z"); // +90
  });
  it("uses the stop table for stop orders", () => {
    expect(pendingValidUntil({ scannedAt: scanned, timeframe: "H1", orderType: "Sell Stop" })?.toISOString())
      .toBe("2026-10-30T09:58:00.000Z"); // +120
  });
  it("treats unknown order wording as a stop order", () => {
    expect(pendingValidUntil({ scannedAt: scanned, timeframe: "M1", orderType: null })?.toISOString())
      .toBe("2026-10-30T08:08:00.000Z"); // +10
  });
});

describe("binaryClock", () => {
  it("places at the next candle open and expires per the table", () => {
    const clock = binaryClock({ scannedAt: "2026-10-30T07:58:10.000Z", timeframe: "M5" });
    expect(clock?.placeAt.toISOString()).toBe("2026-10-30T08:00:00.000Z");
    expect(clock?.expiresAt.toISOString()).toBe("2026-10-30T08:10:00.000Z"); // M5 = 10 min
  });
  it("skips to the following open when under 20 seconds remain", () => {
    const clock = binaryClock({ scannedAt: "2026-10-30T07:59:45.000Z", timeframe: "M1" });
    expect(clock?.placeAt.toISOString()).toBe("2026-10-30T08:01:00.000Z");
    expect(clock?.expiresAt.toISOString()).toBe("2026-10-30T08:04:00.000Z"); // M1 = 3 min
  });
  it("never shows an expiry under 60 seconds", () => {
    const clock = binaryClock({ scannedAt: "2026-10-30T07:58:10.000Z", timeframe: "M1" })!;
    expect(clock.expiresAt.getTime() - clock.placeAt.getTime()).toBeGreaterThanOrEqual(60_000);
  });
});

describe("nextCandleClose", () => {
  it("keeps an exact boundary as the close (standard ceil)", () => {
    expect(nextCandleClose(Date.parse("2026-10-30T08:00:00.000Z"), 5))
      .toBe(Date.parse("2026-10-30T08:00:00.000Z"));
  });
});

describe("formatWat", () => {
  it("renders Lagos time (UTC+1)", () => {
    expect(formatWat(new Date("2026-10-30T07:58:00.000Z"))).toBe("08:58");
  });
});

describe("hasOtcFlag", () => {
  it("detects otc_feed in arrays, strings and objects", () => {
    expect(hasOtcFlag(["otc_feed"])).toBe(true);
    expect(hasOtcFlag("weekend otc_feed chart")).toBe(true);
    expect(hasOtcFlag({ risk: ["ok"], feed: ["otc_feed"] })).toBe(true);
    expect(hasOtcFlag(["clean"])).toBe(false);
    expect(hasOtcFlag(null)).toBe(false);
  });
});
