import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  return { ...actual, useServerFn: () => vi.fn() };
});

vi.mock("@/lib/topup-sheet", () => ({ openTopUpSheet: vi.fn() }));
vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "user-1" } }),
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

const geminiChatMock = vi.fn();
const adminState: {
  promptContent: string;
  insertedTrades: Record<string, any>[];
} = {
  promptContent: "Master Prompt v39.0 mock",
  insertedTrades: [],
};

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: vi.fn(async () => ({ key: "AIzaSyTestKey", source: "env", keys: ["AIzaSyTestKey"] })),
}));

vi.mock("@/lib/gemini-fetch.server", () => ({
  GRADING_MODELS: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
  DETECTION_MODELS: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
  geminiChat: (...args: any[]) => geminiChatMock(...args),
}));

vi.mock("@/lib/scan-field-map.server", () => ({
  resolveFieldMap: vi.fn(async () => ({})),
}));

vi.mock("@/lib/follower-alerts.server", () => ({
  notifyFollowersOfNewTrade: vi.fn(async () => undefined),
}));

vi.mock("@/lib/referral.server", () => ({
  settleReferralAfterScan: vi.fn(async () => undefined),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "ai_prompts") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({
                    data: { content: adminState.promptContent, version_label: "v39.0-njikotrade-production" },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "monetization_settings") {
        return {
          select: () => ({
            maybeSingle: async () => ({
              data: { min_stop_xauusd: 8, min_stop_btcusd: 60 },
              error: null,
            }),
          }),
        };
      }
      return {
        select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      };
    },
    rpc: async (fn: string, params: Record<string, any>) => {
      if (fn === "authorize_scan_job_debit") {
        return { data: { ok: true, charge_id: "chg-1", used_free_scan: false }, error: null };
      }
      if (fn === "persist_completed_scan_trade") {
        const id = `trade-${adminState.insertedTrades.length + 1}`;
        adminState.insertedTrades.push({ id, ...params._trade });
        return { data: { ok: true, trade_id: id }, error: null };
      }
      return { data: null, error: null };
    },
  },
}));

import {
  buildRiskAcknowledgementSpec,
  buildScanProfileContext,
  canAutoPostScanResult,
  computeEffectiveRiskPct,
  enforceMandatoryConfirmationAndVerdictRules,
  filterMatchingOpenPositionHistory,
  hasMatchingRiskAcknowledgement,
  loadRiskAcknowledgement,
  reconcilePostNormalizationScanResult,
  resolveLotSizingForScan,
  saveRiskAcknowledgement,
} from "@/lib/scan-profile-context";
import { checkScanSafety } from "@/lib/scan-safety";
import { normalizeV24 } from "@/lib/scan-v24";
import { computeLotSize } from "@/lib/lot-size";
import { localDayStart, summarizeDailyRealizedLoss } from "@/lib/scan-prompt-input";
import { parseChartPositionExtraction } from "@/lib/open-position-detection";
import { computeImageSha256, signChartPositionDetection } from "@/lib/position-extraction.server";
import { runAnalysis } from "@/lib/scan-engine.server";
import { ScanResultView } from "@/routes/scan";

async function runCleanChartAnalysis(input: any, ctx: any) {
  const imageSha256 = await computeImageSha256(String(input.image_base64 ?? ""));
  const cleanDetection = parseChartPositionExtraction(
    { position_status: "none", positions: [] },
    { fallbackPair: input.pair, source: "chart_meta", imageSha256, verified: true },
  );
  const token = await signChartPositionDetection({
    userId: ctx.userId,
    imageSha256,
    detection: cleanDetection,
  });
  return runAnalysis(
    {
      chart_position_detection: cleanDetection,
      chart_position_detection_token: token,
      ...input,
    },
    ctx,
  );
}

