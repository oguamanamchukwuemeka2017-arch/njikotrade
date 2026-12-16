import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  useSession: () => ({ user: { id: "user-mgmt-1" } }),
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
const capturedUserMessages: string[] = [];
const insertedTrades: Record<string, any>[] = [];
const chargeCosts: number[] = [];

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: vi.fn(async () => ({ key: "AIzaSyTestKey", source: "env", keys: ["AIzaSyTestKey"] })),
}));

vi.mock("@/lib/gemini-fetch.server", () => ({
  GRADING_MODELS: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
  geminiChat: async (payload: any, ...rest: any[]) => {
    const textPart = payload?.messages?.[1]?.content?.find?.((c: any) => c?.type === "text")?.text;
    if (typeof textPart === "string") capturedUserMessages.push(textPart);
    return geminiChatMock(payload, ...rest);
  },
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

vi.mock("@/lib/fx-rate.server", () => ({
  getFxRate: vi.fn(async () => 1),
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
                    data: {
                      content: "Master Prompt v39.0 mock",
                      version_label: "v39.0-njikotrade-production",
                    },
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
        chargeCosts.push(Number(params._cost ?? 0));
        return { data: { ok: true, charge_id: `chg-${chargeCosts.length}`, used_free_scan: false }, error: null };
      }
      if (fn === "persist_completed_scan_trade") {
        const id = `mgmt-trade-${insertedTrades.length + 1}`;
        insertedTrades.push({ id, ...params._trade });
        return { data: { ok: true, trade_id: id }, error: null };
      }
      return { data: null, error: null };
    },
  },
}));

import { runAnalysis } from "@/lib/scan-engine.server";
import {
  buildManagementCoachAndExposureSummary,
  canonicalizeManagementAction,
  computePositionManagementMetrics,
  reconcilePositionManagementEntry,
} from "@/lib/trade-management";
import { evaluateFloating, estimateFloatingCash } from "@/lib/scan-shared";
import { ManagementResultView } from "@/routes/scan";

function makeMgmtSupabase(priorHistoryRows: Record<string, any>[] = []) {
  return {
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") {
        return {
          data: [
            {
              account_type: "personal",
              instrument_type: "Forex",
              account_size: 10000,
              current_balance: 10000,
              account_currency: "USD",
              risk_per_trade_pct: 1,
              lot_sizing_mode: "automatic",
              risk_profile: "Balanced",
              timezone: "WAT",
              auto_post_enabled: false,
            },
          ],
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      const payload = table === "trades" ? { data: priorHistoryRows, error: null } : { data: [], error: null };
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        not: () => chain,
        gte: () => chain,
        lte: () => chain,
        is: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: null, error: null }),
        update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
        then: (resolve: any, reject: any) => Promise.resolve(payload).then(resolve, reject),
      };
      return chain;
    },
  } as any;
}

