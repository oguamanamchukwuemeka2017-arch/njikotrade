import { describe, expect, it } from "vitest";
import {
  formatReminderLocalTime,
  parseCheckBackReminder,
  parseDynamicScanReminders,
  parseSetupExpiryReminder,
  resolveIanaTimeZone,
} from "@/lib/dynamic-scan-reminders";

describe("resolveIanaTimeZone", () => {
  it("maps legacy WAT to Africa/Lagos without hardcoding Lagos for other users", () => {
    expect(resolveIanaTimeZone("WAT")).toBe("Africa/Lagos");
    expect(resolveIanaTimeZone("wat")).toBe("Africa/Lagos");
    expect(resolveIanaTimeZone("Europe/London")).toBe("Europe/London");
    expect(resolveIanaTimeZone("America/New_York")).toBe("America/New_York");
    expect(resolveIanaTimeZone("GMT")).toBe("GMT");
    expect(resolveIanaTimeZone(null)).toBeNull();
    expect(resolveIanaTimeZone("")).toBeNull();
    expect(resolveIanaTimeZone("Mars/Phobos")).toBeNull();
  });
});

describe("parseCheckBackReminder & parseSetupExpiryReminder", () => {
  const scanIso = "2026-12-12T05:30:00.000Z"; // 06:30 Africa/Lagos, 05:30 Europe/London

  it("extracts independent check_back and setup_expiry reminders from real scan fields", () => {
    const result = {
      alerts: {
        next_check_schedule: [{ time: "07:15 WAT", action: "Check H1 reaction at 3730." }],
      },
      pending_order: {
        trigger_condition: "Price at scan 3719; limit at 3730. Valid until 08:30 WAT (120 minutes).",
      },
    };

    const out = parseDynamicScanReminders(result, {
      scannedAt: scanIso,
      userTimeZone: "WAT",
    });

    expect(out.userTimeZone).toBe("Africa/Lagos");
    expect(out.check_back).not.toBeNull();
    expect(out.check_back?.sourceField).toBe("alerts.next_check_schedule[0].time");
    expect(out.check_back?.remindAtIso).toBe("2026-12-12T06:15:00.000Z");
    expect(out.check_back?.durationMinutes).toBe(45);

    expect(out.setup_expiry).not.toBeNull();
    expect(out.setup_expiry?.sourceField).toBe("pending_order.trigger_condition");
    expect(out.setup_expiry?.remindAtIso).toBe("2026-12-12T07:30:00.000Z");
    expect(out.setup_expiry?.durationMinutes).toBe(120);
  });

  it("parses relative positive durations across suggestion, alerts.next_check, next_check_trigger, execution.expiry_suggestion and binary_expiry", () => {
    expect(
      parseCheckBackReminder(
        { next_scan_suggestion: "Check at the H1 candle close in ~45 minutes." },
        { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
      )?.remindAtIso,
    ).toBe("2026-12-12T06:15:00.000Z");

    expect(
      parseCheckBackReminder(
        { alerts: { next_check: "15 minutes" } },
        { scannedAt: scanIso, userTimeZone: "Europe/London" },
      )?.durationMinutes,
    ).toBe(15);

    expect(
      parseCheckBackReminder(
        { next_check_trigger: "Re-check in 2 hours" },
        { scannedAt: scanIso, userTimeZone: "Europe/London" },
      )?.durationMinutes,
    ).toBe(120);

    expect(
      parseSetupExpiryReminder(
        { pending_order: { pending_note: "Valid until 180 minutes." } },
        { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
      )?.durationMinutes,
    ).toBe(180);

    expect(
      parseSetupExpiryReminder(
        { execution: { expiry_suggestion: "Cancel after 90 mins if unfilled" } },
        { scannedAt: scanIso, userTimeZone: "Europe/London" },
      )?.durationMinutes,
    ).toBe(90);

    expect(
      parseSetupExpiryReminder(
        { binary_expiry: "5 mins" },
        { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
      )?.remindAtIso,
    ).toBe("2026-12-12T05:35:00.000Z");
  });

  it("supports strict future ISO timestamps with explicit timezone offsets", () => {
    const out = parseDynamicScanReminders(
      {
        next_scan_suggestion: "Re-check at 2026-12-12T07:45:00+01:00",
        execution: { expiry_suggestion: "Valid until 2026-12-12T09:00:00Z" },
      },
      { scannedAt: scanIso, userTimeZone: "Europe/London" },
    );

    expect(out.check_back?.resolution).toBe("iso");
    expect(out.check_back?.remindAtIso).toBe("2026-12-12T06:45:00.000Z");
    expect(out.check_back?.timeZone).toBe("Europe/London");
    expect(out.setup_expiry?.resolution).toBe("iso");
    expect(out.setup_expiry?.remindAtIso).toBe("2026-12-12T09:00:00.000Z");
  });

  it("handles Europe/London summer DST vs winter GMT accurately and formats per user timezone", () => {
    const summerScan = "2026-07-15T10:00:00.000Z"; // 11:00 BST in London (UTC+1), 11:00 WAT in Lagos (UTC+1)
    const londonSummer = parseCheckBackReminder(
      { alerts: { next_check_schedule: [{ time: "12:30 Europe/London", action: "Check breakout" }] } },
      { scannedAt: summerScan, userTimeZone: "Europe/London" },
    );
    expect(londonSummer?.remindAtIso).toBe("2026-07-15T11:30:00.000Z");
    expect(londonSummer?.timeZone).toBe("Europe/London");
    expect(formatReminderLocalTime(londonSummer!.remindAt, "Europe/London")).toBe(
      "12:30 (Europe/London)",
    );

    const winterScan = "2026-12-15T10:00:00.000Z"; // 10:00 GMT in London (UTC+0), 11:00 WAT in Lagos (UTC+1)
    const londonWinter = parseCheckBackReminder(
      { alerts: { next_check_schedule: [{ time: "12:30 Europe/London", action: "Check breakout" }] } },
      { scannedAt: winterScan, userTimeZone: "Europe/London" },
    );
    expect(londonWinter?.remindAtIso).toBe("2026-12-15T12:30:00.000Z");
    expect(formatReminderLocalTime(londonWinter!.remindAt, "WAT")).toBe("13:30 (Africa/Lagos)");
  });

  it("handles natural overnight rollover across midnight in late evening", () => {
    const lateEveningLagos = "2026-12-12T22:30:00.000Z"; // 23:30 WAT
    const check = parseCheckBackReminder(
      { alerts: { next_check_schedule: [{ time: "00:15 WAT" }] } },
      { scannedAt: lateEveningLagos, userTimeZone: "WAT" },
    );
    expect(check?.remindAtIso).toBe("2026-12-12T23:15:00.000Z");
    expect(check?.durationMinutes).toBe(45);
  });

  it("keeps check_back and setup_expiry completely independent when only one has valid timing", () => {
    const onlyCheckBack = parseDynamicScanReminders(
      {
        next_scan_suggestion: "Re-check in 30 minutes",
        execution: { expiry_suggestion: "Cancel if H1 body closes below 3760.00." },
      },
      { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
    );
    expect(onlyCheckBack.check_back).not.toBeNull();
    expect(onlyCheckBack.setup_expiry).toBeNull();

    const onlyExpiry = parseDynamicScanReminders(
      {
        alerts: { next_check_schedule: [{ time: "Watch for displacement" }] },
        pending_order: { trigger_condition: "Valid until 180 minutes." },
      },
      { scannedAt: scanIso, userTimeZone: "Europe/London" },
    );
    expect(onlyExpiry.check_back).toBeNull();
    expect(onlyExpiry.setup_expiry).not.toBeNull();
    expect(onlyExpiry.setup_expiry?.durationMinutes).toBe(180);
  });

  it("never falls back to hardcoded timeframe tables and rejects qualitative, missing, past, truncated, and ambiguous inputs", () => {
    const cases: Record<string, any>[] = [
      {},
      { timeframe: "H1", pending_order_type: "BUY LIMIT" },
      { next_scan_suggestion: "Check at the next H1 candle close." },
      { execution: { expiry_suggestion: "Cancel if not executed by next H1 candle close." } },
      { execution: { expiry_suggestion: "Cancel if price breaks 3760.00 or M15 structure fails." } },
      { binary_expiry: "Next candle" },
      // Missing timezone on clock time (ambiguous)
      { alerts: { next_check_schedule: [{ time: "07:15" }] } },
      // Single-digit hour without AM/PM (ambiguous)
      { alerts: { next_check_schedule: [{ time: "7:15 WAT" }] } },
      // Clock range / conflicting times / conflicting durations
      { next_scan_suggestion: "Check between 15-30 minutes" },
      { next_scan_suggestion: "Check at 07:00 WAT or 08:00 WAT" },
      { alerts: { next_check_schedule: [{ time: "07:15 - 08:00 WAT" }] } },
      // Past ISO & past clock time (must not fall back to trailing duration in same stale text)
      { next_scan_suggestion: "2026-12-12T05:00:00.000Z" },
      { pending_order: { trigger_condition: "Valid until 06:15 WAT (120 minutes)." } },
      // Truncated / malformed / naive ISO timestamps
      { pending_order: { pending_note: "Valid until 2026-12-12T20:5" } },
      { execution: { expiry_suggestion: "2026-02-30T10:00:00Z" } },
      { execution: { expiry_suggestion: "2026-12-12T08:00:00" } },
      // Zero / negative duration / impossible clock
      { alerts: { next_check: "0 minutes" } },
      { alerts: { next_check: "-15 minutes" } },
      { alerts: { next_check_schedule: [{ time: "25:99 WAT" }] } },
    ];

    for (const c of cases) {
      const res = parseDynamicScanReminders(c, { scannedAt: scanIso, userTimeZone: "WAT" });
      expect(res.check_back).toBeNull();
      expect(res.setup_expiry).toBeNull();
    }
  });
});
