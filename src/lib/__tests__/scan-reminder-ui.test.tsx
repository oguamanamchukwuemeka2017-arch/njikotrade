import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ActiveWatchesList,
  type ActiveWatch,
} from "@/components/ActiveWatches";
import { NotifyMeAlert } from "@/components/NotifyMeAlert";
import {
  BinaryClockCard,
  CheckBackCard,
  ReminderActionControl,
  SetupExpiryCard,
} from "@/components/ScanTimingCards";
import {
  formatReminderLocalTime,
  parseDynamicScanReminders,
  resolveAuthoritativeSetupExpiry,
} from "@/lib/dynamic-scan-reminders";
import {
  resolveScanReminderState,
  selectScanReminderForKind,
  type ClientScanAlertRecord,
} from "@/lib/scan-reminder-client";

const serverFnImpls = new Map<unknown, ReturnType<typeof vi.fn>>();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => () => ({
      useSearch: () => ({}),
      useNavigate: () => vi.fn(),
    }),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (opts: { mutationFn?: (...a: any[]) => any; onSuccess?: () => void }) => ({
    mutate: (arg: any) => {
      void Promise.resolve(opts?.mutationFn?.(arg)).then(() => opts?.onSuccess?.());
    },
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useQuery: () => ({ data: undefined, isLoading: false }),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: (fn: unknown) => {
      const existing = serverFnImpls.get(fn);
      if (existing) return existing;
      const created = vi.fn(async () => ({ ok: true, reminders: [] }));
      serverFnImpls.set(fn, created);
      return created;
    },
  };
});

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "u-test" } }),
  useMyProfile: () => ({ data: { timezone: "WAT", auto_scan_reminders: true } }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn(), getUser: vi.fn() } },
}));

vi.mock("@/lib/topup-sheet", () => ({ openTopUpSheet: vi.fn() }));
vi.mock("@/lib/free-scan", () => ({
  useFreeScanStatus: () => ({ active: false, remaining: 0, used: 0, total: 3, ineligible: false }),
  useScanEntitlement: () => ({ hasPaidEntitlement: true }),
}));
vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));
vi.mock("@/components/FreeScanTrial", () => ({
  FreeScanProgressBanner: () => null,
  FreeTrialPill: () => null,
}));
vi.mock("@/components/FreeScanResultSection", () => ({
  FreeScanResultSection: () => null,
}));
vi.mock("@/components/SubscriptionPaywallSheet", () => ({
  SubscriptionPaywallSheet: () => null,
}));
vi.mock("@/components/WhatsAppChannelCard", () => ({
  WhatsAppChannelCard: () => null,
}));
vi.mock("@/components/DynamicScanFields", () => ({
  DynamicScanFields: () => null,
}));

import { ScanResultView } from "@/routes/scan";

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<any>) => boolean,
): React.ReactElement<any>[] {
  const out: React.ReactElement<any>[] = [];
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) out.push(...findElements(child, predicate));
    return out;
  }
  if (React.isValidElement<Record<string, any>>(node)) {
    if (predicate(node)) out.push(node);
    const props = node.props as Record<string, any> | undefined;
    if (props?.children) out.push(...findElements(props.children, predicate));
  }
  return out;
}

