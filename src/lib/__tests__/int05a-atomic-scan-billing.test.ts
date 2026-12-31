import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatPartialWaitRefundBanner,
  MANAGEMENT_SCAN_FEE,
  TRADE_TYPE_COSTS,
  WAIT_REVIEW_FEE,
} from "@/lib/scan-shared";
import {
  isExecutionExplicitlyBlockedForBilling,
  safetyKeepsFullCharge,
} from "@/lib/scan-safety";

const { engineState, geminiChatMock } = vi.hoisted(() => ({
  engineState: {
    activeProfile: {
      id: "u-int05a",
      account_type: "personal",
      current_balance: 1000,
      risk_per_trade_pct: 1,
      lot_sizing_mode: "automatic",
      account_currency: "USD",
      credits: 400,
      purchased_credits: 400,
      subscription_credits: 0,
      free_scans_remaining: 0,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 3,
      auto_post_enabled: false,
      subscription_plan: null as string | null,
      subscription_expires_at: null as string | null,
    },
    authorizeOverride: null as Record<string, any> | null,
    persistOverride: null as Record<string, any> | null,
    refundFailedOverride: null as Record<string, any> | null,
    liveJobOverride: null as Record<string, any> | null,
    persistCalls: [] as Record<string, any>[],
    refundScanCreditsCalls: [] as Record<string, any>[],
    refundFailedCalls: [] as Record<string, any>[],
    insertedTrades: [] as Record<string, any>[],
    chartDetectionStatus: "none" as "none" | "confirmed" | "suspected" | "unknown",
    chartDetectionPositions: [] as any[],
  },
  geminiChatMock: vi.fn(),
}));

const PROMPT_CONTENT = "Master Prompt v39.0 mock — INT-05A billing & atomic refund suite.";

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: async () => ({ key: "test-gemini-key", keys: ["test-gemini-key"] }),
}));

vi.mock("@/lib/scan-field-map.server", () => ({
  resolveFieldMap: async () => ({}),
}));

vi.mock("@/lib/position-extraction.server", () => ({
  computeImageSha256: async () => "sha-int05a",
  resolveVerifiedChartPositionDetection: async () => ({
    detection: {
      status: engineState.chartDetectionStatus,
      source: engineState.chartDetectionStatus === "none" ? "none" : "chart_meta",
      positions: engineState.chartDetectionPositions,
      current_price: 3650.0,
      ignored_pending_orders: [],
      ignored_historical_markers: [],
      reason: engineState.chartDetectionStatus === "unknown" ? "unavailable" : null,
      clarification_needed: engineState.chartDetectionStatus !== "none",
      verified: engineState.chartDetectionStatus !== "unknown",
      image_sha256: "sha-int05a",
    },
    attempts: [],
    fallbackCalled: false,
  }),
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
                    data: { content: PROMPT_CONTENT, version_label: "v39.0-njikotrade-production" },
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
      if (table === "scan_jobs") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: engineState.liveJobOverride,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "user_roles") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        insert: async () => ({ error: null }),
      };
    },
    rpc: async (fn: string, params: Record<string, any>) => {
      if (fn === "authorize_scan_job_debit") {
        return {
          data: engineState.authorizeOverride ?? {
            ok: true,
            charge_id: "chg-int05a",
            used_free_scan: false,
          },
          error: null,
        };
      }
      if (fn === "persist_completed_scan_trade") {
        engineState.persistCalls.push(params);
        if (engineState.persistOverride) {
          return { data: engineState.persistOverride, error: null };
        }
        const id = `trade-int05a-${engineState.insertedTrades.length + 1}`;
        engineState.insertedTrades.push({ id, ...params._trade });
        const cost = Number(params._job_result?.charged_credits ?? 60);
        const partialRetained = params._partial_refund_target_retained;
        const partialSettled = partialRetained != null;
        return {
          data: {
            ok: true,
            trade_id: id,
            partial_refund_settled: partialSettled,
            charged_credits: partialSettled ? partialRetained : cost,
            refunded_credits: partialSettled ? Math.max(0, Number(params._job_result?.refund_requested_credits ?? 0)) : 0,
            refund_requested_credits: Number(params._job_result?.refund_requested_credits ?? 0),
            refund_non_restorable_credits: 0,
            partial_refund_status: partialSettled ? "refunded" : "none",
            wallet_refunded: partialSettled ? Math.max(0, Number(params._job_result?.refund_requested_credits ?? 0)) : 0,
            subscription_refunded: 0,
          },
          error: null,
        };
      }
      if (fn === "refund_scan_credits") {
        engineState.refundScanCreditsCalls.push(params);
        return { data: 400, error: null };
      }
      if (fn === "refund_failed_scan_job") {
        engineState.refundFailedCalls.push(params);
        return {
          data: engineState.refundFailedOverride ?? {
            confirmed: true,
            refunded: true,
            refund_status: "refunded",
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  },
}));

