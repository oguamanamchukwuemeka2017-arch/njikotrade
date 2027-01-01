import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tryParseJson } from "@/lib/json-utils";
import { checkScanSafety } from "@/lib/scan-safety";
import {
  applyStopAndRr,
  DEFAULT_MIN_STOP,
  minRrForAccount,
  minStopFor,
} from "@/lib/stop-rr";
import {
  enforceMandatoryConfirmationAndVerdictRules,
  resolveLotSizingForScan,
} from "@/lib/scan-profile-context";
import { TRADE_TYPE_COSTS, WAIT_REVIEW_FEE } from "@/lib/scan-shared";

const { engineState, geminiChatMock } = vi.hoisted(() => ({
  engineState: {
    activeProfile: {
      id: "u-int07",
      account_type: "prop_firm",
      instrument_type: "All",
      account_size: 100000,
      current_balance: 100000,
      account_currency: "USD",
      risk_per_trade_pct: 0.25,
      risk_profile: "Balanced",
      lot_sizing_mode: "automatic",
      user_timezone: "Africa/Lagos",
      credits: 500,
      purchased_credits: 500,
      subscription_credits: 0,
      free_scans_remaining: 0,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 3,
      auto_post_enabled: false,
    },
    persistCalls: [] as Record<string, any>[],
    refundFailedCalls: [] as Record<string, any>[],
    insertedTrades: [] as Record<string, any>[],
  },
  geminiChatMock: vi.fn(),
}));

const PROMPT_CONTENT = "Master Prompt v39.0 mock — INT-07 optimization verification.";

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: async () => ({ key: "test-gemini-key", keys: ["test-gemini-key"] }),
}));

vi.mock("@/lib/scan-field-map.server", () => ({
  resolveFieldMap: async () => ({}),
}));

vi.mock("@/lib/position-extraction.server", () => ({
  computeImageSha256: async () => "f89595226321783ba31794db6191aef868e1c71ee9c8cbbdfa9f0e192d3e2d29",
  resolveVerifiedChartPositionDetection: async () => ({
    detection: {
      status: "none",
      source: "chart_meta",
      positions: [],
      current_price: 49246.37,
      ignored_pending_orders: [],
      ignored_historical_markers: [],
      reason: null,
      clarification_needed: false,
      verified: true,
      image_sha256: "f89595226321783ba31794db6191aef868e1c71ee9c8cbbdfa9f0e192d3e2d29",
    },
    attempts: [],
    fallbackCalled: false,
  }),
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

vi.mock("@/lib/fx-rate.server", () => ({
  getFxRateWithMeta: async (_from: string, to: string) =>
    to === "NGN"
      ? { rate: 1500, source: "test_fx", fetchedAt: "2027-01-01T13:00:00.000Z" }
      : { rate: 1, source: "identity", fetchedAt: "2027-01-01T13:00:00.000Z" },
  getFxRate: async (_from: string, to: string) => (to === "NGN" ? 1500 : 1),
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
              data: { min_stop_xauusd: 6, min_stop_btcusd: 60 },
              error: null,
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
        return { data: { ok: true, charge_id: "chg-int07", used_free_scan: false }, error: null };
      }
      if (fn === "persist_completed_scan_trade") {
        engineState.persistCalls.push(params);
        const id = `trade-int07-${engineState.insertedTrades.length + 1}`;
        engineState.insertedTrades.push({ id, ...params._trade });
        const partialRetained = params._partial_refund_target_retained;
        const partialSettled = partialRetained != null;
        return {
          data: {
            ok: true,
            trade_id: id,
            partial_refund_settled: partialSettled,
            charged_credits: partialSettled
              ? partialRetained
              : Number(params._job_result?.charged_credits ?? 60),
            refunded_credits: partialSettled
              ? Number(params._job_result?.refund_requested_credits ?? 0)
              : 0,
          },
          error: null,
        };
      }
      if (fn === "refund_failed_scan_job") {
        engineState.refundFailedCalls.push(params);
        return { data: { confirmed: true, refund_status: "refunded" }, error: null };
      }
      return { data: null, error: null };
    },
  },
}));

// UI mocks for ScanResultView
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
  useSession: () => ({ user: { id: "u-int07" } }),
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