describe("Stage 2 Reminder UI: Check Back & Setup Expiry cards", () => {
  const baseScan = new Date(Date.now() - 30_000);
  const scanIso = baseScan.toISOString();

  it("renders independent Check Back and Setup Expiry bells inside ScanResultView when explicit future times exist", () => {
    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "t-both",
        scanJobId: "job-both",
        pair: "GBPUSD",
        timeframe: "M15",
        scannedAt: scanIso,
        userTimeZone: "Africa/Lagos",
        autoScanReminders: true,
        isPropFirm: false,
        data: {
          score: 80,
          confidence_pct: 80,
          trade_bias: "PENDING · BUY LIMIT",
          pending_order_type: "BUY LIMIT",
          pending_entry: 1.265,
          pending_stop_loss: 1.262,
          pending_take_profit: 1.272,
          alerts: { next_check: "Check in 30 minutes" },
          pending_order: { trigger_condition: "Cancel if unfilled within 2 hours" },
        } as any,
      }),
    );

    expect(html).toContain("Check back");
    expect(html).toContain("Setup expiry");
    expect(html).toContain("Notify me for check_back");
    expect(html).toContain("Notify me for setup_expiry");
    expect(html).toContain("never triggers an automatic scan or trade");
    expect(html).toContain("reassess before acting");
  });

  it("enables Setup Expiry Notify me on Lean Sell + SELL LIMIT using Option 3A deterministic pendingValidUntil clock", () => {
    const futureScanIso = new Date(Date.now() - 2 * 60_000).toISOString();
    const expectedUntil = resolveAuthoritativeSetupExpiry({
      isBinary: false,
      scannedAt: futureScanIso,
      timeframe: "H1",
      orderType: "SELL LIMIT",
      userTimeZone: "Africa/Lagos",
    })!;
    const expectedClock = formatReminderLocalTime(expectedUntil.remindAt, "Africa/Lagos")!;

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        pair: "XAUUSD",
        timeframe: "H1",
        tradeId: "t-lean-sell-ui",
        scanJobId: "job-lean-sell-ui",
        scannedAt: futureScanIso,
        userTimeZone: "Africa/Lagos",
        autoScanReminders: true,
        isPropFirm: false,
        sample: false,
        onUpgrade: vi.fn(),
        data: {
          trade_bias: "Lean Sell",
          score: 65,
          confidence_pct: 65,
          risk_reward_ratio: 2.4,
          binary_direction: "Sell",
          pending_order_type: "SELL LIMIT",
          pending_entry: 3731,
          pending_stop_loss: 3745,
          pending_take_profit: 3697,
          next_scan_suggestion: "Check in 120 minutes",
          execution: { expiry_suggestion: "Valid for 310 minutes" },
        } as any,
      }),
    );

    expect(html).toContain("SELL LIMIT");
    expect(html).toContain(`Valid until ${expectedClock}`);
    expect(html).toContain("Notify me for check_back");
    expect(html).toContain("Notify me for setup_expiry");
    expect(html).not.toContain("Setup expiry reminders apply only to valid pending");
  });

  it("enables Check Back Notify me on missing_prices_only holds with explicit future schedule and hides misleading fallback clocks when absent", () => {
    const futureScanIso = new Date(Date.now() - 60_000).toISOString();
    const withScheduleHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        pair: "XAUUSD",
        timeframe: "H1",
        tradeId: "t-missing-cb",
        scanJobId: "job-missing-cb",
        scannedAt: futureScanIso,
        userTimeZone: "Africa/Lagos",
        autoScanReminders: true,
        isPropFirm: false,
        sample: false,
        onUpgrade: vi.fn(),
        data: {
          trade_bias: "WAIT",
          score: 55,
          confidence_pct: 45,
          invalidation_triggered: true,
          invalidation_reason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
          hard_block_triggered: true,
          reminder_safety_hold: "missing_prices_only",
          next_scan_suggestion: "Check in 60 minutes",
        } as any,
      }),
    );
    expect(withScheduleHtml).toContain("Notify me for check_back");
    expect(withScheduleHtml).not.toContain("Notify me for setup_expiry");

    const withoutScheduleHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        pair: "XAUUSD",
        timeframe: "H1",
        tradeId: "t-missing-nocb",
        scanJobId: "job-missing-nocb",
        scannedAt: futureScanIso,
        userTimeZone: "Africa/Lagos",
        autoScanReminders: true,
        isPropFirm: false,
        sample: false,
        onUpgrade: vi.fn(),
        data: {
          trade_bias: "WAIT",
          score: 55,
          confidence_pct: 45,
          invalidation_triggered: true,
          invalidation_reason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
          hard_block_triggered: true,
          reminder_safety_hold: "missing_prices_only",
          next_scan_suggestion: null,
        } as any,
      }),
    );
    expect(withoutScheduleHtml).toContain("Check back");
    expect(withoutScheduleHtml).toContain("Unavailable");
    expect(withoutScheduleHtml).not.toContain("Check back at ");
    expect(withoutScheduleHtml).not.toContain("Notify me for check_back");
  });

  it("shows qualitative Check Back guidance and disables notification activation when no explicit time exists", () => {
    const parsed = parseDynamicScanReminders(
      {
        trade_bias: "WAIT",
        next_scan_suggestion: "Wait for a 15m candle close above resistance before entering.",
      },
      { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
    );
    expect(parsed.check_back).toBeNull();

    const html = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: null,
        qualitativeNote: "Wait for a 15m candle close above resistance before entering.",
        reminderControl: resolveScanReminderState({
          serverRow: null,
          parsedReminder: null,
        }),
        showControls: true,
      }),
    );

    expect(html).toContain("Wait for a 15m candle close above resistance before entering.");
    expect(html).toContain("Unavailable");
    expect(html).toContain("No explicit future time was provided");
    expect(html).not.toContain('aria-label="Notify me for check_back"');
  });

  it("invokes independent check_back and setup_expiry handlers without cross-triggering", () => {
    const parsed = parseDynamicScanReminders(
      {
        trade_bias: "PENDING · BUY LIMIT",
        pending_order_type: "BUY LIMIT",
        alerts: { next_check: "Check in 30 minutes" },
        execution: { expiry_suggestion: "Valid for 90 minutes" },
      },
      { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
    );
    const onActivateCb = vi.fn();
    const onActivateSe = vi.fn();

    const cbActionTree = ReminderActionControl({
      control: resolveScanReminderState({
        serverRow: null,
        parsedReminder: parsed.check_back,
      }),
      kindLabel: "check_back",
      showControls: true,
      onActivate: onActivateCb,
    });
    const seActionTree = ReminderActionControl({
      control: resolveScanReminderState({
        serverRow: null,
        parsedReminder: parsed.setup_expiry,
      }),
      kindLabel: "setup_expiry",
      showControls: true,
      onActivate: onActivateSe,
    });

    const cbBtn = findElements(
      cbActionTree,
      (el) => el.props?.["aria-label"] === "Notify me for check_back",
    )[0];
    cbBtn.props.onClick();
    expect(onActivateCb).toHaveBeenCalledTimes(1);
    expect(onActivateSe).not.toHaveBeenCalled();

    const seBtn = findElements(
      seActionTree,
      (el) => el.props?.["aria-label"] === "Notify me for setup_expiry",
    )[0];
    seBtn.props.onClick();
    expect(onActivateSe).toHaveBeenCalledTimes(1);
  });

  it("renders all explicit reminder states for reload restoration, cancel, permission denial, and scheduling failures", () => {
    const futureRemindAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const parsed = parseDynamicScanReminders(
      { next_scan_suggestion: "Check in 30 minutes" },
      { scannedAt: scanIso, userTimeZone: "Africa/Lagos" },
    );

    const activeRow: ClientScanAlertRecord = {
      id: "a-active",
      user_id: "u-test",
      trade_id: "t1",
      scan_job_id: "job-1",
      pair: "XAUUSD",
      timeframe: "H1",
      zone_label: "Check Back",
      note: "Check level",
      remind_at: futureRemindAt,
      notified_at: null,
      dismissed: false,
      reminder_type: "check_back",
      status: "pending",
      updated_at: scanIso,
    };

    const setHtml = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: parsed.check_back,
        reminderControl: resolveScanReminderState({
          serverRow: activeRow,
          parsedReminder: parsed.check_back,
        }),
        showControls: true,
        onCancel: vi.fn(),
      }),
    );
    expect(setHtml).toContain("Reminder set");
    expect(setHtml).toContain("Cancel");

    const deliveredHtml = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: parsed.check_back,
        reminderControl: resolveScanReminderState({
          serverRow: { ...activeRow, status: "sent", notified_at: new Date().toISOString() },
          parsedReminder: parsed.check_back,
        }),
        showControls: true,
      }),
    );
    expect(deliveredHtml).toContain("Delivered");

    const cancelledHtml = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: parsed.check_back,
        reminderControl: resolveScanReminderState({
          serverRow: { ...activeRow, status: "cancelled", dismissed: true },
          parsedReminder: parsed.check_back,
        }),
        showControls: true,
        onActivate: vi.fn(),
      }),
    );
    expect(cancelledHtml).toContain("Cancelled");
    expect(cancelledHtml).toContain("Notify me");

    const deniedHtml = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: parsed.check_back,
        reminderControl: resolveScanReminderState({
          serverRow: null,
          parsedReminder: parsed.check_back,
          permission: "denied",
        }),
        showControls: true,
      }),
    );
    expect(deniedHtml).toContain("Permission denied");
    expect(deniedHtml).not.toContain("Reminder set");

    const errHtml = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: parsed.check_back,
        reminderControl: resolveScanReminderState({
          serverRow: null,
          parsedReminder: parsed.check_back,
          localError: "Trade already closed",
        }),
        showControls: true,
      }),
    );
    expect(errHtml).toContain("Unavailable");
    expect(errHtml).toContain("Trade already closed");
    expect(errHtml).not.toContain("Reminder set");

    const pausedHtml = renderToStaticMarkup(
      React.createElement(CheckBackCard, {
        parsedReminder: parsed.check_back,
        reminderControl: resolveScanReminderState({
          serverRow: null,
          parsedReminder: parsed.check_back,
          masterEnabled: false,
        }),
        showControls: true,
      }),
    );
    expect(pausedHtml).toContain("Scan reminder notifications are paused in Settings.");
  });

  it("isolates multiple scans on the same trade via scan_job_id", () => {
    const reminders: ClientScanAlertRecord[] = [
      {
        id: "r1",
        user_id: "u1",
        trade_id: "t-shared",
        scan_job_id: "job-1",
        pair: "EURUSD",
        timeframe: "M15",
        zone_label: "Check Back",
        note: "Job 1 check",
        remind_at: new Date(Date.now() + 20 * 60_000).toISOString(),
        notified_at: null,
        dismissed: false,
        reminder_type: "check_back",
        status: "pending",
        updated_at: scanIso,
      },
      {
        id: "r2",
        user_id: "u1",
        trade_id: "t-shared",
        scan_job_id: "job-2",
        pair: "EURUSD",
        timeframe: "M15",
        zone_label: "Check Back",
        note: "Job 2 cancelled",
        remind_at: new Date(Date.now() + 45 * 60_000).toISOString(),
        notified_at: null,
        dismissed: true,
        reminder_type: "check_back",
        status: "cancelled",
        updated_at: scanIso,
      },
    ];

    expect(selectScanReminderForKind(reminders, "check_back", "job-1")?.id).toBe("r1");
    expect(selectScanReminderForKind(reminders, "check_back", "job-2")?.id).toBe("r2");
    expect(selectScanReminderForKind(reminders, "check_back", null)).toBeNull();
  });

  it("keeps SetupExpiryCard expired UI and BinaryClockCard countdown functional while blocking expired activation", () => {
    const expiredControl = resolveScanReminderState({
      serverRow: null,
      parsedReminder: {
        kind: "setup_expiry",
        remindAt: new Date(Date.now() - 60_000),
        remindAtIso: new Date(Date.now() - 60_000).toISOString(),
        sourceField: "execution.expiry_suggestion",
        sourceText: "Valid for 1 minute",
        timeZone: "Africa/Lagos",
        resolution: "duration",
        durationMinutes: 1,
      },
    });
    expect(expiredControl.state).toBe("unavailable");

    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(SetupExpiryCard, {
          until: new Date(Date.now() - 60_000),
          parsedReminder: null,
          reminderControl: expiredControl,
          showControls: true,
        }),
        React.createElement(BinaryClockCard, {
          placeAt: new Date(Date.now() + 30_000),
          expiresAt: new Date(Date.now() + 180_000),
        }),
      ),
    );

    expect(html).toContain("EXPIRED - cancel this order on your platform and scan again");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Binary clock");
    expect(html).toContain("Candle opens in");
  });

  it("renders ActiveWatchesList with Check Back, Setup Expiry, and Manual Watch labels & per-row cancellation", () => {
    const future = new Date(Date.now() + 30 * 60_000).toISOString();
    const watches: ActiveWatch[] = [
      {
        id: "w-cb",
        trade_id: "t1",
        scan_job_id: "job-111111",
        reminder_type: "check_back",
        pair: "XAUUSD",
        timeframe: "M15",
        zone_label: "Check Back",
        note: "Re-check on close",
        remind_at: future,
        created_at: scanIso,
      },
      {
        id: "w-se",
        trade_id: "t1",
        scan_job_id: "job-111111",
        reminder_type: "setup_expiry",
        pair: "XAUUSD",
        timeframe: "M15",
        zone_label: "BUY LIMIT expiry",
        note: "Order validity cutoff",
        remind_at: future,
        created_at: scanIso,
      },
      {
        id: "w-man",
        trade_id: null,
        scan_job_id: null,
        reminder_type: "manual",
        pair: "EURUSD",
        timeframe: "H1",
        zone_label: "1.0850 - 1.0860",
        note: null,
        remind_at: future,
        created_at: scanIso,
      },
    ];
    const html = renderToStaticMarkup(
      React.createElement(ActiveWatchesList, {
        watches,
        timeZone: "Africa/Lagos",
        onCancel: vi.fn(),
      }),
    );
    expect(html).toContain("Check Back");
    expect(html).toContain("Setup Expiry");
    expect(html).toContain("Manual Watch");
    expect(html).toContain("(Africa/Lagos)");
    expect(html).toContain("XAUUSD · M15");
    expect(html).toContain("EURUSD · H1");
    expect(html).toContain("#job-11");

    const onCancel = vi.fn();
    const tree = ActiveWatchesList({ watches, onCancel });
    const cancelBtns = findElements(
      tree,
      (el) => el.props?.["aria-label"] === "Cancel Check Back for XAUUSD",
    );
    expect(cancelBtns).toHaveLength(1);
    cancelBtns[0].props.onClick();
    expect(onCancel).toHaveBeenCalledWith(watches[0]);
  });

  it("preserves manual NotifyMeAlert wording and ensures Stage 2 wiring passes only scan identity to Stage 1 backend", () => {
    const manualHtml = renderToStaticMarkup(
      React.createElement(NotifyMeAlert, {
        pair: "EURUSD",
        timeframe: "H1",
        tradeId: "t1",
        zones: ["1.0850"],
        disabled: true,
      }),
    );
    expect(manualHtml).toContain("Key levels to watch");
    expect(manualHtml).toContain("🔔 Notify Me");

    const repoRoot = path.resolve(__dirname, "../../..");
    const settingsSrc = fs.readFileSync(path.join(repoRoot, "src/routes/settings.tsx"), "utf8");
    const scanSrc = fs.readFileSync(path.join(repoRoot, "src/routes/scan.tsx"), "utf8");
    const clientSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/scan-reminder-client.ts"),
      "utf8",
    );

    expect(settingsSrc).not.toContain("Auto scan reminders");
    expect(settingsSrc).toContain("auto_scan_reminders");
    expect(settingsSrc).toContain("Scan reminder notifications");
    expect(scanSrc).toContain("getSavedScanForView");
    expect(scanSrc).toContain("scanJobId");
    expect(clientSrc).toContain("activateScanReminder");
    expect(clientSrc).toContain("cancelScanReminder");
    expect(clientSrc).toContain("getScanRemindersForTrade");
    const activateCall = clientSrc.match(/activateFn\(\{[\s\S]*?\}\)/)?.[0] ?? "";
    expect(activateCall).toContain("trade_id:");
    expect(activateCall).toContain("scan_job_id:");
    expect(activateCall).toContain("reminder_type:");
    expect(activateCall).not.toContain("remind_at");
  });
});
