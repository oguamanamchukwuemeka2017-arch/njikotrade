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

vi.mock("@/lib/topup-sheet", () => ({ openTopUpSheet: vi.fn() }));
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
vi.mock("@/components/FreeScanResultSection", () => ({ FreeScanResultSection: () => null }));
vi.mock("@/components/SubscriptionPaywallSheet", () => ({ SubscriptionPaywallSheet: () => null }));
vi.mock("@/components/WhatsAppChannelCard", () => ({ WhatsAppChannelCard: () => null }));
vi.mock("@/components/NotifyMeAlert", () => ({ NotifyMeAlert: () => null }));
vi.mock("@/components/ScanTimingCards", () => ({
  BinaryClockCard: () => null,
  CheckBackCard: () => null,
  OtcFeedBanner: () => null,
  PendingValidUntilCard: () => null,
}));
vi.mock("@/components/DynamicScanFields", () => ({ DynamicScanFields: () => null }));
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

import { computeLotSize } from "@/lib/lot-size";
import { PUBLIC_FEED_TRADE_COLUMNS } from "@/lib/feed";
import {
  computeCombinedExposureMetrics,
  type DetectedPositionItem,
} from "@/lib/open-position-detection";
import { reconcilePostNormalizationScanResult } from "@/lib/scan-profile-context";
import { ScanResultView } from "@/routes/scan";

function makeChartPos(overrides: Partial<DetectedPositionItem>): DetectedPositionItem {
  return {
    instrument: "XAUUSD",
    direction: "Buy",
    entry: 3651.82,
    current_price: 3644.63,
    sl: 3633.0,
    tp: 3713.0,
    lot_size: 0.06,
    floating_pnl: -43.14,
    floating_pnl_currency: "USD",
    label: "buy 0.06",
    status: "confirmed",
    reason: "MT5 position tag",
    ...overrides,
  };
}

