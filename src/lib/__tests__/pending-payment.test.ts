import { describe, expect, it } from "vitest";
import { adScanAllowed, isFinalFailure } from "../pending-payment";

describe("ad-funded scan types", () => {
  it("allows Scalp and Binary", () => {
    expect(adScanAllowed("Scalp")).toBe(true);
    expect(adScanAllowed("Binary")).toBe(true);
  });
  it("keeps Single, Swing and Position on credits", () => {
    expect(adScanAllowed("Single")).toBe(false);
    expect(adScanAllowed("Swing")).toBe(false);
    expect(adScanAllowed("Position")).toBe(false);
  });
});

describe("payment polling stop rule", () => {
  it("stops on failed/cancelled, keeps polling while pending", () => {
    expect(isFinalFailure("failed")).toBe(true);
    expect(isFinalFailure("cancelled")).toBe(true);
    expect(isFinalFailure("pending")).toBe(false);
  });
});
