import { describe, it, expect } from "vitest";
import { applyStopAndRr } from "@/lib/stop-rr";

describe("min stop widening", () => {
  it("widens XAUUSD buy stop to 6 points below zone low", () => {
    const r = applyStopAndRr({ pair: "XAUUSDm", isSell: false, entry: 2001, stop: 1998, tp2: 2030, zoneLow: 2000, zoneHigh: 2002 });
    expect(r.stop).toBe(1994);
    expect(r.widened).toBe(true);
  });
  it("widens BTCUSD sell stop to 60 points above zone high", () => {
    const r = applyStopAndRr({ pair: "BTCUSD", isSell: true, entry: 60000, stop: 60020, tp2: 59000, zoneLow: 59990, zoneHigh: 60010 });
    expect(r.stop).toBe(60070);
  });
});

describe("tiered RR gate", () => {
  it("keeps score when RR >= 1.5", () => {
    const r = applyStopAndRr({ pair: "EURUSD", isSell: false, entry: 1.1, stop: 1.09, tp2: 1.115, zoneHigh: 1.1, zoneLow: 1.1, score: 80 });
    expect(r.tier).toBe("full");
    expect(r.score).toBe(80);
  });
  it("caps score at 60 when 1.2 <= RR < 1.5", () => {
    const r = applyStopAndRr({ pair: "EURUSD", isSell: false, entry: 1.1, stop: 1.09, tp2: 1.113, zoneHigh: 1.1, zoneLow: 1.1, score: 80 });
    expect(r.tier).toBe("capped");
    expect(r.score).toBe(60);
  });
  it("WAITs when RR < 1.2 using worst fill (sell = zone low)", () => {
    const r = applyStopAndRr({ pair: "EURUSD", isSell: true, entry: 1.1, stop: 1.11, tp2: 1.088, zoneLow: 1.098, zoneHigh: 1.102, score: 80 });
    expect(r.tier).toBe("wait");
    expect(r.score).toBe(80);
  });
});