describe("INT-04B-3 Combined & Sequential Risk Exposure Reporting", () => {
  it("reproduces the exact December 21 XAUUSD sequential BUY LIMIT regression figures", () => {
    const metrics = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({})],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
      configuredRiskPerTradePct: 0.5,
    });

    expect(metrics.contract_size).toBe(100);
    expect(metrics.contract_spec_source).toBe("standard_metal");
    expect(metrics.contract_assumption_note).toContain("standard 100-unit");
    expect(metrics.existing_nominal_risk).toBe(112.92);
    expect(metrics.existing_floating_pnl).toBe(-43.14);
    expect(metrics.remaining_adverse_risk).toBe(69.78);
    expect(metrics.additional_planned_risk).toBe(125);
    expect(metrics.potential_cumulative_loss).toBe(237.92);
    expect(metrics.potential_cumulative_risk_pct).toBeCloseTo(0.92, 2);
    expect(metrics.timing_classification).toBe("sequential_after_stop");
    expect(metrics.pending_order_overlap).toBe(false);
    expect(metrics.sequential_condition_note).toContain("Potentially sequential under orderly execution");
    expect(metrics.risk_scope_distinction_note).toContain("0.5%");
  });

  it("distinguishes simultaneous same-direction stacking and pending-order overlap for BUY LIMIT and SELL LIMIT", () => {
    // BUY LIMIT above existing Buy SL (3640 >= 3633) -> overlaps & simultaneous
    const overlappingBuy = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({})],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3640.0,
      proposedSl: 3627.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(overlappingBuy.timing_classification).toBe("simultaneous_same_direction");
    expect(overlappingBuy.pending_order_overlap).toBe(true);

    // SELL LIMIT above existing Sell SL (3648 > 3645) -> potentially sequential
    const sequentialSell = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [
        makeChartPos({
          direction: "Sell",
          entry: 3630.0,
          sl: 3645.0,
          lot_size: 0.05,
          floating_pnl: -20,
          current_price: 3634.0,
        }),
      ],
      hasVerifiedPositionContext: true,
      proposedDirection: "Sell",
      proposedOrderType: "SELL LIMIT",
      proposedEntry: 3648.0,
      proposedSl: 3658.0,
      proposedLotSize: 0.05,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(sequentialSell.timing_classification).toBe("sequential_after_stop");
    expect(sequentialSell.pending_order_overlap).toBe(false);

    // SELL LIMIT below existing Sell SL (3638 <= 3645) -> overlaps & simultaneous
    const overlappingSell = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [
        makeChartPos({
          direction: "Sell",
          entry: 3630.0,
          sl: 3645.0,
          lot_size: 0.05,
          floating_pnl: -20,
        }),
      ],
      hasVerifiedPositionContext: true,
      proposedDirection: "Sell",
      proposedOrderType: "SELL LIMIT",
      proposedEntry: 3638.0,
      proposedSl: 3648.0,
      proposedLotSize: 0.05,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(overlappingSell.timing_classification).toBe("simultaneous_same_direction");
    expect(overlappingSell.pending_order_overlap).toBe(true);
  });

  it("classifies opposing positions separately and never assumes risk elimination", () => {
    const opposing = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({})],
      hasVerifiedPositionContext: true,
      proposedDirection: "Sell",
      proposedOrderType: "SELL LIMIT",
      proposedEntry: 3665.0,
      proposedSl: 3677.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(opposing.timing_classification).toBe("opposing_direction");
    expect(opposing.pending_order_overlap).toBe(true);
    expect(opposing.potential_cumulative_loss).toBe(237.92);
    expect(opposing.sequential_condition_note).toContain("do NOT eliminate risk");
  });

  it("supports multiple existing positions and prevents double-counting when manual & chart describe the same trade", () => {
    const pos1 = makeChartPos({});
    const pos2 = makeChartPos({
      entry: 3648.0,
      sl: 3633.0,
      lot_size: 0.04,
      floating_pnl: -13.48,
      label: "buy 0.04",
    });
    const multi = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [pos1, pos2],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(multi.positions).toHaveLength(2);
    expect(multi.existing_nominal_risk).toBe(172.92); // 112.92 + (15 * 4 = 60.00)
    expect(multi.existing_floating_pnl).toBe(-56.62); // -43.14 + -13.48
    expect(multi.remaining_adverse_risk).toBe(116.3); // 69.78 + 46.52
    expect(multi.potential_cumulative_loss).toBe(297.92); // 172.92 + 125

    // Manual input + matching confirmed chart detection -> deduplicated into 1 trade (no double count)
    const deduped = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      userPositions: [{ direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713, lot_size: 0.06 }],
      chartPositions: [pos1],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(deduped.positions).toHaveLength(1);
    expect(deduped.existing_nominal_risk).toBe(112.92);
    expect(deduped.existing_floating_pnl).toBe(-43.14);
    expect(deduped.remaining_adverse_risk).toBe(69.78);
    expect(deduped.potential_cumulative_loss).toBe(237.92);
  });

  it("reports missing SL as unknown rather than zero and blocks sequential classification", () => {
    const missingSl = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({ sl: null })],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(missingSl.stop_risk_complete).toBe(false);
    expect(missingSl.existing_nominal_risk).toBeNull();
    expect(missingSl.remaining_adverse_risk).toBeNull();
    expect(missingSl.potential_cumulative_loss).toBeNull();
    expect(missingSl.timing_classification).toBe("simultaneous_same_direction");
    expect(missingSl.calculations_unavailable_reasons.join(" ")).toContain("unknown rather than zero");
  });

  it("marks cash risk unknown for unverified broker CFD contract specs and handles non-USD account currencies", () => {
    const unknownSpec = computeCombinedExposureMetrics({
      pair: "US30",
      chartPositions: [
        makeChartPos({
          instrument: "US30",
          entry: 42500,
          sl: 42400,
          lot_size: 0.1,
          floating_pnl: -20,
        }),
      ],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 42350,
      proposedSl: 42250,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(unknownSpec.contract_spec_source).toBe("unknown_cfd_spec");
    expect(unknownSpec.existing_nominal_risk).toBeNull();
    expect(unknownSpec.additional_planned_risk).toBeNull();
    expect(unknownSpec.potential_cumulative_loss).toBeNull();

    // Non-USD account currency (NGN) on XAUUSD -> cash values in USD, percentages omitted safely
    const ngnAccount = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({})],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 40_000_000,
      accountCurrency: "NGN",
    });
    expect(ngnAccount.risk_currency).toBe("USD");
    expect(ngnAccount.existing_nominal_risk).toBe(112.92);
    expect(ngnAccount.potential_cumulative_loss).toBe(237.92);
    expect(ngnAccount.existing_nominal_risk_pct).toBeNull();
    expect(ngnAccount.potential_cumulative_risk_pct).toBeNull();
    expect(ngnAccount.calculations_unavailable_reasons.join(" ")).toContain("NGN");
  });

  it("handles existing profitable positions and stop losses moved beyond break-even accurately", () => {
    const profitable = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({ current_price: 3660.15, floating_pnl: 50.0 })],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(profitable.existing_nominal_risk).toBe(112.92);
    expect(profitable.remaining_adverse_risk).toBe(162.92);
    expect(profitable.potential_cumulative_loss).toBe(237.92);

    // Stop moved beyond break-even (Buy @ 3651.82, SL moved up to 3660.00, floating +97.08)
    const protectedBe = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [makeChartPos({ sl: 3660.0, current_price: 3668.0, floating_pnl: 97.08 })],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedOrderType: "BUY LIMIT",
      proposedEntry: 3630.0,
      proposedSl: 3617.5,
      proposedLotSize: 0.1,
      accountBalance: 25858,
      accountCurrency: "USD",
    });
    expect(protectedBe.positions[0].stop_beyond_breakeven).toBe(true);
    expect(protectedBe.positions[0].locked_profit_at_sl).toBe(49.08);
    expect(protectedBe.existing_nominal_risk).toBe(0);
    expect(protectedBe.remaining_adverse_risk).toBe(48.0);
    expect(protectedBe.potential_cumulative_loss).toBe(125.0);
  });

  it("reconstructs and renders combined & sequential exposure on saved historical scans without DB changes", () => {
    const historicalSaved: Record<string, any> = {
      detected_pair: "XAUUSD",
      detected_timeframe: "H1",
      trade_bias: "PENDING ORDER",
      pending_order_type: "BUY LIMIT",
      pending_entry: 3630.0,
      pending_stop_loss: 3617.5,
      pending_take_profit: 3713.0,
      lot_sizing_mode: "automatic",
      suggested_lot_size: 0.1,
      pending_lot_size: 0.1,
      score: 70,
      confidence_pct: 70,
      gates_passed: 4,
      gates_total: 5,
      request_context: "additional_entry",
      execution_authorized: true,
      execution_status: "additional_entry_authorized",
      detected_positions: [makeChartPos({})],
      additional_entry_context: {
        existing_positions_count: 1,
        directions: ["Buy"],
        total_open_lots: 0.06,
        same_direction_stacking: true,
        opposite_direction_conflict: false,
        has_unprotected_position: false,
        has_verified_position_context: true,
        exposure_source: "chart_verified",
        exposure_summary: "Verified XAUUSD open exposure: 1 Buy position (0.06 lots).",
        account_scope_note: "Chart-visible positions reflect only what is visible on this screenshot.",
      },
      account_automation: { balance: "$25,858", account_type: "Prop Firm", active_phase: "Phase 1" },
      risk_breakdown: {
        configured_baseline_risk_pct: 0.5,
        effective_risk_pct: 0.5,
        account_currency: "USD",
        actual_planned_cash_risk: 125,
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "17611090",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        scannedAt: "2026-12-21T11:25:00Z",
        userTimeZone: "Africa/Lagos",
        data: historicalSaved as any,
      }),
    );

    expect(html).toContain("112.92 USD");
    expect(html).toContain("-43.14 USD");
    expect(html).toContain("69.78 USD");
    expect(html).toContain("125.00 USD");
    expect(html).toContain("237.92 USD");
    expect(html).toContain("0.92%");
    expect(html).toContain("Potentially sequential");
    expect(html).toContain("standard 100-unit XAU");
  });

  it("preserves Community feed privacy protections and computeLotSize / billing invariance", () => {
    // 1. Community projection excludes private exposure, balances, detected positions & risk metadata
    for (const forbidden of [
      "additional_entry_context",
      "detected_position",
      "detected_positions",
      "risk_assessment",
      "account_automation",
      "suggested_lot_size",
      "floating_pnl",
      "account_balance",
    ]) {
      expect(PUBLIC_FEED_TRADE_COLUMNS).not.toContain(forbidden);
    }

    // 2. Existing computeLotSize formula remains 100% invariant (0.10 lots on $25,858 @ 0.5%)
    const lotRes = computeLotSize({
      pair: "XAUUSD",
      balance: 25858,
      riskPct: 0.5,
      riskProfile: "Balanced",
      isPropFirm: true,
      throttleActive: false,
      accountCurrency: "USD",
      entry: 3630.0,
      stopLoss: 3617.5,
      isSell: false,
    });
    expect(lotRes).toEqual({ lot: 0.1, belowMinimum: false });

    // 3. Reconciler populates combined_exposure while leaving sizing, scoring, gates & billing untouched
    const reconciled: Record<string, any> = reconcilePostNormalizationScanResult(
      {
        detected_pair: "XAUUSD",
        detected_timeframe: "H1",
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3630.0,
        pending_stop_loss: 3617.5,
        pending_take_profit: 3713.0,
        score: 70,
        confidence_pct: 70,
        gates_passed: 4,
        charged_credits: 60,
        refunded_credits: 0,
      } as Record<string, any>,
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        pair: "XAUUSD",
        requestContext: "additional_entry",
        userPositions: [{ direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713, lot_size: 0.06 }],
        verifiedChartDetection: {
          status: "confirmed",
          source: "chart_meta",
          positions: [makeChartPos({})],
          current_price: 3644.63,
          ignored_pending_orders: [],
          ignored_historical_markers: [],
          reason: null,
          clarification_needed: false,
          verified: true,
          image_sha256: "sha-dec21",
        },
        profile: {
          account_type: "prop_firm",
          instrument_type: "Commodities",
          allowed_instruments: null,
          account_size: 25858,
          current_balance: 25858,
          account_currency: "USD",
          risk_per_trade_pct: 0.5,
          effective_risk_pct: 0.5,
          effective_cash_risk: 129.29,
          riskProfile: { requested: "Balanced", applied: "Balanced", autoDowngraded: false, note: null },
          lot_sizing_mode: "automatic",
          user_timezone: "Africa/Lagos",
          auto_post_enabled: false,
          prop_firm_stage: "Phase 1",
          prop_firm_rules: null,
          structuredProfileFields: {},
        },
        suggestedLotSize: 0.1,
        actualPlannedCashRisk: 125,
        closedLossesToday: 0,
        throttleActive: false,
        openPositionsProvided: true,
      },
    );

    expect(reconciled.pending_lot_size).toBe(0.1);
    expect(reconciled.score).toBe(70);
    expect(reconciled.gates_passed).toBe(4);
    expect(reconciled.charged_credits).toBe(60);
    expect(reconciled.refunded_credits).toBe(0);
    expect(reconciled.additional_entry_context?.combined_exposure?.potential_cumulative_loss).toBe(237.92);
    expect(reconciled.additional_entry_context?.combined_exposure?.potential_cumulative_risk_pct).toBe(0.92);
  });
});
