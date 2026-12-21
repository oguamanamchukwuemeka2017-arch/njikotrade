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
  useSession: () => ({ user: { id: "user-int04a" } }),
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
  insertedTrades: Record<string, any>[];
  refundCalls: Record<string, any>[];
} = {
  insertedTrades: [],
  refundCalls: [],
};

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: vi.fn(async () => ({
    key: "test-gemini-placeholder-key",
    source: "env",
    keys: ["test-gemini-placeholder-key"],
  })),
}));

vi.mock("@/lib/gemini-fetch.server", () => ({
  GRADING_MODELS: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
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
        return { data: { ok: true, charge_id: "chg-int04a", used_free_scan: false }, error: null };
      }
      if (fn === "persist_completed_scan_trade") {
        const id = `trade-int04a-${adminState.insertedTrades.length + 1}`;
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

import {
  applyOpenPositionAwarenessContract,
  buildAdditionalEntryExposureContext,
  isOpenPositionAdvisoryResult,
  normalizeChartDetectedPosition,
  sanitizeUnknownBrokerPositionsContext,
  toPrefilledPositionDraft,
  UNKNOWN_BROKER_EXPOSURE_TEXT,
} from "@/lib/open-position-detection";
import { computeLotSize } from "@/lib/lot-size";
import {
  matchesIdempotentScanInput,
  selectReusableRecentJob,
} from "@/lib/scan-lifecycle";
import { canAutoPostScanResult } from "@/lib/scan-profile-context";
import { runAnalysis } from "@/lib/scan-engine.server";
import { ScanResultView } from "@/routes/scan";

function makePropUserSupabase(opts?: { autoPostUpdates?: Record<string, any>[] }) {
  const profile = {
    id: "user-int04a",
    account_type: "prop_firm",
    instrument_type: "Gold",
    prop_firm_stage: "Phase 1",
    account_size: 25600,
    current_balance: 25600,
    risk_per_trade_pct: 0.5,
    lot_sizing_mode: "automatic",
    account_currency: "USD",
    timezone: "Africa/Lagos",
    risk_profile: "Balanced",
    auto_post_enabled: true,
  };
  return {
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") return { data: [profile], error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      if (table === "trades") {
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          not: () => builder,
          is: () => builder,
          gte: () => builder,
          lte: () => builder,
          order: () => builder,
          limit: async () => ({ data: [], error: null }),
          update: (patch: Record<string, any>) => ({
            eq: (_c: string, tradeId: string) => ({
              eq: async () => {
                opts?.autoPostUpdates?.push({ tradeId, ...patch });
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
          limit: async () => ({ data: [], error: null }),
          insert: async () => ({ error: null }),
        };
        return builder;
      }
      return {
        select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        insert: async () => ({ error: null }),
      };
    },
  };
}

describe("INT-04A: Open Position Awareness & POSITION MARKER PRIORITY Contract", () => {
  beforeEach(() => {
    geminiChatMock.mockReset();
    adminState.insertedTrades = [];
    adminState.refundCalls = [];
  });

  it("explicitly sends request_context='new_entry' and keeps clean charts & ordinary BUY/SELL/PENDING/WAIT grading intact", async () => {
    // Dec 21 Scan 1 clean chart baseline (BUY LIMIT 3652.20 / SL 3633.00 / TP 3713.00, 0.06 lots)
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      requestedModel: "gemini-3.1-flash-lite",
      fallbackUsed: false,
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                trade_bias: "Buy",
                score: 70,
                confidence_pct: 70,
                gates_passed: 4,
                gates: {
                  g1: { pass: true },
                  g2: { pass: true },
                  g3: { pass: false },
                  g4: { pass: true },
                  g5: { pass: true },
                },
                pending_order_type: "BUY LIMIT",
                pending_entry: 3652.2,
                pending_stop_loss: 3633,
                pending_take_profit: 3713,
                detected_position: null,
                total_open_positions_context: "No positions provided.",
              }),
            },
          },
        ],
      },
    });

    const autoPostUpdates: Record<string, any>[] = [];
    const out = await runAnalysis(
      {
        image_base64: "clean-xauusd-h1-chart",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase({ autoPostUpdates }), userId: "user-int04a" },
    );

    const promptPayloadText = geminiChatMock.mock.calls[0][0].messages[1].content[0].text;
    expect(promptPayloadText).toContain('"request_context": "new_entry"');
    expect(promptPayloadText).toContain('"open_positions_state": "unknown_no_broker_connection"');
    expect(promptPayloadText).toContain('"open_positions": "not provided"');
    expect(promptPayloadText).toContain("POSITION MARKER PRIORITY");

    expect(out.result.trade_bias).toBe("Buy");
    expect(out.result.pending_order_type).toBe("BUY LIMIT");
    expect(out.result.pending_entry).toBe(3652.2);
    expect(out.result.suggested_lot_size).toBe(0.06);
    expect((out.result as any).open_position_detected).toBe(false);
    expect((out.result as any).total_open_positions_context).toBe(UNKNOWN_BROKER_EXPOSURE_TEXT);
    expect(autoPostUpdates.length).toBe(1);
    expect(adminState.insertedTrades[0].scan_audit.request_context).toBe("new_entry");
    expect(adminState.insertedTrades[0].scan_audit.open_position_detected).toBe(false);
  });

  it("replays Dec 21 Scan 2/3 BUY 0.06 chart and prevents opposite-side SELL/SELL LIMIT bypass when request_context is new_entry", async () => {
    // Model leaked a contradictory SELL LIMIT 3666.30 while chart shows active BUY 0.06 @ 3651.82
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
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                trade_bias: "Sell",
                score: 82,
                confidence_pct: 82,
                gates_passed: 5,
                gates: {
                  g1: { pass: true },
                  g2: { pass: true },
                  g3: { pass: true },
                  g4: { pass: true },
                  g5: { pass: true },
                },
                pending_order_type: "SELL LIMIT",
                pending_entry: 3666.3,
                pending_stop_loss: 3698.3,
                pending_take_profit: 3589.5,
                detected_position: {
                  status: "confirmed",
                  direction: "Buy",
                  lot_size: 0.06,
                  entry: 3651.82,
                  sl: 3633,
                  tp: 3713,
                  label: "BUY 0.06, -48.72 USD",
                },
                total_open_positions_context: "No positions provided.",
              }),
            },
          },
        ],
      },
    });

    const autoPostUpdates: Record<string, any>[] = [];
    const out = await runAnalysis(
      {
        image_base64: "dec21-buy-006-open-xauusd-h1",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "new_entry",
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase({ autoPostUpdates }), userId: "user-int04a" },
    );

    // Opposite-direction SELL LIMIT must be neutralized to WAIT; no safety repair call should fire.
    expect(geminiChatMock).toHaveBeenCalledTimes(1);
    expect(out.result.trade_bias).toBe("WAIT");
    expect(out.result.entry ?? null).toBeNull();
    expect(out.result.stop_loss ?? null).toBeNull();
    expect(out.result.take_profit ?? null).toBeNull();
    expect(out.result.pending_order_type).toBeNull();
    expect(out.result.pending_entry).toBeNull();
    expect(out.result.suggested_lot_size).toBeUndefined();
    expect((out.result as any).open_position_detected).toBe(true);
    expect((out.result as any).detected_position).toMatchObject({
      status: "confirmed",
      direction: "Buy",
      lot_size: 0.06,
      entry: 3651.82,
      sl: 3633,
      tp: 3713,
    });
    expect(out.result.flags).toContain("open_position_detected");
    expect(out.result.no_entry_reason).toContain("You already hold a Buy on XAUUSD");
    expect(out.result.charged_credits).toBe(15);
    expect(out.result.refunded_credits).toBe(45);
    expect(adminState.refundCalls).toHaveLength(1);

    // Must never auto-post position-detection advisories.
    expect(autoPostUpdates).toHaveLength(0);
    expect(
      canAutoPostScanResult({
        autoPostEnabled: true,
        binaryResult: false,
        safetyDowngraded: false,
        parsed: out.result as any,
        actionable: true,
        hasPending: true,
        gateTally: { total: 5, ratio: 1 },
        liveThreshold: 0.6,
        pendingThreshold: 0.4,
      }),
    ).toEqual({ live: false, pending: false });
    expect(adminState.insertedTrades[0].detected_position).toMatchObject({
      status: "confirmed",
      direction: "Buy",
    });
    expect(adminState.insertedTrades[0].scan_audit.open_position_detected).toBe(true);

    // Presentation renders existing-position advisory, Review + Additional Entry actions, and hides sharing.
    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: out.trade_id,
        data: out.result,
        isPropFirm: true,
        pair: "XAUUSD",
        timeframe: "H1",
        onReviewInManagement: () => undefined,
        onCheckAdditionalEntry: () => undefined,
      }),
    );
    expect(html).toContain("Existing open position detected on chart");
    expect(html).toContain("3651.82");
    expect(html).toContain("Review in");
    expect(html).toContain("Check explicit additional entry");
    expect(html).toContain("Position-detection advisories stay private");
    expect(html).not.toContain("Share this setup to the community feed");
  });

  it("recognizes visible open SELL positions, uncertain chart markers, and distinguishes pending orders & historical markers", () => {
    // Visible open SELL
    const sellContract = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "Buy",
        entry: 1.085,
        stop_loss: 1.082,
        take_profit: 1.092,
        detected_position: {
          status: "confirmed",
          direction: "Sell",
          lot_size: 0.15,
          label: "SELL 0.15, +6.90 USD",
        },
      },
      { requestContext: "new_entry", pair: "EURUSD" },
    );
    expect(sellContract.enforcedOpenPositionWait).toBe(true);
    expect(sellContract.detectedPosition.status).toBe("confirmed");
    expect(sellContract.detectedPosition.direction).toBe("Sell");
    expect(sellContract.result.trade_bias).toBe("WAIT");
    expect(sellContract.result.entry).toBeNull();
    expect(sellContract.result.flags).toContain("open_position_detected");

    // Pending order marker on chart must NOT be misclassified as open position
    const pendingChartMarker = normalizeChartDetectedPosition(
      {
        flags: ["open_position_detected"],
        detected_position: {
          status: "pending_order",
          label: "BUY LIMIT 0.06 at 3652.20",
        },
      },
      "XAUUSD",
    );
    expect(pendingChartMarker.status).toBe("none");
    expect(pendingChartMarker.pending_order_marker_ignored).toBe(true);

    const pendingPreserved = applyOpenPositionAwarenessContract(
      {
        trade_bias: "Buy",
        pending_order_type: "BUY LIMIT",
        pending_entry: 3652.2,
        pending_stop_loss: 3633,
        pending_take_profit: 3713,
        flags: ["open_position_detected", "pending_order_configured"],
        detected_position: { status: "pending_order", label: "BUY LIMIT 3652.20" },
      },
      { requestContext: "new_entry", pair: "XAUUSD" },
    );
    expect(pendingPreserved.enforcedOpenPositionWait).toBe(false);
    expect(pendingPreserved.result.pending_order_type).toBe("BUY LIMIT");
    expect(pendingPreserved.result.flags).not.toContain("open_position_detected");

    // Historical trade markers must NOT trigger open_position_detected
    const historicalChartMarker = normalizeChartDetectedPosition(
      {
        flags: ["open_position_detected"],
        detected_position: {
          marker_type: "historical",
          label: "Closed trade entry-to-exit arrow #881234",
        },
      },
      "XAUUSD",
    );
    expect(historicalChartMarker.status).toBe("none");
    expect(historicalChartMarker.historical_marker_ignored).toBe(true);

    // Uncertain chart recognition prompts clarification without inventing missing fields
    const uncertainMarker = applyOpenPositionAwarenessContract(
      {
        trade_bias: "Buy",
        entry: 3655,
        stop_loss: 3640,
        take_profit: 3685,
        flags: ["open_position_uncertain"],
        detected_position: {
          status: "suspected",
          reason: "Faint horizontal order line visible with no readable BUY/SELL lot label",
        },
      },
      { requestContext: "new_entry", pair: "XAUUSD" },
    );
    expect(uncertainMarker.enforcedOpenPositionWait).toBe(true);
    expect(uncertainMarker.detectedPosition.status).toBe("suspected");
    expect(uncertainMarker.detectedPosition.direction).toBeNull();
    expect(uncertainMarker.detectedPosition.lot_size).toBeNull();
    expect(uncertainMarker.result.trade_bias).toBe("WAIT");
    expect(uncertainMarker.result.flags).toContain("open_position_uncertain");
    expect(uncertainMarker.result.flags).not.toContain("open_position_detected");
    expect(isOpenPositionAdvisoryResult(uncertainMarker.result)).toBe(true);
  });

  it("supports explicit additional_entry workflow with verified position context and transfers detected position cleanly to Trade Management", async () => {
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      requestedModel: "gemini-3.1-flash-lite",
      fallbackUsed: false,
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                trade_bias: "Sell",
                score: 82,
                confidence_pct: 82,
                gates_passed: 5,
                gates: {
                  g1: { pass: true },
                  g2: { pass: true },
                  g3: { pass: true },
                  g4: { pass: true },
                  g5: { pass: true },
                },
                pending_order_type: "SELL LIMIT",
                pending_entry: 3666.3,
                pending_stop_loss: 3698.3,
                pending_take_profit: 3589.5,
                risk_assessment: "Risking 0.5% ($128) balanced profile.",
              }),
            },
          },
        ],
      },
    });

    const out = await runAnalysis(
      {
        image_base64: "dec21-buy-006-open-xauusd-h1",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "additional_entry",
        open_positions: [
          { direction: "Buy", entry: 3651.82, sl: 3633, tp: 3713, lot_size: 0.06 },
        ],
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase(), userId: "user-int04a" },
    );

    const reqText = geminiChatMock.mock.calls[0][0].messages[1].content[0].text;
    expect(reqText).toContain('"request_context": "additional_entry"');
    expect(reqText).toContain('"open_positions_state": "user_supplied"');
    expect(reqText).toContain("3651.82");

    expect(out.result.trade_bias).toBe("Sell");
    expect(out.result.pending_order_type).toBe("SELL LIMIT");
    expect(out.result.pending_entry).toBe(3666.3);
    expect(out.result.suggested_lot_size).toBe(0.04);
    expect((out.result as any).additional_entry_context).toMatchObject({
      existing_positions_count: 1,
      opposite_direction_conflict: true,
      has_verified_position_context: true,
      total_open_lots: 0.06,
    });
    expect(out.result.risk_assessment).toContain("Opposite-direction entry conflicts");

    // Verify Trade Management prefill helper & exposure context helper
    const draft = toPrefilledPositionDraft({
      direction: "Buy",
      entry: 3651.82,
      sl: 3633,
      tp: 3713,
      lot_size: 0.06,
    });
    expect(draft).toEqual({
      direction: "Buy",
      entry: "3651.82",
      sl: "3633",
      tp: "3713",
      lot: "0.06",
    });

    // Verify Trade Management runAnalysis receives prefilled open_positions context & request_context="manage_positions"
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      requestedModel: "gemini-3.1-flash-lite",
      fallbackUsed: false,
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                positions: [
                  {
                    label: "BUY 0.06",
                    direction: "Buy",
                    entry: Number(draft.entry),
                    sl: Number(draft.sl),
                    tp: Number(draft.tp),
                    lot_size: Number(draft.lot),
                    source: "user_input",
                    recommended_action: "HOLD",
                    new_sl: null,
                    management_reasoning: "Price holding above 3633 SL.",
                    invalidation_level: "3633.00",
                    next_check_trigger: "Price interaction at 3640 demand",
                    position_pnl_note: "Floating loss -$48.72.",
                    confidence_pct: 75,
                    current_price: 3643.7,
                    floating_status: "loss",
                    hold_strength: "Moderate",
                  },
                ],
                risk_assessment: "Prop Firm Phase 1 stop intact.",
                key_levels_watch: ["3633.00", "3713.00"],
                alert_text: "Hold BUY 0.06 while above 3633.",
              }),
            },
          },
        ],
      },
    });
    const mgmtOut = await runAnalysis(
      {
        image_base64: "dec21-buy-006-open-xauusd-h1",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "management",
        open_positions: [
          {
            direction: draft.direction,
            entry: Number(draft.entry),
            sl: Number(draft.sl),
            tp: Number(draft.tp),
            lot_size: Number(draft.lot),
          },
        ],
        current_price: 3643.7,
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase(), userId: "user-int04a" },
    );
    const mgmtReqText = geminiChatMock.mock.calls[1][0].messages[1].content[0].text;
    expect(mgmtReqText).toContain('"request_context": "manage_positions"');
    expect(mgmtReqText).toContain('"tp": 3713');
    expect(mgmtOut.result.recommended_action).toBe("HOLD");
    expect((mgmtOut.result as any).positions[0]).toMatchObject({
      direction: "Buy",
      entry: 3651.82,
      sl: 3633,
      tp: 3713,
      lot_size: 0.06,
    });

    // Ordinary SELL & WAIT fixtures remain unchanged
    const plainSell = applyOpenPositionAwarenessContract(
      {
        trade_bias: "SELL",
        score: 78,
        confidence_pct: 78,
        gates_passed: 4,
        entry: 3660,
        stop_loss: 3675,
        take_profit: 3625,
      },
      { requestContext: "new_entry", pair: "XAUUSD" },
    );
    expect(plainSell.enforcedOpenPositionWait).toBe(false);
    expect(plainSell.result.trade_bias).toBe("SELL");
    expect(plainSell.result.entry).toBe(3660);

    const plainWait = applyOpenPositionAwarenessContract<Record<string, any>>(
      {
        trade_bias: "WAIT",
        score: 40,
        confidence_pct: 40,
        gates_passed: 2,
        no_entry_reason: "Choppy range mid-zone.",
      },
      { requestContext: "new_entry", pair: "XAUUSD" },
    );
    expect(plainWait.enforcedOpenPositionWait).toBe(false);
    expect(plainWait.result.trade_bias).toBe("WAIT");
    expect(plainWait.result.flags).toBeUndefined();

    // Existing Dec 21 lot sizing formulas remain identical (0.06 / 0.16 / 0.04)
    expect(
      computeLotSize({
        pair: "XAUUSD",
        market: "Gold",
        balance: 25600,
        riskPct: 0.5,
        riskProfile: "Balanced",
        isPropFirm: true,
        throttleActive: false,
        accountCurrency: "USD",
        entry: 3652.2,
        stopLoss: 3633,
        isSell: false,
      }).lot,
    ).toBe(0.06);
    expect(
      computeLotSize({
        pair: "XAUUSD",
        market: "Gold",
        balance: 25600,
        riskPct: 0.5,
        riskProfile: "Balanced",
        isPropFirm: true,
        throttleActive: false,
        accountCurrency: "USD",
        entry: 3655.5,
        stopLoss: 3663.5,
        isSell: true,
      }).lot,
    ).toBe(0.16);
    expect(
      computeLotSize({
        pair: "XAUUSD",
        market: "Gold",
        balance: 25600,
        riskPct: 0.5,
        riskProfile: "Balanced",
        isPropFirm: true,
        throttleActive: false,
        accountCurrency: "USD",
        entry: 3666.3,
        stopLoss: 3698.3,
        isSell: true,
      }).lot,
    ).toBe(0.04);
  });

  it("handles unknown broker exposure phrasing and scopes idempotency/reusable jobs cleanly by request_context", () => {
    expect(
      sanitizeUnknownBrokerPositionsContext("No positions provided.", {
        openPositionsProvided: false,
      }),
    ).toBe(UNKNOWN_BROKER_EXPOSURE_TEXT);
    expect(
      sanitizeUnknownBrokerPositionsContext("None provided", {
        openPositionsProvided: false,
      }),
    ).toBe(UNKNOWN_BROKER_EXPOSURE_TEXT);

    expect(
      buildAdditionalEntryExposureContext({
        pair: "XAUUSD",
        userPositions: [{ direction: "Buy", entry: 3651.82, sl: 3633, lot_size: 0.06 }],
        intendedDirection: "Buy",
      }).same_direction_stacking,
    ).toBe(true);

    // Same request_context reuses job / stays idempotent; switching to additional_entry or management creates distinct job.
    expect(
      matchesIdempotentScanInput(
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          request_context: "new_entry",
          market: "Gold",
          image_path: "u/chart.jpg",
        },
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          request_context: "new_entry",
          market: "Gold",
          image_path: "u/chart.jpg",
        },
      ),
    ).toBe(true);

    expect(
      matchesIdempotentScanInput(
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          request_context: "new_entry",
          market: "Gold",
          image_path: "u/chart.jpg",
        },
        {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          request_context: "additional_entry",
          market: "Gold",
          image_path: "u/chart.jpg",
        },
      ),
    ).toBe(false);

    const recent = [
      {
        id: "job-entry-wait",
        status: "done",
        trade_id: "trade-1",
        input: {
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          request_context: "new_entry",
        },
      },
    ];
    expect(
      selectReusableRecentJob(recent, {
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "new_entry",
      }).action,
    ).toBe("reuse");
    expect(
      selectReusableRecentJob(recent, {
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "additional_entry",
      }).action,
    ).toBe("new");
  });
});
