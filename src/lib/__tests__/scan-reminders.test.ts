import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  evaluateCheckBackEligibility,
  evaluateSetupExpiryEligibility,
  resolveAuthoritativeSetupExpiry,
} from "@/lib/dynamic-scan-reminders";
import {
  MAX_REMINDER_RETRIES,
  REMINDER_LEASE_MS,
  RETRY_BACKOFF_MS,
  activateScanReminderWithStore,
  buildReminderSourceSnapshot,
  cancelScanReminderWithStore,
  createSupabaseReminderStore,
  dispatchDueScanAlertsWithStore,
  getScanRemindersForTradeWithStore,
  type ReminderStore,
  type ScanAlertRow,
  type StoredScanJobRecord,
  type StoredTradeRecord,
  type TradeStateRow,
} from "@/lib/scan-reminders.server";

function createTestStore(seed?: {
  alerts?: ScanAlertRow[];
  trades?: Record<string, Partial<StoredTradeRecord>>;
  jobs?: Record<string, StoredScanJobRecord>;
  timeZones?: Record<string, string | null>;
  sendPushImpl?: ReminderStore["sendPush"];
}) {
  const alerts: ScanAlertRow[] = (seed?.alerts ?? []).map((a) => ({
    retry_count: 0,
    next_retry_at: null,
    last_error: null,
    push_sent_at: null,
    cancelled_reason: null,
    ...a,
  }));
  const trades: Record<string, StoredTradeRecord> = {};
  for (const [id, raw] of Object.entries(seed?.trades ?? {})) {
    trades[id] = {
      status: "graded",
      settled_at: null,
      invalidation_triggered: false,
      triggered_at: null,
      user_id: "u1",
      pair: "XAUUSD",
      timeframe: "H1",
      scanned_at: "2026-12-12T05:00:00.000Z",
      created_at: "2026-12-12T05:00:00.000Z",
      scan_mode: "entry",
      trade_bias: "WAIT",
      pending_order_type: null,
      management_next_check: null,
      scan_audit: null,
      ...raw,
      id,
    };
  }
  const jobs: Record<string, StoredScanJobRecord> = { ...(seed?.jobs ?? {}) };
  const timeZones: Record<string, string | null> = { ...(seed?.timeZones ?? {}) };
  const notifications: {
    user_id: string;
    type: string;
    trade_id: string | null;
    scan_alert_id: string;
    title: string;
    body: string;
    url: string;
  }[] = [];
  const pushCalls: { userId: string; title: string; body: string; tag?: string }[] = [];
  const events: string[] = [];
  let seq = 1;

  const sendPush: ReminderStore["sendPush"] = async (userId, payload) => {
    events.push("sendPush");
    pushCalls.push({ userId, title: payload.title, body: payload.body, tag: payload.tag });
    if (seed?.sendPushImpl) return seed.sendPushImpl(userId, payload);
    return { sent: 1, failed: 0 };
  };

  function matchScope(
    a: ScanAlertRow,
    args: { userId: string; tradeId: string; scanJobId: string | null },
  ) {
    if (a.user_id !== args.userId) return false;
    if (args.scanJobId) return a.scan_job_id === args.scanJobId;
    return a.trade_id === args.tradeId && a.scan_job_id === null;
  }

  const store: ReminderStore = {
    async loadTradeById(tradeId) {
      return trades[tradeId] ? { ...trades[tradeId] } : null;
    },

    async loadScanJobById(jobId) {
      return jobs[jobId] ? { ...jobs[jobId] } : null;
    },

    async loadUserTimeZone(userId) {
      return timeZones[userId] ?? "Africa/Lagos";
    },

    async findActiveForScan({ userId, tradeId, scanJobId, reminderType }) {
      const found = alerts.find(
        (a) =>
          matchScope(a, { userId, tradeId, scanJobId }) &&
          a.reminder_type === reminderType &&
          !a.dismissed &&
          a.notified_at === null &&
          (a.status === "pending" || a.status === "processing" || a.status === "failed"),
      );
      return found ? { ...found } : null;
    },

    async findSentForScan({ userId, tradeId, scanJobId, reminderType }) {
      const found = alerts.find(
        (a) =>
          matchScope(a, { userId, tradeId, scanJobId }) &&
          a.reminder_type === reminderType &&
          a.status === "sent",
      );
      return found ? { ...found } : null;
    },

    async listRemindersForTrade({ userId, tradeId, scanJobId }) {
      return alerts
        .filter((a) => {
          if (a.user_id !== userId || a.trade_id !== tradeId) return false;
          if (a.reminder_type !== "check_back" && a.reminder_type !== "setup_expiry") return false;
          if (scanJobId !== undefined) {
            return scanJobId ? a.scan_job_id === scanJobId : a.scan_job_id === null;
          }
          return true;
        })
        .map((a) => ({ ...a }));
    },

    async insertOptInReminder(row) {
      // Mirrors uq_scan_alerts_active_job_type and fixed uq_scan_alerts_active_trade_type (scan_job_id IS NULL)
      const conflict = alerts.some(
        (a) =>
          !a.dismissed &&
          (a.status === "pending" || a.status === "processing") &&
          a.reminder_type === row.reminder_type &&
          (row.scan_job_id !== null
            ? a.scan_job_id === row.scan_job_id
            : a.trade_id === row.trade_id && a.scan_job_id === null),
      );
      if (conflict) return { created: false, row: null };
      const createdRow: ScanAlertRow = {
        id: `alert-${seq++}`,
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
        updated_at: new Date().toISOString(),
      };
      alerts.push(createdRow);
      return { created: true, row: { ...createdRow } };
    },

    async cancelForScan({ userId, tradeId, scanJobId, reminderType, cancelledReason, nowIso }) {
      let count = 0;
      for (const a of alerts) {
        if (
          matchScope(a, { userId, tradeId, scanJobId }) &&
          a.reminder_type === reminderType &&
          !a.dismissed &&
          a.notified_at === null &&
          (a.status === "pending" || a.status === "processing" || a.status === "failed")
        ) {
          a.status = "cancelled";
          a.dismissed = true;
          a.processing_at = null;
          a.next_retry_at = null;
          a.cancelled_reason = cancelledReason;
          a.updated_at = nowIso;
          count += 1;
        }
      }
      return count;
    },

    async cancelForTrade({ tradeId, userId, types, cancelledReason, nowIso }) {
      let count = 0;
      for (const a of alerts) {
        if (
          a.trade_id === tradeId &&
          (!userId || a.user_id === userId) &&
          (types as string[]).includes(a.reminder_type) &&
          !a.dismissed &&
          a.notified_at === null &&
          (a.status === "pending" || a.status === "processing" || a.status === "failed")
        ) {
          a.status = "cancelled";
          a.dismissed = true;
          a.processing_at = null;
          a.next_retry_at = null;
          a.cancelled_reason = cancelledReason ?? "trade_closed";
          a.updated_at = nowIso;
          count += 1;
        }
      }
      return count;
    },

    async listDueCandidates({ nowIso, staleLeaseIso, retryBeforeIso, limit }) {
      const nowMs = Date.parse(nowIso);
      const staleMs = Date.parse(staleLeaseIso);
      const retryBeforeMs = Date.parse(retryBeforeIso);
      return alerts
        .filter((a) => {
          if (a.dismissed || a.notified_at !== null) return false;
          const remindMs = Date.parse(a.remind_at);
          if (remindMs > nowMs) return false;
          if (a.status === "pending") return true;
          if (a.status === "processing" && a.processing_at) {
            return Date.parse(a.processing_at) <= staleMs;
          }
          if (a.status === "failed") {
            const retries = a.retry_count ?? 0;
            if (retries >= MAX_REMINDER_RETRIES) return false;
            if (a.next_retry_at) {
              return Date.parse(a.next_retry_at) <= nowMs;
            }
            return Date.parse(a.updated_at) <= retryBeforeMs;
          }
          return false;
        })
        .sort((a, b) => Date.parse(a.remind_at) - Date.parse(b.remind_at))
        .slice(0, limit)
        .map((a) => ({ ...a }));
    },

    async claimCandidate({ id, expectedStatus, expectedProcessingAt, expectedUpdatedAt, claimIso }) {
      const row = alerts.find((a) => {
        if (a.id !== id || a.dismissed || a.notified_at !== null || a.status !== expectedStatus) {
          return false;
        }
        if (expectedStatus === "processing" && expectedProcessingAt) {
          return a.processing_at === expectedProcessingAt;
        }
        if (expectedStatus === "failed" && expectedUpdatedAt) {
          return a.updated_at === expectedUpdatedAt;
        }
        return true;
      });
      if (!row) return null;
      row.status = "processing";
      row.processing_at = claimIso;
      row.updated_at = claimIso;
      return { ...row };
    },

    async loadTradeStates(tradeIds) {
      const map: Record<string, TradeStateRow> = {};
      for (const id of tradeIds) {
        if (trades[id]) map[id] = { ...trades[id] };
      }
      return map;
    },

    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const row = alerts.find(
        (a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt,
      );
      if (!row) return false;
      row.status = "cancelled";
      row.dismissed = true;
      row.processing_at = null;
      row.next_retry_at = null;
      row.cancelled_reason = cancelledReason ?? "trade_terminal_or_invalidated";
      row.updated_at = nowIso;
      return true;
    },

    async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
      const row = alerts.find(
        (a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt,
      );
      if (!row) return false;
      events.push("markSent");
      row.status = "sent";
      row.notified_at = nowIso;
      row.processing_at = null;
      row.next_retry_at = null;
      row.last_error = null;
      if (pushSentAt !== undefined) row.push_sent_at = pushSentAt;
      row.updated_at = nowIso;
      return true;
    },

    async markFailed({
      id,
      expectedProcessingAt,
      nowIso,
      retryCount,
      nextRetryAt,
      lastError,
      permanent,
    }) {
      const row = alerts.find(
        (a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt,
      );
      if (!row) return false;
      row.status = "failed";
      row.dismissed = permanent === true;
      row.retry_count = retryCount;
      row.next_retry_at = permanent === true ? null : nextRetryAt;
      row.last_error = lastError;
      row.processing_at = null;
      row.updated_at = nowIso;
      return true;
    },

    async insertNotification(row) {
      events.push("insertNotification");
      if (notifications.some((n) => n.scan_alert_id === row.scan_alert_id)) {
        return;
      }
      notifications.push(row);
    },

    sendPush,
  };

  return { store, alerts, trades, jobs, notifications, pushCalls, events };
}

describe("Phase 6B-3 Stage 1: user-controlled scan reminders & delivery safety", () => {
  const scanNow = new Date("2026-12-12T05:00:00.000Z");

  it("enforces user ownership and scan-job integrity across activate, cancel, and read", async () => {
    const { store, alerts } = createTestStore({
      trades: {
        "t-owner": {
          user_id: "user-a",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
        },
      },
      jobs: {
        "j-owner": {
          id: "j-owner",
          user_id: "user-a",
          trade_id: "t-owner",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: { next_scan_suggestion: "Re-check in 30 minutes" },
        },
        "j-other-trade": {
          id: "j-other-trade",
          user_id: "user-a",
          trade_id: "t-other",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: { next_scan_suggestion: "Re-check in 30 minutes" },
        },
      },
    });

    const actDenied = await activateScanReminderWithStore(
      store,
      { userId: "user-b", tradeId: "t-owner", scanJobId: "j-owner", reminderType: "check_back" },
      scanNow,
    );
    expect(actDenied.ok).toBe(false);
    if (!actDenied.ok) expect(actDenied.code).toBe("forbidden");
    expect(alerts).toHaveLength(0);

    const mismatchDenied = await activateScanReminderWithStore(
      store,
      { userId: "user-a", tradeId: "t-owner", scanJobId: "j-other-trade", reminderType: "check_back" },
      scanNow,
    );
    expect(mismatchDenied.ok).toBe(false);
    if (!mismatchDenied.ok) expect(mismatchDenied.code).toBe("scan_mismatch");

    const cancelDenied = await cancelScanReminderWithStore(store, {
      userId: "user-b",
      tradeId: "t-owner",
      scanJobId: "j-owner",
      reminderType: "check_back",
    });
    expect(cancelDenied.ok).toBe(false);
    if (!cancelDenied.ok) expect(cancelDenied.code).toBe("forbidden");

    const readDenied = await getScanRemindersForTradeWithStore(store, {
      userId: "user-b",
      tradeId: "t-owner",
    });
    expect(readDenied.ok).toBe(false);
    if (!readDenied.ok) expect(readDenied.code).toBe("forbidden");
  });

  it("activates check_back and setup_expiry independently using server-parsed check_back and authoritative setup_expiry", async () => {
    const { store, alerts } = createTestStore({
      trades: {
        "t-pend": {
          user_id: "user-1",
          pair: "GBPUSD",
          timeframe: "M15",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          pending_order_type: "BUY LIMIT",
          pending_entry: 1.265,
          pending_sl: 1.26,
          pending_tp: 1.28,
          scanned_at: scanNow.toISOString(),
        },
      },
      jobs: {
        "job-pend": {
          id: "job-pend",
          user_id: "user-1",
          trade_id: "t-pend",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: {
            trade_bias: "PENDING · BUY LIMIT",
            pending_order_type: "BUY LIMIT",
            pending_entry: 1.265,
            pending_stop_loss: 1.26,
            pending_take_profit: 1.28,
            alerts: { next_check: "Check in 20 minutes" },
            pending_order: { trigger_condition: "Cancel if unfilled within 2 hours" },
          },
        },
      },
    });

    const cb = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "t-pend", scanJobId: "job-pend", reminderType: "check_back" },
      scanNow,
    );
    expect(cb.ok).toBe(true);
    if (cb.ok) {
      expect(cb.created).toBe(true);
      expect(cb.reminder.remind_at).toBe("2026-12-12T05:20:00.000Z");
    }

    const se = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "t-pend", scanJobId: "job-pend", reminderType: "setup_expiry" },
      scanNow,
    );
    expect(se.ok).toBe(true);
    if (se.ok) {
      expect(se.created).toBe(true);
      // Option 3A deterministic M15 BUY LIMIT window = +90 minutes (06:30Z).
      expect(se.reminder.remind_at).toBe("2026-12-12T06:30:00.000Z");
    }
    expect(alerts).toHaveLength(2);
  });

  it("allows multiple distinct scans on the same trade to coexist without cross-scan superseding", async () => {
    const t2 = new Date("2026-12-12T05:10:00.000Z");
    const { store, alerts } = createTestStore({
      trades: {
        "trade-shared": {
          user_id: "user-1",
          pair: "XAUUSD",
          timeframe: "H1",
          status: "OPEN",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
        },
      },
      jobs: {
        "scan-1": {
          id: "scan-1",
          user_id: "user-1",
          trade_id: "trade-shared",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: { next_scan_suggestion: "Re-check in 30 minutes" },
        },
        "scan-2": {
          id: "scan-2",
          user_id: "user-1",
          trade_id: "trade-shared",
          status: "done",
          finished_at: t2.toISOString(),
          created_at: t2.toISOString(),
          result: { next_scan_suggestion: "Re-check in 45 minutes" },
        },
      },
    });

    const r1 = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "trade-shared", scanJobId: "scan-1", reminderType: "check_back" },
      t2,
    );
    const r2 = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "trade-shared", scanJobId: "scan-2", reminderType: "check_back" },
      t2,
    );

    expect(r1.ok && r1.created).toBe(true);
    expect(r2.ok && r2.created).toBe(true);
    expect(alerts).toHaveLength(2);
    expect(alerts[0].status).toBe("pending");
    expect(alerts[1].status).toBe("pending");

    const listed = await getScanRemindersForTradeWithStore(store, {
      userId: "user-1",
      tradeId: "trade-shared",
    });
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.reminders).toHaveLength(2);

    // Cancelling scan-1 leaves scan-2 active.
    const cancel1 = await cancelScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "trade-shared", scanJobId: "scan-1", reminderType: "check_back" },
      t2,
    );
    expect(cancel1.ok).toBe(true);
    if (cancel1.ok) expect(cancel1.cancelledCount).toBe(1);
    expect(alerts.find((a) => a.scan_job_id === "scan-1")?.status).toBe("cancelled");
    expect(alerts.find((a) => a.scan_job_id === "scan-2")?.status).toBe("pending");
  });

  it("supports synchronous scans via scan_audit.reminder_sources, idempotency, and re-activation after cancel", async () => {
    const syncAudit = {
      reminder_sources: buildReminderSourceSnapshot(
        {
          trade_bias: "PENDING · SELL LIMIT",
          pending_order_type: "SELL LIMIT",
          pending_entry: 1.085,
          pending_stop_loss: 1.089,
          pending_take_profit: 1.077,
          next_scan_suggestion: "Re-check in 25 minutes",
          execution: { expiry_suggestion: "Valid for 90 minutes" },
        },
        "entry",
      ),
    };
    const { store, alerts } = createTestStore({
      trades: {
        "sync-trade": {
          user_id: "user-1",
          pair: "EURUSD",
          timeframe: "M15",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
          scan_audit: syncAudit,
        },
      },
    });

    const first = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "sync-trade", scanJobId: null, reminderType: "check_back" },
      scanNow,
    );
    const second = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "sync-trade", scanJobId: null, reminderType: "check_back" },
      scanNow,
    );
    expect(first.ok && first.created).toBe(true);
    expect(second.ok && !second.created && second.alreadyActive).toBe(true);
    expect(alerts).toHaveLength(1);

    // Concurrent duplicate activations collapse cleanly.
    const [c1, c2] = await Promise.all([
      activateScanReminderWithStore(
        store,
        { userId: "user-1", tradeId: "sync-trade", scanJobId: null, reminderType: "setup_expiry" },
        scanNow,
      ),
      activateScanReminderWithStore(
        store,
        { userId: "user-1", tradeId: "sync-trade", scanJobId: null, reminderType: "setup_expiry" },
        scanNow,
      ),
    ]);
    expect(c1.ok && c2.ok).toBe(true);
    expect(alerts.filter((a) => a.reminder_type === "setup_expiry")).toHaveLength(1);

    // Cancel and re-enable before expiry.
    await cancelScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "sync-trade", scanJobId: null, reminderType: "check_back" },
      new Date("2026-12-12T05:05:00.000Z"),
    );
    const reactivated = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "sync-trade", scanJobId: null, reminderType: "check_back" },
      new Date("2026-12-12T05:06:00.000Z"),
    );
    expect(reactivated.ok && reactivated.created).toBe(true);
    expect(alerts.filter((a) => a.reminder_type === "check_back")).toHaveLength(2);
  });

  it("refuses missing, qualitative, invalid, expired, settled, invalidated, and non-actionable setups", async () => {
    const futureNow = new Date("2026-12-12T06:30:00.000Z");
    const { store, alerts } = createTestStore({
      trades: {
        "t-qual": {
          user_id: "user-1",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
        },
        "t-expired": {
          user_id: "user-1",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
        },
        "t-wait": {
          user_id: "user-1",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
        },
        "t-inv": {
          user_id: "user-1",
          status: "graded",
          settled_at: null,
          invalidation_triggered: true,
          triggered_at: null,
          scanned_at: scanNow.toISOString(),
        },
      },
      jobs: {
        "j-qual": {
          id: "j-qual",
          user_id: "user-1",
          trade_id: "t-qual",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: {
            next_scan_suggestion: "Wait for a 15m candle close above resistance",
            alerts: { next_check: "invalid-2026-99-99T00:00" },
          },
        },
        "j-expired": {
          id: "j-expired",
          user_id: "user-1",
          trade_id: "t-expired",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: { next_scan_suggestion: "Check again in 15 minutes" }, // 05:15 < futureNow (06:30)
        },
        "j-wait": {
          id: "j-wait",
          user_id: "user-1",
          trade_id: "t-wait",
          status: "done",
          finished_at: scanNow.toISOString(),
          created_at: scanNow.toISOString(),
          result: {
            trade_bias: "WAIT",
            execution: { expiry_suggestion: "Expires in 3 hours" },
          },
        },
      },
    });

    const qRes = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "t-qual", scanJobId: "j-qual", reminderType: "check_back" },
      scanNow,
    );
    expect(qRes.ok).toBe(false);
    if (!qRes.ok) expect(qRes.code).toBe("no_explicit_time");

    const expRes = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "t-expired", scanJobId: "j-expired", reminderType: "check_back" },
      futureNow,
    );
    expect(expRes.ok).toBe(false);
    if (!expRes.ok) expect(expRes.code).toBe("already_expired");

    const waitRes = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "t-wait", scanJobId: "j-wait", reminderType: "setup_expiry" },
      scanNow,
    );
    expect(waitRes.ok).toBe(false);
    if (!waitRes.ok) expect(waitRes.code).toBe("not_actionable");

    const invRes = await activateScanReminderWithStore(
      store,
      { userId: "user-1", tradeId: "t-inv", reminderType: "check_back" },
      scanNow,
    );
    expect(invRes.ok).toBe(false);
    if (!invRes.ok) expect(invRes.code).toBe("setup_invalidated");

    expect(alerts).toHaveLength(0);
  });

  it("enforces bounded backoff retries, records push delivery before notification insert, and protects manual alerts", async () => {
    let pushBehavior: "transient" | "permanent" | "ok" = "transient";
    const { store, alerts, notifications, pushCalls, events } = createTestStore({
      trades: {
        t1: {
          user_id: "u1",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
        },
      },
      alerts: [
        {
          id: "retry-bounded",
          user_id: "u1",
          trade_id: "t1",
          scan_job_id: "j1",
          pair: "XAUUSD",
          timeframe: "H1",
          zone_label: "Check Back",
          note: "Re-check XAUUSD",
          remind_at: "2026-12-12T05:55:00.000Z",
          notified_at: null,
          dismissed: false,
          reminder_type: "check_back",
          status: "pending",
          processing_at: null,
          updated_at: scanNow.toISOString(),
        },
        {
          id: "manual-keep",
          user_id: "u1",
          trade_id: null,
          scan_job_id: null,
          pair: "USDJPY",
          timeframe: "H1",
          zone_label: "152.10",
          note: null,
          remind_at: "2026-12-11T10:00:00.000Z",
          notified_at: null,
          dismissed: false,
          reminder_type: "manual",
          status: "pending",
          processing_at: null,
          updated_at: "2026-12-11T10:00:00.000Z",
        },
      ],
      sendPushImpl: async (_userId, payload) => {
        if (payload.tag === "watch-manual-keep") return { sent: 1, failed: 0 };
        if (pushBehavior === "transient") return { sent: 0, failed: 1, transientFailed: 1 };
        if (pushBehavior === "permanent") return { sent: 0, failed: 1, permanentFailed: 1 };
        return { sent: 1, failed: 0 };
      },
    });

    // Ensure manual alert cannot be cancelled by user scan cancel API.
    await cancelScanReminderWithStore(store, {
      userId: "u1",
      tradeId: "t1",
      reminderType: "check_back",
    }).catch(() => undefined);
    // Re-enable retry-bounded back to pending manually for retry test
    alerts[0].status = "pending";
    alerts[0].dismissed = false;

    const t0 = new Date("2026-12-12T06:00:00.000Z");
    await dispatchDueScanAlertsWithStore(store, { now: t0 });
    expect(alerts[0].status).toBe("failed");
    expect(alerts[0].retry_count).toBe(1);
    expect(alerts[0].next_retry_at).toBe(new Date(t0.getTime() + RETRY_BACKOFF_MS[0]).toISOString());
    // Manual alert succeeded on first try with exact legacy copy.
    expect(alerts[1].status).toBe("sent");
    expect(notifications.find((n) => n.scan_alert_id === "manual-keep")?.title).toBe(
      "USDJPY · zone ready",
    );

    // Before backoff elapses, retry-bounded is not claimed.
    expect(
      (await dispatchDueScanAlertsWithStore(store, { now: new Date(t0.getTime() + 30_000) })).claimed,
    ).toBe(0);

    // Retry #2 fails transiently -> backoff step 2 (300s).
    const t2 = new Date(t0.getTime() + RETRY_BACKOFF_MS[0] + 1000);
    await dispatchDueScanAlertsWithStore(store, { now: t2 });
    expect(alerts[0].retry_count).toBe(2);
    expect(alerts[0].dismissed).toBe(false);
    expect(alerts[0].next_retry_at).toBe(new Date(t2.getTime() + RETRY_BACKOFF_MS[1]).toISOString());

    // Now succeed on retry #3 and check push_sent_at & call ordering (sendPush -> markSent -> insertNotification).
    pushBehavior = "ok";
    events.length = 0;
    const t3 = new Date(t2.getTime() + RETRY_BACKOFF_MS[1] + 1000);
    const ok = await dispatchDueScanAlertsWithStore(store, { now: t3 });
    expect(ok.sentRows).toBe(1);
    expect(alerts[0].status).toBe("sent");
    expect(alerts[0].push_sent_at).not.toBeNull();
    expect(events).toEqual(["sendPush", "markSent", "insertNotification"]);
    expect(notifications.filter((n) => n.scan_alert_id === "retry-bounded")).toHaveLength(1);

    // Exhausted retry_count >= MAX_REMINDER_RETRIES becomes terminal.
    pushBehavior = "transient";
    alerts.push({
      id: "retry-exhaust",
      user_id: "u1",
      trade_id: "t1",
      scan_job_id: "j2",
      pair: "EURUSD",
      timeframe: "H1",
      zone_label: "Check Back",
      note: "Check",
      remind_at: "2026-12-12T05:55:00.000Z",
      notified_at: null,
      dismissed: false,
      reminder_type: "check_back",
      status: "failed",
      retry_count: MAX_REMINDER_RETRIES - 1,
      next_retry_at: t3.toISOString(),
      processing_at: null,
      updated_at: t0.toISOString(),
    });
    const ex = await dispatchDueScanAlertsWithStore(store, { now: t3 });
    expect(ex.failedRows).toBe(1);
    const exhaustedRow = alerts.find((a) => a.id === "retry-exhaust");
    expect(exhaustedRow?.dismissed).toBe(true);
    expect(exhaustedRow?.next_retry_at).toBeNull();
    expect(exhaustedRow?.last_error).toBe("retry_limit_exceeded");
    expect(pushCalls.length).toBeGreaterThan(0);
  });

  it("skips duplicate sendPush when push_sent_at was already recorded and resists stale lease reclaim", async () => {
    const staleNow = new Date("2026-12-12T06:10:00.000Z");
    let reclaimed = false;
    const { store, alerts, notifications, pushCalls } = createTestStore({
      trades: {
        t1: {
          user_id: "u1",
          status: "graded",
          settled_at: null,
          invalidation_triggered: false,
          triggered_at: null,
        },
      },
      alerts: [
        {
          id: "already-pushed",
          user_id: "u1",
          trade_id: "t1",
          scan_job_id: "j-pushed",
          pair: "GBPUSD",
          timeframe: "H1",
          zone_label: "Check Back",
          note: "Already pushed",
          remind_at: "2026-12-12T05:55:00.000Z",
          notified_at: null,
          push_sent_at: "2026-12-12T05:56:00.000Z",
          dismissed: false,
          reminder_type: "check_back",
          status: "processing",
          processing_at: "2026-12-12T05:56:00.000Z",
          updated_at: scanNow.toISOString(),
        },
        {
          id: "lease-race",
          user_id: "u1",
          trade_id: "t1",
          scan_job_id: "j-race",
          pair: "XAUUSD",
          timeframe: "H1",
          zone_label: "Check Back",
          note: "Lease race",
          remind_at: "2026-12-12T05:55:00.000Z",
          notified_at: null,
          dismissed: false,
          reminder_type: "check_back",
          status: "pending",
          processing_at: null,
          updated_at: scanNow.toISOString(),
        },
      ],
      sendPushImpl: async (_uid, payload) => {
        if (payload.tag === "scan-reminder-lease-race" && !reclaimed) {
          reclaimed = true;
          await dispatchDueScanAlertsWithStore(store, { now: staleNow });
        }
        return { sent: 1, failed: 0 };
      },
    });

    // At 06:02:00, stale lease age for `already-pushed` (`05:56:00` vs 5m lease -> reclaimable after `06:01:00`).
    // Worker A claims both rows; Worker B reclaims only `lease-race` after slow sendPush at 06:10:00.
    const out = await dispatchDueScanAlertsWithStore(store, {
      now: new Date("2026-12-12T06:02:00.000Z"),
    });
    expect(alerts[0].status).toBe("sent");
    expect(alerts[1].status).toBe("sent");
    // No push sent for `already-pushed` because push_sent_at was already recorded; only `lease-race` sent.
    expect(pushCalls.every((c) => c.tag !== "scan-reminder-already-pushed")).toBe(true);
    expect(notifications.filter((n) => n.scan_alert_id === "lease-race")).toHaveLength(1);
    expect(notifications.filter((n) => n.scan_alert_id === "already-pushed")).toHaveLength(1);
    // Worker A completed `already-pushed` (`sentRows: 1`), while Worker B won the reclaimed lease on `lease-race`.
    expect(out.sentRows).toBe(1);
  });

  it("handles Supabase store unique 23505 on scan_alerts and duplicate notification scan_alert_id safely", async () => {
    const insertSingle = vi.fn(async () => ({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    }));
    const notifInsert = vi.fn(async () => ({
      error: { code: "23505", message: "duplicate key on uq_notifications_scan_alert_id" },
    }));
    const fakeClient = {
      from: (table: string) => ({
        insert: () =>
          table === "notifications"
            ? notifInsert()
            : {
                select: () => ({
                  single: insertSingle,
                }),
              },
      }),
    };
    const sbStore = createSupabaseReminderStore(fakeClient);
    const out = await sbStore.insertOptInReminder({
      user_id: "u1",
      trade_id: "t1",
      scan_job_id: "j1",
      pair: "XAUUSD",
      timeframe: "H1",
      zone_label: "Check Back",
      note: "Test",
      remind_at: "2026-12-12T07:00:00.000Z",
      reminder_type: "check_back",
      status: "pending",
    });
    expect(out.created).toBe(false);
    expect(out.row).toBeNull();

    await expect(
      sbStore.insertNotification({
        user_id: "u1",
        type: "scan_check_back",
        trade_id: "t1",
        scan_alert_id: "a1",
        title: "XAUUSD · Check Back",
        body: "Test",
        url: "/scan",
      }),
    ).resolves.toBeUndefined();
  });

  it("confirms auto-scheduling and unsolicited 4h recheck_at loop are removed and server functions require auth", () => {
    const repoRoot = path.resolve(__dirname, "../../..");
    const engineSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/scan-engine.server.ts"),
      "utf8",
    );
    const dispatchSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/api/public/push/dispatch.ts"),
      "utf8",
    );
    const functionsSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/scan-reminders.functions.ts"),
      "utf8",
    );

    expect(engineSrc).not.toContain("scheduleDynamicScanReminders");
    expect(engineSrc).not.toContain("recheck_at:");
    expect(engineSrc).toContain("buildReminderSourceSnapshot");

    expect(dispatchSrc).not.toContain("recheck_at");
    expect(dispatchSrc).not.toContain("recheck_notified_at");

    expect(functionsSrc).toContain("activateScanReminder");
    expect(functionsSrc).toContain("cancelScanReminder");
    expect(functionsSrc).toContain("getScanRemindersForTrade");
    expect(functionsSrc.match(/requireSupabaseAuth/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it("allows Setup Expiry on authorized LEAN SELL / SELL LIMIT entry scans even when normalization copied execution.direction to binary_direction", async () => {
    const prodLikeNow = new Date("2026-12-12T22:55:00.000Z");
    const prodScannedAt = "2026-12-12T22:50:31.382Z";
    const prodSnapshot = buildReminderSourceSnapshot(
      {
        trade_bias: "Lean Sell",
        pending_order_type: "SELL LIMIT",
        binary_direction: "Sell",
        binary_expiry: "Valid until 12 Dec 03:20 WAT (180 minutes).",
        execution: { expiry_suggestion: "Valid until 12 Dec 03:20 WAT (180 minutes)." },
        alerts: {
          next_check_schedule: [{ time: "12 Dec 01:50 WAT", action: "Check for H1 rejection at 3731." }],
        },
        invalidation_triggered: false,
        hard_block_triggered: false,
      },
      "entry",
    );

    expect(
      evaluateSetupExpiryEligibility({
        result: prodSnapshot,
        tradeScanMode: "entry",
        tradePendingOrderType: "SELL LIMIT",
        tradeBias: "Lean Sell",
        tradePendingEntry: 3731,
        tradePendingSl: 3745,
        tradePendingTp: 3697,
      }),
    ).toEqual({ eligible: true, kind: "pending", pendingOrderType: "SELL LIMIT" });

    const { store, alerts } = createTestStore({
      trades: {
        "t-lean-sell": {
          user_id: "u1",
          pair: "XAUUSD",
          timeframe: "H1",
          status: "graded",
          scan_mode: "entry",
          trade_bias: "Lean Sell",
          pending_order_type: "SELL LIMIT",
          pending_entry: 3731,
          pending_sl: 3745,
          pending_tp: 3697,
          scanned_at: prodScannedAt,
          created_at: prodScannedAt,
          scan_audit: {
            scan_job_id: "job-lean-running",
            reminder_sources: prodSnapshot,
          },
        },
      },
      jobs: {
        "job-lean-running": {
          id: "job-lean-running",
          user_id: "u1",
          trade_id: "t-lean-sell",
          status: "running",
          result: null,
          finished_at: null,
          created_at: prodScannedAt,
        },
      },
    });

    const res = await activateScanReminderWithStore(
      store,
      {
        userId: "u1",
        tradeId: "t-lean-sell",
        scanJobId: "job-lean-running",
        reminderType: "setup_expiry",
      },
      prodLikeNow,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.created).toBe(true);
      expect(res.reminder.zone_label).toBe("SELL LIMIT expiry");
      // Option 3A: H1 LIMIT = +180m from 22:50:31.382Z = 01:50:31.382Z (not AI's inconsistent 03:20 WAT).
      expect(res.reminder.remind_at).toBe("2026-12-13T01:50:31.382Z");
    }
    expect(alerts).toHaveLength(1);
  });

  it("schedules deterministic Option 3A setup_expiry without AI expiry text, supports binary clock, and preserves existing active alerts", async () => {
    const scannedAtIso = "2026-12-12T15:00:01.696Z";
    const { store, alerts } = createTestStore({
      trades: {
        "t-no-exp-text": {
          user_id: "u1",
          pair: "XAUUSD",
          timeframe: "H1",
          status: "graded",
          scan_mode: "entry",
          trade_bias: "Lean Sell",
          pending_order_type: "SELL LIMIT",
          pending_entry: 3731,
          pending_sl: 3742,
          pending_tp: 3705,
          scanned_at: scannedAtIso,
          created_at: scannedAtIso,
          scan_audit: {
            reminder_sources: buildReminderSourceSnapshot(
              {
                trade_bias: "Lean Sell",
                pending_order_type: "SELL LIMIT",
                pending_entry: 3731,
                pending_stop_loss: 3742,
                pending_take_profit: 3705,
                execution: { expiry_suggestion: null },
                next_scan_suggestion: "Check at next H1 close.",
              },
              "entry",
            ),
          },
        },
        "t-binary-up": {
          user_id: "u1",
          pair: "EURUSD",
          timeframe: "M5",
          status: "graded",
          scan_mode: "binary",
          trade_bias: "BUY",
          scanned_at: "2026-12-12T15:02:10.000Z",
          created_at: "2026-12-12T15:02:10.000Z",
          scan_audit: {
            reminder_sources: buildReminderSourceSnapshot(
              { scan_mode: "binary", binary_direction: "UP" },
              "binary",
            ),
          },
        },
      },
      alerts: [
        {
          id: "existing-alert",
          user_id: "u1",
          trade_id: "t-historical",
          scan_job_id: "job-hist",
          pair: "XAUUSD",
          timeframe: "H1",
          zone_label: "SELL LIMIT expiry",
          note: "Existing schedule",
          remind_at: "2026-12-13T02:20:00.000Z",
          processing_at: null,
          notified_at: null,
          dismissed: false,
          reminder_type: "setup_expiry",
          status: "pending",
          updated_at: "2026-12-12T22:52:00.000Z",
        },
      ],
    });

    const noTextExpiry = await activateScanReminderWithStore(
      store,
      { userId: "u1", tradeId: "t-no-exp-text", reminderType: "setup_expiry" },
      new Date("2026-12-12T15:05:00.000Z"),
    );
    expect(noTextExpiry.ok).toBe(true);
    if (noTextExpiry.ok) {
      expect(noTextExpiry.reminder.remind_at).toBe("2026-12-12T18:00:01.696Z");
    }

    // Check Back strictly requires explicit AI future schedule (no deterministic fallback).
    const qualCb = await activateScanReminderWithStore(
      store,
      { userId: "u1", tradeId: "t-no-exp-text", reminderType: "check_back" },
      new Date("2026-12-12T15:05:00.000Z"),
    );
    expect(qualCb.ok).toBe(false);
    if (!qualCb.ok) expect(qualCb.code).toBe("no_explicit_time");

    // Binary M5 scanned at 15:02:10Z -> placeAt 15:05:00Z + 10m = 15:15:00Z.
    const binExpiry = await activateScanReminderWithStore(
      store,
      { userId: "u1", tradeId: "t-binary-up", reminderType: "setup_expiry" },
      new Date("2026-12-12T15:03:00.000Z"),
    );
    expect(binExpiry.ok).toBe(true);
    if (binExpiry.ok) {
      expect(binExpiry.reminder.remind_at).toBe("2026-12-12T15:15:00.000Z");
    }

    expect(alerts.find((a) => a.id === "existing-alert")?.remind_at).toBe("2026-12-13T02:20:00.000Z");
  });

  it("allows Check Back activation & dispatch on missing_prices_only holds while keeping Setup Expiry & hard blocks blocked", async () => {
    const scanAt = "2026-12-12T19:00:00.000Z";
    const missingSnapshot = buildReminderSourceSnapshot(
      {
        trade_bias: "WAIT",
        invalidation_triggered: true,
        invalidation_reason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
        hard_block_triggered: true,
        hard_block_reason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
        reminder_safety_hold: "missing_prices_only",
        next_scan_suggestion: "Check in 30 minutes",
      },
      "entry",
    );
    const hardBlockSnapshot = buildReminderSourceSnapshot(
      {
        trade_bias: "WAIT",
        invalidation_triggered: true,
        invalidation_reason: "Safety check: geometry failure",
        hard_block_triggered: true,
        hard_block_reason: "Safety check: geometry failure",
        reminder_safety_hold: "hard_block",
        next_scan_suggestion: "Check in 30 minutes",
      },
      "entry",
    );

    const { store, pushCalls, notifications } = createTestStore({
      trades: {
        "t-missing-only": {
          user_id: "u1",
          pair: "XAUUSD",
          timeframe: "H1",
          status: "graded",
          scan_mode: "entry",
          trade_bias: "WAIT",
          invalidation_triggered: true,
          invalidation_reason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
          scanned_at: scanAt,
          created_at: scanAt,
          scan_audit: {
            safety_downgraded: true,
            reminder_safety_hold: "missing_prices_only",
            reminder_sources: missingSnapshot,
          },
        },
        "t-hard-block": {
          user_id: "u1",
          pair: "XAUUSD",
          timeframe: "H1",
          status: "graded",
          scan_mode: "entry",
          trade_bias: "WAIT",
          invalidation_triggered: true,
          invalidation_reason: "Safety check: geometry failure",
          scanned_at: scanAt,
          created_at: scanAt,
          scan_audit: {
            safety_downgraded: true,
            reminder_safety_hold: "hard_block",
            reminder_sources: hardBlockSnapshot,
          },
        },
      },
    });

    expect(
      evaluateCheckBackEligibility({
        result: missingSnapshot,
        tradeInvalidated: true,
        tradeInvalidationReason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
        safetyDowngraded: true,
      }),
    ).toEqual({ eligible: true, isMissingPricesHold: true });

    const missingCb = await activateScanReminderWithStore(
      store,
      { userId: "u1", tradeId: "t-missing-only", reminderType: "check_back" },
      new Date("2026-12-12T19:05:00.000Z"),
    );
    expect(missingCb.ok).toBe(true);
    if (missingCb.ok) {
      expect(missingCb.reminder.remind_at).toBe("2026-12-12T19:30:00.000Z");
    }

    // Dispatching due check_back for missing_prices_only succeeds instead of cancelling as invalidated.
    const dispatchRes = await dispatchDueScanAlertsWithStore(store, {
      now: new Date("2026-12-12T19:31:00.000Z"),
    });
    expect(dispatchRes.sentRows).toBe(1);
    expect(dispatchRes.cancelledRows).toBe(0);
    expect(pushCalls).toHaveLength(1);
    expect(notifications).toHaveLength(1);

    // Setup expiry stays strictly blocked on missing_prices_only holds.
    const missingSe = await activateScanReminderWithStore(
      store,
      { userId: "u1", tradeId: "t-missing-only", reminderType: "setup_expiry" },
      new Date("2026-12-12T19:05:00.000Z"),
    );
    expect(missingSe.ok).toBe(false);
    if (!missingSe.ok) expect(missingSe.code).toBe("setup_invalidated");

    // Genuine hard safety block stays blocked even for check_back.
    const hardCb = await activateScanReminderWithStore(
      store,
      { userId: "u1", tradeId: "t-hard-block", reminderType: "check_back" },
      new Date("2026-12-12T19:05:00.000Z"),
    );
    expect(hardCb.ok).toBe(false);
    if (!hardCb.ok) expect(hardCb.code).toBe("setup_invalidated");

    // Binary clock helper agreement
    expect(
      resolveAuthoritativeSetupExpiry({
        isBinary: true,
        scannedAt: "2026-12-12T15:02:10.000Z",
        timeframe: "M5",
        userTimeZone: "Africa/Lagos",
      })?.remindAtIso,
    ).toBe("2026-12-12T15:15:00.000Z");
  });

  it("blocks Setup Expiry for live market orders, missing pending levels, withheld verdicts, and safety-downgraded scans", async () => {
    expect(
      evaluateSetupExpiryEligibility({
        result: { trade_bias: "BUY", scan_mode: "entry", entry: 100, stop_loss: 90, take_profit: 120 },
        tradeScanMode: "entry",
        tradePendingOrderType: null,
      }),
    ).toMatchObject({ eligible: false, code: "not_actionable" });

    expect(
      evaluateSetupExpiryEligibility({
        result: { trade_bias: "Lean Sell", pending_order_type: "SELL LIMIT", scan_mode: "entry" },
        tradeScanMode: "entry",
        tradePendingOrderType: "SELL LIMIT",
        tradePendingEntry: null,
        tradePendingSl: 3745,
        tradePendingTp: 3697,
      }),
    ).toMatchObject({ eligible: false, code: "not_actionable" });

    expect(
      evaluateSetupExpiryEligibility({
        result: { trade_bias: "WAIT", pending_order_type: "SELL LIMIT", pending_entry: 3731, pending_stop_loss: 3745, pending_take_profit: 3697 },
      }),
    ).toMatchObject({ eligible: false, code: "not_actionable" });

    expect(
      evaluateSetupExpiryEligibility({
        result: { trade_bias: "Lean Sell", pending_order_type: "SELL LIMIT", pending_entry: 3731, pending_stop_loss: 3745, pending_take_profit: 3697, invalidation_triggered: true },
      }),
    ).toMatchObject({ eligible: false, code: "setup_invalidated" });

    expect(
      evaluateSetupExpiryEligibility({
        result: { scan_mode: "binary", binary_direction: "UP", binary_expiry: "60 mins" },
        tradeScanMode: "binary",
      }),
    ).toEqual({ eligible: true, kind: "binary", pendingOrderType: null });
  });
});
