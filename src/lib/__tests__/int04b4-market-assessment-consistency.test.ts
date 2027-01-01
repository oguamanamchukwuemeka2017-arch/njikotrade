import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const geminiChatMock = vi.fn();
const adminState: {
  insertedTrades: Record<string, any>[];
  refundCalls: Record<string, any>[];
} = {
  insertedTrades: [],
  refundCalls: [],
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } },
}));

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: vi.fn(async () => ({
    key: "test-gemini-placeholder-key",
    source: "env",
    keys: ["test-gemini-placeholder-key"],
  })),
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
                    data: {
                      content:
                        "Master Prompt v39.0 mock — POSITION MARKER PRIORITY: open_position_detected requires WAIT when request_context !== additional_entry.",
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
        return { data: { ok: true, charge_id: "chg-int04b4", used_free_scan: false }, error: null };
      }
      if (fn === "persist_completed_scan_trade") {
        const id = `trade-int04b4-${adminState.insertedTrades.length + 1}`;
        adminState.insertedTrades.push({ id, ...params._trade });
        return { data: { ok: true, trade_id: id }, error: null };
      }
      if (fn === "refund_scan_credits") {
        adminState.refundCalls.push(params);
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  },
}));

import { PUBLIC_FEED_TRADE_COLUMNS } from "@/lib/feed";
import { computeLotSize } from "@/lib/lot-size";
import {
  applyOpenPositionAwarenessContract,
  buildPreviousMarketAssessmentContext,
  detectReusedExistingPositionLevels,
  isOpenPositionAdvisoryResult,
  type DetectedPositionItem,
} from "@/lib/open-position-detection";
import { resolveExecutionPresentationSummary } from "@/lib/result-display";
import {
  canAutoPostScanResult,
  reconcilePostNormalizationScanResult,
} from "@/lib/scan-profile-context";
import { runAnalysis } from "@/lib/scan-engine.server";

function dec21OpenBuy(): DetectedPositionItem {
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
    label: "BUY 0.06, -43.14 USD",
    status: "confirmed",
    reason: "MT5 open BUY marker",
  };
}

function makeChainableSupabase(previousTrades: Record<string, any>[]) {
  const mockProfile = {
    id: "u-int04b4",
    account_type: "prop_firm",
    instrument_type: "Commodities",
    allowed_instruments: null,
    account_size: 25858,
    current_balance: 25858,
    account_currency: "USD",
    risk_per_trade_pct: 0.5,
    risk_profile: "Balanced",
    lot_sizing_mode: "automatic",
    user_timezone: "Africa/Lagos",
    auto_post_enabled: true,
    prop_firm_stage: "Phase 1",
    credits_balance: 500,
    subscription_credits: 0,
  };
  const mkChain = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      neq: () => chain,
      not: () => chain,
      gte: () => chain,
      lte: () => chain,
      order: () => chain,
      limit: () => chain,
      insert: async () => ({ data: null, error: null }),
      update: () => chain,
      maybeSingle: async () => {
        if (table === "profiles") {
          return { data: mockProfile, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: any) => {
        if (table === "trades") return resolve({ data: previousTrades, error: null });
        return resolve({ data: [], error: null });
      },
    };
    return chain;
  };
  return {
    from: mkChain,
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") return { data: [mockProfile], error: null };
      return { data: null, error: null };
    },
  } as any;
}