vi.mock("@/lib/gemini-fetch.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gemini-fetch.server")>(
    "@/lib/gemini-fetch.server",
  );
  return {
    ...actual,
    geminiChat: (...args: any[]) => geminiChatMock(...args),
  };
});

import { runAnalysis } from "@/lib/scan-engine.server";

function makeUserSupabase() {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    not: () => chain,
    in: () => chain,
    lt: () => chain,
    lte: () => chain,
    gt: () => chain,
    gte: () => chain,
    filter: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (val: any) => void) => resolve({ data: [], error: null }),
  };
  return {
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") {
        return { data: [{ ...engineState.activeProfile }], error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      if (table === "trades") return chain;
      if (table === "scan_outcomes") {
        return {
          ...chain,
          insert: async () => ({ error: null }),
        };
      }
      return chain;
    },
  };
}

const VALID_IMG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("INT-05A: Application billing rules across 60/100/140/200 CR, WAIT, advisories & fencing", () => {
  beforeEach(() => {
    engineState.authorizeOverride = null;
    engineState.persistOverride = null;
    engineState.refundFailedOverride = null;
    engineState.liveJobOverride = null;
    engineState.persistCalls = [];
    engineState.refundScanCreditsCalls = [];
    engineState.refundFailedCalls = [];
    engineState.insertedTrades = [];
    engineState.chartDetectionStatus = "none";
    engineState.chartDetectionPositions = [];
    geminiChatMock.mockReset();
  });

  it("1. keeps 15 CR and passes atomic partial refund on safety-downgraded non-actionable WAIT across all paid tiers (60/100/140/200 CR)", async () => {
    for (const tradeType of ["Scalp", "Single", "Swing", "Position"] as const) {
      engineState.persistCalls = [];
      engineState.refundScanCreditsCalls = [];
      const tierCost = TRADE_TYPE_COSTS[tradeType];

      // Model returns Lean Buy with missing entry/SL/TP -> repair fails -> safety-downgraded WAIT
      geminiChatMock.mockResolvedValue({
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
                  trade_bias: "Lean Buy",
                  entry: null,
                  stop_loss: null,
                  take_profit: null,
                  score: 60,
                  confidence_pct: 60,
                  gates_passed: 3,
                  gates: {
                    trend_ema_sync: { passed: true, detail: "Up" },
                    liquidity_sweep: { passed: true, detail: "Swept" },
                    candle_displacement: { passed: false, detail: "Weak" },
                  },
                  overall_rationale: "Dec 21 style incomplete prices.",
                  key_levels_watch: ["3640-3650"],
                }),
              },
            },
          ],
        },
      });

      const res = await runAnalysis(
        {
          market: "Forex",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: tradeType,
          scan_mode: "entry",
          image_base64: VALID_IMG_BASE64,
          image_mime: "image/png",
        } as any,
        { supabase: makeUserSupabase(), userId: "u-int05a" },
      );

      expect(res.result.trade_bias).toBe("WAIT");
      expect(res.result.charged_credits).toBe(WAIT_REVIEW_FEE);
      expect(res.result.refunded_credits).toBe(tierCost - WAIT_REVIEW_FEE);
      expect(engineState.refundScanCreditsCalls).toHaveLength(0);
      expect(engineState.persistCalls).toHaveLength(1);
      expect(engineState.persistCalls[0]!._partial_refund_target_retained).toBe(WAIT_REVIEW_FEE);
    }
  });

  it("2. charges full fee ONLY for genuine non-blocked deliverables; never counts stray numeric levels when explicitly blocked", async () => {
    expect(safetyKeepsFullCharge(true, false)).toBe(false);
    expect(safetyKeepsFullCharge(false, true)).toBe(true);
    expect(
      isExecutionExplicitlyBlockedForBilling({
        trade_bias: "Buy",
        entry: 3650,
        stop_loss: 3630,
        take_profit: 3690,
        execution_authorized: false,
      }),
    ).toBe(true);
    expect(
      isExecutionExplicitlyBlockedForBilling({
        trade_bias: "Buy",
        entry: 3650,
        stop_loss: 3630,
        take_profit: 3690,
        hard_block_triggered: true,
      }),
    ).toBe(true);

    // 2a. Valid actionable Buy -> full 60 CR, no partial refund param
    geminiChatMock.mockResolvedValueOnce({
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
                trade_bias: "Buy",
                entry: 3650,
                stop_loss: 3625, // >= 25.0pt H1 XAUUSD v39.0 Part 5 floor (updated from legacy 15pt)
                take_profit: 3700,
                tp2: 3700,
                score: 82,
                confidence_pct: 80,
                gates_passed: 4,
                gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true } },
              }),
            },
          },
        ],
      },
    });
    const act = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(act.result.charged_credits).toBe(60);
    expect(act.result.refunded_credits).toBe(0);
    expect(engineState.persistCalls[0]!._partial_refund_target_retained).toBeUndefined();

    // 2a2. Valid pending BUY LIMIT setup -> full 60 CR
    engineState.persistCalls = [];
    geminiChatMock.mockResolvedValueOnce({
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
                pending_entry: 3630,
                pending_stop_loss: 3605, // >= 25.0pt H1 XAUUSD v39.0 Part 5 floor (updated from legacy 15pt)
                pending_take_profit: 3685,
                risk_reward_ratio: 2.2,
                score: 76,
                confidence_pct: 76,
                gates_passed: 4,
                gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true } },
              }),
            },
          },
        ],
      },
    });
    const pendAct = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(pendAct.result.charged_credits).toBe(60);
    expect(pendAct.result.refunded_credits).toBe(0);
    expect(engineState.persistCalls[0]!._partial_refund_target_retained).toBeUndefined();

    // 2a3. Genuine market WAIT with hard_block_triggered + stray levels must still refund to 15 CR
    engineState.persistCalls = [];
    geminiChatMock.mockResolvedValueOnce({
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
                trade_bias: "WAIT",
                hard_block_triggered: true,
                hard_block_reason: "Spread/news hard block",
                entry: 3650,
                stop_loss: 3635,
                take_profit: 3685,
                score: 45,
                confidence_pct: 40,
                gates_passed: 2,
              }),
            },
          },
        ],
      },
    });
    const blockedStray = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(blockedStray.result.charged_credits).toBe(WAIT_REVIEW_FEE);
    expect(blockedStray.result.refunded_credits).toBe(45);
    expect(engineState.persistCalls[0]!._partial_refund_target_retained).toBe(WAIT_REVIEW_FEE);

    // 2b. Existing-position hold -> 15 CR review fee atomically on persist
    engineState.persistCalls = [];
    engineState.chartDetectionStatus = "confirmed";
    engineState.chartDetectionPositions = [
      {
        instrument: "XAUUSD",
        direction: "Buy",
        entry: 3651.82,
        current_price: 3644.63,
        sl: 3633,
        tp: 3713,
        lot_size: 0.06,
        status: "confirmed",
        label: "BUY 0.06, -43.14 USD",
      },
    ];
    geminiChatMock.mockResolvedValueOnce({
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
                trade_bias: "Buy",
                entry: 3651.82,
                stop_loss: 3633,
                take_profit: 3713,
                score: 80,
                confidence_pct: 80,
                gates_passed: 5,
                detected_positions: engineState.chartDetectionPositions,
              }),
            },
          },
        ],
      },
    });
    const holdRes = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(holdRes.result.execution_status).toBe("existing_position_hold");
    expect(holdRes.result.charged_credits).toBe(WAIT_REVIEW_FEE);
    expect(holdRes.result.refunded_credits).toBe(45);
    expect(engineState.persistCalls[0]!._partial_refund_target_retained).toBe(WAIT_REVIEW_FEE);

    // 2c. Reused position levels in additional_entry -> 15 CR review fee
    engineState.persistCalls = [];
    geminiChatMock.mockResolvedValueOnce({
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
                trade_bias: "Buy",
                entry: 3651.82,
                stop_loss: 3633,
                take_profit: 3713,
                score: 80,
                confidence_pct: 80,
                gates_passed: 5,
              }),
            },
          },
        ],
      },
    });
    const reusedRes = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "additional_entry",
        open_positions: [{ direction: "Buy", entry: 3651.82, sl: 3633, tp: 3713, lot_size: 0.06 }],
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(reusedRes.result.execution_status).toBe("reused_position_levels_blocked");
    expect(reusedRes.result.charged_credits).toBe(WAIT_REVIEW_FEE);
    expect(reusedRes.result.refunded_credits).toBe(45);

    // 2d. Trade Management stays 40 CR
    engineState.persistCalls = [];
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                positions: [
                  {
                    direction: "Buy",
                    entry: 3651.82,
                    recommended_action: "HOLD",
                    new_sl: null,
                    management_reasoning: "Structure intact.",
                    confidence_pct: 75,
                  },
                ],
              }),
            },
          },
        ],
      },
    });
    const mgmt = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "management",
        open_positions: [{ direction: "Buy", entry: 3651.82, sl: 3633, tp: 3713, lot_size: 0.06 }],
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(mgmt.result.charged_credits).toBe(MANAGEMENT_SCAN_FEE);
    expect(mgmt.result.refunded_credits).toBe(0);
    expect(engineState.refundScanCreditsCalls).toHaveLength(0);
  });

  it("3. aborts cleanly without double-refund when lease expired / persistence aborted on a WAIT scan", async () => {
    engineState.persistOverride = { ok: false, aborted: true, reason: "job_already_error_or_refunded" };
    geminiChatMock.mockResolvedValueOnce({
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
                trade_bias: "WAIT",
                score: 35,
                confidence_pct: 35,
                gates_passed: 2,
              }),
            },
          },
        ],
      },
    });

    await expect(
      runAnalysis(
        {
          market: "Forex",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          image_base64: VALID_IMG_BASE64,
          image_mime: "image/png",
        } as any,
        {
          supabase: makeUserSupabase(),
          userId: "u-int05a",
          scanJobId: "job-late-lease",
          executionToken: "tok-late",
        },
      ),
    ).rejects.toThrow("job_already_error_or_refunded");

    // Critical invariant: ZERO pre-persist refund_scan_credits AND ZERO failure refund on fencing abort
    expect(engineState.refundScanCreditsCalls).toHaveLength(0);
    expect(engineState.refundFailedCalls).toHaveLength(0);

    // 3b. Missing chargeId after legacy persistence never triggers untracked refund_scan_credits
    engineState.authorizeOverride = { ok: true, charge_id: null, used_free_scan: false };
    engineState.persistOverride = { ok: true, trade_id: "t-untracked" };
    engineState.refundScanCreditsCalls = [];
    geminiChatMock.mockResolvedValueOnce({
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
                trade_bias: "WAIT",
                score: 35,
                confidence_pct: 35,
                gates_passed: 2,
              }),
            },
          },
        ],
      },
    });
    const noChargeWait = await runAnalysis(
      {
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: VALID_IMG_BASE64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int05a" },
    );
    expect(engineState.refundScanCreditsCalls).toHaveLength(0);
    expect(noChargeWait.result.refunded_credits).toBe(0);
    expect(noChargeWait.result.charged_credits).toBe(60);
  });

  it("4. formats honest customer-facing refund banners across full, capped, and expired-sub outcomes", () => {
    expect(
      formatPartialWaitRefundBanner({
        charged_credits: 15,
        refunded_credits: 45,
        refund_non_restorable_credits: 0,
      }),
    ).toEqual({
      show: true,
      tone: "primary",
      message: "15 CR charged for analysis — 45 CR refunded.",
    });

    expect(
      formatPartialWaitRefundBanner({
        charged_credits: 40,
        refunded_credits: 20,
        refund_non_restorable_credits: 25,
        partial_refund_status: "partial_sub_capped",
      }),
    ).toMatchObject({
      show: true,
      tone: "warning",
      message: expect.stringContaining("20 CR refunded to your balance (25 CR from subscription could not be restored"),
    });

    expect(
      formatPartialWaitRefundBanner({
        charged_credits: 60,
        refunded_credits: 0,
        refund_non_restorable_credits: 45,
        partial_refund_status: "sub_expired_not_restored",
      }),
    ).toMatchObject({
      show: true,
      tone: "warning",
      message: expect.stringContaining("45 CR from the subscription portion could not be restored"),
    });
  });
});

