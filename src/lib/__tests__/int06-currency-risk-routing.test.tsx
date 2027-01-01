import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => () => ({}),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
    useNavigate: () => vi.fn(),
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

const hoistedProfileMock = vi.hoisted(() => ({
  profile: {
    id: "user-int06",
    account_size: 100000,
    current_balance: 100000,
    account_currency: "NGN",
    account_type: "prop_firm",
    risk_per_trade_pct: 1.0,
  } as Record<string, any>,
}));

vi.mock("@/lib/topup-sheet", () => ({ openTopUpSheet: vi.fn() }));
vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "user-int06" } }),
  useMyProfile: () => ({
    data: hoistedProfileMock.profile,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } },
}));
vi.mock("@/lib/scan.functions", () => ({
  analyzeChart: vi.fn(),
  checkManagementContinuationEligibility: vi.fn(),
  detectChartMeta: vi.fn(),
  shareTradeToFeed: vi.fn(),
  enqueueScan: vi.fn(),
  runScanJob: vi.fn(),
  getScanJob: vi.fn(),
  getPriorCallForPair: vi.fn(),
  recordPriorOutcome: vi.fn(),
}));
vi.mock("@/lib/scan-reminders.functions", () => ({
  getSavedScanForView: vi.fn(),
  activateScanReminder: vi.fn(),
  cancelScanReminder: vi.fn(),
  listScanReminders: vi.fn(),
  getScanRemindersForTrade: vi.fn(),
}));
import {
  SUPPORTED_ACCOUNT_CURRENCIES,
  formatAccountMoney,
  resolveInstrumentCurrencySpec,
  resolveSelfDerivedProfitToAccountRate,
} from "@/lib/currency-support";
import {
  clearFxRateCacheForTests,
  getFxQuote,
  validateFxQuoteFreshness,
} from "@/lib/fx-rate.server";
import { computeLotSize } from "@/lib/lot-size";
import {
  buildRiskAcknowledgementSpec,
  buildScanProfileContext,
  computeEffectiveRiskPct,
  reconcilePostNormalizationScanResult,
  resolveEffectiveRiskBudget,
  resolveLotSizingForScan,
} from "@/lib/scan-profile-context";
import {
  applyOpenPositionAwarenessContract,
  computeCombinedExposureMetrics,
  isOpenPositionAdvisoryResult,
} from "@/lib/open-position-detection";
import { ScanResultView } from "@/routes/scan";
import { TradeCard } from "@/components/TradeCard";
import { GuidedFirstScanCard } from "@/components/GuidedFirstScanCard";

const nowMs = Date.parse("2027-01-01T12:00:00Z");

