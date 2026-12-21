import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => () => ({}),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQuery: () => ({ data: undefined, isLoading: false }),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn(),
  };
});

vi.mock("@/lib/topup-sheet", () => ({
  openTopUpSheet: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "u-test" } }),
  useMyProfile: () => ({ data: null }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } },
}));

vi.mock("@/lib/scan.functions", () => ({
  analyzeChart: vi.fn(),
  detectChartMeta: vi.fn(),
  shareTradeToFeed: vi.fn(),
  enqueueScan: vi.fn(),
  runScanJob: vi.fn(),
  getScanJob: vi.fn(),
  getPriorCallForPair: vi.fn(),
  recordPriorOutcome: vi.fn(),
}));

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
vi.mock("@/components/NotifyMeAlert", () => ({
  NotifyMeAlert: () => null,
}));
vi.mock("@/lib/scan-reminder-client", () => ({
  resolveScanReminderState: () => ({ state: "hidden" }),
  useScanReminderController: () => ({
    permission: "granted",
    localDenied: false,
    getRow: () => null,
    isBusy: () => false,
    getError: () => null,
    activate: vi.fn(),
    cancel: vi.fn(),
  }),
  getReminderPlatformNotice: () => null,
}));

import {
  applyOpenPositionAwarenessContract,
  buildMarketOpportunityAssessment,
  isOpenPositionAdvisoryResult,
} from "@/lib/open-position-detection";
import {
  buildCustomerAccountAutomationSummary,
  cleanResultString,
  reconcilePendingExpiryCopy,
  resolveActualStopDistance,
  resolveExecutionPresentationSummary,
  sanitizeAdvisoryCopy,
  sanitizeMisleadingStopFloorCopy,
} from "@/lib/result-display";
import { collectExtraFields } from "@/lib/scan-field-map";
import { ScanResultView } from "@/routes/scan";

function dec21WithheldNewEntryFixture(): Record<string, any> {
  return {
    detected_pair: "XAUUSD",
    detected_timeframe: "H1",
    trade_bias: "WAIT",
    score: 80,
    confidence_pct: 80,
    gates_passed: 5,
    gates_total: 5,
    gates: {
      trend_ema_sync: { passed: true, detail: "Bullish alignment" },
      liquidity_sweep: { passed: true, detail: "Sweep confirmed" },
      candle_displacement: { passed: true, detail: "Strong impulse" },
      premium_discount: { passed: true, detail: "Discount bounce" },
      correlation_sync: { passed: true, detail: "DXY weak" },
    },
    active_model: "Model A — Liquidity Sweep",
    open_position_detected: true,
    execution_authorized: false,
    execution_status: "existing_position_hold",
    chart_detection_status: "confirmed",
    detected_position: {
      status: "confirmed",
      direction: "Buy",
      entry: 3651.82,
      sl: 3633,
      tp: 3713,
      lot_size: 0.06,
      floating_pnl: -43.14,
      floating_pnl_currency: "USD",
      advisory_message:
        "You already hold a Buy on XAUUSD (0.06 lots at 3651.82). Use 'I'm already in a trade' to manage it, remove the platform lines and re-scan, or switch to Additional Entry to evaluate stacking explicitly.",
    },
    detected_positions: [
      {
        status: "confirmed",
        direction: "Buy",
        entry: 3651.82,
        sl: 3633,
        tp: 3713,
        lot_size: 0.06,
        floating_pnl: -43.14,
        floating_pnl_currency: "USD",
      },
    ],
    no_entry_reason:
      "You already hold a Buy on XAUUSD (0.06 lots at 3651.82). Use 'I'm already in a trade' to manage it, remove the platform lines and re-scan, or switch to Additional Entry to evaluate stacking explicitly.",
    market_opportunity: {
      bias: "Buy",
      order_type: "null",
      score: 80,
      confidence_pct: 80,
      gates_passed: 5,
      gates_total: 5,
      alignment: "aligned",
      alignment_explanation:
        "Market analysis favors Buy (5/5 gates), aligning with your existing Buy position — executing another order adds same-direction stacking risk.",
    },
    account_automation: {
      balance: "$5,000",
      account_type: "Prop Firm",
      active_phase: "Phase 1",
      drawdown_pct: 1.2,
      buffer_remaining: "$380",
      daily_losses_used: "0 closed losses today",
    },
    scan_audit: {
      prompt_version: "v39.0",
      safety_check_reason: "internal_only_audit",
    },
  };
}

