import { expect, it } from "vitest";
import { classifyVerdict, csvCell, dailyDurations, EXPORT_COLUMNS, isExportableSetup, setupExportValues, verdictStats } from "@/lib/scan-audit";
import { latestEntryLine } from "@/lib/latest-entry";
import { MAX_EDGE, JPEG_QUALITY } from "@/lib/image-prep";
it("latest entry is the 1.2 RR boundary and WAT time", () => {
  expect(latestEntryLine({ bias: "BUY", scannedAt: "2026-10-20T06:15:00Z", entry: 100, stop: 90, tp2: 112 })).toContain("07:15 WAT - skip if price is already beyond 100;");
});
it("does not give pending orders a live-entry deadline", () => expect(latestEntryLine({ bias: "BUY", pending: true })).toBeNull());
it("uploads target 1600 pixels and JPEG 0.8", () => { expect(MAX_EDGE).toBe(1600); expect(JPEG_QUALITY).toBe(0.8); });
it("daily slowest 5 percent is tail mean", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ scanned_at: "2026-10-20T06:15:00Z", scan_duration_ms: (i + 1) * 1000 }));
  const result = dailyDurations(rows)[0];
  expect(result?.averageMs).toBe(50500);
  expect(result?.slowestFivePercentMs).toBe(98000);
});
it("export includes expired pending setups but not ordinary WAIT", () => {
  const now = Date.parse("2026-10-20T06:15:00Z");
  expect(isExportableSetup({ created_at: "2026-10-19T00:00:00Z", pending_order_type: "BUY LIMIT", pending_entry: 100, pending_sl: 90, pending_tp: 120 }, now)).toBe(true);
  expect(isExportableSetup({ created_at: "2026-10-19T00:00:00Z", trade_bias: "WAIT" }, now)).toBe(false);
});
it("exports anonymous ID, verified result source and settlement seconds", () => {
  const values = setupExportValues({ created_at: "2026-10-20T06:00:00Z", settled_at: "2026-10-20T06:15:00Z", status: "WIN", verification_method: "admin_review" }, "anonymous-id");
  expect(values[0]).toBe("anonymous-id");
  expect(values[EXPORT_COLUMNS.indexOf("result")]).toBe("WIN");
  expect(values[EXPORT_COLUMNS.indexOf("result_source")]).toBe("admin");
  expect(values.at(-1)).toBe(900);
});
it("CSV escapes separators and spreadsheet formulas", () => {
  expect(csvCell('a,"b"')).toBe('"a,""b"""');
  expect(csvCell("=1+1")).toBe('"\'=1+1"');
});
it("classifies verdicts into the five buckets", () => {
  expect(classifyVerdict({ trade_bias: "BUY" })).toBe("BUY");
  expect(classifyVerdict({ trade_bias: "Strong Sell" })).toBe("SELL");
  expect(classifyVerdict({ trade_bias: "WAIT", pending_order_type: "BUY LIMIT" })).toBe("PENDING");
  expect(classifyVerdict({ trade_bias: "CONDITIONAL" })).toBe("CONDITIONAL");
  expect(classifyVerdict({ trade_bias: "WAIT" })).toBe("WAIT");
  expect(classifyVerdict({})).toBe("WAIT");
});
it("rolls up verdicts by day and prompt version with top safety reasons", () => {
  const rows = [
    { scanned_at: "2026-10-29T08:00:00Z", trade_bias: "BUY", scan_audit: { prompt_version: "v24", safety_check_reason: "R:R=1.0; minimum=1.2" } },
    { scanned_at: "2026-10-29T09:00:00Z", trade_bias: "WAIT", scan_audit: { prompt_version: "v24" } },
    { scanned_at: "2026-10-30T08:00:00Z", trade_bias: "SELL", pending_order_type: "SELL STOP", scan_audit: { prompt_version: "v25", safety_check_reason: "R:R=1.0; minimum=1.2" } },
    { scanned_at: "2026-10-30T09:00:00Z", trade_bias: "CONDITIONAL", scan_audit: {} },
  ];
  const stats = verdictStats(rows);
  expect(stats.byDay.map((d) => d.key)).toEqual(["2026-10-30", "2026-10-29"]);
  expect(stats.byDay[0].counts.PENDING).toBe(1);
  expect(stats.byDay[0].counts.CONDITIONAL).toBe(1);
  expect(stats.byDay[1].counts.BUY).toBe(1);
  expect(stats.byVersion.find((v) => v.key === "v24")?.total).toBe(2);
  expect(stats.byVersion.find((v) => v.key === "unknown")?.counts.CONDITIONAL).toBe(1);
  expect(stats.topSafetyReasons[0]).toEqual({ reason: "R:R=1.0; minimum=1.2", count: 2 });
});