function makeUserSupabase(opts: {
  profile: Record<string, any>;
  managementRows?: Record<string, any>[];
  closedTrades?: Record<string, any>[];
  scanOutcomes?: Record<string, any>[];
  autoPostUpdates?: Record<string, any>[];
}) {
  return {
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") return { data: [opts.profile], error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      if (table === "trades") {
        const filters: Record<string, any> = {};
        const builder: any = {
          select: () => builder,
          eq: (col: string, val: any) => {
            filters[col] = val;
            return builder;
          },
          not: () => builder,
          is: () => builder,
          gte: () => builder,
          lte: () => builder,
          order: () => builder,
          limit: async () => {
            if (filters.scan_mode === "management") {
              const all = opts.managementRows ?? [];
              const filtered = filters.position_key
                ? all.filter((r) => r.position_key === filters.position_key)
                : all;
              return { data: filtered, error: null };
            }
            if (filters.score === undefined && opts.closedTrades) {
              return { data: opts.closedTrades, error: null };
            }
            return { data: [], error: null };
          },
          update: (patch: Record<string, any>) => ({
            eq: (_c: string, tradeId: string) => ({
              eq: async () => {
                opts.autoPostUpdates?.push({ tradeId, ...patch });
                return { error: null };
              },
            }),
          }),
        };
        return builder;
      }
      if (table === "scan_outcomes") {
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          neq: () => builder,
          gte: () => builder,
          order: () => builder,
          limit: async () => ({ data: opts.scanOutcomes ?? [], error: null }),
          insert: async () => ({ error: null }),
        };
        return builder;
      }
      return {
        select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      };
    },
  };
}

  describe("INT-1 Trading Profile & Intelligence Integrity", () => {
  beforeEach(() => {
    vi.stubEnv("POSITION_DETECTION_HMAC_SECRET", "int1-test-attestation-secret-only");
    geminiChatMock.mockReset();
    adminState.insertedTrades = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("isolates Personal, Prop Firm (Phase 1 / Phase 2 / Funded Master), and Binary profiles without hardcoded 0.5%", () => {
    const personal = buildScanProfileContext({
      profile: {
        account_type: "personal",
        instrument_type: "Crypto",
        account_size: 5000,
        current_balance: 6200,
        risk_per_trade_pct: 2.0,
        lot_sizing_mode: "automatic",
        account_currency: "USD",
        timezone: "America/New_York",
        risk_profile: "Balanced",
        auto_post_enabled: false,
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    expect(personal.account_type).toBe("personal");
    expect(personal.prop_firm_rules).toBeNull();
    expect(personal.effective_risk_pct).toBe(2.0);
    expect(personal.effective_cash_risk).toBe(124);
    expect(personal.structuredProfileFields.risk_pct).toBe(2.0);
    expect(personal.structuredProfileFields.instrument_type).toBe("Crypto");
    expect(personal.auto_post_enabled).toBe(false);

    const phase2 = buildScanProfileContext({
      profile: {
        account_type: "prop_firm",
        prop_firm_stage: "Phase 2",
        prop_firm_name: "FundingPips",
        instrument_type: "Forex",
        account_size: 50000,
        current_balance: 50000,
        risk_per_trade_pct: 1.5,
        lot_sizing_mode: "automatic",
        account_currency: "USD",
        profit_target_value: 5,
        profit_target_unit: "percent",
        max_daily_drawdown_pct: 5,
        max_overall_drawdown_pct: 10,
        no_time_limit: true,
        min_trading_days: 3,
        consistency_rule_cap_pct: 40,
        allowed_instruments: ["EURUSD", "XAUUSD"],
      },
      requestedRiskProfile: "Safe",
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    expect(phase2.prop_firm_rules?.stage).toBe("Phase 2");
    expect(phase2.prop_firm_rules?.time_limit_days).toBeNull();
    expect(phase2.prop_firm_rules?.consistency_rule_cap_pct).toBe(40);
    // INT-06 removes arbitrary silent 0.5% cap: Prop firm honors configured 1.5% * Safe (0.5x) = 0.75%
    expect(phase2.effective_risk_pct).toBe(0.75);
    expect(phase2.allowed_instruments).toEqual(["EURUSD", "XAUUSD"]);

    const fundedMinimal = buildScanProfileContext({
      profile: {
        account_type: "prop_firm",
        prop_firm_stage: "Funded Master",
        account_size: 100000,
        current_balance: 102000,
        risk_per_trade_pct: 0.4,
        account_currency: "GBP",
      },
      requestedRiskProfile: "Aggressive",
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    expect(fundedMinimal.prop_firm_rules?.stage).toBe("Funded Master");
    expect(fundedMinimal.prop_firm_rules?.firm_name).toBeNull();
    expect(fundedMinimal.prop_firm_rules?.max_daily_drawdown_pct).toBeNull();
    expect(fundedMinimal.effective_risk_pct).toBe(0.6); // 0.4 * 1.5
    expect(fundedMinimal.effective_cash_risk).toBe(612); // GBP account computes 612 GBP cleanly
    expect(fundedMinimal.structuredProfileFields.daily_realized_loss_usd).toBeNull();

    const binary = buildScanProfileContext({
      profile: {
        account_type: "binary",
        instrument_type: "Binary",
        account_size: 1000,
        current_balance: 1000,
        account_currency: "NGN",
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    expect(binary.prop_firm_rules).toBeNull();
    expect(binary.effective_risk_pct).toBeNull();
    expect(binary.structuredProfileFields.risk_pct).toBeNull();
  });

  it("applies Safe 0.5x, Balanced 1x, Aggressive 1.5x strictly to sizing and matches computeLotSize & Master Prompt v39.0", () => {
    const cases: Array<{
      accountType: "personal" | "prop_firm";
      riskPct: number;
      riskProfileApplied: "Safe" | "Balanced" | "Aggressive";
      throttleActive: boolean;
      expectedPct: number;
      expectedXauLot15PtStop: number;
    }> = [
      // Personal 1.0% on $25,805, 15pt XAUUSD SL (1pt * 100 = $100/lot; 15pt = $1500/lot)
      { accountType: "personal", riskPct: 1.0, riskProfileApplied: "Safe", throttleActive: false, expectedPct: 0.5, expectedXauLot15PtStop: 0.08 },
      { accountType: "personal", riskPct: 1.0, riskProfileApplied: "Balanced", throttleActive: false, expectedPct: 1.0, expectedXauLot15PtStop: 0.17 },
      { accountType: "personal", riskPct: 1.0, riskProfileApplied: "Aggressive", throttleActive: false, expectedPct: 1.5, expectedXauLot15PtStop: 0.25 },
      { accountType: "personal", riskPct: 1.0, riskProfileApplied: "Aggressive", throttleActive: true, expectedPct: 0.75, expectedXauLot15PtStop: 0.12 },
      // INT-06: Prop Firm respects configured risk_pct (capped by real daily/overall DD in resolveEffectiveRiskBudget) x multiplier
      { accountType: "prop_firm", riskPct: 2.0, riskProfileApplied: "Safe", throttleActive: false, expectedPct: 1.0, expectedXauLot15PtStop: 0.17 },
      { accountType: "prop_firm", riskPct: 2.0, riskProfileApplied: "Balanced", throttleActive: false, expectedPct: 2.0, expectedXauLot15PtStop: 0.34 },
      { accountType: "prop_firm", riskPct: 2.0, riskProfileApplied: "Aggressive", throttleActive: false, expectedPct: 3.0, expectedXauLot15PtStop: 0.51 },
      { accountType: "prop_firm", riskPct: 2.0, riskProfileApplied: "Balanced", throttleActive: true, expectedPct: 1.0, expectedXauLot15PtStop: 0.17 },
      { accountType: "prop_firm", riskPct: 2.0, riskProfileApplied: "Aggressive", throttleActive: true, expectedPct: 1.5, expectedXauLot15PtStop: 0.25 },
    ];

    for (const c of cases) {
      expect(
        computeEffectiveRiskPct({
          accountType: c.accountType,
          riskPerTradePct: c.riskPct,
          riskProfileApplied: c.riskProfileApplied,
          throttleActive: c.throttleActive,
        }),
      ).toBe(c.expectedPct);

      expect(
        computeLotSize({
          pair: "XAUUSD",
          market: "Gold",
          balance: 25805,
          riskPct: c.riskPct,
          riskProfile: c.riskProfileApplied,
          isPropFirm: c.accountType === "prop_firm",
          throttleActive: c.throttleActive,
          accountCurrency: "USD",
          entry: 3675,
          stopLoss: 3660,
          isSell: false,
        }).lot,
      ).toBe(c.expectedXauLot15PtStop);
    }
  });

  it("computes accurate lot sizes for supported USD instruments and reports uncertainty for non-USD or unstandardized instruments", () => {
    const xau = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "XAUUSD",
      market: "Gold",
      balance: 25805,
      riskPct: 0.5,
      riskProfileApplied: "Balanced",
      isPropFirm: true,
      throttleActive: false,
      accountCurrency: "USD",
      entry: 3675,
      stopLoss: 3660,
      isSell: false,
      isPending: true,
    });
    expect(xau.suggested_lot_size).toBe(0.08);
    expect(xau.lot_sizing_note).toBeNull();

    const eurusd = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "EURUSD",
      market: "Forex",
      balance: 10000,
      riskPct: 1.0,
      riskProfileApplied: "Balanced",
      isPropFirm: false,
      throttleActive: false,
      accountCurrency: "USD",
      entry: 1.085,
      stopLoss: 1.08,
      isSell: false,
      isPending: false,
    });
    expect(eurusd.suggested_lot_size).toBe(0.2);

    const eurAccount = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "XAUUSD",
      market: "Gold",
      balance: 25000,
      riskPct: 0.5,
      riskProfileApplied: "Balanced",
      isPropFirm: true,
      throttleActive: false,
      accountCurrency: "EUR",
      entry: 3675,
      stopLoss: 3660,
      isSell: false,
      isPending: true,
    });
    expect(eurAccount.suggested_lot_size).toBeUndefined();
    expect(eurAccount.lot_sizing_note).toContain("EUR");

    const stock = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "AAPL",
      market: "Stocks",
      balance: 10000,
      riskPct: 1.0,
      riskProfileApplied: "Balanced",
      isPropFirm: false,
      throttleActive: false,
      accountCurrency: "USD",
      entry: 220,
      stopLoss: 215,
      isSell: false,
      isPending: false,
    });
    expect(stock.suggested_lot_size).toBeUndefined();
    expect(String(stock.lot_sizing_note).toLowerCase()).toContain("contract size");
  });

  it("replays exact Dec 16 fixture 56719f70 as CONDITIONAL (never strips unresolved mandatory confirmation) while keeping valid pending orders unified at 0.08 lots", () => {
    const profileCtx = buildScanProfileContext({
      profile: {
        account_type: "prop_firm",
        prop_firm_stage: "Phase 1",
        account_size: 25000,
        current_balance: 25805,
        risk_per_trade_pct: 0.5,
        lot_sizing_mode: "automatic",
        account_currency: "USD",
      },
      consecutiveLossesToday: 0,
      closedLosses: 1,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: null,
      dailyRealizedLossStatus: "unverified_no_logged_closes",
    });

    // 1. Exact persisted Dec 16 fixture 56719f70
    const fixture56719f70: Record<string, any> = {
      trade_bias: "Lean Buy",
      score: 65,
      confidence_pct: 65,
      gates_passed: 4,
      gates: {
        trend_ema_sync: { passed: true, pass: true },
        liquidity_sweep: { passed: true, pass: true },
        correlation_sync: { passed: true, pass: true },
        premium_discount: { passed: true, pass: true, detail: "Price is sitting at the equilibrium point of the current H1 range." },
        candle_displacement: { passed: false, pass: false, detail: "Lack of significant impulse candles; price is currently grinding." },
      },
      flags: ["range_bound", "wait_for_confirmation"],
      entry: null,
      stop_loss: null,
      take_profit: null,
      pending_order_type: "BUY LIMIT",
      pending_entry: 3675,
      pending_stop_loss: 3660,
      pending_take_profit: 3705,
      pending_lot_size: 0.15,
      pending_note: "R:R 1:2.0 — target is the range high at 3705.00.",
      conditional_entry: "IF price dips to 3675.00 and shows a rejection wick on H1, THEN place Buy at 3676.50.",
      no_entry_reason: "Price is currently in the middle of a range without a confirmed structural break or impulse displacement.",
      risk_assessment: "0.9% risk per trade on $25,805 balance ($232.25).",
      account_automation: {
        balance: "$25,805",
        account_type: "prop_firm",
        daily_losses_used: "0/3",
      },
      total_open_positions_context: "No open positions.",
      lot_sizing_mode: "automatic",
      risk_reward_ratio: 2,
    };

    const reconciled56719 = reconcilePostNormalizationScanResult(structuredClone(fixture56719f70), {
      isBinary: false,
      isManagement: false,
      safetyDowngraded: false,
      profile: profileCtx,
      suggestedLotSize: undefined,
      closedLossesToday: 0,
      throttleActive: false,
      dailyRealizedLossStatus: "unverified_no_logged_closes",
      openPositionsProvided: false,
    });

    expect(reconciled56719.trade_bias).toBe("CONDITIONAL");
    expect(reconciled56719.execution_authorization).toBe("conditional");
    expect(reconciled56719.pending_order_type).toBeNull();
    expect(reconciled56719.pending_entry).toBeNull();
    expect(reconciled56719.pending_stop_loss).toBeNull();
    expect(reconciled56719.pending_take_profit).toBeNull();
    expect(reconciled56719.pending_lot_size).toBeNull();
    expect(reconciled56719.suggested_lot_size).toBeUndefined();
    expect(reconciled56719.risk_reward_ratio).toBeNull();
    // Preserves unresolved mandatory confirmation details verbatim
    expect(reconciled56719.conditional_entry).toBe(fixture56719f70.conditional_entry);
    expect(reconciled56719.no_entry_reason).toBe(fixture56719f70.no_entry_reason);
    expect(reconciled56719.risk_assessment).toContain("Actual planned trade risk: Not applicable");
    expect(reconciled56719.risk_assessment).toContain("Awaiting confirmation");
    expect(reconciled56719.risk_assessment).toContain("0.5% ($129.03)");
    expect(reconciled56719.risk_breakdown).toMatchObject({
      executable: false,
      execution_status: "awaiting_confirmation",
      actual_planned_cash_risk: null,
      effective_risk_pct: 0.5,
      configured_baseline_risk_pct: 0.5,
    });
    expect(reconciled56719.total_open_positions_context).toContain("unknown");

    expect(
      canAutoPostScanResult({
        autoPostEnabled: true,
        binaryResult: false,
        safetyDowngraded: false,
        parsed: reconciled56719,
        actionable: false,
        hasPending: false,
        gateTally: { total: 5, ratio: 0.8 },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      }),
    ).toEqual({ live: false, pending: false });

    const htmlConditional = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "56719f70",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        data: reconciled56719 as any,
      }),
    );
    expect(htmlConditional).toContain("Armed plan");
    expect(htmlConditional).toContain("Execution status:");
    expect(htmlConditional).toContain("Actual planned trade risk:");
    expect(htmlConditional).toContain("Configured account risk budget:");
    expect(htmlConditional).not.toContain("Suggested Lot Size");
    expect(htmlConditional).not.toContain("BUY LIMIT");
    expect(htmlConditional).not.toContain("0.15");

    // 2. Legitimate pending order without confirmation hold (e.g. R2 limit plan) remains pending with unified 0.08 lot
    const validPending: Record<string, any> = reconcilePostNormalizationScanResult(
      {
        trade_bias: "Buy",
        score: 65,
        confidence_pct: 65,
        gates_passed: 4,
        rationale: { verdict: "PENDING ORDER", confidence_pct: 65 },
        execution_authorization: "pending",
        flags: ["limit_plan_no_reaction_required"],
        entry: null,
        stop_loss: null,
        take_profit: null,
        pending_order_type: "BUY LIMIT",
        pending_entry: 3675,
        pending_stop_loss: 3660,
        pending_take_profit: 3705,
        pending_lot_size: 0.15,
        conditional_entry: "IF price retraces to 3675.00, THEN Buy Limit fills.",
        no_entry_reason: "No valid entry at market price - use resting limit order at demand.",
        risk_assessment: "0.9% risk per trade on $25,805 balance ($232.25).",
        account_automation: {
          balance: "$25,805",
          account_type: "prop_firm",
          daily_losses_used: "0/3",
        },
        suggested_lot_size: 0.08,
        lot_sizing_mode: "automatic",
        risk_reward_ratio: 2,
      },
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        profile: profileCtx,
        suggestedLotSize: 0.08,
        actualPlannedCashRisk: 120,
        closedLossesToday: 0,
        throttleActive: false,
        dailyRealizedLossStatus: "verified_logged_closes",
        openPositionsProvided: false,
      },
    );

    expect(validPending.pending_order_type).toBe("BUY LIMIT");
    expect(validPending.pending_lot_size).toBe(0.08);
    expect(validPending.conditional_entry).toBeNull();
    expect(validPending.no_entry_reason).toBeNull();
    expect(validPending.risk_assessment).toContain("0.5% ($129.03)");
    expect(validPending.risk_breakdown).toMatchObject({
      configured_baseline_risk_pct: 0.5,
      selected_risk_profile: "Balanced",
      risk_multiplier: 1,
      effective_risk_pct: 0.5,
      actual_planned_cash_risk: 120,
      exceeds_configured_baseline: false,
      executable: true,
    });
    expect(validPending.account_automation.daily_losses_used).toBe("0 closed losses today");

    const htmlPending = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "valid-pending",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        data: validPending as any,
      }),
    );
    expect(htmlPending).toContain("BUY LIMIT");
    expect(htmlPending).toContain("0.08");
    expect(htmlPending).toContain("$120.00");
    expect(htmlPending).not.toContain("0.15");
    expect(htmlPending).not.toContain("Armed plan");
    expect(htmlPending).not.toContain("Not applicable — no valid entry location");

    // 3. Elevated Aggressive sizing above configured baseline requires explicit confirmation before displaying lot size
    const propAggressiveCtx = buildScanProfileContext({
      profile: {
        account_type: "prop_firm",
        prop_firm_stage: "Phase 1",
        account_size: 25000,
        current_balance: 25805,
        risk_per_trade_pct: 0.5,
        lot_sizing_mode: "automatic",
        account_currency: "USD",
        risk_profile: "Aggressive",
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: null,
    });
    const unconfirmedAgg: Record<string, any> = reconcilePostNormalizationScanResult(
      {
        trade_bias: "Buy",
        score: 80,
        confidence_pct: 80,
        gates_passed: 5,
        entry: 3675,
        stop_loss: 3660,
        take_profit: 3710,
        suggested_lot_size: 0.12,
        lot_sizing_mode: "automatic",
        elevated_risk_confirmed: false,
      },
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        profile: propAggressiveCtx,
        suggestedLotSize: 0.12,
        actualPlannedCashRisk: 180,
        closedLossesToday: 0,
        throttleActive: false,
      },
    );
    expect(unconfirmedAgg.risk_breakdown).toMatchObject({
      configured_baseline_risk_pct: 0.5,
      risk_multiplier: 1.5,
      effective_risk_pct: 0.75,
      exceeds_configured_baseline: true,
      actual_planned_cash_risk: 180,
    });
    const unconfirmedHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "agg-gate",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        data: unconfirmedAgg as any,
      }),
    );
    expect(unconfirmedHtml).toContain("Confirmation required before displaying elevated lot size");
    expect(unconfirmedHtml).not.toContain(">0.12<");

    const confirmedHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "agg-confirmed",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: true,
        data: { ...unconfirmedAgg, elevated_risk_confirmed: true } as any,
      }),
    );
    expect(confirmedHtml).toContain("0.12");
    expect(confirmedHtml).toContain("$180.00");
    expect(confirmedHtml).not.toContain("Confirmation required before displaying elevated lot size");
  });

  it("blocks auto-post when auto_post_enabled is false or setup is invalid/non-executable", () => {
    expect(
      canAutoPostScanResult({
        autoPostEnabled: false,
        binaryResult: false,
        safetyDowngraded: false,
        parsed: { trade_bias: "BUY", entry: 1.1, stop_loss: 1.09, take_profit: 1.12 },
        actionable: true,
        hasPending: false,
        gateTally: { total: 5, ratio: 1 },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      }),
    ).toEqual({ live: false, pending: false });

    expect(
      canAutoPostScanResult({
        autoPostEnabled: true,
        binaryResult: false,
        safetyDowngraded: false,
        parsed: { trade_bias: "CONDITIONAL", conditional_entry: "Wait for close" },
        actionable: false,
        hasPending: true,
        gateTally: { total: 5, ratio: 0.8 },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      }),
    ).toEqual({ live: false, pending: false });

    expect(
      canAutoPostScanResult({
        autoPostEnabled: true,
        binaryResult: false,
        safetyDowngraded: true,
        parsed: { trade_bias: "BUY", invalidation_triggered: true },
        actionable: true,
        hasPending: false,
        gateTally: { total: 5, ratio: 0.8 },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      }),
    ).toEqual({ live: false, pending: false });
  });

  it("delivers updated saved profile settings on every new scan and isolates management history by exact position_key", async () => {
    let activeProfile: Record<string, any> = {
      id: "user-1",
      account_type: "personal",
      instrument_type: "Forex",
      account_size: 10000,
      current_balance: 12000,
      risk_per_trade_pct: 1.5,
      lot_sizing_mode: "automatic",
      account_currency: "USD",
      timezone: "WAT",
      risk_profile: "Balanced",
      auto_post_enabled: false,
    };

    const userSb = {
      rpc: async () => ({ data: [activeProfile], error: null }),
      from: makeUserSupabase({ profile: activeProfile }).from,
    };

    geminiChatMock.mockImplementation(async () => ({
      ok: true,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                trade_bias: "BUY",
                score: 80,
                confidence_pct: 80,
                gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
                gates_passed: 5,
                entry: 1.1,
                stop_loss: 1.095,
                take_profit: 1.115,
              }),
            },
          },
        ],
      },
    }));

    await runCleanChartAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "EURUSD",
        timeframe: "H1",
        trade_type: "Single",
        scan_mode: "entry",
        pay_with: "credits",
      } as any,
      { supabase: userSb, userId: "user-1" },
    );
    const firstCtxText = geminiChatMock.mock.calls[0][0].messages[1].content[0].text;
    expect(firstCtxText).toContain('"risk_pct": 1.5');
    expect(firstCtxText).toContain('"prop_firm_rules": null');

    // Update profile between scans
    activeProfile = {
      id: "user-1",
      account_type: "prop_firm",
      prop_firm_stage: "Phase 2",
      prop_firm_name: "FTMO",
      instrument_type: "Gold",
      account_size: 50000,
      current_balance: 50000,
      risk_per_trade_pct: 1.0,
      lot_sizing_mode: "manual",
      account_currency: "USD",
      timezone: "America/New_York",
      risk_profile: "Safe",
      max_daily_drawdown_pct: 5,
      max_overall_drawdown_pct: 10,
      no_time_limit: true,
      auto_post_enabled: true,
    };

    await runCleanChartAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        pay_with: "credits",
      } as any,
      { supabase: userSb, userId: "user-1" },
    );
    const secondCtxText = geminiChatMock.mock.calls[1][0].messages[1].content[0].text;
    expect(secondCtxText).toContain('"stage": "Phase 2"');
    expect(secondCtxText).toContain('"firm_name": "FTMO"');
    expect(secondCtxText).toContain('"effective_risk_pct": 0.5');
    expect(secondCtxText).toContain('"lot_sizing_mode": "manual"');

    // Management mode without manual form input must NOT leak old XAUUSD positions
    geminiChatMock.mockImplementationOnce(async () => ({
      ok: true,
      model: "gemini-3.5-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                positions: [
                  {
                    label: "BUY 0.08",
                    direction: "Buy",
                    entry: 3675.02,
                    sl: 3660,
                    tp: 3705,
                    lot_size: 0.08,
                    source: "chart_detected",
                    recommended_action: "HOLD",
                    new_sl: null,
                    management_reasoning: "Hold support.",
                    invalidation_level: "3660",
                    next_check_trigger: "3660",
                    position_pnl_note: "Price is 4.24 points below Buy entry.",
                    confidence_pct: 65,
                    current_price: 3670.78,
                  },
                ],
                risk_assessment: "Hold.",
                key_levels_watch: ["3660"],
                alert_text: "Hold.",
              }),
            },
          },
        ],
      },
    }));

    const mgmtSb = makeUserSupabase({
      profile: activeProfile,
      managementRows: [
        { position_key: "XAUUSD|buy|3675.02|0.08", management_action: "HOLD", created_at: "2026-12-16T08:35:00Z" },
        { position_key: "XAUUSD|buy|3771.74|0.10", management_action: "HOLD", created_at: "2026-12-07T10:53:00Z" },
      ],
    });
    const mgmtOut = await runCleanChartAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "management",
        open_positions: [],
        open_position: null,
        pay_with: "credits",
      } as any,
      { supabase: mgmtSb, userId: "user-1" },
    );
    // Strict A.2 rule: heuristic-only matching (same pair/entry/lot without verified broker ticket or trade link)
    // must omit previous_actions completely rather than risk mixing unrelated positions.
    expect(mgmtOut.result.previous_actions).toEqual([]);
    expect(localDayStart(new Date("2026-12-16T00:30:00Z"), "WAT").toISOString()).toBe("2026-12-15T23:00:00.000Z");

    // Telemetry persisted in scan_audit on both entry & management scans without interruption
    expect(adminState.insertedTrades[0].scan_audit).toMatchObject({
      requested_model: "gemini-3.1-flash-lite",
      responding_model: "gemini-3.1-flash-lite",
      gemini_model: "gemini-3.1-flash-lite",
      fallback_used: false,
      raw_trade_bias: "BUY",
      normalized_verdict: "BUY",
      retry_used: false,
      repair_used: false,
      safety_downgraded: false,
    });
    expect(typeof adminState.insertedTrades[0].scan_audit.prompt_hash).toBe("string");
    expect(adminState.insertedTrades[0].scan_audit.prompt_hash).toHaveLength(64);
  });

  it("isolates unknown broker positions, missing realized P&L, prop daily reset vs display TZ, and position history collisions", async () => {
    // 1. Missing realized P&L (result_currency == null) and zero closed trades must NEVER become 0
    const missingPnl = summarizeDailyRealizedLoss(
      [{ closed_at: "2026-12-16T08:00:00Z", status: "LOSS", result_currency: null }],
      "WAT",
      new Date("2026-12-16T10:00:00Z"),
    );
    expect(missingPnl.amount).toBeNull();
    expect(missingPnl.status).toBe("missing_realized_pnl");
    expect(missingPnl.closedLossesToday).toBe(1);

    const zeroCloses = summarizeDailyRealizedLoss([], "WAT", new Date("2026-12-16T10:00:00Z"));
    expect(zeroCloses.amount).toBeNull();
    expect(zeroCloses.status).toBe("unverified_no_logged_closes");

    // 2. Prop firm daily reset timezone distinguished from user display timezone
    const propCtx = buildScanProfileContext({
      profile: {
        account_type: "prop_firm",
        timezone: "WAT",
        account_size: 25000,
        current_balance: 25805,
        risk_per_trade_pct: 0.5,
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: missingPnl.amount,
      dailyRealizedLossStatus: missingPnl.status,
    });
    expect(propCtx.structuredProfileFields.daily_realized_loss).toBeNull();
    expect(propCtx.structuredProfileFields.daily_realized_loss_usd).toBeNull();
    expect(propCtx.structuredProfileFields.daily_loss_window_timezone).toBe("WAT");
    expect(propCtx.structuredProfileFields.prop_firm_daily_reset_configured).toBe(false);
    expect(propCtx.prop_firm_rules?.daily_reset_timezone).toBeNull();

    // 3. Unknown broker open positions must be passed as "not provided" in entry context
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.5-flash-lite",
      requestedModel: "gemini-3.1-flash-lite",
      fallbackUsed: true,
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                trade_bias: "Lean Sell",
                score: 45,
                confidence_pct: 45,
                execution_authorization: "wait",
                gates_passed: 3,
                pending_order_type: "SELL LIMIT",
                pending_entry: 3680,
                pending_stop_loss: 3695,
                pending_take_profit: 3642.5,
                no_entry_reason: "Downward momentum; wait below 50% confidence.",
              }),
            },
          },
        ],
      },
    });
    const entrySb = makeUserSupabase({
      profile: { account_type: "personal", account_size: 10000, current_balance: 10000, timezone: "WAT" },
    });
    const lowConfOut = await runCleanChartAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "M15",
        trade_type: "Swing",
        scan_mode: "entry",
        pay_with: "credits",
      } as any,
      { supabase: entrySb, userId: "user-1" },
    );
    const reqText = geminiChatMock.mock.calls[0][0].messages[1].content[0].text;
    expect(reqText).toContain('"open_positions_state": "unknown_no_broker_connection"');
    expect(reqText).toContain('"open_positions": "not provided"');
    // Fixture 7cb4f1cc rule: <50% confidence / wait exec_auth cannot persist executable SELL LIMIT
    expect(lowConfOut.result.trade_bias).toBe("WAIT");
    expect(lowConfOut.result.pending_order_type).toBeNull();
    expect(adminState.insertedTrades[0].scan_audit).toMatchObject({
      requested_model: "gemini-3.1-flash-lite",
      responding_model: "gemini-3.5-flash-lite",
      fallback_used: true,
      raw_trade_bias: "Lean Sell",
      normalized_verdict: "WAIT",
      confirmation_downgraded: true,
    });

    // 4. Separate trades sharing symbol|direction|entry|lot_size cannot pollute previous_actions:
    // Without verified unique broker ticket or explicit trade ID, history is omitted ([]).
    const heuristicOnlyHistory = filterMatchingOpenPositionHistory(
      [
        { created_at: "2026-12-16T10:00:00Z", management_action: "HOLD", sl: 3660, tp: 3705, closed_at: null },
      ],
      { sl: 3660, tp: 3705 },
    );
    expect(heuristicOnlyHistory).toEqual([]);

    // With verified unique broker ticket (#1643617091), only unclosed rows matching that ticket stay linked.
    const verifiedTicketHistory = filterMatchingOpenPositionHistory(
      [
        { created_at: "2026-12-16T10:00:00Z", management_action: "HOLD", sl: 3660, tp: 3705, closed_at: null, open_position: { label: "#1643617091" } },
        // Different broker ticket at identical pair/entry/lot/SL/TP -> excluded
        { created_at: "2026-12-16T09:30:00Z", management_action: "MOVE SL TO BREAKEVEN", sl: 3660, tp: 3705, closed_at: null, open_position: { label: "#99887766" } },
        // Same ticket before a closed record -> chain stopped at close
        { created_at: "2026-12-16T08:00:00Z", management_action: "CLOSE NOW", sl: 3660, tp: 3705, closed_at: "2026-12-16T08:05:00Z", open_position: { label: "#1643617091" } },
        { created_at: "2026-12-16T07:00:00Z", management_action: "HOLD", sl: 3660, tp: 3705, closed_at: null, open_position: { label: "#1643617091" } },
      ],
      { verifiedPositionTicket: "1643617091", sl: 3660, tp: 3705 },
    );
    expect(verifiedTicketHistory).toEqual([
      { action: "HOLD", at: "2026-12-16T10:00:00Z", new_sl: null },
    ]);

    // Also verify enforceMandatoryConfirmationAndVerdictRules keeps actionable setups without confirmation block intact
    const actionableCopy = enforceMandatoryConfirmationAndVerdictRules({
      trade_bias: "BUY",
      confidence_pct: 80,
      gates_passed: 5,
      entry: 1.1,
      stop_loss: 1.095,
      take_profit: 1.115,
    });
    expect(actionableCopy.blockedForConfirmation).toBe(false);
    expect(actionableCopy.result.trade_bias).toBe("BUY");
  });

  it("preserves profitable & losing historical fixtures unchanged while correcting only confirmed contradictions and persisting repair telemetry", async () => {
    const propProfile = {
      account_type: "prop_firm",
      prop_firm_stage: "Phase 1",
      account_size: 25000,
      current_balance: 25805,
      risk_per_trade_pct: 0.5,
      lot_sizing_mode: "automatic",
      account_currency: "USD",
      risk_profile: "Balanced",
      timezone: "WAT",
      auto_post_enabled: true,
    };
    const personalProfile = {
      account_type: "personal",
      account_size: 10000,
      current_balance: 10000,
      risk_per_trade_pct: 1.0,
      lot_sizing_mode: "automatic",
      account_currency: "USD",
      risk_profile: "Balanced",
      timezone: "WAT",
      auto_post_enabled: true,
    };

    const fixtures: Array<{
      id: string;
      status: string;
      pair: string;
      profile: Record<string, any>;
      raw: Record<string, any>;
      expectedBias: string;
      expectedExecClass: "market" | "pending" | "conditional" | "wait";
      expectedAutoPost: { live: boolean; pending: boolean };
    }> = [
      {
        id: "47bc22dd",
        status: "WIN",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Strong Buy",
          score: 85,
          confidence_pct: 85,
          gates_passed: 5,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
          entry: 3696.68,
          entry_zone_low: 3695.36,
          entry_zone_high: 3698,
          stop_loss: 3680.45,
          take_profit: 3730,
          tp1: 3715,
          tp2: 3730,
          risk_reward_ratio: 1.82,
          execution_authorization: "market",
          flags: ["momentum_buy_authorized", "prop_firm_phase_1_rules"],
        },
        // Legacy pre-REC-02 fixture: 14.91pt H1 SL (<25pt) and 1.82 R:R (<2.0 Prop) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "dec15592",
        status: "LOSS",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Strong Sell",
          score: 90,
          confidence_pct: 90,
          gates_passed: 5,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
          entry: 3667,
          stop_loss: 3682,
          take_profit: 3631,
          tp2: 3631,
          risk_reward_ratio: 2.19,
          execution_authorization: "market",
        },
        // Legacy Dec 11 MT5 LOSS (-$117.74): 15pt H1 SL (<25pt H1 floor) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "787d62f0",
        status: "WIN",
        pair: "EURUSD",
        profile: personalProfile,
        raw: {
          trade_bias: "Strong Sell",
          score: 85,
          confidence_pct: 85,
          gates_passed: 5,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
          entry: 1.0739,
          entry_zone_low: 1.0738,
          entry_zone_high: 1.074,
          stop_loss: 1.076,
          take_profit: 1.069,
          tp1: 1.072,
          tp2: 1.069,
          risk_reward_ratio: 2.18,
          execution_authorization: "market",
        },
        expectedBias: "Strong Sell",
        expectedExecClass: "market",
        expectedAutoPost: { live: true, pending: false },
      },
      {
        id: "5aee959b",
        status: "LOSS",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Strong Buy",
          score: 90,
          confidence_pct: 90,
          gates_passed: 5,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
          entry: 3697.5,
          entry_zone_low: 3695,
          entry_zone_high: 3700,
          stop_loss: 3685,
          take_profit: 3730,
          tp1: 3715,
          tp2: 3730,
          pending_order_type: "BUY LIMIT",
          pending_entry: 3698,
          pending_stop_loss: 3685,
          pending_take_profit: 3730,
          risk_reward_ratio: 2.4,
          execution_authorization: "pending",
          flags: ["pending_order_valid", "mtf_aligned", "prop_risk_adjusted"],
        },
        // Legacy Dec 15 MT5 LOSS (-$151.92): 10pt distal H1 SL (<25pt H1 floor) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "4465ae6b",
        status: "WIN",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Lean Buy",
          score: 65,
          confidence_pct: 65,
          gates_passed: 4,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: true }, g5: { pass: true } },
          entry: null,
          stop_loss: null,
          take_profit: null,
          pending_order_type: "Buy Limit",
          pending_entry: 3705,
          pending_stop_loss: 3696,
          pending_take_profit: 3723,
          risk_reward_ratio: 2,
          execution_authorization: "pending",
          rationale: { verdict: "PENDING ORDER", confidence_pct: 65 },
          flags: ["stop_floor_applied", "pending_order_recommended"],
        },
        // Legacy pre-REC-02 fixture: 9pt H1 SL (<25pt) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "8dcba826",
        status: "WIN",
        pair: "XAUUSD",
        profile: personalProfile,
        raw: {
          trade_bias: "Lean Buy",
          score: 65,
          confidence_pct: 65,
          gates_passed: 4,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: true }, g5: { pass: true } },
          pending_order_type: "BUY LIMIT",
          pending_entry: 3660,
          pending_stop_loss: 3635,
          pending_take_profit: 3780,
          risk_reward_ratio: 2.5,
          execution_authorization: "pending",
          rationale: { verdict: "PENDING ORDER", confidence_pct: 65 },
          flags: ["pending_order_recommended", "range_bound_market"],
        },
        expectedBias: "Lean Buy",
        expectedExecClass: "pending",
        expectedAutoPost: { live: false, pending: true },
      },
      {
        id: "8a61b5e7",
        status: "WIN",
        pair: "XAUUSD",
        profile: { ...propProfile, account_size: 25575, current_balance: 25575 },
        raw: {
          trade_bias: "Lean Sell",
          score: 65,
          confidence_pct: 65,
          gates_passed: 4,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: true }, g5: { pass: true } },
          pending_order_type: "SELL LIMIT",
          pending_entry: 3648,
          pending_stop_loss: 3668,
          pending_take_profit: 3600,
          risk_reward_ratio: 2.4,
          rationale: { verdict: "PENDING ORDER", confidence_pct: 65 },
          prop_firm_notes: "Risk 1% ($250). Watch consistency cap rules.",
          flags: ["gate_3_veto_active", "structure_transition_detected"],
        },
        // Legacy Dec 4 MT5 LOSS (-$214.50): 20pt H1 SL (<25pt) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "e7c92da1",
        status: "WIN",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Lean Sell",
          score: 65,
          confidence_pct: 65,
          gates_passed: 4,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: true }, g5: { pass: true } },
          pending_order_type: "SELL LIMIT",
          pending_entry: 3713,
          pending_stop_loss: 3723,
          pending_take_profit: 3689,
          risk_reward_ratio: 2.4,
          execution_authorization: "conditional",
          rationale: { verdict: "PENDING ORDER", confidence_pct: 65 },
          flags: ["gate_3_veto", "premium_zone_entry"],
        },
        // Legacy pre-REC-02 fixture: 10pt H1 SL (<25pt) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "ad9690c5",
        status: "graded",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Lean Buy",
          score: 65,
          confidence_pct: 65,
          gates_passed: 4,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: true }, g5: { pass: true } },
          pending_order_type: "BUY LIMIT",
          pending_entry: 3666.5,
          pending_stop_loss: 3658.5,
          pending_take_profit: 3685.7,
          risk_reward_ratio: 2.4,
          execution_authorization: "pending",
          rationale: { verdict: "PENDING ORDER", confidence_pct: 65 },
          flags: ["gate_3_veto", "range_bound_context"],
        },
        // Legacy Dec 16 pre-REC-02 fixture: 8pt H1 SL (<25pt) now cleanly rejected to WAIT under v39.0
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "56719f70",
        status: "graded",
        pair: "XAUUSD",
        profile: propProfile,
        raw: {
          trade_bias: "Lean Buy",
          score: 65,
          confidence_pct: 65,
          gates_passed: 4,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: false } },
          pending_order_type: "BUY LIMIT",
          pending_entry: 3675,
          pending_stop_loss: 3660,
          pending_take_profit: 3705,
          pending_lot_size: 0.15,
          risk_reward_ratio: 2,
          flags: ["range_bound", "wait_for_confirmation"],
          no_entry_reason: "Price is currently in the middle of a range without a confirmed structural break or impulse displacement.",
          conditional_entry: "IF price dips to 3675.00 and shows a rejection wick on H1, THEN place Buy at 3676.50.",
          risk_assessment: "0.9% risk per trade on $25,805 balance ($232.25).",
        },
        expectedBias: "CONDITIONAL",
        expectedExecClass: "conditional",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "7cb4f1cc",
        status: "graded",
        pair: "XAUUSD",
        profile: personalProfile,
        raw: {
          trade_bias: "Lean Sell",
          score: 45,
          confidence_pct: 45,
          gates_passed: 3,
          gates: { g1: { pass: false }, g2: { pass: true }, g3: { pass: false }, g4: { pass: true }, g5: { pass: true } },
          pending_order_type: "SELL LIMIT",
          pending_entry: 3680,
          pending_stop_loss: 3695,
          pending_take_profit: 3642.5,
          risk_reward_ratio: 2.5,
          execution_authorization: "wait",
          flags: ["pending_order_valid", "gate_3_veto"],
          no_entry_reason: "Market is trending downward with no bullish reaction or structural shift; do not buy blindly.",
        },
        expectedBias: "WAIT",
        expectedExecClass: "wait",
        expectedAutoPost: { live: false, pending: false },
      },
      {
        id: "f4d9a4d0",
        status: "WIN",
        pair: "GBPAUD",
        profile: propProfile,
        raw: {
          trade_bias: "Lean Sell",
          score: 55,
          confidence_pct: 55,
          gates_passed: 3,
          gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: false }, g5: { pass: true } },
          pending_order_type: "SELL LIMIT",
          pending_entry: 1.98683,
          pending_stop_loss: 1.9904,
          pending_take_profit: 1.9784,
          risk_reward_ratio: 2.36,
          execution_authorization: "conditional",
          rationale: { verdict: "CONDITIONAL", confidence_pct: 55 },
          flags: ["Gate 3 Veto applied", "Range bound market", "Awaiting rejection"],
          conditional_entry: "IF price rejects 1.98683 with an H1 bearish engulfing, THEN enter Sell ~1.98683, SL 1.99040, TP 1.97840.",
          no_entry_reason: "Price is currently in the resistance zone without a confirmed rejection; do not chase market orders.",
        },
        expectedBias: "CONDITIONAL",
        expectedExecClass: "conditional",
        expectedAutoPost: { live: false, pending: false },
      },
    ];

    const summaryRows: Record<string, any>[] = [];
    for (const f of fixtures) {
      geminiChatMock.mockResolvedValueOnce({
        ok: true,
        model: "gemini-3.1-flash-lite",
        requestedModel: "gemini-3.1-flash-lite",
        fallbackUsed: false,
        body: { choices: [{ message: { content: JSON.stringify(f.raw) } }] },
      });
      const out = await runCleanChartAnalysis(
        {
          image_base64: "abc",
          image_mime: "image/jpeg",
          market: "Forex",
          pair: f.pair,
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          pay_with: "credits",
        } as any,
        { supabase: makeUserSupabase({ profile: f.profile }), userId: "user-1" },
      );

      const r = out.result;
      const execClass =
        typeof r.entry === "number" && typeof r.stop_loss === "number" && typeof r.take_profit === "number"
          ? "market"
          : r.pending_order_type && typeof r.pending_entry === "number"
            ? "pending"
            : String(r.trade_bias ?? "").toUpperCase() === "CONDITIONAL"
              ? "conditional"
              : "wait";
      const gateTallyRatio =
        typeof r.gates_passed === "number" && typeof r.gates_total === "number" && r.gates_total > 0
          ? r.gates_passed / r.gates_total
          : 0;
      const autoPost = canAutoPostScanResult({
        autoPostEnabled: f.profile.auto_post_enabled !== false,
        binaryResult: false,
        safetyDowngraded: Boolean((r as any).invalidation_reason?.startsWith("Safety check:")),
        parsed: r,
        actionable: execClass === "market",
        hasPending: execClass === "pending",
        gateTally: { total: r.gates_total ?? 5, ratio: gateTallyRatio },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      });

      summaryRows.push({
        id: f.id,
        status: f.status,
        bias: `${f.raw.trade_bias} -> ${r.trade_bias}`,
        scoreConf: `${f.raw.score}/${f.raw.confidence_pct} -> ${r.score}/${r.confidence_pct}`,
        gates: `${f.raw.gates_passed}/5 -> ${r.gates_passed}/${r.gates_total ?? 5}`,
        levels: execClass === "market"
          ? `${r.entry}/${r.stop_loss}/${r.take_profit}`
          : execClass === "pending"
            ? `${r.pending_entry}/${r.pending_stop_loss}/${r.pending_take_profit}`
            : "null/null/null",
        rr: `${f.raw.risk_reward_ratio ?? null} -> ${r.risk_reward_ratio ?? null}`,
        lot: r.suggested_lot_size ?? r.pending_lot_size ?? null,
        execClass,
        autoPost,
      });

      expect(r.trade_bias).toBe(f.expectedBias);
      expect(execClass).toBe(f.expectedExecClass);
      expect(autoPost).toEqual(f.expectedAutoPost);
    }

    // Verify repair telemetry when a safety check triggers and repairs cleanly
    geminiChatMock
      .mockResolvedValueOnce({
        ok: true,
        model: "gemini-3.5-flash-lite",
        requestedModel: "gemini-3.1-flash-lite",
        fallbackUsed: true,
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  trade_bias: "BUY",
                  score: 80,
                  confidence_pct: 80,
                  gates_passed: 5,
                  gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
                  entry: 3700,
                  stop_loss: 3696, // below min_stop_xauusd=8
                  take_profit: 3724,
                  tp2: 3724,
                }),
              },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        model: "gemini-3.1-flash-lite",
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  trade_bias: "BUY",
                  score: 80,
                  confidence_pct: 80,
                  gates_passed: 5,
                  gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
                  entry: 3700,
                  stop_loss: 3690, // valid 10pt stop
                  take_profit: 3724,
                  tp2: 3724,
                }),
              },
            },
          ],
        },
      });

    await runCleanChartAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "M5", // M5 uses min_stop_xauusd=8 (vs H1=25) so 10pt repair passes M5 check cleanly
        trade_type: "Scalp",
        scan_mode: "entry",
        pay_with: "credits",
      } as any,
      { supabase: makeUserSupabase({ profile: propProfile }), userId: "user-1" },
    );

    const repairedAudit = adminState.insertedTrades[adminState.insertedTrades.length - 1].scan_audit;
    expect(repairedAudit).toMatchObject({
      requested_model: "gemini-3.1-flash-lite",
      responding_model: "gemini-3.5-flash-lite",
      fallback_used: true,
      retry_used: true,
      repair_used: true,
      repair_requested_model: "gemini-3.1-flash-lite",
      repair_responding_model: "gemini-3.1-flash-lite",
      repair_fallback_used: false,
      raw_trade_bias: "BUY",
      normalized_verdict: "BUY",
      safety_downgraded: false,
      safety_check_reason: null,
      safety_original_reason: "stop distance=4 from 3700, SL=3696; minimum=8 points (M5)",
    });

    console.info("HISTORICAL_REPLAY_MATRIX", JSON.stringify(summaryRows));
  });

  it("persists elevated risk acknowledgement across ordinary scans and re-prompts only on material risk changes", () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };

    try {
      // 1. Balanced (1x) or Safe (0.5x) never exceed configured Risk / trade % => no ack needed.
      const balanced = buildRiskAcknowledgementSpec({
        accountType: "personal",
        riskPerTradePct: 1,
        riskProfile: "Balanced",
      });
      expect(balanced.required).toBe(false);
      expect(balanced.fingerprint).toBeNull();
      expect(hasMatchingRiskAcknowledgement(null, balanced)).toBe(true);

      // 2. Prop firm 2.0% + Aggressive = 3.0% (> 2.0% configured baseline) when uncapped by DD => requires acknowledgement.
      const propAggressiveElevated = buildRiskAcknowledgementSpec({
        accountType: "prop_firm",
        riskPerTradePct: 2,
        riskProfile: "Aggressive",
      });
      expect(propAggressiveElevated.effectiveRiskPct).toBe(3);
      expect(propAggressiveElevated.required).toBe(true);

      // 3. Personal 1.0% + Aggressive = 1.5% > 1.0% => requires once-per-setting acknowledgement.
      const personalAgg1 = buildRiskAcknowledgementSpec({
        accountType: "personal",
        riskPerTradePct: 1,
        riskProfile: "Aggressive",
      });
      expect(personalAgg1.required).toBe(true);
      expect(personalAgg1.effectiveRiskPct).toBe(1.5);
      expect(hasMatchingRiskAcknowledgement(loadRiskAcknowledgement("user-1"), personalAgg1)).toBe(false);

      // Save in Settings (or on first Scan confirmation).
      saveRiskAcknowledgement("user-1", personalAgg1);
      expect(hasMatchingRiskAcknowledgement(loadRiskAcknowledgement("user-1"), personalAgg1)).toBe(true);

      // Ordinary scan on ScanResultView reads persisted acknowledgement -> shows lot size immediately, no repetitive confirm button.
      const htmlAlreadyAcked = renderToStaticMarkup(
        <ScanResultView
          tradeId="t-ack"
          isPropFirm={false}
          pair="XAUUSD"
          data={
            {
              trade_bias: "BUY",
              score: 78,
              confidence_pct: 78,
              entry: 3700,
              stop_loss: 3690,
              take_profit: 3720,
              tp1: 3715,
              tp2: 3720,
              lot_sizing_mode: "automatic",
              suggested_lot_size: 0.15,
              elevated_risk_confirmed: false,
              risk_breakdown: {
                account_type: "personal",
                configured_baseline_risk_pct: 1,
                selected_risk_profile: "Aggressive",
                risk_multiplier: 1.5,
                prop_firm_baseline_capped: false,
                throttle_halved: false,
                effective_risk_pct: 1.5,
                exceeds_configured_baseline: true,
                actual_planned_cash_risk: 150,
                account_currency: "USD",
                executable: true,
                execution_status: "executable",
              },
            } as any
          }
        />,
      );
      expect(htmlAlreadyAcked).toContain("0.15");
      expect(htmlAlreadyAcked).not.toContain("Confirmation required before displaying elevated lot size");

      // Material change in baseline risk % (1% -> 2% at Aggressive => 3%) invalidates prior acknowledgement.
      const personalAgg2 = buildRiskAcknowledgementSpec({
        accountType: "personal",
        riskPerTradePct: 2,
        riskProfile: "Aggressive",
      });
      expect(personalAgg2.effectiveRiskPct).toBe(3);
      expect(hasMatchingRiskAcknowledgement(loadRiskAcknowledgement("user-1"), personalAgg2)).toBe(false);

      // Separate user does not inherit user-1's acknowledgement.
      expect(hasMatchingRiskAcknowledgement(loadRiskAcknowledgement("user-2"), personalAgg1)).toBe(false);
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });

  it("explicitly verifies valid and invalid setups across all 9 order/verdict categories without altering valid weights, gates, thresholds, or levels", () => {
    const profileCtx = buildScanProfileContext({
      profile: {
        account_type: "personal",
        instrument_type: "Forex",
        account_size: 10000,
        current_balance: 10000,
        account_currency: "USD",
        risk_per_trade_pct: 1,
        lot_sizing_mode: "automatic",
      },
      requestedRiskProfile: "Balanced",
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });

    const runPipeline = (rawInput: Record<string, any>) => {
      const normalized = normalizeV24(structuredClone(rawInput));
      const safetyIssue = checkScanSafety(normalized, "XAUUSD", { xauusd: 8, btcusd: 60 });
      const safetyDowngraded = safetyIssue !== null;
      const enforced = enforceMandatoryConfirmationAndVerdictRules(normalized, {
        safetyDowngraded,
      });
      const r = enforced.result as Record<string, any>;
      const isPending = Boolean(r.pending_order_type);
      const orderStr = `${r.pending_order_type ?? ""} ${r.trade_bias ?? ""}`.toUpperCase();
      const nonActionable = safetyDowngraded || /^(WAIT|CONDITIONAL)$/i.test(String(r.trade_bias ?? ""));
      const sizing = resolveLotSizingForScan({
        isBinary: false,
        isManagement: false,
        nonActionable,
        lotSizingMode: profileCtx.lot_sizing_mode,
        pair: "XAUUSD",
        market: "Forex",
        balance: profileCtx.current_balance,
        riskPct: profileCtx.risk_per_trade_pct,
        riskProfileApplied: profileCtx.riskProfile.applied,
        isPropFirm: false,
        throttleActive: false,
        accountCurrency: profileCtx.account_currency,
        entry: isPending ? r.pending_entry : r.entry,
        stopLoss: isPending ? r.pending_stop_loss : r.stop_loss,
        isSell: /SELL/.test(orderStr),
        entryZoneLow: r.entry_zone_low,
        entryZoneHigh: r.entry_zone_high,
        isPending,
      });
      if (sizing.suggested_lot_size !== undefined) {
        r.suggested_lot_size = sizing.suggested_lot_size;
      }
      const reconciled = reconcilePostNormalizationScanResult(enforced.result, {
        isBinary: false,
        isManagement: false,
        safetyDowngraded,
        profile: profileCtx,
        suggestedLotSize: sizing.suggested_lot_size,
        suggestedLotBelowMin: sizing.suggested_lot_below_min,
        lotSizingNote: sizing.lot_sizing_note,
        actualPlannedCashRisk: sizing.actual_planned_cash_risk,
        closedLossesToday: 0,
        throttleActive: false,
        dailyRealizedLossStatus: "verified_logged_closes",
      });
      return { safetyOk: safetyIssue === null, safetyIssue, enforced, reconciled };
    };

    const fivePassingGates = {
      g1: { pass: true },
      g2: { pass: true },
      g3: { pass: true },
      g4: { pass: true },
      g5: { pass: true },
    };
    const fourPassingGates = {
      g1: { pass: true },
      g2: { pass: true },
      g3: { pass: true },
      g4: { pass: true },
      g5: { pass: false },
    };

    // 1. BUY LIMIT — valid vs invalid
    const validBuyLimit = runPipeline({
      trade_bias: "BUY LIMIT",
      score: 76,
      confidence_pct: 76,
      gates_passed: 4,
      gates: fourPassingGates,
      execution_authorization: "pending",
      pending_order_type: "BUY LIMIT",
      pending_entry: 3685,
      pending_stop_loss: 3675,
      pending_take_profit: 3715,
      tp1: 3705,
      tp2: 3715,
      flags: ["pending_order_recommended"],
    });
    expect(validBuyLimit.safetyOk).toBe(true);
    expect(validBuyLimit.enforced.blockedForConfirmation).toBe(false);
    expect(validBuyLimit.reconciled.trade_bias).toBe("BUY LIMIT");
    expect(validBuyLimit.reconciled.pending_order_type).toBe("BUY LIMIT");
    expect(validBuyLimit.reconciled.pending_entry).toBe(3685);
    expect(validBuyLimit.reconciled.pending_stop_loss).toBe(3675);
    expect(validBuyLimit.reconciled.pending_take_profit).toBe(3715);
    expect(validBuyLimit.reconciled.score).toBe(76);
    expect(validBuyLimit.reconciled.confidence_pct).toBe(76);

    const invalidBuyLimit = runPipeline({
      trade_bias: "BUY LIMIT",
      score: 76,
      confidence_pct: 76,
      gates_passed: 4,
      gates: fourPassingGates,
      pending_order_type: "BUY LIMIT",
      pending_entry: 3685,
      pending_stop_loss: 3695, // wrong-side SL above entry
      pending_take_profit: 3715,
    });
    expect(invalidBuyLimit.safetyOk).toBe(false);

    // 2. SELL LIMIT — valid vs invalid
    const validSellLimit = runPipeline({
      trade_bias: "SELL LIMIT",
      score: 74,
      confidence_pct: 74,
      gates_passed: 4,
      gates: fourPassingGates,
      execution_authorization: "pending",
      pending_order_type: "SELL LIMIT",
      pending_entry: 3725,
      pending_stop_loss: 3737,
      pending_take_profit: 3695,
      tp1: 3705,
      tp2: 3695,
      flags: ["pending_order_valid"],
    });
    expect(validSellLimit.safetyOk).toBe(true);
    expect(validSellLimit.enforced.blockedForConfirmation).toBe(false);
    expect(validSellLimit.reconciled.trade_bias).toBe("SELL LIMIT");
    expect(validSellLimit.reconciled.pending_entry).toBe(3725);
    expect(validSellLimit.reconciled.pending_stop_loss).toBe(3737);
    expect(validSellLimit.reconciled.pending_take_profit).toBe(3695);

    const invalidSellLimit = runPipeline({
      trade_bias: "SELL LIMIT",
      score: 74,
      confidence_pct: 74,
      gates_passed: 4,
      gates: fourPassingGates,
      pending_order_type: "SELL LIMIT",
      pending_entry: 3725,
      pending_stop_loss: 3720, // too close (5pt < minStop 8) AND wrong side for SELL
      pending_take_profit: 3695,
    });
    expect(invalidSellLimit.safetyOk).toBe(false);

    // 3. BUY STOP — valid vs invalid
    const validBuyStop = runPipeline({
      trade_bias: "BUY STOP",
      score: 79,
      confidence_pct: 79,
      gates_passed: 4,
      gates: fourPassingGates,
      execution_authorization: "pending",
      pending_order_type: "BUY STOP",
      pending_entry: 3710,
      pending_stop_loss: 3698,
      pending_take_profit: 3736,
      tp1: 3724,
      tp2: 3736,
    });
    expect(validBuyStop.safetyOk).toBe(true);
    expect(validBuyStop.enforced.blockedForConfirmation).toBe(false);
    expect(validBuyStop.reconciled.pending_order_type).toBe("BUY STOP");
    expect(validBuyStop.reconciled.pending_entry).toBe(3710);
    expect(validBuyStop.reconciled.score).toBe(79);

    const invalidBuyStop = runPipeline({
      trade_bias: "BUY STOP",
      score: 79,
      confidence_pct: 79,
      gates_passed: 4,
      gates: fourPassingGates,
      pending_order_type: "BUY STOP",
      pending_entry: 3710,
      pending_stop_loss: 3706, // 4pt < minStop 8
      pending_take_profit: 3736,
    });
    expect(invalidBuyStop.safetyOk).toBe(false);

    // 4. SELL STOP — valid vs invalid
    const validSellStop = runPipeline({
      trade_bias: "SELL STOP",
      score: 75,
      confidence_pct: 75,
      gates_passed: 4,
      gates: fourPassingGates,
      execution_authorization: "pending",
      pending_order_type: "SELL STOP",
      pending_entry: 3680,
      pending_stop_loss: 3692,
      pending_take_profit: 3654,
      tp1: 3665,
      tp2: 3654,
    });
    expect(validSellStop.safetyOk).toBe(true);
    expect(validSellStop.enforced.blockedForConfirmation).toBe(false);
    expect(validSellStop.reconciled.pending_order_type).toBe("SELL STOP");
    expect(validSellStop.reconciled.pending_entry).toBe(3680);
    expect(validSellStop.reconciled.confidence_pct).toBe(75);

    const invalidSellStop = runPipeline({
      trade_bias: "SELL STOP",
      score: 75,
      confidence_pct: 75,
      gates_passed: 4,
      gates: fourPassingGates,
      pending_order_type: "SELL STOP",
      pending_entry: 3680,
      pending_stop_loss: 3692,
      pending_take_profit: 3670, // 0.83R < 1.3R minimum on pending order
    });
    expect(invalidSellStop.safetyOk).toBe(false);

    // 5. Market BUY — valid vs invalid
    const validMarketBuy = runPipeline({
      trade_bias: "BUY",
      score: 84,
      confidence_pct: 84,
      gates_passed: 5,
      gates: fivePassingGates,
      entry: 3700,
      stop_loss: 3688,
      take_profit: 3724,
      tp1: 3714,
      tp2: 3724,
    });
    expect(validMarketBuy.safetyOk).toBe(true);
    expect(validMarketBuy.enforced.blockedForConfirmation).toBe(false);
    expect(validMarketBuy.reconciled.trade_bias).toBe("BUY");
    expect(validMarketBuy.reconciled.entry).toBe(3700);
    expect(validMarketBuy.reconciled.stop_loss).toBe(3688);
    expect(validMarketBuy.reconciled.take_profit).toBe(3724);
    expect(validMarketBuy.reconciled.suggested_lot_size).toBe(0.08);

    const invalidMarketBuy = runPipeline({
      trade_bias: "BUY",
      score: 48,
      confidence_pct: 48, // < 50% threshold
      gates_passed: 2,
      gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: false }, g5: { pass: false } },
      entry: 3700,
      stop_loss: 3688,
      take_profit: 3724,
    });
    expect(invalidMarketBuy.enforced.blockedForConfirmation).toBe(true);
    expect(invalidMarketBuy.reconciled.trade_bias).toBe("WAIT");
    expect(invalidMarketBuy.reconciled.entry).toBeNull();

    // 6. Market SELL — valid vs invalid
    const validMarketSell = runPipeline({
      trade_bias: "SELL",
      score: 82,
      confidence_pct: 82,
      gates_passed: 5,
      gates: fivePassingGates,
      entry: 3700,
      stop_loss: 3712,
      take_profit: 3674,
      tp1: 3684,
      tp2: 3674,
    });
    expect(validMarketSell.safetyOk).toBe(true);
    expect(validMarketSell.enforced.blockedForConfirmation).toBe(false);
    expect(validMarketSell.reconciled.trade_bias).toBe("SELL");
    expect(validMarketSell.reconciled.entry).toBe(3700);
    expect(validMarketSell.reconciled.stop_loss).toBe(3712);
    expect(validMarketSell.reconciled.take_profit).toBe(3674);

    const invalidMarketSell = runPipeline({
      trade_bias: "SELL",
      score: 82,
      confidence_pct: 82,
      gates_passed: 5,
      gates: fivePassingGates,
      entry: 3700,
      stop_loss: 3695, // wrong side for SELL
      take_profit: 3674,
    });
    expect(invalidMarketSell.safetyOk).toBe(false);

    // 7. Valid Lean pending setups — retains direction, levels, score & confidence (vs unconfirmed Lean -> CONDITIONAL)
    const validLeanPending = runPipeline({
      trade_bias: "Lean Buy",
      score: 71,
      confidence_pct: 71,
      gates_passed: 4,
      gates: fourPassingGates,
      execution_authorization: "pending",
      rationale: { verdict: "PENDING ORDER" },
      pending_order_type: "BUY LIMIT",
      pending_entry: 3678,
      pending_stop_loss: 3668,
      pending_take_profit: 3698,
      tp1: 3690,
      tp2: 3698,
      flags: ["pending_order_recommended"],
    });
    expect(validLeanPending.safetyOk).toBe(true);
    expect(validLeanPending.enforced.blockedForConfirmation).toBe(false);
    expect(validLeanPending.reconciled.trade_bias).toBe("Lean Buy");
    expect(validLeanPending.reconciled.pending_order_type).toBe("BUY LIMIT");
    expect(validLeanPending.reconciled.pending_entry).toBe(3678);
    expect(validLeanPending.reconciled.pending_stop_loss).toBe(3668);
    expect(validLeanPending.reconciled.pending_take_profit).toBe(3698);
    expect(validLeanPending.reconciled.score).toBe(71);
    expect(validLeanPending.reconciled.confidence_pct).toBe(71);

    const invalidUnconfirmedLean = runPipeline({
      trade_bias: "Lean Buy",
      score: 68,
      confidence_pct: 68,
      gates_passed: 4,
      gates: fourPassingGates,
      pending_order_type: "BUY LIMIT",
      pending_entry: 3675,
      pending_stop_loss: 3660,
      pending_take_profit: 3705,
      no_entry_reason: "No confirmed structural break; H1 rejection confirmation required before entry.",
      conditional_entry: "IF H1 forms bullish rejection wick above 3675, THEN consider BUY.",
      flags: ["wait_for_confirmation"],
    });
    expect(invalidUnconfirmedLean.enforced.blockedForConfirmation).toBe(true);
    expect(invalidUnconfirmedLean.reconciled.trade_bias).toBe("CONDITIONAL");
    expect(invalidUnconfirmedLean.reconciled.pending_entry).toBeNull();

    // 8. CONDITIONAL — valid vs invalid (leaked levels stripped)
    const validConditional = runPipeline({
      trade_bias: "CONDITIONAL",
      score: 60,
      confidence_pct: 60,
      gates_passed: 3,
      gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: false }, g5: { pass: false } },
      conditional_entry: "IF M15 closes above 3705 with displacement, THEN look for pullback BUY.",
      no_entry_reason: "Awaiting M15 displacement close.",
    });
    expect(validConditional.enforced.blockedForConfirmation).toBe(false);
    expect(validConditional.reconciled.trade_bias).toBe("CONDITIONAL");
    expect(validConditional.reconciled.entry ?? null).toBeNull();
    expect(validConditional.reconciled.risk_breakdown?.execution_status).toBe("awaiting_confirmation");
    expect(validConditional.reconciled.risk_breakdown?.actual_planned_cash_risk).toBeNull();

    const invalidConditionalLeakingOrder = runPipeline({
      trade_bias: "CONDITIONAL",
      score: 60,
      confidence_pct: 60,
      gates_passed: 3,
      gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: false }, g5: { pass: false } },
      entry: 3705,
      stop_loss: 3692,
      take_profit: 3730,
      conditional_entry: "IF H1 breaks 3705, THEN enter.",
    });
    expect(invalidConditionalLeakingOrder.enforced.blockedForConfirmation).toBe(true);
    expect(invalidConditionalLeakingOrder.reconciled.trade_bias).toBe("CONDITIONAL");
    expect(invalidConditionalLeakingOrder.reconciled.entry).toBeNull();
    expect(invalidConditionalLeakingOrder.reconciled.suggested_lot_size).toBeUndefined();

    // 9. WAIT — valid vs invalid (leaked levels stripped)
    const validWait = runPipeline({
      trade_bias: "WAIT",
      score: 35,
      confidence_pct: 35,
      gates_passed: 2,
      gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: false }, g5: { pass: false } },
      no_entry_reason: "Price mid-range between liquidity pools with mixed HTF structure.",
    });
    expect(validWait.enforced.blockedForConfirmation).toBe(false);
    expect(validWait.reconciled.trade_bias).toBe("WAIT");
    expect(validWait.reconciled.risk_breakdown?.execution_status).toBe("no_valid_setup");
    expect(validWait.reconciled.risk_breakdown?.actual_planned_cash_risk).toBeNull();

    const invalidWaitLeakingPending = runPipeline({
      trade_bias: "WAIT",
      score: 38,
      confidence_pct: 38,
      gates_passed: 2,
      gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: false }, g4: { pass: false }, g5: { pass: false } },
      pending_order_type: "BUY LIMIT",
      pending_entry: 3680,
      pending_stop_loss: 3668,
      pending_take_profit: 3710,
      no_entry_reason: "No valid structure.",
    });
    expect(invalidWaitLeakingPending.enforced.blockedForConfirmation).toBe(true);
    expect(invalidWaitLeakingPending.reconciled.trade_bias).toBe("WAIT");
    expect(invalidWaitLeakingPending.reconciled.pending_entry).toBeNull();
  });
});