describe("INT-3 Trade Management Intelligence Restoration", () => {
  beforeEach(() => {
    geminiChatMock.mockReset();
    capturedUserMessages.length = 0;
    insertedTrades.length = 0;
    chargeCosts.length = 0;
  });

  it("canonicalizes both Master Prompt Part 10 JOB B underscore actions and app action names", () => {
    expect(canonicalizeManagementAction("MOVE_SL_TO_BREAKEVEN")).toBe("MOVE SL TO BREAKEVEN");
    expect(canonicalizeManagementAction("TRAIL_SL")).toBe("TRAIL SL");
    expect(canonicalizeManagementAction("CLOSE_NOW")).toBe("CLOSE NOW");
    expect(canonicalizeManagementAction("PARTIAL_CLOSE")).toBe("PARTIAL CLOSE");
    expect(canonicalizeManagementAction("HOLD")).toBe("HOLD");
  });

  it("replays the 12 historical & edge-case management fixture categories faithfully", async () => {
    const replayMatrix: Record<string, any>[] = [];

    // 1. fda0df35: 63.6% TP progress, +1.49R — under restored Part 10 prompt (without old inertia trap),
    //    MOVE_SL_TO_BREAKEVEN applies cost-adjusted BE @ 3645.26 + 50% partial hint + spread disclaimer;
    //    meanwhile a structurally justified HOLD at >= 50% TP is preserved with breakeven_eligible advisory note.
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                positions: [
                  {
                    position_id: "XAUUSD_Buy_3644.96",
                    label: "BUY 0.04",
                    detected_position: {
                      direction: "Buy",
                      pair: "XAUUSD",
                      entry: 3644.96,
                      current_sl: 3615,
                      current_tp: 3715,
                      lot_size: 0.04,
                      current_price: 3689.54,
                    },
                    action: "MOVE_SL_TO_BREAKEVEN",
                    suggested_new_sl: 3644.96,
                    reasoning: "Price has reached +1.49R and 63.6% progress toward TP; move stop to breakeven.",
                    invalidation_level: "3615.00 (SL level)",
                    next_check: "Price approaching 3715.00 TP or retracement below 3650.00",
                    confidence_pct: 85,
                  },
                ],
                exposure_warning: null,
              }),
            },
          },
        ],
      },
    });
    const resFda = await runAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Single",
        scan_mode: "management",
        current_price: 3689.54,
        open_positions: [{ direction: "Buy", entry: 3644.96, sl: 3615, tp: 3715, lot_size: 0.04 }],
        pay_with: "credits",
      } as any,
      { supabase: makeMgmtSupabase(), userId: "user-mgmt-1" },
    );
    const pFda = resFda.result.positions![0];
    expect(chargeCosts[0]).toBe(40); // Preserves flat 40 CR management scan fee
    expect(pFda.progress_to_tp_pct).toBe(63.6);
    expect(pFda.unrealized_r).toBe(1.49);
    expect(pFda.recommended_action).toBe("MOVE SL TO BREAKEVEN");
    expect(pFda.new_sl).toBe(3645.26); // 3644.96 + 0.30 (3-pip XAUUSD estimated spread)
    expect(pFda.part10_note).toContain("50% partial profit");
    expect(pFda.part10_note).toContain("not guaranteed protection");
    expect(pFda.advisory_only).toBe(true);
    expect(capturedUserMessages[0]).not.toContain("do not flip-flop");
    replayMatrix.push({
      id: "fda0df35",
      before: "HOLD (Strong)",
      after: `${pFda.recommended_action} @ ${pFda.new_sl}`,
      tpPct: pFda.progress_to_tp_pct,
      rMultiple: pFda.unrealized_r,
    });

    // 1b. Structurally justified HOLD at 63.6% TP / +1.49R stays HOLD while establishing break-even eligibility
    const justifiedHoldAtBeMilestone = reconcilePositionManagementEntry({
      rawDet: {
        action: "HOLD",
        hold_strength: "Strong",
        reasoning: "Holding wide at 3615 to allow normal pullback into M15 demand before 3715 sweep.",
        invalidation_level: "H1 close below 3630 demand",
        next_check: "Wait for H1 reaction above 3695",
        confidence_pct: 82,
      },
      userInput: { direction: "Buy", entry: 3644.96, sl: 3615, tp: 3715, lot_size: 0.04 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: 3689.54,
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Buy", entry: 3644.96, currentPrice: 3689.54 }),
      quoteCcy: "USD",
    });
    expect(justifiedHoldAtBeMilestone.recommended_action).toBe("HOLD");
    expect(justifiedHoldAtBeMilestone.new_sl).toBeNull();
    expect(justifiedHoldAtBeMilestone.eligibility.breakeven_eligible).toBe(true);
    expect(justifiedHoldAtBeMilestone.cost_adjusted_be_sl).toBe(3645.26);
    expect(justifiedHoldAtBeMilestone.part10_note).toContain("Part 10 Break-Even Eligible");
    expect(justifiedHoldAtBeMilestone.part10_note).toContain("not guaranteed protection");

    // 2. 18a829df: ~0.99R, tp=null, historical HOLD -> legitimately preserved HOLD
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                positions: [
                  {
                    direction: "Buy",
                    entry: 3649.52,
                    current_sl: 3635,
                    current_tp: null,
                    lot_size: 0.08,
                    current_price: 3663.84,
                    action: "HOLD",
                    hold_strength: "Moderate",
                    reasoning: "Position is testing liquidity above entry with bullish structure intact.",
                    invalidation_level: "3635.00 (recent structural low)",
                    next_check: "Price retest of 3671.00 or drop below 3650.00",
                    confidence_pct: 75,
                  },
                ],
              }),
            },
          },
        ],
      },
    });
    const res18a = await runAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Single",
        scan_mode: "management",
        current_price: 3663.84,
        open_positions: [{ direction: "Buy", entry: 3649.52, sl: 3635, tp: null, lot_size: 0.08 }],
        pay_with: "credits",
      } as any,
      { supabase: makeMgmtSupabase(), userId: "user-mgmt-1" },
    );
    const p18a = res18a.result.positions![0];
    expect(p18a.progress_to_tp_pct).toBeNull();
    expect(p18a.unrealized_r).toBe(0.99);
    expect(p18a.recommended_action).toBe("HOLD");
    expect(p18a.hold_strength).toBe("Moderate");
    expect(p18a.missing_verifications!.join(" ")).toContain("Current TP is not set");
    replayMatrix.push({
      id: "18a829df",
      before: "HOLD (Moderate)",
      after: `HOLD (${p18a.hold_strength})`,
      tpPct: p18a.progress_to_tp_pct,
      rMultiple: p18a.unrealized_r,
    });

    // 3. ef8cad76: floating loss (-0.58R) + previously contaminated management history strictly isolated
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                positions: [
                  {
                    direction: "Buy",
                    entry: 3675.02,
                    sl: 3660,
                    tp: 3705,
                    lot_size: 0.08,
                    current_price: 3666.34,
                    // Simulate AI falsely requesting MOVE_SL_TO_BREAKEVEN while underwater
                    action: "MOVE_SL_TO_BREAKEVEN",
                    suggested_new_sl: 3675.32,
                    reasoning: "Testing support.",
                    invalidation_level: "3660.00",
                    next_check: "Close below 3660.00 or reclaim 3675.02",
                    confidence_pct: 65,
                  },
                ],
              }),
            },
          },
        ],
      },
    });
    const resEf8 = await runAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Single",
        scan_mode: "management",
        current_price: 3666.34,
        open_positions: [{ direction: "Buy", entry: 3675.02, sl: 3660, tp: 3705, lot_size: 0.08 }],
        pay_with: "credits",
      } as any,
      {
        supabase: makeMgmtSupabase([
          // Legacy unverified row without matching broker ticket must be isolated out
          {
            id: "old-trade-row",
            management_action: "HOLD",
            management_new_sl: null,
            created_at: "2026-12-10T10:00:00Z",
            sl: 3660,
            tp: 3705,
            open_position: {},
          },
        ]),
        userId: "user-mgmt-1",
      },
    );
    const pEf8 = resEf8.result.positions![0];
    expect(pEf8.floating_status).toBe("loss");
    expect(pEf8.unrealized_r).toBe(-0.58);
    expect(pEf8.recommended_action).toBe("HOLD");
    expect(pEf8.new_sl).toBeNull();
    expect(pEf8.guardrail_note).toContain("Safety override");
    expect(resEf8.result.previous_actions).toEqual([]);
    replayMatrix.push({
      id: "ef8cad76",
      before: "HOLD / underwater loss",
      after: `${pEf8.recommended_action} (${pEf8.hold_strength}, guardrail active)`,
      tpPct: pEf8.progress_to_tp_pct,
      rMultiple: pEf8.unrealized_r,
    });

    // 4. Position already at breakeven WITHOUT original_sl: never substitutes current BE SL for original risk
    const movedWithoutOriginal = computePositionManagementMetrics({
      pair: "XAUUSD",
      direction: "Buy",
      entry: 3650,
      currentSl: 3650.5,
      tp: 3700,
      currentPrice: 3680,
    });
    expect(movedWithoutOriginal.protection_status).toBe("protected_breakeven");
    expect(movedWithoutOriginal.initial_risk_points).toBeNull();
    expect(movedWithoutOriginal.initial_risk_source).toBe("unavailable");
    expect(movedWithoutOriginal.unrealized_r).toBeNull();
    expect(movedWithoutOriginal.progress_to_tp_pct).toBe(60);
    expect(movedWithoutOriginal.eligibility.breakeven_eligible).toBe(false);
    expect(movedWithoutOriginal.missing_verifications.join(" ")).toContain("Original SL was not provided");
    replayMatrix.push({
      id: "already_be_no_orig_sl",
      after: "HOLD (BE protected, initial risk unverified)",
      tpPct: movedWithoutOriginal.progress_to_tp_pct,
      rMultiple: movedWithoutOriginal.unrealized_r,
    });

    // 4b. Position already at breakeven WITH explicit original_sl computes true R-multiple cleanly
    const movedWithOriginal = computePositionManagementMetrics({
      pair: "XAUUSD",
      direction: "Buy",
      entry: 3650,
      currentSl: 3650.5,
      originalSl: 3635,
      tp: 3700,
      currentPrice: 3680,
    });
    expect(movedWithOriginal.protection_status).toBe("protected_breakeven");
    expect(movedWithOriginal.initial_risk_points).toBe(15);
    expect(movedWithOriginal.initial_risk_source).toBe("original_sl");
    expect(movedWithOriginal.unrealized_r).toBe(2.0);

    // 5. Trailing stop eligibility past 75% TP (`TRAIL_SL` -> `TRAIL SL`)
    const trailPos = reconcilePositionManagementEntry({
      rawDet: {
        action: "TRAIL_SL",
        suggested_new_sl: 3680,
        reasoning: "Price passed 75% to TP and formed a higher low swing at 3680.",
        invalidation_level: "3680.00",
        next_check: "Close at 3700 TP",
        confidence_pct: 82,
      },
      userInput: { direction: "Buy", entry: 3650, sl: 3650.5, original_sl: 3635, tp: 3700, lot_size: 0.1 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: 3691,
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Buy", entry: 3650, currentPrice: 3691 }),
      quoteCcy: "USD",
    });
    expect(trailPos.recommended_action).toBe("TRAIL SL");
    expect(trailPos.new_sl).toBe(3680);
    expect(trailPos.progress_to_tp_pct).toBe(82);
    expect(trailPos.eligibility.trail_eligible).toBe(true);
    replayMatrix.push({
      id: "trail_82pct",
      after: `${trailPos.recommended_action} @ ${trailPos.new_sl}`,
      tpPct: trailPos.progress_to_tp_pct,
      rMultiple: trailPos.unrealized_r,
    });

    // 6. Approaching / reaching TP (EURUSD Sell 92% -> trail_eligible via >= 75%, no arbitrary 90% strategy threshold)
    const nearTpMetrics = computePositionManagementMetrics({
      pair: "EURUSD",
      direction: "Sell",
      entry: 1.09,
      currentSl: 1.092,
      tp: 1.08,
      currentPrice: 1.0808,
    });
    expect(nearTpMetrics.progress_to_tp_pct).toBe(92);
    expect(nearTpMetrics.eligibility.trail_eligible).toBe(true);
    expect(nearTpMetrics.cost_adjusted_be_sl).toBe(1.08985); // 1.09 - 1.5 pips (0.00015)

    // 7. Confirmed structural invalidation -> CLOSE_NOW preserved cleanly
    const closeNowPos = reconcilePositionManagementEntry({
      rawDet: {
        action: "CLOSE_NOW",
        reasoning: "Confirmed opposite bearish MSS closed below H1 demand at 3665.",
        invalidation_level: "Confirmed break below 3665",
        next_check: "Wait for fresh London session structure",
        confidence_pct: 88,
      },
      userInput: { direction: "Buy", entry: 3670, sl: 3655, tp: 3710, lot_size: 0.05 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: 3663,
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Buy", entry: 3670, currentPrice: 3663 }),
      quoteCcy: "USD",
    });
    expect(closeNowPos.recommended_action).toBe("CLOSE NOW");
    expect(closeNowPos.new_sl).toBeNull();
    expect(closeNowPos.management_reasoning).toContain("bearish MSS");

    // 8. Missing current price -> explains clearly, never fabricates progress/R or claims high confidence
    const missingPricePos = reconcilePositionManagementEntry({
      rawDet: {
        action: "HOLD",
        hold_strength: "Strong",
        confidence_pct: 88,
        reasoning: "Awaiting live quote.",
        invalidation_level: "3635",
        next_check: "Next H1 candle",
      },
      userInput: { direction: "Buy", entry: 3650, sl: 3635, tp: 3700 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: null,
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Buy", entry: 3650, currentPrice: null }),
      quoteCcy: "USD",
    });
    expect(missingPricePos.floating_status).toBe("unknown");
    expect(missingPricePos.progress_to_tp_pct).toBeNull();
    expect(missingPricePos.unrealized_r).toBeNull();
    expect(missingPricePos.confidence_pct).toBeNull();
    expect(missingPricePos.hold_strength).toBe("Weak");
    expect(missingPricePos.missing_verifications.join(" ")).toContain("Current market price is missing");

    // 9. No-stop position -> triggers no_stop_flag coach note
    const noStopPos = reconcilePositionManagementEntry({
      rawDet: { action: "HOLD", reasoning: "Open position without SL.", invalidation_level: "3630", next_check: "Set SL now" },
      userInput: { direction: "Buy", entry: 3650, sl: null, tp: 3700 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: 3660,
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Buy", entry: 3650, currentPrice: 3660 }),
      quoteCcy: "USD",
    });
    expect(noStopPos.protection_status).toBe("no_stop");
    expect(noStopPos.eligibility.no_stop).toBe(true);
    const coachSummary = buildManagementCoachAndExposureSummary({ pair: "XAUUSD", positions: [noStopPos] });
    expect(coachSummary.coach_notes[0]).toContain("no_stop_flag");

    // 10. Direction-aware Sell inside cost band -> flat, rejects BE
    const flatSellPos = reconcilePositionManagementEntry({
      rawDet: { action: "MOVE_SL_TO_BREAKEVEN", suggested_new_sl: 3700, reasoning: "Slightly below entry." },
      userInput: { direction: "Sell", entry: 3700, sl: 3712, tp: 3670 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: 3699.9, // only 1 pip below entry (< 3 pip spread band)
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Sell", entry: 3700, currentPrice: 3699.9 }),
      quoteCcy: "USD",
    });
    expect(flatSellPos.floating_status).toBe("flat");
    expect(flatSellPos.within_cost_band).toBe(true);
    expect(flatSellPos.recommended_action).toBe("HOLD");
    expect(flatSellPos.new_sl).toBeNull();

    // 11. Rejects stop recommendation that loosens existing protection or sits on wrong side of current price
    const loosenRejected = reconcilePositionManagementEntry({
      rawDet: { action: "TRAIL_SL", suggested_new_sl: 3675, reasoning: "Trail to 3675." },
      userInput: { direction: "Buy", entry: 3650, sl: 3680, original_sl: 3635, tp: 3720 },
      index: 0,
      pair: "XAUUSD",
      accountCurrency: "USD",
      suppliedCurrentPrice: 3695,
      quoteToAccountRate: null,
      cashEstimate: null,
      floating: evaluateFloating({ pair: "XAUUSD", direction: "Buy", entry: 3650, currentPrice: 3695 }),
      quoteCcy: "USD",
    });
    expect(loosenRejected.recommended_action).toBe("HOLD");
    expect(loosenRejected.new_sl).toBeNull();
    expect(loosenRejected.guardrail_note).toContain("loosen existing stop protection");

    // 12. Multi-position independence + stacked exposure warning + ScanResultView advisory display
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                positions: [
                  {
                    direction: "Buy",
                    entry: 3650,
                    sl: 3635,
                    tp: 3700,
                    lot_size: 0.05,
                    current_price: 3680,
                    action: "MOVE_SL_TO_BREAKEVEN",
                    suggested_new_sl: 3650.3,
                    reasoning: "Leg 1 in +2R profit.",
                    invalidation_level: "3650.00",
                    next_check: "3700 TP test",
                  },
                  {
                    direction: "Buy",
                    entry: 3686,
                    sl: 3671,
                    tp: 3715,
                    lot_size: 0.05,
                    current_price: 3680,
                    action: "MOVE_SL_TO_BREAKEVEN",
                    suggested_new_sl: 3686,
                    reasoning: "Leg 2.",
                    invalidation_level: "3671.00",
                    next_check: "Reclaim 3686",
                  },
                ],
              }),
            },
          },
        ],
      },
    });
    const multiRes = await runAnalysis(
      {
        image_base64: "abc",
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Single",
        scan_mode: "management",
        current_price: 3680,
        open_positions: [
          { direction: "Buy", entry: 3650, sl: 3635, tp: 3700, lot_size: 0.05 },
          { direction: "Buy", entry: 3686, sl: 3671, tp: 3715, lot_size: 0.05 },
        ],
        pay_with: "credits",
      } as any,
      { supabase: makeMgmtSupabase(), userId: "user-mgmt-1" },
    );
    expect(multiRes.result.positions).toHaveLength(2);
    expect(multiRes.result.positions![0].recommended_action).toBe("MOVE SL TO BREAKEVEN");
    expect(multiRes.result.positions![0].unrealized_r).toBe(2.0);
    expect(multiRes.result.positions![1].recommended_action).toBe("HOLD");
    expect(multiRes.result.positions![1].unrealized_r).toBe(-0.4);
    expect(multiRes.result.positions![1].guardrail_note).toContain("Safety override");
    expect(multiRes.result.exposure_warning).toContain("stacked XAUUSD Buy positions");

    // Verify UI rendering of ManagementResultView shows progress, R-multiple, Original SL, and advisory language
    const mgmtHtml = renderToStaticMarkup(
      <ManagementResultView
        tradeId="mgmt-ui-1"
        pair="XAUUSD"
        timeframe="H1"
        data={resFda.result as any}
      />,
    );
    expect(mgmtHtml).toContain("Recommended action (advisory)");
    expect(mgmtHtml).toContain("MOVE SL TO BREAKEVEN");
    expect(mgmtHtml).toContain("63.6%");
    expect(mgmtHtml).toContain("+1.49R");
    expect(mgmtHtml).toContain("3645.26");
    expect(mgmtHtml).toContain("What changes this recommendation");
    expect(mgmtHtml).toContain("You stay in complete control");

    console.info("MANAGEMENT_REPLAY_MATRIX", JSON.stringify(replayMatrix));
  });
});