import { DETECTION_MODELS, GRADING_MODELS } from "@/lib/gemini-fetch.server";
import { buildEntryUserPromptText, runAnalysis } from "@/lib/scan-engine.server";
import { ScanResultView } from "@/routes/scan";

function makeUserSupabase() {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    not: () => chain,
    gte: () => chain,
    lte: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (val: any) => void) => resolve({ data: [], error: null }),
  };
  return {
    rpc: async (fn: string) =>
      fn === "get_my_profile"
        ? { data: [{ ...engineState.activeProfile }], error: null }
        : { data: null, error: null },
    from: (table: string) =>
      table === "scan_outcomes" ? { ...chain, insert: async () => ({ error: null }) } : chain,
  } as any;
}

const SAMPLE_IMG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("INT-07: Model routing, JSON resilience & opportunity-suppression fixes", () => {
  beforeEach(() => {
    engineState.persistCalls = [];
    engineState.refundFailedCalls = [];
    engineState.insertedTrades = [];
    geminiChatMock.mockReset();
  });

  it("INT-07B: promotes gemini-3.5-flash-lite as primary grading model while keeping technical fallbacks and detection order", () => {
    expect(GRADING_MODELS).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.6-flash",
      "gemini-3.1-flash-lite",
    ]);
    expect(DETECTION_MODELS).toEqual(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
  });

  it("INT-07B: tryParseJson recovers fenced, prose-wrapped, trailing-comma & control-char JSON without inventing fields", () => {
    const trailingAndNewline = `Here is the analysis note {unrelated}:\n\`\`\`json\n{"trade_bias":"Sell",\n"overall_rationale":"Line 1\nLine 2","flags":["r2",],}\n\`\`\`\nEnd note {tail}.`;
    const parsed = tryParseJson(trailingAndNewline);
    expect(parsed).not.toBeNull();
    expect(parsed.trade_bias).toBe("Sell");
    expect(parsed.overall_rationale).toBe("Line 1\nLine 2");
    expect(parsed.flags).toEqual(["r2"]);

    expect(tryParseJson('{"trade_bias":"Buy", "entry":')).toBeNull();
    expect(tryParseJson("[1, 2, 3]")).toBeNull();
  });

  it("INT-07B: performs one bounded technical fallback when primary returns unparseable JSON on HTTP 200", async () => {
    geminiChatMock
      .mockResolvedValueOnce({
        ok: true,
        model: "gemini-3.5-flash-lite",
        requestedModel: "gemini-3.5-flash-lite",
        fallbackUsed: false,
        body: { choices: [{ message: { content: '{"trade_bias": "Sell", "incomplete":' } }] },
      })
      .mockResolvedValueOnce({
        ok: true,
        model: "gemini-3.6-flash",
        requestedModel: "gemini-3.6-flash",
        fallbackUsed: false,
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  detected_pair: "BTCUSD",
                  detected_timeframe: "H4",
                  trade_bias: "Sell",
                  score: 70,
                  confidence_pct: 70,
                  gates_passed: 4,
                  gates: {
                    gate_1_structure: { pass: true, detail: "BOS down below 49429.57" },
                    gate_2_poi: { pass: true, detail: "OB 49600-50000" },
                    gate_3_trigger: { pass: false, detail: "Awaiting pullback to POI" },
                    gate_4_location: { pass: true, detail: "R2b limit in premium" },
                    gate_5_rr: { pass: true, detail: "1:2.40" },
                  },
                  pending_order: {
                    order_type: "Sell Limit",
                    trigger_price: 49650,
                    stop_loss: 50350,
                    take_profit: 47970,
                    trigger_condition: "Pullback to OB 49600-50000",
                  },
                  execution: {
                    order_type: "Sell Limit",
                    entry_zone_low: 49600,
                    entry_zone_high: 49700,
                    stop_loss: 50350,
                    tp1: 48750,
                    tp2: 47970,
                    risk_to_reward: 2.4,
                    direction: "Sell",
                  },
                  overall_rationale: "Bearish BOS + OB Sell Limit.",
                }),
              },
            },
          ],
        },
      });

    const out = await runAnalysis(
      {
        market: "Crypto",
        pair: "BTCUSD",
        timeframe: "H4",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: SAMPLE_IMG_B64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int07" },
    );

    expect(geminiChatMock).toHaveBeenCalledTimes(2);
    expect(geminiChatMock.mock.calls[1]?.[1]?.models).toEqual([
      "gemini-3.6-flash",
      "gemini-3.1-flash-lite",
    ]);
    expect(out.result.pending_order_type).toBe("SELL LIMIT");
    expect(out.result.pending_entry).toBe(49650);
    expect(out.result.charged_credits).toBe(TRADE_TYPE_COSTS.Scalp);
    expect(engineState.insertedTrades[0]?.scan_audit).toMatchObject({
      requested_model: "gemini-3.5-flash-lite",
      responding_model: "gemini-3.6-flash",
      fallback_used: true,
    });
  });

  it("INT-07C: converts Jan 1 Lean Sell + conditional_pending fixture cleanly to CONDITIONAL (4/5 gates, score 60) with 15 CR review settlement instead of false prices-missing safety crash", async () => {
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.5-flash-lite",
      requestedModel: "gemini-3.5-flash-lite",
      fallbackUsed: false,
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                detected_pair: "BTCUSD",
                detected_timeframe: "H1",
                trade_bias: "Lean Sell",
                score: 60,
                confidence_pct: 60,
                gates_passed: 4,
                gates: {
                  gate_1_structure: { pass: true, detail: "Last BOS down at 49888.78" },
                  gate_2_poi: { pass: true, detail: "S/R flip 49506-49800" },
                  gate_3_trigger: { pass: false, detail: "Awaiting rejection wick at POI" },
                  gate_4_location: { pass: true, detail: "74.5% premium zone" },
                  gate_5_rr: { pass: true, detail: "1:2.4 planned" },
                },
                execution: {
                  order_type: null,
                  stop_loss: null,
                  tp1: null,
                  tp2: null,
                },
                pending_order: {
                  order_type: null,
                  trigger_price: null,
                  stop_loss: null,
                  take_profit: null,
                },
                conditional_entry:
                  "IF price rises into 49506-49800 and rejects bearish on H1, THEN Sell Limit at 49650, SL 50350, TP2 47970.",
                what_would_flip_it: "H1 body close above 50350 invalidates bearish bias.",
                flags: ["gate_3_veto", "conditional_pending"],
                overall_rationale:
                  "Bearish structure and premium S/R flip zone aligned; awaiting confirmation reaction.",
              }),
            },
          },
        ],
      },
    });

    const out = await runAnalysis(
      {
        market: "Crypto",
        pair: "BTCUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: SAMPLE_IMG_B64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int07" },
    );

    // No wasted repair inference and no false safety "prices missing/invalid" downgrade!
    expect(geminiChatMock).toHaveBeenCalledTimes(1);
    expect(out.result.trade_bias).toBe("CONDITIONAL");
    expect(out.result.score).toBe(60);
    expect(out.result.gates_passed).toBe(4);
    expect((out.result as any).conditional_entry).toContain("49506-49800");
    expect(out.result.charged_credits).toBe(WAIT_REVIEW_FEE);
    expect(out.result.refunded_credits).toBe(TRADE_TYPE_COSTS.Scalp - WAIT_REVIEW_FEE);
    expect(engineState.insertedTrades[0]?.scan_audit).toMatchObject({
      raw_trade_bias: "Lean Sell",
      normalized_verdict: "CONDITIONAL",
      safety_downgraded: false,
      confirmation_downgraded: true,
    });
  });

  it("INT-07C: preserves legacy incomplete-prices Lean safeguard (no conditional intent -> safety downgrade + 15 CR)", () => {
    const bareLean = {
      trade_bias: "Lean Buy",
      entry: null,
      stop_loss: null,
      take_profit: null,
      score: 60,
      confidence_pct: 60,
      gates_passed: 3,
      flags: [],
    };
    const pre = enforceMandatoryConfirmationAndVerdictRules(bareLean);
    expect(pre.blockedForConfirmation).toBe(false);
    expect(
      checkScanSafety(bareLean, "XAUUSD", DEFAULT_MIN_STOP, {
        timeframe: "H1",
        isPropFirm: false,
        strictV39: true,
      })?.kind,
    ).toBe("prices");
  });

  it("INT-07C: includes explicit R2b mid-range limit & Lean integrity instructions while keeping Track A floors and MIN_RR intact", () => {
    const propPrompt = buildEntryUserPromptText({ requestContext: "new_entry", isPropFirm: true });
    expect(propPrompt).toContain("R2/R2b");
    expect(propPrompt).toContain("mid-range equilibrium (35%-65%)");
    expect(propPrompt).toContain('NEVER "Lean Buy"/"Lean Sell" on a Pending Order');
    expect(propPrompt).toContain('NEVER output "Lean Buy" or "Lean Sell" with null prices');
    expect(propPrompt).toContain("1:2.0 (Prop Firm)");
    expect(propPrompt).toContain("BTCUSD: M5 60, M15 100, M30 150, H1 250, H4 500");

    // Invariants preserved: Prop MIN_RR = 2.0, H4 BTC stop floor = 500, no silent SL widening, NGN 1M @ 1% sizing
    expect(minRrForAccount({ isPropFirm: true, strictV39: true })).toBe(2.0);
    expect(minStopFor("BTCUSD", DEFAULT_MIN_STOP, "H4")).toBe(500);
    const subFloorH4Btc = applyStopAndRr(
      {
        pair: "BTCUSD",
        timeframe: "H4",
        isPropFirm: true,
        isSell: true,
        entry: 49650,
        stop: 50050, // 400pt < 500pt H4 floor
        tp2: 47970,
      },
      DEFAULT_MIN_STOP,
      { strictV39: true, allowSilentWiden: false },
    );
    expect(subFloorH4Btc.widened).toBe(false);
    expect(subFloorH4Btc.tier).toBe("wait");

    const ngn1mBelowMin = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "XAUUSD",
      market: "Commodities",
      balance: 1_000_000,
      riskPct: 1,
      riskProfileApplied: "Balanced",
      isPropFirm: false,
      throttleActive: false,
      accountCurrency: "NGN",
      entry: 3650,
      stopLoss: 3625, // 25pt H1 stop -> 0.01 lot costs $25 (NGN 37,500 > NGN 10,000 budget)
      isSell: false,
      isPending: false,
      profitToAccountRate: 1500,
    });
    expect(ngn1mBelowMin.effective_cash_risk).toBe(10_000);
    expect(ngn1mBelowMin.suggested_lot_below_min).toBe(true);

    const ngn5mSized = resolveLotSizingForScan({
      isBinary: false,
      isManagement: false,
      nonActionable: false,
      lotSizingMode: "automatic",
      pair: "XAUUSD",
      market: "Commodities",
      balance: 5_000_000,
      riskPct: 1,
      riskProfileApplied: "Balanced",
      isPropFirm: false,
      throttleActive: false,
      accountCurrency: "NGN",
      entry: 3650,
      stopLoss: 3625,
      isSell: false,
      isPending: false,
      profitToAccountRate: 1500,
    });
    expect(ngn5mSized.effective_cash_risk).toBe(50_000);
    expect(ngn5mSized.suggested_lot_size).toBe(0.01);
  });

  it("INT-07C UI: renders Conditional Setup banner cleanly without WAIT Disciplined Verdict boilerplate or duplicate Armed-plan block", () => {
    const html = renderToStaticMarkup(
      <ScanResultView
        tradeId="sample-cond"
        isPropFirm={true}
        pair="BTCUSD"
        timeframe="H1"
        data={{
          detected_pair: "BTCUSD",
          detected_timeframe: "H1",
          trade_bias: "CONDITIONAL",
          score: 60,
          confidence_pct: 60,
          gates_passed: 4,
          gates_total: 5,
          market_opportunity: {
            bias: "Lean Sell",
            score: 60,
            confidence_pct: 60,
            gates_passed: 4,
            gates_total: 5,
          },
          conditional_entry:
            "IF price rises into 49506-49800 and rejects bearish, THEN Sell Limit at 49650.",
          what_would_flip_it: "H1 close above 50350 invalidates bearish plan.",
          overall_rationale: "Bearish displacement intact; awaiting trigger at supply zone.",
          charged_credits: 15,
          refunded_credits: 45,
        }}
        sample={true}
      />,
    );
    expect(html).toContain("Armed plan — Awaiting Trigger");
    expect(html).toContain("Directional bias: Lean Sell");
    expect(html).toContain("49506-49800");
    expect(html).not.toContain("Disciplined Verdict");
    expect(html).not.toContain("Armed plan — not live");
  });
});