function dec21AdditionalEntryFixture(): Record<string, any> {
  return {
    detected_pair: "XAUUSD",
    detected_timeframe: "H1",
    trade_bias: "PENDING ORDER",
    pending_order_type: "BUY LIMIT",
    pending_entry: 3630.0,
    pending_stop_loss: 3617.5,
    pending_take_profit: 3713.0,
    entry: 3630.0,
    stop_loss: 3617.5,
    take_profit: 3713.0,
    tp1: 3673.0,
    tp2: 3713.0,
    risk_reward_ratio: 6.64,
    score: 70,
    confidence_pct: 70,
    gates_passed: 4,
    gates_total: 5,
    gates: {
      trend_ema_sync: { passed: true, detail: "Stop adjusted to 25.0 points H1 floor for protection." },
      liquidity_sweep: { passed: true, detail: "Clean sweep below Asian low." },
      candle_displacement: { passed: true, detail: "Bullish engulfing." },
      premium_discount: { passed: true, detail: "Discount pullback zone." },
      correlation_sync: { passed: false, detail: "DXY flat." },
    },
    request_context: "additional_entry",
    execution_authorized: true,
    execution_status: "additional_entry_authorized",
    lot_sizing_mode: "automatic",
    suggested_lot_size: 0.1,
    pending_lot_size: 0.1,
    pending_note:
      "Price at scan 3644.63; order is 14.63 points (0.5x average range) from price. Valid until 15:25 WAT (120 minutes).",
    signal_reasoning:
      "SL 3617.50 (25.0 floor) gives room under structural low; Stop placed beyond H1 floor of 25.0 points.",
    risk_assessment: "Manage total open exposure across stacked gold trades.",
    next_scan_suggestion: "Re-check on the 14:25 WAT candle close if unfilled.",
    additional_entry_context: {
      has_verified_position_context: true,
      exposure_summary: "Verified 0.06 lots Buy already open at 3651.82; combined Buy exposure evaluated.",
    },
    account_automation: {
      balance: "$5,000",
      account_type: "Prop Firm",
      active_phase: "Phase 1",
      daily_losses_used: "0 closed losses today",
    },
    throttle: { active: false },
    scan_audit: {
      prompt_version: "v39.0",
      safety_check_reason: "internal_stop_min=8",
    },
  };
}

