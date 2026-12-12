import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn() },
}));
vi.mock("@/lib/session", () => ({
  useSession: () => null,
}));

import { persistScanJobCompletion } from "@/lib/scan-engine.server";
import {
  activateScanReminderWithStore,
  dispatchDueScanAlertsWithStore,
  type ReminderStore,
  type ScanAlertRow,
  type StoredScanJobRecord,
  type StoredTradeRecord,
} from "@/lib/scan-reminders.server";
import { dispatchPushSubscriptions } from "@/lib/push.server";
import {
  dispatchDueCommunityOutcomeRemindersWithStore,
  type CommunityOutcomeReminderRow,
} from "@/lib/community-outcome-reminders.server";
import {
  claimChimeKey,
  playWatchChime,
  resetChimeKeysForTests,
} from "@/lib/alert-sound";
import {
  collectFreshReminderNotifications,
  type AppNotification,
} from "@/lib/notifications";
import {
  resolveDisplayScore,
  sanitizeSafetyUserMessage,
} from "@/lib/result-display";
import { checkScanSafety } from "@/lib/scan-safety";

const scanNow = new Date("2026-12-12T10:00:00.000Z");

function makeReminderHarness(args: {
  trades?: Record<string, Partial<StoredTradeRecord>>;
  jobs?: Record<string, Partial<StoredScanJobRecord>>;
  alerts?: ScanAlertRow[];
  prefs?: Record<string, boolean>;
  sendPushImpl?: ReminderStore["sendPush"];
}) {
  const alerts: ScanAlertRow[] = [...(args.alerts ?? [])];
  const notifications: Array<Record<string, any>> = [];
  const jobs: Record<string, StoredScanJobRecord> = {};
  for (const [id, partial] of Object.entries(args.jobs ?? {})) {
    jobs[id] = {
      id,
      user_id: "user-1",
      trade_id: null,
      status: "running",
      result: null,
      finished_at: null,
      created_at: scanNow.toISOString(),
      ...partial,
    };
  }
  const trades: Record<string, StoredTradeRecord> = {};
  for (const [id, partial] of Object.entries(args.trades ?? {})) {
    trades[id] = {
      id,
      user_id: "user-1",
      pair: "XAUUSD",
      timeframe: "H1",
      scanned_at: scanNow.toISOString(),
      created_at: scanNow.toISOString(),
      scan_mode: "entry",
      trade_bias: "Lean Sell",
      pending_order_type: "SELL LIMIT",
      pending_entry: 3738,
      pending_sl: 3755,
      pending_tp: 3695.5,
      management_next_check: null,
      scan_audit: null,
      status: "graded",
      settled_at: null,
      invalidation_triggered: false,
      triggered_at: null,
      ...partial,
    };
  }

  const store: ReminderStore = {
    async loadTradeById(id) {
      return trades[id] ?? null;
    },
    async loadScanJobById(id) {
      return jobs[id] ?? null;
    },
    async loadUserTimeZone() {
      return "Africa/Lagos";
    },
    async findActiveForScan({ userId, tradeId, scanJobId, reminderType }) {
      return (
        alerts.find(
          (a) =>
            a.user_id === userId &&
            a.trade_id === tradeId &&
            (scanJobId ? a.scan_job_id === scanJobId : a.scan_job_id === null) &&
            a.reminder_type === reminderType &&
            !a.dismissed &&
            (a.status === "pending" || a.status === "processing"),
        ) ?? null
      );
    },
    async findSentForScan({ userId, tradeId, scanJobId, reminderType }) {
      return (
        alerts.find(
          (a) =>
            a.user_id === userId &&
            a.trade_id === tradeId &&
            (scanJobId ? a.scan_job_id === scanJobId : a.scan_job_id === null) &&
            a.reminder_type === reminderType &&
            (a.status === "sent" || a.notified_at != null),
        ) ?? null
      );
    },
    async listRemindersForTrade({ userId, tradeId, scanJobId }) {
      return alerts.filter(
        (a) =>
          a.user_id === userId &&
          a.trade_id === tradeId &&
          (scanJobId === undefined
            ? true
            : scanJobId
              ? a.scan_job_id === scanJobId
              : a.scan_job_id === null),
      );
    },
    async insertOptInReminder(row) {
      const created: ScanAlertRow = {
        id: `alert-${alerts.length + 1}`,
        user_id: row.user_id,
        trade_id: row.trade_id,
        scan_job_id: row.scan_job_id,
        pair: row.pair,
        timeframe: row.timeframe,
        zone_label: row.zone_label,
        note: row.note,
        remind_at: row.remind_at,
        notified_at: null,
        dismissed: false,
        reminder_type: row.reminder_type,
        status: row.status,
        processing_at: null,
        retry_count: 0,
        next_retry_at: null,
        last_error: null,
        push_sent_at: null,
        cancelled_reason: null,
        updated_at: scanNow.toISOString(),
      };
      alerts.push(created);
      return { created: true, row: created };
    },
    async cancelForScan() {
      return 0;
    },
    async cancelForTrade() {
      return 0;
    },
    async listDueCandidates({ nowIso }) {
      return alerts.filter((a) => !a.dismissed && !a.notified_at && a.remind_at <= nowIso);
    },
    async claimCandidate({ id, expectedStatus, claimIso }) {
      const row = alerts.find((a) => a.id === id && a.status === expectedStatus);
      if (!row) return null;
      row.status = "processing";
      row.processing_at = claimIso;
      row.updated_at = claimIso;
      return { ...row };
    },
    async loadTradeStates(tradeIds) {
      const out: Record<string, any> = {};
      for (const tid of tradeIds) {
        if (trades[tid]) out[tid] = trades[tid];
      }
      return out;
    },
    async loadUserAutoScanReminders(userIds) {
      const out: Record<string, boolean> = {};
      for (const uid of userIds) out[uid] = args.prefs?.[uid] ?? true;
      return out;
    },
    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const row = alerts.find((a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt);
      if (!row) return false;
      row.status = "cancelled";
      row.dismissed = true;
      row.cancelled_reason = cancelledReason ?? null;
      row.processing_at = null;
      row.updated_at = nowIso;
      return true;
    },
    async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
      const row = alerts.find((a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt);
      if (!row) return false;
      row.status = "sent";
      row.notified_at = nowIso;
      row.processing_at = null;
      if (pushSentAt !== undefined) row.push_sent_at = pushSentAt;
      row.updated_at = nowIso;
      return true;
    },
    async markFailed({ id, expectedProcessingAt, nowIso, retryCount, nextRetryAt, lastError, permanent, notifiedAt }) {
      const row = alerts.find((a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt);
      if (!row) return false;
      row.status = "failed";
      row.dismissed = permanent === true;
      row.retry_count = retryCount;
      row.next_retry_at = permanent ? null : nextRetryAt;
      row.last_error = lastError;
      if (notifiedAt !== undefined) row.notified_at = notifiedAt;
      row.processing_at = null;
      row.updated_at = nowIso;
      return true;
    },
    async insertNotification(row) {
      if (notifications.some((n) => n.scan_alert_id === row.scan_alert_id)) return;
      notifications.push(row);
    },
    sendPush: args.sendPushImpl ?? (async () => ({ sent: 1, failed: 0 })),
  };

  return { store, alerts, notifications };
}

afterEach(() => {
  resetChimeKeysForTests();
  vi.restoreAllMocks();
});

describe("Phase 8A: Scan Reminder Reliability Repair", () => {
  it("persists completed scan_jobs cleanly via scoped fallback when finish_scan_job RPC fails", async () => {
    const warn = vi.fn();
    const error = vi.fn();
    const fallbackPatches: Array<Record<string, any>> = [];
    const ok = await persistScanJobCompletion({
      jobId: "job-stuck-1",
      userId: "user-1",
      status: "done",
      result: { trade_bias: "Lean Sell", confidence_pct: 70 },
      tradeId: "trade-1",
      errorCode: null,
      rpcFinish: async () => ({ error: { message: "JWT expired" } }),
      adminFallbackUpdate: async (patch) => {
        fallbackPatches.push(patch);
        return { error: null };
      },
      logger: { warn, error },
    });
    expect(ok).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    expect(fallbackPatches).toHaveLength(1);
    expect(fallbackPatches[0].status).toBe("done");
    expect(fallbackPatches[0].trade_id).toBe("trade-1");
    expect(fallbackPatches[0].finished_at).toBeTruthy();

    // Idempotent second call when RPC succeeds skips fallback cleanly.
    const ok2 = await persistScanJobCompletion({
      jobId: "job-stuck-1",
      userId: "user-1",
      status: "done",
      result: { trade_bias: "Lean Sell", confidence_pct: 70 },
      tradeId: "trade-1",
      errorCode: null,
      rpcFinish: async () => ({ error: null }),
      adminFallbackUpdate: async (patch) => {
        fallbackPatches.push(patch);
        return { error: null };
      },
      logger: { warn, error },
    });
    expect(ok2).toBe(true);
    expect(fallbackPatches).toHaveLength(1);
  });

  it("recovers reminder eligibility from owned persisted trade evidence without trusting incomplete or mismatched scans", async () => {
    const validAuditSources = {
      scan_mode: "entry",
      trade_bias: "Lean Sell",
      pending_order_type: "SELL LIMIT",
      pending_entry: 3738,
      pending_stop_loss: 3755,
      pending_take_profit: 3695.5,
      alerts: {
        next_check_schedule: [
          { time: "12:00 WAT", action: "Check back at 12:00 WAT" },
        ],
      },
      execution: {
        expiry_suggestion: "Valid until 2026-12-12T15:00:00Z",
      },
    };
    const { store, alerts } = makeReminderHarness({
      jobs: {
        "job-done-fail": {
          id: "job-done-fail",
          user_id: "user-1",
          trade_id: null,
          status: "running",
          result: null,
          finished_at: null,
        },
        "job-truly-running": {
          id: "job-truly-running",
          user_id: "user-1",
          trade_id: null,
          status: "running",
          result: null,
          finished_at: null,
        },
      },
      trades: {
        "trade-recovered": {
          id: "trade-recovered",
          user_id: "user-1",
          scanned_at: scanNow.toISOString(),
          scan_audit: {
            scan_job_id: "job-done-fail",
            reminder_sources: validAuditSources,
          },
        },
        "trade-incomplete": {
          id: "trade-incomplete",
          user_id: "user-1",
          scanned_at: null,
          scan_audit: null,
        },
      },
    });

    // Owned completed trade with matching scan_audit.scan_job_id succeeds cleanly.
    const checkRes = await activateScanReminderWithStore(
      store,
      {
        userId: "user-1",
        tradeId: "trade-recovered",
        scanJobId: "job-done-fail",
        reminderType: "check_back",
      },
      scanNow,
    );
    expect(checkRes.ok).toBe(true);

    const expRes = await activateScanReminderWithStore(
      store,
      {
        userId: "user-1",
        tradeId: "trade-recovered",
        scanJobId: "job-done-fail",
        reminderType: "setup_expiry",
      },
      scanNow,
    );
    expect(expRes.ok).toBe(true);
    expect(alerts.filter((a) => a.scan_job_id === "job-done-fail")).toHaveLength(2);

    // Genuinely unfinished job without authoritative trade persistence stays blocked.
    const runningRes = await activateScanReminderWithStore(
      store,
      {
        userId: "user-1",
        tradeId: "trade-incomplete",
        scanJobId: "job-truly-running",
        reminderType: "check_back",
      },
      scanNow,
    );
    expect(runningRes.ok).toBe(false);
    if (!runningRes.ok) expect(runningRes.code).toBe("scan_incomplete");

    // Non-owner is strictly rejected.
    const forbiddenRes = await activateScanReminderWithStore(
      store,
      {
        userId: "other-user",
        tradeId: "trade-recovered",
        scanJobId: "job-done-fail",
        reminderType: "check_back",
      },
      scanNow,
    );
    expect(forbiddenRes.ok).toBe(false);
    if (!forbiddenRes.ok) expect(forbiddenRes.code).toBe("forbidden");
  });

  it("tracks permanent push failures separately while preserving idempotent in-app notifications, and respects opt-out", async () => {
    const dueIso = "2026-12-12T10:30:00.000Z";
    const dispatchNow = new Date("2026-12-12T10:31:00.000Z");
    const { store, alerts, notifications } = makeReminderHarness({
      trades: {
        t1: { user_id: "u1" },
        t2: { user_id: "u2" },
      },
      prefs: {
        u1: true,
        u2: false,
      },
      alerts: [
        {
          id: "perm-fail-alert",
          user_id: "u1",
          trade_id: "t1",
          scan_job_id: "j1",
          pair: "XAUUSD",
          timeframe: "H1",
          zone_label: "Check Back",
          note: "Check back at 11:30 WAT",
          remind_at: dueIso,
          notified_at: null,
          push_sent_at: null,
          dismissed: false,
          reminder_type: "check_back",
          status: "pending",
          processing_at: null,
          retry_count: 0,
          updated_at: scanNow.toISOString(),
        },
        {
          id: "opted-out-alert",
          user_id: "u2",
          trade_id: "t2",
          scan_job_id: "j2",
          pair: "EURUSD",
          timeframe: "H1",
          zone_label: "Setup Expiry",
          note: "Setup expired",
          remind_at: dueIso,
          notified_at: null,
          push_sent_at: null,
          dismissed: false,
          reminder_type: "setup_expiry",
          status: "pending",
          processing_at: null,
          retry_count: 0,
          updated_at: scanNow.toISOString(),
        },
      ],
      sendPushImpl: async () => ({ sent: 0, failed: 1, permanentFailed: 1, transientFailed: 0 }),
    });

    const summary = await dispatchDueScanAlertsWithStore(store, { now: dispatchNow });
    expect(summary.failedRows).toBe(1);
    expect(summary.cancelledRows).toBe(1);

    const permRow = alerts.find((a) => a.id === "perm-fail-alert")!;
    expect(permRow.status).toBe("failed");
    expect(permRow.last_error).toBe("permanent_push_failure");
    expect(permRow.push_sent_at).toBeNull();
    expect(permRow.notified_at).not.toBeNull();

    // Idempotent in-app notification still delivered for opted-in user u1, none for opted-out u2.
    expect(notifications.filter((n) => n.scan_alert_id === "perm-fail-alert")).toHaveLength(1);
    expect(notifications.filter((n) => n.scan_alert_id === "opted-out-alert")).toHaveLength(0);

    // Community outcome reminder preserves the exact same fallback behavior on permanent failure.
    const commNotifs: any[] = [];
    const commRow: CommunityOutcomeReminderRow = {
      id: "comm-perm-1",
      trade_id: "t-comm",
      user_id: "u1",
      pair: "EURUSD",
      trade_type: "Single",
      timeframe: "H1",
      cycle_number: 1,
      reminder_stage: "initial_open",
      status: "pending",
      remind_at: dueIso,
      processing_at: null,
      notified_at: null,
      push_sent_at: null,
      dismissed: false,
      retry_count: 0,
      next_retry_at: null,
      last_error: null,
      cancelled_reason: null,
      created_at: scanNow.toISOString(),
      updated_at: scanNow.toISOString(),
    };
    await dispatchDueCommunityOutcomeRemindersWithStore(
      {
        listDueCandidates: async () => [commRow],
        claimCandidate: async ({ claimIso }) => {
          commRow.status = "processing";
          commRow.processing_at = claimIso;
          return { ...commRow };
        },
        loadTradesById: async () => ({
          "t-comm": {
            id: "t-comm",
            user_id: "u1",
            shared: true,
            unpublished_at: null,
            pair: "EURUSD",
            trade_type: "Single",
            timeframe: "H1",
            status: "OPEN",
            execution_state: "OPEN",
            user_outcome: null,
            settled_at: null,
            invalidation_triggered: false,
            trade_bias: "Buy",
            created_at: scanNow.toISOString(),
          },
        }),
        loadCreatorPrefsByUserId: async () => ({ u1: true }),
        markCancelled: async () => false,
        markSent: async () => false,
        markFailed: async ({ notifiedAt, lastError }) => {
          commRow.status = "failed";
          commRow.last_error = lastError;
          commRow.notified_at = notifiedAt ?? null;
          return true;
        },
        insertNotification: async (row) => {
          commNotifs.push(row);
        },
        insertFollowUpReminder: async () => undefined,
        sendPush: async () => ({ sent: 0, failed: 1, permanentFailed: 1, transientFailed: 0 }),
      },
      { now: dispatchNow },
    );
    expect(commNotifs).toHaveLength(1);
    expect(commNotifs[0].url).toBe("/?trade=t-comm#trade-t-comm");
  });

  it("prunes only 404/410 gone endpoints and preserves subscriptions on 400/401/403 auth errors", async () => {
    const prunedIds: string[] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const summary = await dispatchPushSubscriptions(
      [
        { id: "sub-401", endpoint: "https://web.push.apple.com/1", p256dh: "a", auth: "b" },
        { id: "sub-403", endpoint: "https://web.push.apple.com/2", p256dh: "c", auth: "d" },
        { id: "sub-400", endpoint: "https://fcm.googleapis.com/3", p256dh: "e", auth: "f" },
        { id: "sub-410", endpoint: "https://web.push.apple.com/4", p256dh: "g", auth: "h" },
        { id: "sub-404", endpoint: "https://updates.push.services.mozilla.com/5", p256dh: "i", auth: "j" },
      ],
      { title: "Test", body: "Body" },
      async (row) => {
        const status = Number(row.id.split("-")[1]);
        return { ok: false, status };
      },
      async (ids) => {
        prunedIds.push(...ids);
      },
    );

    expect(prunedIds).toEqual(["sub-410", "sub-404"]);
    expect(summary.gonePruned).toBe(2);
    expect(summary.authFailed).toBe(2);
    expect(summary.permanentFailed).toBe(5);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("awaits suspended AudioContext resume before scheduling tones and deduplicates fresh notification chimes", async () => {
    const callOrder: string[] = [];
    const fakeOsc = {
      type: "sine",
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(() => ({ connect: vi.fn() })),
      start: vi.fn(() => callOrder.push("osc.start")),
      stop: vi.fn(),
    };
    const fakeGain = {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    };
    const fakeCtx: any = {
      state: "suspended",
      currentTime: 10,
      destination: {},
      resume: vi.fn(async () => {
        callOrder.push("ctx.resume");
        fakeCtx.state = "running";
      }),
      createOscillator: vi.fn(() => fakeOsc),
      createGain: vi.fn(() => fakeGain),
    };
    vi.stubGlobal("window", {
      AudioContext: function MockAudioContext() {
        return fakeCtx;
      },
      localStorage: { getItem: () => null },
    });

    const played = await playWatchChime();
    expect(played).toBe(true);
    expect(callOrder[0]).toBe("ctx.resume");
    expect(callOrder.slice(1)).toEqual(["osc.start", "osc.start", "osc.start"]);

    vi.unstubAllGlobals();

    // Notification chime deduplication across initial load, refresh, and watch chime overlap.
    const seenIds = new Set<string>();
    const initial: AppNotification[] = [
      {
        id: "n-old",
        type: "check_back",
        title: "Old",
        body: "Old",
        url: "/scan",
        read_at: null,
        created_at: scanNow.toISOString(),
        scan_alert_id: "alert-old",
      },
    ];
    expect(collectFreshReminderNotifications(initial, seenIds, true, claimChimeKey)).toEqual([]);

    // Claim watch key first (as useWatchDueChime would); overlapping notification must NOT chime again.
    expect(claimChimeKey("watch:alert-race")).toBe(true);

    const poll1: AppNotification[] = [
      ...initial,
      {
        id: "n-race",
        type: "check_back",
        title: "Race",
        body: "Race",
        url: "/scan",
        read_at: null,
        created_at: scanNow.toISOString(),
        scan_alert_id: "alert-race",
      },
      {
        id: "n-new",
        type: "setup_expiry",
        title: "XAUUSD · Setup expired",
        body: "Reassess chart",
        url: "/scan",
        read_at: null,
        created_at: scanNow.toISOString(),
        scan_alert_id: "alert-new",
      },
      {
        id: "n-like",
        type: "like",
        title: "Someone liked your setup",
        body: "Tap",
        url: "/",
        read_at: null,
        created_at: scanNow.toISOString(),
      },
    ];
    const fresh1 = collectFreshReminderNotifications(poll1, seenIds, false, claimChimeKey);
    expect(fresh1.map((n) => n.id)).toEqual(["n-new"]);

    // Subsequent poll with same unread item returns empty.
    expect(collectFreshReminderNotifications(poll1, seenIds, false, claimChimeKey)).toEqual([]);
  });

  it("sanitizes internal safety null markers for UI, aligns score display with confidence_pct, and removes duplicate banner", () => {
    const rawMissing = "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null";
    const sanitizedMissing = sanitizeSafetyUserMessage(rawMissing);
    expect(sanitizedMissing).not.toContain("entry=null");
    expect(sanitizedMissing).not.toContain("SL=null");
    expect(sanitizedMissing).not.toContain("TP2=null");
    expect(sanitizedMissing).not.toContain("Safety check:");
    expect(sanitizedMissing).toContain("no active order was issued");

    expect(sanitizeSafetyUserMessage("Price closed above 3760 resistance")).toBe(
      "Price closed above 3760 resistance",
    );

    // Genuine executable safety check still triggers on incomplete BUY/SELL orders.
    expect(
      checkScanSafety({ trade_bias: "BUY", entry: 3700, stop_loss: null, take_profit: 3730 }, "XAUUSD")?.kind,
    ).toBe("prices");

    // Score display follows confidence_pct consistently (e.g. downgraded WAIT 55 vs 45% -> 45).
    expect(resolveDisplayScore({ score: 55, confidence_pct: 45 })).toBe(45);
    expect(resolveDisplayScore({ score: 70, confidence_pct: 70 })).toBe(70);
    expect(resolveDisplayScore({ score: 62, confidence_pct: null })).toBe(62);

    // Duplicate top raw safetyReason <p> was removed from scan.tsx.
    const scanTsx = fs.readFileSync(
      path.join(process.cwd(), "src/routes/scan.tsx"),
      "utf8",
    );
    expect(scanTsx).not.toContain("{safetyReason && <p");
  });
});