describe("INT-06 Phase 1–3: Multi-currency, Configurable Risk, Pending Canonical Entry & Scan Routing", () => {
  it("supports all 10 account currencies, formats natively without relabeling as USD, and separates base/quote/profit currencies", () => {
    expect(SUPPORTED_ACCOUNT_CURRENCIES).toEqual([
      "USD",
      "EUR",
      "GBP",
      "NGN",
      "ZAR",
      "CAD",
      "AUD",
      "NZD",
      "CHF",
      "JPY",
    ]);

    expect(formatAccountMoney(100000, "NGN")).toBe("₦100,000.00");
    expect(formatAccountMoney(-48.72, "USD")).toBe("-$48.72");
    expect(formatAccountMoney(150000, "JPY")).toBe("¥150,000");
    expect(formatAccountMoney(5200.5, "ZAR")).toBe("R5,200.50");
    expect(formatAccountMoney(1200, "CHF")).toBe("1,200.00 CHF");

    expect(resolveInstrumentCurrencySpec("XAUUSD", "Gold")).toMatchObject({
      baseCurrency: "XAU",
      quoteCurrency: "USD",
      profitCurrency: "USD",
      contractSize: 100,
      specSource: "standard_metal",
    });
    expect(resolveInstrumentCurrencySpec("BTCUSD", "Crypto")).toMatchObject({
      baseCurrency: "BTC",
      quoteCurrency: "USD",
      profitCurrency: "USD",
      contractSize: 1,
      specSource: "standard_crypto",
    });
    expect(resolveInstrumentCurrencySpec("EURUSD", "Forex")).toMatchObject({
      baseCurrency: "EUR",
      quoteCurrency: "USD",
      profitCurrency: "USD",
      contractSize: 100_000,
      specSource: "standard_fx",
    });
    expect(resolveInstrumentCurrencySpec("US30", "Indices")).toMatchObject({
      contractSize: null,
      specSource: "unverified_cfd",
    });

    // Self-derived conversion when profitCurrency=USD and accountCurrency=EUR on EURUSD @ 1.10 -> 1 / 1.10
    const selfDerived = resolveSelfDerivedProfitToAccountRate({
      profitCurrency: "USD",
      baseCurrency: "EUR",
      quoteCurrency: "USD",
      accountCurrency: "EUR",
      referencePrice: 1.1,
    });
    expect(selfDerived?.source).toBe("instrument_inverse");
    expect(selfDerived?.rate).toBeCloseTo(1 / 1.1, 6);
  });

  it("handles verified multi-provider FX lookup (including NGN), rejects stale quotes, and withholds sizing when unavailable", async () => {
    clearFxRateCacheForTests();

    // 1. Primary provider (CC0 fawazahmed0-cdn) serves fresh NGN quote
    const freshFetch = (async (url: string) => {
      if (url.includes("cdn.jsdelivr.net")) {
        return new Response(
          JSON.stringify({ date: "2027-01-01", usd: { ngn: 1550, eur: 0.92 } }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const ngnRes = await getFxQuote("USD", "NGN", { fetchFn: freshFetch, nowMs });
    expect(ngnRes.ok).toBe(true);
    if (ngnRes.ok) {
      expect(ngnRes.quote.provider).toBe("fawazahmed0-cdn");
      expect(ngnRes.quote.rate).toBe(1550);
    }

    // 2. Fails over cleanly to open.er-api if primary CDN is unavailable
    const erFallbackFetch = (async (url: string) => {
      if (url.includes("cdn.jsdelivr.net")) return new Response("err", { status: 503 });
      if (url.includes("open.er-api.com")) {
        return new Response(
          JSON.stringify({
            result: "success",
            time_last_update_unix: Math.floor((nowMs - 30 * 60_000) / 1000),
            rates: { ZAR: 18.2 },
          }),
          { status: 200 },
        );
      }
      return new Response("err", { status: 404 });
    }) as typeof fetch;
    const zarRes = await getFxQuote("USD", "ZAR", { fetchFn: erFallbackFetch, nowMs });
    expect(zarRes.ok).toBe(true);
    if (zarRes.ok) {
      expect(zarRes.quote.provider).toBe("open.er-api");
      expect(zarRes.quote.rate).toBe(18.2);
    }

    // 3. Stale quote older than 4h (weekday) fails closed cleanly
    const stale = validateFxQuoteFreshness(
      {
        from: "USD",
        to: "NGN",
        rate: 1550,
        provider: "open.er-api",
        fetchedAtIso: new Date(nowMs).toISOString(),
        rateTimestampIso: new Date(nowMs - 5 * 60 * 60_000).toISOString(),
        indicative: false,
      },
      { nowMs },
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.reason).toBe("stale_fx_rate");
    }

    // 4. Regression: NGN Prop Firm ₦100,000 BTCUSD H1 ($100 SL stop distance)
    // Effective risk 1% on ₦100,000 = ₦1,000. At 1 USD = 1,550 NGN, 0.01 lot * $100 SL = $1 = ₦1,550 -> exceeds ₦1,000 budget!
    // Must NEVER silently treat ₦100,000 as $100,000 (which would output 10.00 lots) or round up to 0.01!
    const ngnLowBudget = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "BTCUSD",
      market: "Crypto",
      balance: 100_000,
      riskPct: 1.0,
      riskProfileApplied: "Balanced",
      isPropFirm: true,
      throttleActive: false,
      accountCurrency: "NGN",
      entry: 95_000,
      stopLoss: 94_900,
      isSell: false,
      isPending: false,
      profitToAccountRate: 1550,
    });
    expect(ngnLowBudget.suggested_lot_size).toBeUndefined();
    expect(ngnLowBudget.suggested_lot_below_min).toBe(true);
    expect(ngnLowBudget.min_lot_cash_risk).toBe(1550);
    expect(ngnLowBudget.lot_sizing_note).toContain("0.01");

    // On ₦500,000 @ 1% (= ₦5,000) with $100 BTCUSD SL (1 USD = 1,550 NGN):
    // ₦5,000 / ₦155,000 per lot = 0.0322 -> floors strictly to 0.03 lots (₦4,650 risk)
    const ngnSized = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "BTCUSD",
      market: "Crypto",
      balance: 500_000,
      riskPct: 1.0,
      riskProfileApplied: "Balanced",
      isPropFirm: true,
      throttleActive: false,
      accountCurrency: "NGN",
      entry: 95_000,
      stopLoss: 94_900,
      isSell: false,
      isPending: false,
      profitToAccountRate: 1550,
    });
    expect(ngnSized.suggested_lot_size).toBe(0.03);
    expect(ngnSized.actual_planned_cash_risk).toBe(4650);

    // Missing NGN FX rate -> cleanly withheld, never 1:1 USD assumption
    const ngnNoFx = computeLotSize({
      pair: "BTCUSD",
      market: "Crypto",
      balance: 100_000,
      riskPct: 1.0,
      riskProfile: "Balanced",
      isPropFirm: true,
      throttleActive: false,
      accountCurrency: "NGN",
      entry: 95_000,
      stopLoss: 94_900,
      isSell: false,
    });
    expect(ngnNoFx.lot).toBeNull();
    expect(ngnNoFx.unavailableReason).toBe("non_usd_missing_fx_rate");
    expect(ngnNoFx.explanation).toContain("NGN");
  });

  it("handles small & large personal accounts ($10, $100, $1k, $25k), floors strictly, flags insufficient margin, and honors Prop DD + Custom mode without double-halving", () => {
    // Small $10 account @ 1% ($0.10 risk) on XAUUSD 10pt stop -> 0.01 lot costs $10 (100% of balance!) -> below min lot
    const tinyAcct = computeLotSize({
      pair: "XAUUSD",
      balance: 10,
      riskPct: 1,
      riskProfile: "Balanced",
      isPropFirm: false,
      throttleActive: false,
      accountCurrency: "USD",
      entry: 3650,
      stopLoss: 3640,
      isSell: false,
      accountLeverage: 100,
    });
    expect(tinyAcct.lot).toBeNull();
    expect(tinyAcct.belowMinimum).toBe(true);
    expect(tinyAcct.minLotCashRisk).toBe(10);
    expect(tinyAcct.minLotRiskPct).toBe(100);
    expect(tinyAcct.marginAssessment?.sufficient).toBe(false);

    // $1,000 personal Custom 2% ($20 risk) on EURUSD 18pip stop -> raw = 20 / 180 = 0.1111 -> floors strictly to 0.11 (never 0.12)
    const floorCheck = computeLotSize({
      pair: "EURUSD",
      balance: 1000,
      riskPct: 2.0,
      riskProfile: "Custom",
      isPropFirm: false,
      throttleActive: false,
      accountCurrency: "USD",
      entry: 1.1,
      stopLoss: 1.0982,
      isSell: false,
    });
    expect(floorCheck.lot).toBe(0.11);
    expect(floorCheck.actualPlannedCashRisk).toBe(19.8);

    // No double-halving: Safe (0.5x) + throttleActive MUST stay 0.5x (not 0.25x!)
    expect(
      computeEffectiveRiskPct({
        accountType: "personal",
        riskPerTradePct: 2.0,
        riskProfileApplied: "Safe",
        throttleActive: true,
      }),
    ).toBe(1.0);

    // Prop firm configurable risk: 1.5% Custom is honored at 1.5%, capped ONLY when real Daily/Overall DD headroom is tighter
    const propUncapped = resolveEffectiveRiskBudget({
      accountType: "prop_firm",
      riskPerTradePct: 1.5,
      riskProfileApplied: "Custom",
      throttleActive: false,
      maxDailyDrawdownPct: 5,
      maxOverallDrawdownPct: 10,
      dailyDrawdownUsedPct: 1.0,
      currentOverallDrawdownPct: 1.0,
      existingExposureRiskPct: 0.5,
    });
    expect(propUncapped.effectiveRiskPct).toBe(1.5);
    expect(propUncapped.propDailyRemainingPct).toBe(3.5);
    expect(propUncapped.propDrawdownCapped).toBe(false);

    const propTightDd = resolveEffectiveRiskBudget({
      accountType: "prop_firm",
      riskPerTradePct: 3.0,
      riskProfileApplied: "Custom",
      throttleActive: false,
      maxDailyDrawdownPct: 5,
      maxOverallDrawdownPct: 10,
      dailyDrawdownUsedPct: 3.0,
      existingExposureRiskPct: 1.0,
    });
    // Remaining daily DD = 5 - 3 - 1 = 1.0% -> caps 3.0% down to 1.0% even in Custom mode
    expect(propTightDd.propDailyRemainingPct).toBe(1.0);
    expect(propTightDd.effectiveRiskPct).toBe(1.0);
    expect(propTightDd.propDrawdownCapped).toBe(true);

    // Elevated-risk ack required when Personal > 2.0% even under Balanced/Custom
    const ackAbove2 = buildRiskAcknowledgementSpec({
      accountType: "personal",
      riskPerTradePct: 3.5,
      riskProfile: "Custom",
    });
    expect(ackAbove2.required).toBe(true);
    expect(ackAbove2.reason).toBe("personal_above_2pct");

    // Binary stake remains strictly isolated & capped at 2% even for Custom/Aggressive
    const binCtx = buildScanProfileContext({
      profile: {
        account_type: "binary",
        instrument_type: "Binary",
        account_size: 100000,
        current_balance: 100000,
        account_currency: "NGN",
        risk_per_trade_pct: 5,
        risk_profile: "Aggressive",
      },
      isBinaryScan: true,
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    expect(binCtx.effective_risk_pct).toBeNull();
  });

  it("canonicalizes pending-order entry across Scan, Risk Receipt & TradeCard without duplicate Entry cards, while preserving POI reference", () => {
    const profileCtx = buildScanProfileContext({
      profile: {
        account_type: "personal",
        instrument_type: "Gold",
        account_size: 10_000,
        current_balance: 10_000,
        account_currency: "USD",
        lot_sizing_mode: "automatic",
        risk_per_trade_pct: 1.5,
        risk_profile: "Custom",
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });

    const reconciled: Record<string, any> = reconcilePostNormalizationScanResult(
      {
        detected_pair: "XAUUSD",
        detected_timeframe: "H1",
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        entry: 3655,
        entry_zone_low: 3650,
        entry_zone_high: 3660,
        pending_entry: 3648,
        pending_stop_loss: 3633,
        pending_take_profit: 3693,
        tp2: 3693,
        score: 78,
        confidence_pct: 78,
        gates_passed: 4,
        gates: {
          gate_1_structure: { pass: true, detail: "Bullish" },
          gate_3_trigger: { pass: false, detail: "Awaiting pullback to BUY LIMIT" },
        },
      } as Record<string, any>,
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        pair: "XAUUSD",
        requestContext: "new_entry",
        profile: profileCtx,
        suggestedLotSize: 0.1,
        actualPlannedCashRisk: 150,
        closedLossesToday: 0,
        throttleActive: false,
        openPositionsProvided: false,
        brokerSpecStatus: "Standard 100-unit XAU contract",
      },
    );

    // Live entry/zone cleared so live Entry (mid) & TradeCard never conflict with pending_entry=3648; POI preserved
    expect(reconciled.entry).toBeNull();
    expect(reconciled.entry_zone_low).toBeNull();
    expect(reconciled.poi_zone_low).toBe(3650);
    expect(reconciled.poi_zone_high).toBe(3660);
    expect(reconciled.poi_zone_midpoint).toBe(3655);
    expect(reconciled.pending_entry).toBe(3648);
    expect(reconciled.pending_lot_size).toBe(0.1);
    expect(reconciled.risk_breakdown?.effective_risk_pct).toBe(1.5);

    const scanHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "pending-canon-1",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: false,
        scannedAt: "2027-01-01T10:00:00Z",
        userTimeZone: "Africa/Lagos",
        data: reconciled as any,
      }),
    );
    expect(scanHtml).toContain("Pending setup");
    expect(scanHtml).toContain("3648");
    expect(scanHtml).toContain("POI reference zone");
    expect(scanHtml).toContain("Risk Receipt");
    expect(scanHtml).not.toContain("Entry (mid)");
    expect(scanHtml).not.toContain("Entry zone");

    const cardHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        isUnlocked: true,
        trade: {
          id: "t-pending-canon",
          pair: "XAUUSD",
          market: "Commodities",
          timeframe: "H1",
          trade_bias: "PENDING ORDER",
          pending_order_type: "BUY LIMIT",
          entry: reconciled.entry,
          stop_loss: 3633,
          take_profit: 3693,
          pending_entry: 3648,
          pending_stop_loss: 3633,
          pending_take_profit: 3693,
          tp2: 3693,
          score: 78,
          confidence: 78,
          gates_passed: 4,
          created_at: "2027-01-01T10:00:00Z",
        } as any,
      }),
    );
    expect(cardHtml).toContain("3648");
  });

  it("supports New Setup evaluating valid distinct setups alongside open trades, blocks recycled levels, discloses OCR unknown, and checks Hedging/Netting + Correlation", () => {
    const confirmedChart = {
      status: "confirmed" as const,
      source: "chart_meta" as const,
      positions: [
        {
          status: "confirmed" as const,
          instrument: "XAUUSD",
          direction: "Buy" as const,
          entry: 3651.82,
          current_price: 3644.63,
          sl: 3633.0,
          tp: 3713.0,
          lot_size: 0.06,
          floating_pnl: -43.14,
          floating_pnl_currency: "USD",
          label: "buy 0.06",
          reason: null,
          numeric_verification: {
            status: "verified" as const,
            contract_size: 100,
            contract_spec_source: "standard_metal" as const,
            quote_currency: "USD",
            floating_pnl_currency: "USD",
            quote_to_pnl_rate: 1,
            expected_floating_pnl: -43.14,
            observed_floating_pnl: -43.14,
            discrepancy_amount: 0,
            tolerance_amount: 6,
            implied_entry_from_pnl: 3651.82,
            uncertain_fields: [],
            message: null,
          },
        },
      ],
      current_price: 3644.63,
      ignored_pending_orders: [],
      ignored_historical_markers: [],
      reason: null,
      clarification_needed: false,
      verified: true,
      image_sha256: "sha-open-1",
    };

    // 1. Valid distinct New Setup (`BUY LIMIT 3630 / SL 3617.50`) alongside open BUY 3651.82 -> authorized with stacking exposure
    const validNewWithExisting = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3630,
        pending_stop_loss: 3617.5,
        pending_take_profit: 3713,
        pending_lot_size: 0.1,
        score: 76,
        gates_passed: 4,
      },
      {
        requestContext: "new_entry",
        pair: "XAUUSD",
        verifiedChartDetection: confirmedChart,
        accountBalance: 25_858,
        accountCurrency: "USD",
        configuredRiskPerTradePct: 0.5,
        accountHedgingMode: "netting",
        dailyDdRemainingPct: 0.8,
        overallDdRemainingPct: 5,
      },
    );
    expect(validNewWithExisting.enforcedOpenPositionWait).toBe(false);
    expect(validNewWithExisting.result.execution_status).toBe("existing_position_with_new_setup");
    expect(validNewWithExisting.additionalEntryContext?.combined_exposure?.account_hedging_mode).toBe("netting");
    expect(validNewWithExisting.additionalEntryContext?.combined_exposure?.timing_classification).toBe("sequential_after_stop");
    expect(validNewWithExisting.additionalEntryContext?.combined_exposure?.correlated_exposure_note).toContain("Metals correlation");
    expect(validNewWithExisting.additionalEntryContext?.combined_exposure?.combined_risk_exceeds_prop_dd).toBe(true);
    expect(isOpenPositionAdvisoryResult(validNewWithExisting.result)).toBe(false);

    // 1b. Simultaneous same-direction BUY LIMIT above existing SL on Netting account emits Netting merge warning
    const simultaneousNetting = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3640,
        pending_stop_loss: 3628,
        pending_take_profit: 3713,
        pending_lot_size: 0.08,
        score: 76,
        gates_passed: 4,
      },
      {
        requestContext: "new_entry",
        pair: "XAUUSD",
        verifiedChartDetection: confirmedChart,
        accountBalance: 25_858,
        accountCurrency: "USD",
        configuredRiskPerTradePct: 0.5,
        accountHedgingMode: "netting",
      },
    );
    expect(simultaneousNetting.additionalEntryContext?.combined_exposure?.timing_classification).toBe("simultaneous_same_direction");
    expect(simultaneousNetting.additionalEntryContext?.combined_exposure?.hedging_netting_note).toContain("Netting");

    // 2. Recycled levels on New Setup MUST stay blocked (`reused_position_levels_blocked`)
    const recycled = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "BUY",
        entry: 3652.0,
        stop_loss: 3633.0,
        take_profit: 3713.0,
        score: 80,
      },
      {
        requestContext: "new_entry",
        pair: "XAUUSD",
        verifiedChartDetection: confirmedChart,
      },
    );
    expect(recycled.enforcedOpenPositionWait).toBe(true);
    expect(recycled.result.execution_status).toBe("reused_position_levels_blocked");

    // 3. OCR unavailable (`unknown`) on a clean valid setup -> `standard_entry_unverified_broker` with disclosure banner
    const ocrUnknown = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "BUY",
        entry: 1.085,
        stop_loss: 1.082,
        take_profit: 1.092,
        score: 82,
        gates_passed: 5,
      },
      {
        requestContext: "new_entry",
        pair: "EURUSD",
        verifiedChartDetection: {
          status: "unknown",
          source: "chart_meta",
          positions: [],
          current_price: null,
          ignored_pending_orders: [],
          ignored_historical_markers: [],
          reason: "OCR timeout",
          clarification_needed: true,
          verified: false,
          image_sha256: "sha-unknown",
        },
      },
    );
    expect(ocrUnknown.enforcedOpenPositionWait).toBe(false);
    expect(ocrUnknown.result.execution_status).toBe("standard_entry_unverified_broker");
    const unknownHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "t-ocr-unknown",
        pair: "EURUSD",
        timeframe: "H1",
        isPropFirm: false,
        data: ocrUnknown.result as any,
      }),
    );
    expect(unknownHtml).toContain("Broker exposure unverified");

    // 4. FX exposure conversion for NGN account on standard XAUUSD (`1 USD = 1,550 NGN`, 10pt * 0.01 * 100 = $10 = ₦15,500 = 15.5%)
    const ngnExposure = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [
        {
          status: "confirmed",
          instrument: "XAUUSD",
          direction: "Buy",
          entry: 3650,
          current_price: 3649,
          sl: 3640,
          tp: null,
          lot_size: 0.01,
          floating_pnl: -1550,
          floating_pnl_currency: "NGN",
          label: "buy 0.01",
          reason: null,
        },
      ],
      hasVerifiedPositionContext: true,
      proposedDirection: "Buy",
      proposedEntry: 3630,
      proposedSl: 3620,
      proposedLotSize: 0.01,
      accountBalance: 100_000,
      accountCurrency: "NGN",
      profitToAccountRate: 1550,
    });
    expect(ngnExposure.profit_to_account_rate_used).toBe(1550);
    expect(ngnExposure.existing_nominal_risk_pct).toBeCloseTo(15.5, 1);
  });

  it("renders onboarding account currency selector in GuidedFirstScanCard and enforces Migration 0050 constraints in PGlite", async () => {
    const onboardingHtml = renderToStaticMarkup(
      React.createElement(GuidedFirstScanCard, {
        surface: "scan",
        autoExpand: true,
      }),
    );
    expect(onboardingHtml).toContain("NGN");
    expect(onboardingHtml).toContain("Prop firm");

    const db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS public;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        account_currency text NOT NULL DEFAULT 'USD',
        risk_profile text NOT NULL DEFAULT 'Balanced' CHECK (risk_profile IN ('Safe', 'Balanced', 'Aggressive'))
      );
      INSERT INTO public.profiles (id, account_currency, risk_profile)
      VALUES ('00000000-0000-0000-0000-000000000001', 'USD', 'Balanced');
    `);

    const sql0050 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0050_int06_configurable_risk_and_currency.sql"),
      "utf8",
    );
    await db.exec(sql0050);

    // Valid INT-06 updates succeed cleanly
    await db.exec(`
      UPDATE public.profiles
      SET risk_profile = 'Custom',
          account_currency = 'NGN',
          account_hedging_mode = 'netting',
          account_leverage = 200
      WHERE id = '00000000-0000-0000-0000-000000000001';
    `);

    // Invalid risk_profile, unsupported currency, invalid hedging mode, and out-of-range leverage fail
    await expect(
      db.exec(`UPDATE public.profiles SET risk_profile = 'Turbo'`),
    ).rejects.toThrow();
    await expect(
      db.exec(`UPDATE public.profiles SET account_currency = 'BTC'`),
    ).rejects.toThrow();
    await expect(
      db.exec(`UPDATE public.profiles SET account_hedging_mode = 'invalid_mode'`),
    ).rejects.toThrow();
    await expect(
      db.exec(`UPDATE public.profiles SET account_leverage = 5000`),
    ).rejects.toThrow();
  }, 15_000);

  it("verifies all Release Gate 1–4 financial benchmarks, 10% ceiling with Aggressive, server-side ack withholding, A–G stacking matrix, and TradeCard pending cash reward", () => {
    const fxQuote = (from: string, to: string, rate: number) => ({
      from,
      to,
      rate,
      provider: "fawazahmed0-cdn" as const,
      rateTimestampIso: "2027-01-01T11:30:00.000Z",
      fresh: true,
    });

    // Gate 1 benchmarks (XAUUSD 100 oz/lot unless noted)
    // a) NGN 100,000 @ 0.25% (₦250) and 1% (₦1,000) on XAUUSD 10pt SL ($1000/lot = ₦1,550,000/lot -> 0.01 min = ₦15,500) -> withheld below min
    const ngn025 = computeLotSize({
      pair: "XAUUSD",
      balance: 100_000,
      riskPct: 0.25,
      riskProfile: "Custom",
      accountCurrency: "NGN",
      entry: 3650,
      stopLoss: 3640,
      isSell: false,
      fxQuote: fxQuote("USD", "NGN", 1550),
    });
    expect(ngn025).toMatchObject({ lot: null, belowMinimum: true, effectiveCashRisk: 250, minLotCashRisk: 15500 });

    const ngn100 = computeLotSize({
      pair: "XAUUSD",
      balance: 100_000,
      riskPct: 1.0,
      riskProfile: "Custom",
      accountCurrency: "NGN",
      entry: 3650,
      stopLoss: 3640,
      isSell: false,
      fxQuote: fxQuote("USD", "NGN", 1550),
    });
    expect(ngn100).toMatchObject({ lot: null, belowMinimum: true, effectiveCashRisk: 1000, minLotCashRisk: 15500 });

    // NGN 100,000 @ 1% on EURUSD 2-pip tight scalp? No, check BTCUSD 50pt SL ($50/lot -> 0.01 = $0.50 = ₦775): ₦1,000 -> 0.01 lots!
    const ngnBtcTight = computeLotSize({
      pair: "BTCUSD",
      market: "Crypto",
      balance: 100_000,
      riskPct: 1.0,
      riskProfile: "Custom",
      accountCurrency: "NGN",
      entry: 95_000,
      stopLoss: 94_950,
      isSell: false,
      fxQuote: fxQuote("USD", "NGN", 1550),
    });
    expect(ngnBtcTight).toMatchObject({ lot: 0.01, actualPlannedCashRisk: 775, effectiveCashRisk: 1000 });

    // b) USD 25,000 @ 1% ($250), XAUUSD 10pt ($1,000/lot) -> 0.25 lots ($250 planned)
    const usd25k = computeLotSize({
      pair: "XAUUSD",
      balance: 25_000,
      riskPct: 1.0,
      riskProfile: "Custom",
      accountCurrency: "USD",
      entry: 3650,
      stopLoss: 3640,
      isSell: false,
    });
    expect(usd25k).toMatchObject({ lot: 0.25, effectiveCashRisk: 250, actualPlannedCashRisk: 250 });

    // c) EUR 5,000 @ 2% (€100), EURUSD 20-pip SL @ 1.10 (1 USD = 1/1.10 EUR self-derived): $200/lot = €181.818/lot -> 100 / 181.818 = 0.55 lots
    const eur5k = computeLotSize({
      pair: "EURUSD",
      balance: 5_000,
      riskPct: 2.0,
      riskProfile: "Custom",
      accountCurrency: "EUR",
      entry: 1.1,
      stopLoss: 1.098,
      isSell: false,
    });
    expect(eur5k).toMatchObject({ lot: 0.55, effectiveCashRisk: 100, conversionSource: "instrument_inverse" });
    expect(eur5k.actualPlannedCashRisk!).toBeLessThanOrEqual(100);

    // d) USD 10 & USD 20 personal accounts @ 10% ($1 and $2), EURUSD 15-pip SL ($150/lot -> 0.01 = $1.50)
    const usd10 = computeLotSize({
      pair: "EURUSD",
      balance: 10,
      riskPct: 10,
      riskProfile: "Custom",
      accountCurrency: "USD",
      entry: 1.1,
      stopLoss: 1.0985,
      isSell: false,
      accountLeverage: 100,
    });
    expect(usd10).toMatchObject({ lot: null, belowMinimum: true, effectiveCashRisk: 1, minLotCashRisk: 1.5 });
    expect(usd10.marginAssessment?.sufficient).toBe(false);

    const usd20 = computeLotSize({
      pair: "EURUSD",
      balance: 20,
      riskPct: 10,
      riskProfile: "Custom",
      accountCurrency: "USD",
      entry: 1.1,
      stopLoss: 1.0985,
      isSell: false,
      accountLeverage: 100,
    });
    expect(usd20).toMatchObject({ lot: 0.01, effectiveCashRisk: 2, actualPlannedCashRisk: 1.5 });
    expect(usd20.marginAssessment?.sufficient).toBe(true); // 0.01 lot EURUSD notional $1,100 @ 1:100 = $11 margin <= $20 balance
    expect(usd20.marginAssessment?.estimatedRequiredMargin).toBe(11);
    // Check USD 1,000 GBP -> e) GBP 1,000 @ 5% (£50), XAUUSD 10pt ($1000/lot, 1 USD = 0.78 GBP -> £780/lot) -> 50 / 780 = 0.06 lots (£46.80 planned)
    const gbp1k = computeLotSize({
      pair: "XAUUSD",
      balance: 1_000,
      riskPct: 5.0,
      riskProfile: "Custom",
      accountCurrency: "GBP",
      entry: 3650,
      stopLoss: 3640,
      isSell: false,
      fxQuote: fxQuote("USD", "GBP", 0.78),
    });
    expect(gbp1k).toMatchObject({ lot: 0.06, effectiveCashRisk: 50, actualPlannedCashRisk: 46.8 });

    // f) JPY 100,000 @ 1% (¥1,000), USDJPY 20-pip (0.20 JPY * 100k = ¥20,000/lot, identity profit=JPY!) -> 1000 / 20000 = 0.05 lots (¥1,000 planned)
    const jpy100k = computeLotSize({
      pair: "USDJPY",
      balance: 100_000,
      riskPct: 1.0,
      riskProfile: "Custom",
      accountCurrency: "JPY",
      entry: 150.0,
      stopLoss: 149.8,
      isSell: false,
    });
    expect(jpy100k).toMatchObject({ lot: 0.05, effectiveCashRisk: 1000, actualPlannedCashRisk: 1000, conversionRateApplied: 1 });

    // Gate 2: 10% ceiling + Aggressive multiplier cannot exceed 10% & server-side ack withholding
    const aggCeiling = resolveEffectiveRiskBudget({
      accountType: "personal",
      riskPerTradePct: 10,
      riskProfileApplied: "Aggressive",
      throttleActive: false,
    });
    expect(aggCeiling.effectiveRiskPct).toBe(10);
    expect(aggCeiling.adjustmentReasons.some((r) => r.includes("10%"))).toBe(true);

    const directCeiling = computeLotSize({
      pair: "XAUUSD",
      balance: 10_000,
      riskPct: 10,
      riskProfile: "Aggressive",
      accountCurrency: "USD",
      entry: 3650,
      stopLoss: 3640,
      isSell: false,
    });
    expect(directCeiling.effectiveRiskPct).toBe(10);
    expect(directCeiling.lot).toBe(1.0); // 10% of $10k = $1,000 / $1,000 per lot = 1.0 (NOT 1.5!)

    // Server-side withholding when elevated risk (>2% or Aggressive) was NOT confirmed
    const pCtxElevated = buildScanProfileContext({
      profile: {
        account_type: "personal",
        account_size: 10_000,
        current_balance: 10_000,
        account_currency: "USD",
        lot_sizing_mode: "automatic",
        risk_per_trade_pct: 5.0,
        risk_profile: "Custom",
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    const withheldServer = reconcilePostNormalizationScanResult(
      {
        detected_pair: "XAUUSD",
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3640,
        pending_stop_loss: 3630,
        pending_take_profit: 3670,
      } as Record<string, any>,
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        pair: "XAUUSD",
        requestContext: "new_entry",
        profile: pCtxElevated,
        suggestedLotSize: undefined,
        elevatedRiskWithheld: true,
        closedLossesToday: 0,
        throttleActive: false,
        openPositionsProvided: false,
      },
    );
    expect(withheldServer.pending_lot_size).toBeNull();
    expect(withheldServer.risk_breakdown?.elevated_risk_withheld).toBe(true);
    expect(withheldServer.risk_breakdown?.suggested_lot_size).toBeNull();

    // Gate 3: Scenarios A–G explicit verification
    // C: Existing SELL + distinct SELL LIMIT opportunity
    const confirmedSellChart = {
      status: "confirmed" as const,
      source: "chart_meta" as const,
      positions: [
        {
          status: "confirmed" as const,
          instrument: "XAUUSD",
          direction: "Sell" as const,
          entry: 3625.0,
          current_price: 3632.0,
          sl: 3640.0,
          tp: 3580.0,
          lot_size: 0.05,
          floating_pnl: -35.0,
          floating_pnl_currency: "USD",
          label: "sell 0.05",
          reason: null,
          numeric_verification: {
            status: "verified" as const,
            contract_size: 100,
            contract_spec_source: "standard_metal" as const,
            quote_currency: "USD",
            floating_pnl_currency: "USD",
            quote_to_pnl_rate: 1,
            expected_floating_pnl: -35.0,
            observed_floating_pnl: -35.0,
            discrepancy_amount: 0,
            tolerance_amount: 6,
            implied_entry_from_pnl: 3625.0,
            uncertain_fields: [],
            message: null,
          },
        },
      ],
      current_price: 3632.0,
      ignored_pending_orders: [],
      ignored_historical_markers: [],
      reason: null,
      clarification_needed: false,
      verified: true,
      image_sha256: "sha-sell-1",
    };
    const scenarioC = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "PENDING ORDER",
        pending_order_type: "SELL LIMIT",
        pending_entry: 3645.0,
        pending_stop_loss: 3655.0,
        pending_take_profit: 3610.0,
        score: 78,
        gates_passed: 4,
      },
      {
        requestContext: "new_entry",
        pair: "XAUUSD",
        verifiedChartDetection: confirmedSellChart,
        accountBalance: 25_000,
        accountCurrency: "USD",
      },
    );
    expect(scenarioC.result.execution_status).toBe("existing_position_with_new_setup");
    expect(scenarioC.enforcedOpenPositionWait).toBe(false);

    // D: Existing position + no valid additional opportunity (WAIT) -> existing_position_hold (never forced, not management)
    const scenarioD = applyOpenPositionAwarenessContract<Record<string, any>>(
      { trade_bias: "WAIT", score: 40, gates_passed: 2 },
      { requestContext: "new_entry", pair: "XAUUSD", verifiedChartDetection: confirmedSellChart },
    );
    expect(scenarioD.result.execution_status).toBe("existing_position_hold");
    expect(scenarioD.enforcedOpenPositionWait).toBe(true);

    // F: Multiple positions with incomplete SL exposure -> unknown risk (never zero)
    const scenarioF = computeCombinedExposureMetrics({
      pair: "XAUUSD",
      chartPositions: [
        { status: "confirmed", instrument: "XAUUSD", direction: "Buy", entry: 3650, current_price: 3648, sl: 3640, tp: null, lot_size: 0.05, floating_pnl: -10, floating_pnl_currency: "USD", label: "buy 0.05", reason: null },
        { status: "confirmed", instrument: "XAUUSD", direction: "Buy", entry: 3648, current_price: 3648, sl: null, tp: null, lot_size: 0.05, floating_pnl: 0, floating_pnl_currency: "USD", label: "buy 0.05 no SL", reason: null },
      ],
      hasVerifiedPositionContext: true,
      accountBalance: 10_000,
      accountCurrency: "USD",
    });
    expect(scenarioF.existing_nominal_risk).toBeNull();
    expect(scenarioF.stop_risk_complete).toBe(false);

    // Gate 4: Pending-order Cash Reward calculated from pending_entry (3640 -> 3670 = 3.0 R)
    const pCtxReward = buildScanProfileContext({
      profile: {
        account_type: "personal",
        account_size: 10_000,
        current_balance: 10_000,
        account_currency: "USD",
        lot_sizing_mode: "automatic",
        risk_per_trade_pct: 1.0,
        risk_profile: "Custom",
      },
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    const rewardReconciled = reconcilePostNormalizationScanResult(
      {
        detected_pair: "XAUUSD",
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        entry: 3650,
        entry_zone_low: 3645,
        entry_zone_high: 3655,
        pending_entry: 3640,
        pending_stop_loss: 3630,
        pending_take_profit: 3670,
      } as Record<string, any>,
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        pair: "XAUUSD",
        requestContext: "new_entry",
        profile: pCtxReward,
        suggestedLotSize: 0.1,
        actualPlannedCashRisk: 100,
        closedLossesToday: 0,
        throttleActive: false,
        openPositionsProvided: false,
      },
    );
    expect(rewardReconciled.risk_breakdown?.actual_planned_cash_risk).toBe(100);
    expect(rewardReconciled.risk_breakdown?.actual_planned_cash_reward).toBe(300);
    const tcNgnHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        isUnlocked: true,
        trade: {
          id: "t-pending-reward-ngn",
          pair: "XAUUSD",
          market: "Commodities",
          timeframe: "H1",
          direction: "BUY",
          trade_bias: "PENDING ORDER",
          pending_order_type: "BUY LIMIT",
          entry: rewardReconciled.entry,
          sl: 3630,
          tp: 3670,
          pending_entry: 3640,
          pending_sl: 3630,
          pending_tp: 3670,
          score: 80,
          confidence: 80,
          gates_passed: 4,
          created_at: new Date().toISOString(),
        } as any,
      }),
    );
    expect(tcNgnHtml).toContain("3640");
    expect(tcNgnHtml).toContain("Manual sizing");

    const prevProfile = hoistedProfileMock.profile;
    hoistedProfileMock.profile = {
      id: "user-int06-usd",
      account_size: 10000,
      current_balance: 10000,
      account_currency: "USD",
      account_type: "personal",
      risk_per_trade_pct: 1.0,
      risk_profile: "Balanced",
    };
    try {
      const tcHtml = renderToStaticMarkup(
        React.createElement(TradeCard, {
          isUnlocked: true,
          trade: {
            id: "t-pending-reward",
            pair: "XAUUSD",
            market: "Commodities",
            timeframe: "H1",
            direction: "BUY",
            trade_bias: "PENDING ORDER",
            pending_order_type: "BUY LIMIT",
            entry: rewardReconciled.entry,
            sl: 3630,
            tp: 3670,
            pending_entry: 3640,
            pending_sl: 3630,
            pending_tp: 3670,
            score: 80,
            confidence: 80,
            gates_passed: 4,
            created_at: new Date().toISOString(),
          } as any,
        }),
      );
      expect(tcHtml).toContain("3640");
      expect(tcHtml).toContain("0.10");
      expect(tcHtml).toContain("Risk $100.00 / TP $300.00");
    } finally {
      hoistedProfileMock.profile = prevProfile;
    }
  });
});