describe("INT-04B-4 Market Assessment Independence & Consistency Memory", () => {
  beforeEach(() => {
    vi.stubEnv("POSITION_DETECTION_HMAC_SECRET", "int04b4-test-attestation-secret-only");
    geminiChatMock.mockReset();
    adminState.insertedTrades = [];
    adminState.refundCalls = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("1 & 2. separates BUY and SELL market bias when prior execution was withheld from neutral WAIT", () => {
    const now = new Date("2026-12-21T12:25:00Z");
    const buyWithheld = buildPreviousMarketAssessmentContext({
      rows: [
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          trade_bias: "WAIT",
          score: 80,
          gates_passed: 5,
          scanned_at: "2026-12-21T12:23:00Z",
          scan_audit: {
            execution_authorized: false,
            execution_status: "existing_position_hold",
            open_position_detected: true,
            market_opportunity: {
              bias: "Buy",
              score: 80,
              gates_passed: 5,
              gates_total: 5,
              alignment: "aligned",
            },
          },
        },
      ],
      pair: "XAUUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });

    expect(buyWithheld.available).toBe(true);
    expect(buyWithheld.metadata_status).toBe("complete");
    expect(buyWithheld.previous_market_bias).toBe("Buy");
    expect(buyWithheld.previous_market_score).toBe(80);
    expect(buyWithheld.previous_gates_passed).toBe(5);
    expect(buyWithheld.previous_execution_status).toBe("existing_position_hold");
    expect(buyWithheld.previous_position_restriction).toBe(true);
    expect(buyWithheld.is_genuine_neutral_wait).toBe(false);
    expect(buyWithheld.memory_summary).toContain("NOT a neutral WAIT verdict");

    const sellWithheld = buildPreviousMarketAssessmentContext({
      rows: [
        {
          pair: "EURUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          trade_bias: "WAIT",
          score: 76,
          gates_passed: 4,
          scanned_at: "2026-12-21T12:15:00Z",
          scan_audit: {
            execution_authorized: false,
            execution_status: "existing_position_hold",
            open_position_detected: true,
            market_opportunity: {
              bias: "Sell",
              score: 76,
              gates_passed: 4,
              gates_total: 5,
              alignment: "conflicting",
            },
          },
        },
      ],
      pair: "EURUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });
    expect(sellWithheld.previous_market_bias).toBe("Sell");
    expect(sellWithheld.is_genuine_neutral_wait).toBe(false);
    expect(sellWithheld.previous_position_restriction).toBe(true);
  });

  it("3, 4 & 5. distinguishes genuine neutral WAIT, safety-downgraded WAIT, and missing historical metadata", () => {
    const now = new Date("2026-12-21T12:25:00Z");

    const neutralWait = buildPreviousMarketAssessmentContext({
      rows: [
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          trade_bias: "WAIT",
          score: 42,
          gates_passed: 2,
          scanned_at: "2026-12-21T11:30:00Z",
          scan_audit: {
            execution_authorized: true,
            execution_status: "standard_entry",
            normalized_verdict: "WAIT",
          },
        },
      ],
      pair: "XAUUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });
    expect(neutralWait.previous_market_bias).toBe("WAIT");
    expect(neutralWait.is_genuine_neutral_wait).toBe(true);
    expect(neutralWait.is_safety_downgraded_wait).toBe(false);
    expect(neutralWait.previous_position_restriction).toBe(false);

    const safetyWait = buildPreviousMarketAssessmentContext({
      rows: [
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          trade_bias: "WAIT",
          score: 68,
          gates_passed: 4,
          invalidation_reason: "Safety check: stop distance=3 from 3650 (minimum=8 points)",
          scanned_at: "2026-12-21T11:45:00Z",
          scan_audit: {
            safety_downgraded: true,
            raw_trade_bias: "BUY",
            execution_status: "no_valid_setup",
          },
        },
      ],
      pair: "XAUUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });
    expect(safetyWait.is_safety_downgraded_wait).toBe(true);
    expect(safetyWait.is_genuine_neutral_wait).toBe(false);
    expect(safetyWait.previous_market_bias).toBe("BUY");

    // Pre-INT-04A historical WAIT triggered by position marker without market_opportunity metadata:
    // Must preserve uncertainty (null market_bias) instead of inventing Buy/Sell OR neutral WAIT
    const missingMeta = buildPreviousMarketAssessmentContext({
      rows: [
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          trade_bias: "WAIT",
          score: 75,
          gates_passed: 5,
          flags: ["open_position_detected"],
          open_position: { status: "confirmed", direction: "Buy", entry: 3651.82 },
          scanned_at: "2026-12-21T11:10:00Z",
          scan_audit: null,
        },
      ],
      pair: "XAUUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });
    expect(missingMeta.metadata_status).toBe("partial_historical");
    expect(missingMeta.previous_position_restriction).toBe(true);
    expect(missingMeta.previous_market_bias).toBeNull();
    expect(missingMeta.is_genuine_neutral_wait).toBe(false);
    expect(missingMeta.uncertainty_note).toContain("lacks independent market_opportunity bias");
  });

  it("6. blocks prospective setups reusing existing position entry & SL while allowing independent setups sharing a structural TP", () => {
    const pos = dec21OpenBuy();

    // Case 6a: AI copies existing BUY (3651.82 / SL 3633.00 / TP 3713.00) as a prospective additional entry
    const reused = applyOpenPositionAwarenessContract(
      {
        trade_bias: "BUY",
        entry: 3651.82,
        stop_loss: 3633.0,
        take_profit: 3713.0,
        score: 80,
        confidence_pct: 80,
        gates_passed: 5,
        risk_reward_ratio: 3.25,
      } as Record<string, any>,
      {
        requestContext: "additional_entry",
        pair: "XAUUSD",
        userPositions: [{ direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713, lot_size: 0.06 }],
        verifiedChartDetection: {
          status: "confirmed",
          source: "chart_meta",
          positions: [pos],
          current_price: 3644.63,
          ignored_pending_orders: [],
          ignored_historical_markers: [],
          reason: null,
          clarification_needed: false,
          verified: true,
          image_sha256: "sha-dec21",
        },
      },
    );
    expect(reused.enforcedOpenPositionWait).toBe(true);
    expect(reused.result.trade_bias).toBe("WAIT");
    expect(reused.result.execution_authorized).toBe(false);
    expect(reused.result.execution_status).toBe("reused_position_levels_blocked");
    expect(reused.result.entry).toBeNull();
    expect(reused.result.stop_loss).toBeNull();
    expect(reused.result.no_entry_reason).toContain("replicated the existing open position");
    expect(isOpenPositionAdvisoryResult(reused.result)).toBe(true);
    expect(
      resolveExecutionPresentationSummary(reused.result, {
        openPosAdvisory: true,
        actionable: false,
        hasPending: false,
      }).restrictionLabel,
    ).toBe("Replicated existing position levels");

    // Case 6b: Independent Dec 21 BUY LIMIT (3630.00 / SL 3617.50) sharing ONLY structural target TP 3713.00 -> allowed
    const checkIndependent = detectReusedExistingPositionLevels({
      parsed: {
        trade_bias: "PENDING ORDER",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3630.0,
        pending_stop_loss: 3617.5,
        pending_take_profit: 3713.0,
      },
      pair: "XAUUSD",
      userPositions: [{ direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713, lot_size: 0.06 }],
      chartPositions: [pos],
    });
    expect(checkIndependent.reused).toBe(false);
  });

  it("8, 9 & 10. scopes memory by instrument, timeframe, trade_type, scan_mode, recency, and permits genuine market changes", () => {
    const now = new Date("2026-12-21T12:25:00Z");

    // Wrong pair, wrong timeframe, wrong trade_type, wrong scan_mode -> ignored
    const scopedOut = buildPreviousMarketAssessmentContext({
      rows: [
        { pair: "EURUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry", trade_bias: "SELL", score: 85, scanned_at: "2026-12-21T12:20:00Z" },
        { pair: "XAUUSD", timeframe: "H4", trade_type: "Scalp", scan_mode: "entry", trade_bias: "SELL", score: 85, scanned_at: "2026-12-21T12:20:00Z" },
        { pair: "XAUUSD", timeframe: "H1", trade_type: "Swing", scan_mode: "entry", trade_bias: "SELL", score: 85, scanned_at: "2026-12-21T12:20:00Z" },
        { pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "management", trade_bias: "HOLD", score: 75, scanned_at: "2026-12-21T12:20:00Z" },
      ],
      pair: "XAUUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });
    expect(scopedOut.available).toBe(false);
    expect(scopedOut.metadata_status).toBe("none");

    // Stale H1 scan (> 720m old) -> excluded cleanly
    const stale = buildPreviousMarketAssessmentContext({
      rows: [
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          trade_bias: "BUY",
          score: 80,
          scanned_at: "2026-12-20T21:00:00Z", // 925m earlier
        },
      ],
      pair: "XAUUSD",
      timeframe: "H1",
      tradeType: "Scalp",
      scanMode: "entry",
      now,
    });
    expect(stale.available).toBe(false);
    expect(stale.metadata_status).toBe("stale");
    expect(stale.previous_market_bias).toBeNull();

    // Genuine market structure flip from Buy -> Sell passes through untouched (no anchoring)
    const flipped: Record<string, any> = reconcilePostNormalizationScanResult(
      {
        detected_pair: "XAUUSD",
        detected_timeframe: "H1",
        trade_bias: "SELL",
        entry: 3665.0,
        stop_loss: 3677.5,
        take_profit: 3630.0,
        risk_reward_ratio: 2.8,
        score: 82,
        confidence_pct: 82,
        gates_passed: 5,
      } as Record<string, any>,
      {
        isBinary: false,
        isManagement: false,
        safetyDowngraded: false,
        pair: "XAUUSD",
        requestContext: "new_entry",
        verifiedChartDetection: {
          status: "none",
          source: "chart_meta",
          positions: [],
          current_price: 3665,
          ignored_pending_orders: [],
          ignored_historical_markers: [],
          reason: null,
          clarification_needed: false,
          verified: true,
          image_sha256: "clean-sha",
        },
        profile: {
          account_type: "personal",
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
          auto_post_enabled: true,
          prop_firm_stage: "Phase 1",
          prop_firm_rules: null,
          structuredProfileFields: {},
        },
        suggestedLotSize: 0.1,
        actualPlannedCashRisk: 125,
        closedLossesToday: 0,
        throttleActive: false,
      },
    );
    expect(flipped.trade_bias).toBe("SELL");
    expect(flipped.execution_status).toBe("standard_entry");
  });

  it("7, 11, 12, 13 & 14. verifies before/after consistency prompt inputs via runAnalysis and preserves privacy, autosize & billing", async () => {
    const priorDec21Scan1 = {
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Scalp",
      scan_mode: "entry",
      trade_bias: "WAIT",
      score: 80,
      gates_passed: 5,
      scanned_at: new Date(Date.now() - 120_000).toISOString(),
      created_at: new Date(Date.now() - 120_000).toISOString(),
      scan_audit: {
        execution_authorized: false,
        execution_status: "existing_position_hold",
        open_position_detected: true,
        market_opportunity: { bias: "Buy", score: 80, gates_passed: 5, gates_total: 5 },
      },
    };

    const userSupabase = makeChainableSupabase([priorDec21Scan1]);
    const capturedUserMessages: string[] = [];

    // Mock Gemini: call #1 = position extractor, call #2 = grading under additional_entry
    geminiChatMock.mockImplementation(async (req: any) => {
      const msgText = (req?.messages ?? [])
        .map((m: any) =>
          Array.isArray(m?.content)
            ? m.content.map((c: any) => c?.text ?? "").join("\n")
            : String(m?.content ?? ""),
        )
        .join("\n");
      capturedUserMessages.push(msgText);
      if (
        msgText.includes("Extract ONLY visible open-position markers") &&
        !msgText.includes("Analyze the attached chart")
      ) {
        return {
          ok: true,
          status: 200,
          model: "gemini-3.5-flash-lite",
          body: {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    position_status: "confirmed",
                    current_price: 3644.63,
                    positions: [dec21OpenBuy()],
                    ignored_markers: [],
                  }),
                },
              },
            ],
          },
        };
      }
      return {
        ok: true,
        status: 200,
        model: "gemini-3.1-flash-lite",
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  detected_pair: "XAUUSD",
                  detected_timeframe: "H1",
                  trade_bias: "PENDING ORDER",
                  pending_order_type: "BUY LIMIT",
                  pending_entry: 3630.0,
                  pending_stop_loss: 3605.0, // >= 25.0pt H1 XAUUSD v39.0 Part 5 floor (updated from legacy 12.5pt)
                  pending_take_profit: 3713.0,
                  risk_reward_ratio: 3.32,
                  score: 75,
                  confidence_pct: 75,
                  gates_passed: 4,
                  gates: {
                    trend_ema_sync: { passed: true, detail: "Bullish" },
                    liquidity_sweep: { passed: true, detail: "Swept low" },
                    candle_displacement: { passed: true, detail: "Strong" },
                    premium_discount: { passed: true, detail: "Discount" },
                    correlation_sync: { passed: false, detail: "Neutral" },
                  },
                  detected_positions: [dec21OpenBuy()],
                  overall_rationale: "Pullback demand at 3630.00.",
                  risk_assessment: "Manage combined gold risk.",
                  what_would_flip_it: "Loss of 3617.50.",
                  key_levels_watch: ["3630", "3713"],
                }),
              },
            },
          ],
        },
      };
    });

    const res: any = await runAnalysis(
      {
        market: "Commodities",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "additional_entry",
        image_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        image_mime: "image/png",
        open_positions: [{ direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713.0, lot_size: 0.06 }],
      } as any,
      { supabase: userSupabase, userId: "u-int04b4" },
    );

    const gradingPrompt = capturedUserMessages.find((m) => m.includes("Analyze the attached chart"));
    expect(gradingPrompt).toBeDefined();
    // Before INT-04B-4 this was: "previous_scan_verdict": "WAIT"
    // After INT-04B-4 it carries independent market memory instead of a false neutral WAIT:
    expect(gradingPrompt).toContain('"previous_scan_verdict": "Buy"');
    expect(gradingPrompt).toContain('"previous_market_bias": "Buy"');
    expect(gradingPrompt).toContain('"previous_execution_status": "existing_position_hold"');
    expect(gradingPrompt).toContain('"is_genuine_neutral_wait": false');
    expect(gradingPrompt).toContain("NEVER copy an existing position's filled entry and stop loss");

    expect(res.result.execution_status).toBe("additional_entry_authorized");
    expect(res.result.pending_order_type).toBe("BUY LIMIT");
    expect(res.result.pending_lot_size).toBe(0.05);
    expect(res.result.charged_credits).toBe(60);
    expect(res.result.additional_entry_context?.combined_exposure?.potential_cumulative_loss).toBe(237.92);

    // Non-publishable guard when levels are reused & Community privacy invariance
    expect(
      canAutoPostScanResult({
        autoPostEnabled: true,
        binaryResult: false,
        safetyDowngraded: false,
        parsed: { execution_status: "reused_position_levels_blocked", execution_authorized: false, flags: ["existing_position_levels_reused"] },
        actionable: false,
        hasPending: false,
        gateTally: { total: 5, ratio: 1 },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      }),
    ).toEqual({ live: false, pending: false });
    expect(PUBLIC_FEED_TRADE_COLUMNS).not.toContain("additional_entry_context");
    expect(PUBLIC_FEED_TRADE_COLUMNS).not.toContain("market_opportunity");
    expect(
      computeLotSize({
        pair: "XAUUSD",
        balance: 25858,
        riskPct: 0.5,
        riskProfile: "Balanced",
        isPropFirm: true,
        entry: 3630.0,
        stopLoss: 3617.5,
      }),
    ).toMatchObject({ lot: 0.1, belowMinimum: false });
  });
});