describe("INT-05A: PGlite SQL verification of migration 0046 (atomic persistence + reverse-source partial refunds)", () => {
  const db = new PGlite();
  const uMix = "00000000-0000-4000-8000-000000000901";
  const uSubCap = "00000000-0000-4000-8000-000000000902";
  const uFree = "00000000-0000-4000-8000-000000000903";

  beforeAll(async () => {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE OR REPLACE FUNCTION public.update_updated_at_column()
      RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        credits integer NOT NULL DEFAULT 0,
        purchased_credits integer NOT NULL DEFAULT 0,
        referral_credits integer NOT NULL DEFAULT 0,
        free_scans_remaining integer NOT NULL DEFAULT 0,
        free_scans_expires_at timestamptz,
        onboarding_free_scans_granted integer NOT NULL DEFAULT 0,
        onboarding_free_scans_used integer NOT NULL DEFAULT 0,
        signup_bonus_claimed boolean NOT NULL DEFAULT true,
        onboarding_ad_scans_allowed integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_used integer NOT NULL DEFAULT 0,
        subscription_credits integer NOT NULL DEFAULT 0,
        subscription_plan text,
        subscription_daily_credits integer NOT NULL DEFAULT 0,
        subscription_expires_at timestamptz,
        subscription_last_refill_on date,
        subscription_next_refill_at timestamptz,
        timezone text
      );
      CREATE TABLE public.onboarding_scan_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        step integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.credit_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        type text NOT NULL,
        amount integer NOT NULL,
        description text,
        reference text,
        credit_source_type text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        market text, pair text, timeframe text, trade_type text, status text, shared boolean DEFAULT false,
        scan_mode text, scanned_at timestamptz, scan_duration_ms integer, scan_audit jsonb,
        entry numeric, sl numeric, tp numeric, tp1 numeric, tp2 numeric, tp3 numeric,
        pending_order_type text, pending_entry numeric, pending_sl numeric, pending_tp numeric, pending_lot_size numeric,
        direction text, score integer, gates jsonb, gates_passed integer,
        invalidation_triggered boolean DEFAULT false, invalidation_reason text,
        confidence_pct integer, trade_bias text, risk_reward_ratio numeric,
        risk_assessment text, prop_firm_notes text, overall_rationale text, flags jsonb, image_url text,
        position_key text, open_position jsonb, detected_position jsonb,
        management_action text, management_new_sl numeric, management_reasoning text,
        management_invalidation text, management_next_check text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.scan_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        status text NOT NULL DEFAULT 'queued',
        input jsonb NOT NULL DEFAULT '{}'::jsonb,
        result jsonb,
        trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
        error_code text,
        attempts integer NOT NULL DEFAULT 0,
        started_at timestamptz,
        lease_expires_at timestamptz,
        last_heartbeat_at timestamptz,
        finished_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.consume_free_scan() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN -1; END $$;
      CREATE OR REPLACE FUNCTION public.consume_onboarding_ad_scan(_trade_type text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END $$;
      CREATE OR REPLACE FUNCTION public.spend_purchased_portion(_user_id uuid, _amount integer) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      INSERT INTO auth.users (id, email) VALUES ('${uMix}', 'mix@e.com'), ('${uSubCap}', 'cap@e.com'), ('${uFree}', 'free@e.com');
    `);

    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0014_three_free_scan_onboarding.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0015_phase4_daily_credits.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0021_idempotent_scan_credit_protection.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0046_scan_partial_wait_refund_protection.sql", import.meta.url), "utf8"));

    await db.exec(`
      INSERT INTO public.profiles (
        id, credits, purchased_credits, referral_credits,
        free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used,
        subscription_credits, subscription_daily_credits, subscription_plan, subscription_expires_at,
        subscription_last_refill_on, subscription_next_refill_at
      ) VALUES
        ('${uMix}', 40, 20, 15, 0, 0, 0, 20, 1500, 'Weekly Pro', now() + interval '4 days', (now() AT TIME ZONE 'UTC')::date, (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'),
        ('${uSubCap}', 0, 0, 0, 0, 0, 0, 1480, 1500, 'Weekly Pro', now() + interval '4 days', (now() AT TIME ZONE 'UTC')::date, (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'),
        ('${uFree}', 0, 0, 0, 3, 3, 0, 0, 0, NULL, NULL, NULL, NULL);
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  it("restores mixed debit in exact reverse consumption order atomically inside persist_completed_scan_trade and blocks double/failure refunds", async () => {
    // Mixed user has 20 sub + 40 wallet (20 non-purchased [15 referral + 5 free] + 20 purchased) = 60 CR total.
    const ins = await db.query<{ id: string }>(
      "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id",
      [uMix],
    );
    const jobId = ins.rows[0]!.id;
    const tok = (await db.query<{ execution_token: string }>("SELECT execution_token FROM public.scan_jobs WHERE id = $1", [jobId])).rows[0]!.execution_token;

    const deb = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Mixed 60 CR scan', $3) AS r",
      [jobId, uMix, tok],
    );
    const chargeId = deb.rows[0]!.r.charge_id;
    expect(deb.rows[0]!.r).toMatchObject({
      ok: true,
      wallet_credits_deducted: 40,
      purchased_credits_deducted: 20,
      referral_credits_deducted: 15,
      subscription_credits_deducted: 20,
    });

    // Cannot run standalone partial refund BEFORE completed persistence
    const prePersistRef = await db.query<{ r: any }>(
      "SELECT public.apply_completed_scan_partial_refund($1, $2, 15, 'premature') AS r",
      [chargeId, uMix],
    );
    expect(prePersistRef.rows[0]!.r).toEqual({ ok: false, aborted: true, reason: "scan_not_completed" });

    // Atomic persist + partial WAIT refund (keeps 15 CR, refunds 45 CR in reverse consumption order:
    // 20 purchased + 20 non-purchased (15 referral + 5 free) + 5 subscription = 45 CR restored!)
    const tradePayload = { market: "Forex", pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry", trade_bias: "WAIT", scan_audit: { scan_job_id: jobId } };
    const persistRes = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, $6::jsonb, 15, 'WAIT verdict refund') AS r",
      [jobId, chargeId, uMix, tok, JSON.stringify(tradePayload), JSON.stringify({ trade_bias: "WAIT", charged_credits: 15, refunded_credits: 45 })],
    );
    expect(persistRes.rows[0]!.r).toMatchObject({
      ok: true,
      partial_refund_settled: true,
      charged_credits: 15,
      refunded_credits: 45,
      wallet_refunded: 40,
      purchased_refunded: 20,
      referral_refunded: 15,
      subscription_refunded: 5,
      partial_refund_status: "refunded",
    });

    const prof = (await db.query<any>("SELECT credits, purchased_credits, referral_credits, subscription_credits FROM public.profiles WHERE id = $1", [uMix])).rows[0]!;
    expect(prof).toEqual({ credits: 40, purchased_credits: 20, referral_credits: 15, subscription_credits: 5 });

    // Replaying partial refund or failure refund afterward does NOTHING
    const replayPartial = await db.query<{ r: any }>(
      "SELECT public.apply_completed_scan_partial_refund($1, $2, 15, 'dup') AS r",
      [chargeId, uMix],
    );
    expect(replayPartial.rows[0]!.r).toMatchObject({ ok: true, already_refunded: true, refunded_credits: 45 });

    const failAfterDone = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'late fail') AS r",
      [jobId, uMix],
    );
    expect(failAfterDone.rows[0]!.r).toMatchObject({ refunded: false, confirmed: false, reason: "job_completed" });
  });

  it("respects subscription daily cap and denies expired subscription wallet leakage", async () => {
    // uSubCap starts with 1480/1500 sub credits. Debits 60 -> 1420. Bumps to 1490 -> only 10 of 45 can restore!
    const ins = await db.query<{ id: string }>(
      "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id",
      [uSubCap],
    );
    const jobId = ins.rows[0]!.id;
    const tok = (await db.query<{ execution_token: string }>("SELECT execution_token FROM public.scan_jobs WHERE id = $1", [jobId])).rows[0]!.execution_token;
    const chargeId = (await db.query<{ r: any }>("SELECT public.authorize_scan_job_debit($1, $2, 60, 'cap sub', $3) AS r", [jobId, uSubCap, tok])).rows[0]!.r.charge_id;
    await db.query("UPDATE public.profiles SET subscription_credits = 1490 WHERE id = $1", [uSubCap]);

    const capRes = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, $6::jsonb, 15, 'WAIT cap') AS r",
      [jobId, chargeId, uSubCap, tok, JSON.stringify({ pair: "XAUUSD", trade_bias: "WAIT" }), JSON.stringify({ trade_bias: "WAIT" })],
    );
    expect(capRes.rows[0]!.r).toMatchObject({
      ok: true,
      refund_requested_credits: 45,
      refunded_credits: 10,
      refund_non_restorable_credits: 35,
      partial_refund_status: "partial_sub_capped",
      wallet_refunded: 0,
      subscription_refunded: 10,
      charged_credits: 50,
    });

    const jobRow = (await db.query<any>("SELECT result FROM public.scan_jobs WHERE id = $1", [jobId])).rows[0]!;
    expect(jobRow.result.refunded_credits).toBe(10);
    expect(jobRow.result.refund_non_restorable_credits).toBe(35);
    expect(jobRow.result.partial_refund_status).toBe("partial_sub_capped");

    // Wallet credits stayed 0 — no leak
    const prof = (await db.query<any>("SELECT credits, subscription_credits FROM public.profiles WHERE id = $1", [uSubCap])).rows[0]!;
    expect(prof).toEqual({ credits: 0, subscription_credits: 1500 });
  });

  it("keeps free onboarding scans at 0 CR on WAIT without restoring used slot, and locks ACLs to service_role", async () => {
    const ins = await db.query<{ id: string }>(
      "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id",
      [uFree],
    );
    const jobId = ins.rows[0]!.id;
    const tok = (await db.query<{ execution_token: string }>("SELECT execution_token FROM public.scan_jobs WHERE id = $1", [jobId])).rows[0]!.execution_token;
    const chargeId = (await db.query<{ r: any }>("SELECT public.authorize_scan_job_debit($1, $2, 60, 'free wait', $3) AS r", [jobId, uFree, tok])).rows[0]!.r.charge_id;

    const freeSave = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, $6::jsonb, 15, 'WAIT free') AS r",
      [jobId, chargeId, uFree, tok, JSON.stringify({ pair: "XAUUSD", trade_bias: "WAIT" }), JSON.stringify({ trade_bias: "WAIT" })],
    );
    expect(freeSave.rows[0]!.r).toMatchObject({ ok: true, charged_credits: 0, refunded_credits: 0, partial_refund_status: "none" });
    const prof = (await db.query<any>("SELECT free_scans_remaining FROM public.profiles WHERE id = $1", [uFree])).rows[0]!;
    expect(prof.free_scans_remaining).toBe(2);

    const acl = (await db.query<any>(`
      SELECT
        has_function_privilege('anon', 'public.apply_completed_scan_partial_refund(uuid, uuid, integer, text)', 'EXECUTE') AS anon_part,
        has_function_privilege('authenticated', 'public.apply_completed_scan_partial_refund(uuid, uuid, integer, text)', 'EXECUTE') AS auth_part,
        has_function_privilege('service_role', 'public.apply_completed_scan_partial_refund(uuid, uuid, integer, text)', 'EXECUTE') AS svc_part,
        has_function_privilege('authenticated', 'public.refund_scan_credits(uuid, integer, text, uuid)', 'EXECUTE') AS auth_rsc,
        has_function_privilege('service_role', 'public.refund_scan_credits(uuid, integer, text, uuid)', 'EXECUTE') AS svc_rsc
    `)).rows[0]!;
    expect(acl).toEqual({ anon_part: false, auth_part: false, svc_part: true, auth_rsc: false, svc_rsc: true });
  });
});
