import { describe, expect, it } from "vitest";
import { detectWebDevice } from "@/lib/device";

describe("detectWebDevice", () => {
  it("flags Android phones for the Play Store prompt", () => {
    expect(detectWebDevice("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile")).toBe("android");
  });
  it("keeps iPhones out of the Play Store prompt", () => {
    expect(detectWebDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe("ios");
  });
  it("treats desktop browsers as desktop", () => {
    expect(detectWebDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("desktop");
  });
});
