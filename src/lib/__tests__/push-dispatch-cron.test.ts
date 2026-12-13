import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handlePushDispatchRequest } from "@/lib/push-dispatch.server";
import {
  dispatchDueScanAlertsWithStore,
  type ReminderStore,
  type ScanAlertRow,
  type StoredTradeRecord,
} from "@/lib/scan-reminders.server";
import cronWorker, {
  REMINDER_CRON_EXPRESSION,
  REMINDER_DISPATCH_URL,
  runReminderCronTick,
} from "../../../workers/reminder-cron/src/index";

describe("Phase 6B-4: Isolated reminder dispatch & lightweight Cron Worker", () => {
  it("rejects missing, wrong, or unconfigured dispatch secret with HTTP 401", async () => {
    const dispatchSpy = vi.fn();
    const engSpy = vi.fn();
    const paySpy = vi.fn();

    for (const [expected, provided] of [
      ["secret-xyz", null],
      ["secret-xyz", "wrong-secret"],
      ["secret-xyz", "secret-xy"],
      [undefined, "secret-xyz"],
      ["", "secret-xyz"],
    ] as const) {
      const headers = new Headers();
      if (provided !== null) headers.set("x-dispatch-secret", provided);
      const req = new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
        method: "POST",
        headers,
      });
      const res = await handlePushDispatchRequest(req, {
        expectedSecret: () => expected,
        dispatchDueScanAlerts: dispatchSpy,
        campaignForNow: engSpy,
        runEngagementCampaign: engSpy,
        createDefaultRecoveryDeps: paySpy,
        reconcileDuePendingPayments: paySpy,
      });
      expect(res.status).toBe(401);
    }

    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(engSpy).not.toHaveBeenCalled();
    expect(paySpy).not.toHaveBeenCalled();
  });

  it("isolates scope=reminders so neither engagement campaigns nor payment reconciliation execute", async () => {
    const infoLogs: string[] = [];
    const dispatchSpy = vi.fn(async () => ({
      claimed: 3,
      delivered: 2,
      sentRows: 2,
      cancelledRows: 1,
      failedRows: 0,
    }));
    const campaignForNowSpy = vi.fn();
    const runEngagementSpy = vi.fn();
    const createRecoveryDepsSpy = vi.fn();
    const reconcileSpy = vi.fn();

    const req = new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
      method: "POST",
      headers: { "x-dispatch-secret": "top-secret-token" },
    });

    const res = await handlePushDispatchRequest(req, {
      expectedSecret: () => "top-secret-token",
      dispatchDueScanAlerts: dispatchSpy,
      campaignForNow: campaignForNowSpy,
      runEngagementCampaign: runEngagementSpy,
      createDefaultRecoveryDeps: createRecoveryDepsSpy,
      reconcileDuePendingPayments: reconcileSpy,
      logger: {
        info: (msg: string) => infoLogs.push(msg),
        error: vi.fn(),
      },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      scope: "reminders",
      processed: 3,
      delivered: 2,
      alerts: {
        claimed: 3,
        delivered: 2,
        sentRows: 2,
        cancelledRows: 1,
        failedRows: 0,
      },
    });
    expect("engagement" in body).toBe(false);
    expect("paymentReconcile" in body).toBe(false);

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith({ limit: 200 });
    expect(campaignForNowSpy).not.toHaveBeenCalled();
    expect(runEngagementSpy).not.toHaveBeenCalled();
    expect(createRecoveryDepsSpy).not.toHaveBeenCalled();
    expect(reconcileSpy).not.toHaveBeenCalled();

    expect(infoLogs).toHaveLength(1);
    const logged = JSON.parse(infoLogs[0]);
    expect(logged).toEqual({
      event: "push_dispatch_completed",
      scope: "reminders",
      claimed: 3,
      delivered: 2,
      sentRows: 2,
      cancelledRows: 1,
      failedRows: 0,
    });
    expect(infoLogs[0]).not.toContain("top-secret-token");
  });

  it("rejects invalid scope values and returns structured 500 when reminder dispatch throws", async () => {
    const errorLogs: string[] = [];
    const dispatchSpy = vi.fn(async () => {
      throw new Error("supabase_unavailable");
    });

    const badScope = await handlePushDispatchRequest(
      new Request("https://njikotrade.com/api/public/push/dispatch?scope=payments", {
        method: "POST",
        headers: { "x-dispatch-secret": "sec-1" },
      }),
      {
        expectedSecret: () => "sec-1",
        dispatchDueScanAlerts: dispatchSpy,
      },
    );
    expect(badScope.status).toBe(400);
    expect(dispatchSpy).not.toHaveBeenCalled();

    const failRes = await handlePushDispatchRequest(
      new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
        method: "POST",
        headers: { "x-dispatch-secret": "sec-1" },
      }),
      {
        expectedSecret: () => "sec-1",
        dispatchDueScanAlerts: dispatchSpy,
        logger: {
          info: vi.fn(),
          error: (msg: string) => errorLogs.push(msg),
        },
      },
    );
    expect(failRes.status).toBe(500);
    expect(await failRes.json()).toEqual({ error: "dispatch_failed" });
    expect(errorLogs).toHaveLength(1);
    expect(JSON.parse(errorLogs[0])).toEqual({
      event: "push_dispatch_failed",
      scope: "reminders",
      error: "supabase_unavailable",
    });
    expect(errorLogs[0]).not.toContain("sec-1");
  });

  it("preserves default scope=all behavior for backward-compatible full runs", async () => {
    const campaignForNowSpy = vi.fn(() => "morning");
    const runEngagementSpy = vi.fn(async () => ({ sent: 5 }));
    const reconcileSpy = vi.fn(async () => ({ checked: 2 }));

    const res = await handlePushDispatchRequest(
      new Request("https://njikotrade.com/api/public/push/dispatch", {
        method: "POST",
        headers: { "x-dispatch-secret": "sec-2" },
      }),
      {
        expectedSecret: () => "sec-2",
        dispatchDueScanAlerts: async () => ({
          claimed: 1,
          delivered: 1,
          sentRows: 1,
          cancelledRows: 0,
          failedRows: 0,
        }),
        campaignForNow: campaignForNowSpy,
        runEngagementCampaign: runEngagementSpy,
        createDefaultRecoveryDeps: () => ({}),
        reconcileDuePendingPayments: reconcileSpy,
        logger: { info: vi.fn(), error: vi.fn() },
      },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scope).toBe("all");
    expect(body.engagement).toEqual({ sent: 5 });
    expect(body.paymentReconcile).toEqual({ checked: 2 });
  });

  it("prevents duplicate deliveries across overlapping scope=reminders cron dispatches", async () => {
    const alerts: ScanAlertRow[] = [
      {
        id: "overlap-1",
        user_id: "u1",
        trade_id: "t1",
        scan_job_id: "j1",
        pair: "EURUSD",
        timeframe: "M15",
        zone_label: "Check Back",
        note: "Check close",
        remind_at: "2026-12-12T08:00:00.000Z",
        notified_at: null,
        dismissed: false,
        reminder_type: "check_back",
        status: "pending",
        processing_at: null,
        updated_at: "2026-12-12T07:45:00.000Z",
      },
    ];
    const pushCalls: string[] = [];
    const notifications: string[] = [];

    const store: ReminderStore = {
      loadTradeById: async () => null as unknown as StoredTradeRecord | null,
      loadScanJobById: async () => null,
      loadUserTimeZone: async () => "Africa/Lagos",
      findActiveForScan: async () => null,
      findSentForScan: async () => null,
      listRemindersForTrade: async () => [],
      insertOptInReminder: async () => ({ created: false, row: null }),
      cancelForScan: async () => 0,
      cancelForTrade: async () => 0,
      async listDueCandidates({ nowIso }) {
        return alerts
          .filter(
            (a) =>
              !a.dismissed &&
              a.notified_at === null &&
              a.status === "pending" &&
              Date.parse(a.remind_at) <= Date.parse(nowIso),
          )
          .map((a) => ({ ...a }));
      },
      async claimCandidate({ id, expectedStatus, claimIso }) {
        const row = alerts.find(
          (a) => a.id === id && a.status === expectedStatus && !a.dismissed && !a.notified_at,
        );
        if (!row) return null;
        row.status = "processing";
        row.processing_at = claimIso;
        row.updated_at = claimIso;
        return { ...row };
      },
      async loadTradeStates() {
        return {
          t1: {
            id: "t1",
            status: "graded",
            settled_at: null,
            invalidation_triggered: false,
            triggered_at: null,
          },
        };
      },
      async markCancelled() {
        return false;
      },
      async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
        const row = alerts.find(
          (a) => a.id === id && a.status === "processing" && a.processing_at === expectedProcessingAt,
        );
        if (!row) return false;
        row.status = "sent";
        row.notified_at = nowIso;
        row.push_sent_at = pushSentAt ?? null;
        row.processing_at = null;
        return true;
      },
      async markFailed() {
        return false;
      },
      async insertNotification(row) {
        if (!notifications.includes(row.scan_alert_id)) {
          notifications.push(row.scan_alert_id);
        }
      },
      async sendPush(userId, payload) {
        await new Promise((r) => setTimeout(r, 15));
        pushCalls.push(`${userId}:${payload.tag}`);
        return { sent: 1, failed: 0 };
      },
    };

    const makeReq = () =>
      new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
        method: "POST",
        headers: { "x-dispatch-secret": "overlap-secret" },
      });

    const [r1, r2] = await Promise.all([
      handlePushDispatchRequest(makeReq(), {
        expectedSecret: () => "overlap-secret",
        dispatchDueScanAlerts: () =>
          dispatchDueScanAlertsWithStore(store, { now: new Date("2026-12-12T08:01:00.000Z") }),
        logger: { info: vi.fn(), error: vi.fn() },
      }),
      handlePushDispatchRequest(makeReq(), {
        expectedSecret: () => "overlap-secret",
        dispatchDueScanAlerts: () =>
          dispatchDueScanAlertsWithStore(store, { now: new Date("2026-12-12T08:01:00.000Z") }),
        logger: { info: vi.fn(), error: vi.fn() },
      }),
    ]);

    const b1 = await r1.json();
    const b2 = await r2.json();
    expect(b1.delivered + b2.delivered).toBe(1);
    expect(pushCalls).toHaveLength(1);
    expect(notifications).toHaveLength(1);
  });

  it("Cron Worker calls only reminder-scoped dispatch with auth header, logs counts only, and handles failures", async () => {
    const infoLogs: string[] = [];
    const errorLogs: string[] = [];
    const fetchMock = vi.fn(async () => {
      return Response.json({
        scope: "reminders",
        processed: 2,
        delivered: 2,
        alerts: { claimed: 2, delivered: 2, sentRows: 2, cancelledRows: 0, failedRows: 0 },
      });
    });

    const out = await runReminderCronTick(
      { cron: "* * * * *", scheduledTime: 1797062400000 },
      { PUSH_DISPATCH_SECRET: "cron-secret-value" },
      {
        fetchImpl: fetchMock as unknown as typeof fetch,
        logger: { info: (m: string) => infoLogs.push(m), error: (m: string) => errorLogs.push(m) },
      },
    );

    expect(out).toEqual({
      status: 200,
      claimed: 2,
      delivered: 2,
      sentRows: 2,
      cancelledRows: 0,
      failedRows: 0,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      REMINDER_DISPATCH_URL,
      expect.objectContaining({
        method: "POST",
        headers: {
          "x-dispatch-secret": "cron-secret-value",
          "content-type": "application/json",
        },
      }),
    );
    expect(infoLogs).toHaveLength(1);
    expect(JSON.parse(infoLogs[0])).toEqual({
      event: "reminder_cron_completed",
      scope: "reminders",
      cron: "* * * * *",
      scheduledTime: 1797062400000,
      status: 200,
      claimed: 2,
      delivered: 2,
      sentRows: 2,
      cancelledRows: 0,
      failedRows: 0,
    });
    expect(infoLogs[0]).not.toContain("cron-secret-value");

    // Missing secret fails closed cleanly without calling fetch
    await expect(
      runReminderCronTick(
        { cron: "* * * * *", scheduledTime: 1797062400000 },
        { PUSH_DISPATCH_SECRET: "" },
        {
          fetchImpl: fetchMock as unknown as typeof fetch,
          logger: { info: vi.fn(), error: (m: string) => errorLogs.push(m) },
        },
      ),
    ).rejects.toThrow("missing_dispatch_secret");

    // HTTP error cancels response body and throws cleanly
    const cancelSpy = vi.fn(async () => undefined);
    await expect(
      runReminderCronTick(
        { cron: "* * * * *", scheduledTime: 1797062400000 },
        { PUSH_DISPATCH_SECRET: "cron-secret-value" },
        {
          fetchImpl: (async () =>
            ({
              ok: false,
              status: 503,
              body: { cancel: cancelSpy },
            }) as unknown as Response) as typeof fetch,
          logger: { info: vi.fn(), error: (m: string) => errorLogs.push(m) },
        },
      ),
    ).rejects.toThrow("dispatch_http_503");
    expect(cancelSpy).toHaveBeenCalled();
    expect(errorLogs.join("\n")).not.toContain("cron-secret-value");
    expect(typeof cronWorker.scheduled).toBe("function");
    expect(REMINDER_CRON_EXPRESSION).toBe("* * * * *");
  });

  it("verifies local Cron Worker wrangler config holds no secrets and main SSR wrangler config has no cron triggers", () => {
    const repoRoot = path.resolve(__dirname, "../../..");
    const cronWrangler = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "workers/reminder-cron/wrangler.jsonc"), "utf8"),
    );
    const mainWrangler = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "wrangler.jsonc"), "utf8"),
    );

    expect(cronWrangler.name).toBe("njikotrade-reminder-cron");
    expect(cronWrangler.main).toBe("src/index.ts");
    expect(cronWrangler.triggers?.crons).toEqual(["* * * * *", "*/5 * * * *"]);
    expect(cronWrangler.observability?.enabled).toBe(true);
    expect(cronWrangler.observability?.traces?.enabled).toBe(true);
    expect(cronWrangler.vars).toBeUndefined();
    expect(JSON.stringify(cronWrangler)).not.toContain("PUSH_DISPATCH_SECRET");

    // Main NjikoTrade SSR Worker stays untouched and has zero triggers.
    expect(mainWrangler.name).toBe("njikotrade");
    expect(mainWrangler.triggers).toBeUndefined();
  });
});
