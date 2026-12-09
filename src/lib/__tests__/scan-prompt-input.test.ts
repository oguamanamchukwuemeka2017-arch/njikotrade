import { expect, test } from "vitest";
import { dailyLoggedLoss, scanTimeLocal } from "../scan-prompt-input";

test("scan server time is ISO local time with the saved WAT offset", () => {
  expect(scanTimeLocal(new Date("2026-10-21T05:42:00Z"), "WAT")).toBe("2026-10-21T06:42:00+01:00");
});

test("scan timezone supports fractional offsets and IANA daylight saving", () => {
  expect(scanTimeLocal(new Date("2026-10-21T05:42:00Z"), "IST")).toBe("2026-10-21T11:12:00+05:30");
  expect(scanTimeLocal(new Date("2026-10-21T05:42:00Z"), "America/New_York")).toBe("2026-10-21T01:42:00-04:00");
  expect(scanTimeLocal(new Date("2026-12-21T05:42:00Z"), "America/New_York")).toBe("2026-12-21T00:42:00-05:00");
});

test("daily realized loss sums only closed logged losses on the user's local day", () => {
  expect(dailyLoggedLoss([
    { closed_at: "2026-10-17T23:30:00Z", status: "loss", result_currency: -25 },
    { closed_at: "2026-10-18T10:00:00Z", status: "loss", result_currency: -40 },
    { closed_at: "2026-10-17T22:30:00Z", status: "loss", result_currency: -100 },
    { closed_at: "2026-10-18T10:00:00Z", status: "win", result_currency: 60 },
    { closed_at: null, status: "loss", result_currency: -200 },
  ], "WAT", new Date("2026-10-18T19:23:00Z"))).toBe(65);
});

test("IANA user timezone respects daylight saving and excludes other days", () => {
  expect(dailyLoggedLoss([
    { closed_at: "2026-10-18T03:30:00Z", status: "loss", result_currency: -20 },
    { closed_at: "2026-10-18T04:30:00Z", status: "loss", result_currency: -30 },
  ], "America/New_York", new Date("2026-10-18T19:23:00Z"))).toBe(30);
});