describe("INT-04B-2 scan presentation & instruction consistency", () => {
  it("sanitizes placeholder strings in Market Opportunity Assessment (including pre-computed historical values)", () => {
    expect(cleanResultString("null")).toBeNull();
    expect(cleanResultString("None")).toBeNull();
    expect(cleanResultString("n/a")).toBeNull();
    expect(cleanResultString("undefined")).toBeNull();

    const fromRaw = buildMarketOpportunityAssessment({
      parsed: {
        trade_bias: "Buy",
        pending_order_type: "null",
        entry_order_type: "none",
        gates_passed: 5,
        gates_total: 5,
      },
      pair: "XAUUSD",
      existingDirections: ["Buy"],
    });
    expect(fromRaw.order_type).toBeNull();
    expect(fromRaw.bias).toBe("Buy");

    const fromHistoricalPrior = buildMarketOpportunityAssessment({
      parsed: {
        trade_bias: "WAIT",
        market_opportunity: {
          bias: "Buy",
          order_type: "null",
          gates_passed: 5,
          gates_total: 5,
        },
      },
      pair: "XAUUSD",
      existingDirections: ["Buy"],
    });
    expect(fromHistoricalPrior.order_type).toBeNull();

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "ddaa38e9",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt: "2026-12-21T11:23:00Z",
        userTimeZone: "Africa/Lagos",
        data: dec21WithheldNewEntryFixture() as any,
      }),
    );
    expect(html).not.toContain(">null<");
    expect(html).toContain("Bias: Buy");
    expect(html).toContain("5/5 gates");
  });

  it("removes 'remove the platform lines and re-scan' in new contracts and historical saved advisories", () => {
    const out = applyOpenPositionAwarenessContract(
      {
        trade_bias: "BUY",
        confidence_pct: 80,
        score: 80,
        gates_passed: 5,
        entry: 3655,
        stop_loss: 3633,
        take_profit: 3713,
      },
      {
        requestContext: "new_entry",
        pair: "XAUUSD",
        verifiedChartDetection: {
          status: "confirmed",
          source: "chart_meta",
          positions: [
            {
              status: "confirmed",
              instrument: "XAUUSD",
              direction: "Buy",
              entry: 3651.82,
              current_price: 3643.7,
              sl: 3633,
              tp: 3713,
              lot_size: 0.06,
              floating_pnl: -43.14,
              floating_pnl_currency: "USD",
              label: "buy 0.06",
              reason: "MT5 live BUY tag",
              numeric_verification: {
                status: "verified",
                contract_size: 100,
                contract_spec_source: "standard_metal",
                quote_currency: "USD",
                floating_pnl_currency: "USD",
                quote_to_pnl_rate: 1,
                expected_floating_pnl: -48.72,
                observed_floating_pnl: -43.14,
                discrepancy_amount: 5.58,
                tolerance_amount: 6,
                implied_entry_from_pnl: 3650.89,
                uncertain_fields: [],
                message: null,
              },
            },
          ],
          current_price: 3643.7,
          ignored_pending_orders: [],
          ignored_historical_markers: [],
          reason: null,
          clarification_needed: false,
          verified: true,
          image_sha256: "sha-1",
        },
      },
    );
    expect(out.detectedPosition.advisory_message).not.toMatch(/remove.*platform lines/i);
    expect(out.detectedPosition.advisory_message).toContain("I'm already in a trade");
    expect(out.detectedPosition.advisory_message).toContain("Additional Entry");
    expect(isOpenPositionAdvisoryResult(out.result)).toBe(true);

    expect(
      sanitizeAdvisoryCopy(
        "You already hold a Buy on XAUUSD. Use 'I'm already in a trade' to manage it, remove the platform lines and re-scan, or switch to Additional Entry.",
      ),
    ).toBe(
      "You already hold a Buy on XAUUSD. Use 'I'm already in a trade' to manage it, or switch to Additional Entry.",
    );

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "05d4aa7e",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt: "2026-12-21T11:23:00Z",
        userTimeZone: "Africa/Lagos",
        data: dec21WithheldNewEntryFixture() as any,
      }),
    );
    expect(html.toLowerCase()).not.toContain("remove the platform lines");
    expect(html.toLowerCase()).not.toContain("re-scan");
  });

  it("separates market bias, score/gates, execution authorization, and restriction, distinguishing withheld holds from neutral WAIT", () => {
    const withheldFixture = dec21WithheldNewEntryFixture();
    const withheldSummary = resolveExecutionPresentationSummary(withheldFixture, {
      openPosAdvisory: true,
      actionable: false,
      hasPending: false,
    });
    expect(withheldSummary).toMatchObject({
      topBadgeLabel: "EXECUTION WITHHELD",
      marketDirection: "Buy",
      executionAuthorizationLabel: "Execution Withheld",
      restrictionLabel: "Existing open position detected",
      isWithheldByPosition: true,
    });

    const withheldHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "ddaa38e9",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt: "2026-12-21T11:23:00Z",
        userTimeZone: "Africa/Lagos",
        data: withheldFixture as any,
      }),
    );
    expect(withheldHtml).toContain("EXECUTION WITHHELD");
    expect(withheldHtml).toContain("Market bias: Buy");
    expect(withheldHtml).toContain("80% confidence");
    expect(withheldHtml).toContain("5/5 gates");
    expect(withheldHtml).toContain("Existing open position detected");
    expect(withheldHtml).toContain("distinct from a neutral-market WAIT");
    expect(withheldHtml).not.toContain("Disciplined Verdict");

    // Genuine neutral WAIT remains unchanged as WAIT
    const neutralHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "neutral-wait",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: false,
        scannedAt: "2026-12-21T11:23:00Z",
        userTimeZone: "Africa/Lagos",
        data: {
          trade_bias: "WAIT",
          score: 42,
          confidence_pct: 42,
          gates_passed: 2,
          gates_total: 5,
          no_entry_reason: "Range-bound chop with no clean sweep.",
        } as any,
      }),
    );
    expect(neutralHtml).toContain(">WAIT<");
    expect(neutralHtml).toContain("Disciplined Verdict");
    expect(neutralHtml).not.toContain("EXECUTION WITHHELD");

    // Ordinary executable BUY remains BUY
    const liveBuyHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "live-buy",
        pair: "EURUSD",
        timeframe: "H1",
        isPropFirm: false,
        scannedAt: "2026-12-21T11:23:00Z",
        userTimeZone: "Africa/Lagos",
        data: {
          trade_bias: "BUY",
          score: 82,
          confidence_pct: 82,
          gates_passed: 5,
          gates_total: 5,
          entry: 1.085,
          stop_loss: 1.0825,
          take_profit: 1.09,
          risk_reward_ratio: 2,
        } as any,
      }),
    );
    expect(liveBuyHtml).toContain(">BUY<");
    expect(liveBuyHtml).not.toContain("EXECUTION WITHHELD");
    expect(liveBuyHtml).toContain("25 pips");
  });

  it("reconciles conflicting pending expiry notes using scan-timers.ts without altering check-back timing", () => {
    const addFixture = dec21AdditionalEntryFixture();
    const scannedAt = "2026-12-21T11:25:00Z"; // 12:25 WAT -> H1 Limit = 15:25 WAT (180 minutes)

    const reconciled = reconcilePendingExpiryCopy(addFixture.pending_note, {
      timeframe: "H1",
      orderType: "BUY LIMIT",
      scannedAt,
    });
    expect(reconciled).toContain("Price at scan 3644.63; order is 14.63 points (0.5x average range) from price.");
    expect(reconciled).toContain("180 minutes");
    expect(reconciled).not.toContain("120 minutes");

    // H1 Stop uses authoritative 120 minutes (PENDING_VALID_STOP_MIN.H1)
    const stopReconciled = reconcilePendingExpiryCopy("Valid until 15:25 WAT (90 minutes).", {
      timeframe: "H1",
      orderType: "SELL STOP",
      scannedAt,
    });
    expect(stopReconciled).toContain("120 minutes");
    expect(stopReconciled).not.toContain("90 minutes");

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "17611090",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt,
        userTimeZone: "Africa/Lagos",
        data: addFixture as any,
      }),
    );
    expect(html).toContain("15:25 WAT");
    expect(html).toContain("180 minutes");
    expect(html).not.toContain("120 minutes");
    expect(html).toContain("Re-check on the 14:25 WAT candle close if unfilled.");
  });

  it("suppresses misleading stop-floor compliance claims when actual SL distance is smaller and renders accurate stop distance unit", () => {
    const addFixture = dec21AdditionalEntryFixture();
    const dist = resolveActualStopDistance({
      pair: "XAUUSD",
      pendingType: "BUY LIMIT",
      pendingEntry: 3630.0,
      pendingStopLoss: 3617.5,
    });
    expect(dist).toEqual({
      distance: 12.5,
      priceDistance: 12.5,
      unit: "price points",
      label: "12.5 price points",
    });

    const sanitized = sanitizeMisleadingStopFloorCopy(addFixture.signal_reasoning, dist);
    expect(sanitized).toContain("12.5 price points");
    expect(sanitized).not.toContain("25.0 floor");
    expect(sanitized).not.toContain("floor of 25.0 points");

    // When actual distance truly meets/exceeds 25.0, leave genuine statement untouched
    const sufficientDist = resolveActualStopDistance({
      pair: "XAUUSD",
      pendingType: "BUY LIMIT",
      pendingEntry: 3630.0,
      pendingStopLoss: 3602.0,
    });
    expect(
      sanitizeMisleadingStopFloorCopy("Stop placed beyond H1 floor of 25.0 points.", sufficientDist),
    ).toBe("Stop placed beyond H1 floor of 25.0 points.");

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "fbb41e19",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt: "2026-12-21T11:25:00Z",
        userTimeZone: "Africa/Lagos",
        data: addFixture as any,
      }),
    );
    expect(html).toContain("Stop distance");
    expect(html).toContain("12.5 price points");
    expect(html).not.toContain("25.0 floor");
    // Exact pending levels remain untouched
    expect(html).toContain("3630");
    expect(html).toContain("3617.5");
    expect(html).toContain("3713");
  });

  it("renders account_automation in readable customer language and excludes raw JSON / internal scan_audit", () => {
    const addFixture = dec21AdditionalEntryFixture();
    const summary = buildCustomerAccountAutomationSummary(addFixture);
    expect(summary?.items).toEqual([
      { label: "Account mode", value: "Prop Firm · Phase 1" },
      { label: "Tracked balance", value: "$5,000" },
      { label: "Daily loss log", value: "0 closed losses today" },
      { label: "Loss-streak risk throttle", value: "Inactive (standard sizing)" },
    ]);

    const extras = collectExtraFields(addFixture).map((f) => f.key);
    expect(extras).not.toContain("account_automation");
    expect(extras).not.toContain("scan_audit");
    expect(extras).not.toContain("throttle");

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "17611090",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt: "2026-12-21T11:25:00Z",
        userTimeZone: "Africa/Lagos",
        data: addFixture as any,
      }),
    );
    expect(html).toContain("Account &amp; risk context");
    expect(html).toContain("Prop Firm · Phase 1");
    expect(html).toContain("$5,000");
    expect(html).toContain("0 closed losses today");
    expect(html).not.toContain("daily_losses_used");
    expect(html).not.toContain("internal_stop_min=8");
    expect(html).not.toContain("scan_audit");
    // Underlying internal audit payload remains preserved in memory
    expect(addFixture.scan_audit.prompt_version).toBe("v39.0");
  });
});
