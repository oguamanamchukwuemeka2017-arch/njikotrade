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

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  ACCOUNT_SCOPE_DISCLAIMER,
  applyOpenPositionAwarenessContract,
  buildAdditionalEntryExposureContext,
  isOpenPositionAdvisoryResult,
  normalizeChartDetectedPosition,
  parseChartPositionExtraction,
  resolveVerifiedInstrumentSpec,
  reverifyChartPositionDetection,
  sanitizeUnknownBrokerPositionsContext,
  toPrefilledPositionDraft,
  UNKNOWN_BROKER_EXPOSURE_TEXT,
  verifyChartPositionNumericConsistency,
  type ChartPositionDetectionResult,
} from "@/lib/open-position-detection";
import {
  computeImageSha256,
  resetPositionExtractionCacheForTest,
  resolveVerifiedChartPositionDetection,
  signChartPositionDetection,
  verifyChartPositionDetection,
} from "@/lib/position-extraction.server";
import { computeLotSize } from "@/lib/lot-size";
import {
  buildSavedScanResultFromTradeRow,
  matchesIdempotentScanInput,
  selectReusableRecentJob,
} from "@/lib/scan-lifecycle";
import { canAutoPostScanResult } from "@/lib/scan-profile-context";
import { runAnalysis } from "@/lib/scan-engine.server";
import { ScanResultView } from "@/routes/scan";

async function signTestDetection(
  userId: string,
  imageBase64: string,
  detection: ChartPositionDetectionResult,
) {
  const imageSha256 = await computeImageSha256(imageBase64);
  const full: ChartPositionDetectionResult = {
    ...detection,
    image_sha256: imageSha256,
    verified: true,
  };
  const token = await signChartPositionDetection({
    userId,
    imageSha256,
    detection: full,
  });
  return { detection: full, token, imageSha256 };
}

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
    vi.stubEnv("POSITION_DETECTION_HMAC_SECRET", "int04a-test-attestation-secret-only");
    geminiChatMock.mockReset();
    resetPositionExtractionCacheForTest();
    adminState.insertedTrades = [];
    adminState.refundCalls = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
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
                pending_stop_loss: 3627.2, // >= 25.0pt H1 XAUUSD v39.0 Part 5 floor (updated from legacy 19.2pt fixture)
                pending_take_profit: 3713,
                detected_position: null,
                total_open_positions_context: "No positions provided.",
              }),
            },
          },
        ],
      },
    });

    const cleanSigned = await signTestDetection(
      "user-int04a",
      "clean-xauusd-h1-chart",
      parseChartPositionExtraction(
        { position_status: "none", positions: [] },
        { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
      ),
    );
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
        chart_position_detection: cleanSigned.detection,
        chart_position_detection_token: cleanSigned.token,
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
    expect(out.result.suggested_lot_size).toBe(0.05);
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

    const buy006Signed = await signTestDetection(
      "user-int04a",
      "dec21-buy-006-open-xauusd-h1",
      parseChartPositionExtraction(
        {
          position_status: "confirmed",
          chart_current_price: 3649.95,
          positions: [
            {
              instrument: "XAUUSD",
              direction: "Buy",
              lot_size: 0.06,
              entry: 3651.82,
              sl: 3633,
              tp: 3713,
              floating_pnl: -48.72,
              floating_pnl_currency: "USD",
              label: "BUY 0.06, -48.72 USD",
              status: "confirmed",
            },
          ],
        },
        { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
      ),
    );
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
        chart_position_detection: buy006Signed.detection,
        chart_position_detection_token: buy006Signed.token,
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
    expect(pendingChartMarker.detectionStatus).toBe("none");
    expect(pendingChartMarker.primary.pending_order_marker_ignored).toBe(true);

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
    expect(historicalChartMarker.detectionStatus).toBe("none");
    expect(historicalChartMarker.primary.historical_marker_ignored).toBe(true);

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

    const cleanAddEntrySigned = await signTestDetection(
      "user-int04a",
      "dec21-buy-006-open-xauusd-h1",
      parseChartPositionExtraction(
        {
          position_status: "confirmed",
          chart_current_price: 3643.7,
          positions: [
            {
              instrument: "XAUUSD",
              direction: "Buy",
              lot_size: 0.06,
              entry: 3651.82,
              sl: 3633,
              tp: 3713,
              status: "confirmed",
            },
          ],
        },
        { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
      ),
    );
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
        chart_position_detection: cleanAddEntrySigned.detection,
        chart_position_detection_token: cleanAddEntrySigned.token,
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
    expect(out.result.risk_assessment).toContain("Conflicts in direction with an existing position");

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
        chart_position_detection: cleanAddEntrySigned.detection,
        chart_position_detection_token: cleanAddEntrySigned.token,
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

describe("INT-04A-R1: Automatic Chart Position Recognition, Fallback Extraction, Security & Dec 21 Replay", () => {
  beforeEach(() => {
    vi.stubEnv("POSITION_DETECTION_HMAC_SECRET", "int04a-test-attestation-secret-only");
    geminiChatMock.mockReset();
    resetPositionExtractionCacheForTest();
    adminState.insertedTrades = [];
    adminState.refundCalls = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("extracts BUY, SELL, multi-position, unreadable partial fields & ignores pending/historical markers regardless of platform label", () => {
    const mt5Buy = parseChartPositionExtraction(
      {
        platform: "TradingView",
        position_status: "confirmed",
        chart_current_price: 3649.95,
        positions: [
          {
            instrument: "XAUUSD.x",
            direction: "Buy",
            entry: 3651.82,
            current_price: 3649.95,
            sl: 3633,
            tp: 3713,
            lot_size: 0.06,
            floating_pnl: -11.22,
            floating_pnl_currency: "USD",
            label: "BUY 0.06, -11.22 USD",
            status: "confirmed",
          },
        ],
        ignored_markers: [
          { kind: "historical", description: "Closed sell arrow Dec 15 3628.00" },
          { kind: "pending", description: "BUY LIMIT 0.05 @ 3640.00" },
        ],
      },
      { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
    );
    expect(mt5Buy.status).toBe("confirmed");
    expect(mt5Buy.current_price).toBe(3649.95);
    expect(mt5Buy.positions).toHaveLength(1);
    expect(mt5Buy.positions[0]).toMatchObject({
      instrument: "XAUUSDX",
      direction: "Buy",
      entry: 3651.82,
      sl: 3633,
      tp: 3713,
      lot_size: 0.06,
      floating_pnl: -11.22,
      floating_pnl_currency: "USD",
      status: "confirmed",
    });
    expect(mt5Buy.ignored_historical_markers).toHaveLength(1);
    expect(mt5Buy.ignored_pending_orders).toHaveLength(1);

    // Multi-position + partial unreadable entry + SELL
    const multiPartial = parseChartPositionExtraction(
      {
        position_status: "confirmed",
        positions: [
          {
            direction: "Buy",
            entry: null,
            sl: 3633,
            tp: 3713,
            lot_size: 0.06,
            label: "BUY 0.06 - overlapping TP line",
            status: "confirmed",
          },
          {
            direction: "Sell",
            entry: 1.095,
            sl: 1.099,
            tp: 1.087,
            lot_size: 0.15,
            floating_pnl: 6.9,
            floating_pnl_currency: "USD",
            label: "SELL 0.15, +6.90 USD",
            status: "confirmed",
          },
        ],
      },
      { fallbackPair: "EURUSD", source: "chart_meta", verified: true },
    );
    expect(multiPartial.status).toBe("confirmed");
    expect(multiPartial.positions).toHaveLength(2);
    expect(multiPartial.positions[0].entry).toBeNull();
    expect(multiPartial.positions[1].direction).toBe("Sell");
    expect(multiPartial.positions[1].floating_pnl).toBe(6.9);
  });

  it("rejects tampered HMAC / wrong-user / wrong-image tokens and runs at most 1 idempotent server fallback request", async () => {
    const cleanSpoof = await signTestDetection(
      "other-user",
      "dec21-replayed-chart-img",
      parseChartPositionExtraction({ position_status: "none", positions: [] }, { source: "chart_meta", verified: true }),
    );

    // 1st Gemini call: server fallback extraction finds BUY 0.06;
    // 2nd Gemini call: primary grading returns actionable BUY 85% 5/5 gates;
    geminiChatMock
      .mockResolvedValueOnce({
        ok: true,
        model: "gemini-3.5-flash-lite",
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  position_status: "confirmed",
                  chart_current_price: 3649.95,
                  positions: [
                    {
                      instrument: "XAUUSD.x",
                      direction: "Buy",
                      entry: 3651.82,
                      sl: 3633,
                      tp: 3713,
                      lot_size: 0.06,
                      floating_pnl: -11.22,
                      floating_pnl_currency: "USD",
                      label: "BUY 0.06, -11.22 USD",
                      status: "confirmed",
                    },
                  ],
                }),
              },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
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
                  score: 85,
                  confidence_pct: 85,
                  gates_passed: 5,
                  gates: {
                    trend_ema_sync: { pass: true },
                    liquidity_sweep: { pass: true },
                    candle_displacement: { pass: true },
                    premium_discount: { pass: true },
                    correlation_sync: { pass: true },
                  },
                  entry: 3652,
                  stop_loss: 3633,
                  take_profit: 3713,
                  overall_rationale: "Bullish displacement continuation on H1.",
                }),
              },
            },
          ],
        },
      });

    const autoPostUpdates: Record<string, any>[] = [];
    const out = await runAnalysis(
      {
        image_base64: "dec21-replayed-chart-img",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "new_entry",
        // Tampered client payload bound to a different user
        chart_position_detection: cleanSpoof.detection,
        chart_position_detection_token: cleanSpoof.token,
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase({ autoPostUpdates }), userId: "user-int04a" },
    );

    // Exactly 1 fallback + 1 grading call = 2 calls total (no unbounded retries).
    expect(geminiChatMock).toHaveBeenCalledTimes(2);
    expect(out.result.chart_detection_status).toBe("confirmed");
    expect(out.result.execution_authorized).toBe(false);
    expect(out.result.execution_status).toBe("existing_position_hold");
    // Market Opportunity Assessment remains distinct and populated even when execution is withheld
    expect(out.result.market_opportunity).toMatchObject({
      bias: "Buy",
      score: 85,
      confidence_pct: 85,
      gates_passed: 5,
      gates_total: 5,
      alignment: "aligned",
    });
    expect(out.result.trade_bias).toBe("WAIT");
    expect(out.result.entry ?? null).toBeNull();
    expect(out.result.suggested_lot_size).toBeUndefined();
    expect(out.result.detected_positions).toHaveLength(1);
    expect(out.result.detected_positions?.[0]).toMatchObject({
      direction: "Buy",
      lot_size: 0.06,
      entry: 3651.82,
      floating_pnl: -11.22,
    });
    expect(autoPostUpdates).toHaveLength(0);
    expect(adminState.insertedTrades[0].scan_audit).toMatchObject({
      chart_detection_status: "confirmed",
      chart_detection_fallback_used: true,
      execution_authorized: false,
      execution_status: "existing_position_hold",
    });

    // Cached server extraction is reused on subsequent calls for same user + image SHA-256 (0 extra Gemini calls)
    const cachedCheck = await resolveVerifiedChartPositionDetection({
      userId: "user-int04a",
      imageBase64: "dec21-replayed-chart-img",
      imageMime: "image/jpeg",
      pair: "XAUUSD",
      geminiKeys: ["test-gemini-placeholder-key"],
    });
    expect(cachedCheck.fallbackCalled).toBe(false);
    expect(cachedCheck.detection.status).toBe("confirmed");
    expect(geminiChatMock).toHaveBeenCalledTimes(2);
  });

  it("never interprets unknown/timeout detection as none: withholds execution & blocks auto-post/sharing", async () => {
    // 1st Gemini call (fallback extraction) returns 503 failure -> "unknown"
    // 2nd Gemini call (primary grading) still produces BUY 85% 5/5 gates -> must be held
    geminiChatMock
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        detail: "overloaded",
      })
      .mockResolvedValueOnce({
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
                  score: 85,
                  confidence_pct: 85,
                  gates_passed: 5,
                  gates: {
                    trend_ema_sync: { pass: true },
                    liquidity_sweep: { pass: true },
                    candle_displacement: { pass: true },
                    premium_discount: { pass: true },
                    correlation_sync: { pass: true },
                  },
                  entry: 3652,
                  stop_loss: 3633,
                  take_profit: 3713,
                }),
              },
            },
          ],
        },
      });

    const autoPostUpdates: Record<string, any>[] = [];
    const out = await runAnalysis(
      {
        image_base64: "detection-timeout-xauusd",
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

    expect(out.result.chart_detection_status).toBe("unknown");
    expect(out.result.execution_authorized).toBe(false);
    expect(out.result.execution_status).toBe("clarification_required");
    expect(out.result.trade_bias).toBe("WAIT");
    expect(out.result.entry ?? null).toBeNull();
    expect(out.result.market_opportunity).toMatchObject({
      bias: "Buy",
      score: 85,
      alignment: "unknown",
    });
    expect(autoPostUpdates).toHaveLength(0);
    expect(isOpenPositionAdvisoryResult(out.result as any)).toBe(true);
    expect((out.result as any).total_open_positions_context).toContain(ACCOUNT_SCOPE_DISCLAIMER);

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: out.trade_id,
        data: out.result,
        isPropFirm: true,
        pair: "XAUUSD",
        timeframe: "H1",
      }),
    );
    expect(html).toContain("Could not verify open broker exposure");
    expect(html).toContain("Market opportunity assessment");
    expect(html).toContain("Execution withheld");
    expect(html).not.toContain("Share this setup to the community feed");
  });

  it("auto-populates Trade Management positions from verified chart extraction when form is left blank", async () => {
    const autoMgmtSigned = await signTestDetection(
      "user-int04a",
      "dec21-mgmt-no-form-input",
      parseChartPositionExtraction(
        {
          position_status: "confirmed",
          chart_current_price: 3649.95,
          positions: [
            {
              instrument: "XAUUSD.x",
              direction: "Buy",
              entry: 3651.82,
              sl: 3633,
              tp: 3713,
              lot_size: 0.06,
              floating_pnl: -11.22,
              floating_pnl_currency: "USD",
              label: "BUY 0.06, -11.22 USD",
              status: "confirmed",
            },
          ],
        },
        { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
      ),
    );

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
                    label: "BUY 0.06",
                    direction: "Buy",
                    entry: 3651.82,
                    sl: 3633,
                    tp: 3713,
                    lot_size: 0.06,
                    source: "chart_meta",
                    recommended_action: "HOLD",
                    new_sl: null,
                    management_reasoning: "Price remains inside H1 demand above SL 3633.",
                    invalidation_level: "3633.00",
                    next_check_trigger: "Monitor H1 close",
                    confidence_pct: 72,
                    current_price: 3649.95,
                  },
                ],
                key_levels_watch: ["3633.00", "3713.00"],
                alert_text: "Hold BUY 0.06 above 3633.00.",
              }),
            },
          },
        ],
      },
    });

    const out = await runAnalysis(
      {
        image_base64: "dec21-mgmt-no-form-input",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "management",
        chart_position_detection: autoMgmtSigned.detection,
        chart_position_detection_token: autoMgmtSigned.token,
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase(), userId: "user-int04a" },
    );

    const reqText = geminiChatMock.mock.calls[0][0].messages[1].content[0].text;
    expect(reqText).toContain('"open_positions_state": "chart_detected_confirmed"');
    expect(reqText).toContain("3651.82");
    expect(reqText).toContain("3649.95");
    expect(out.result.recommended_action).toBe("HOLD");
    expect(out.result.chart_detection_status).toBe("confirmed");
    expect((out.result as any).positions[0]).toMatchObject({
      direction: "Buy",
      entry: 3651.82,
      sl: 3633,
      tp: 3713,
      lot_size: 0.06,
      floating_status: "loss",
    });
  });

  it("blocks unverified additional_entry execution and replays Dec 21 incident-scan.png (Scans 1, 2 & 3)", async () => {
    // Unverified additional_entry without manual or confirmed chart exposure must withhold execution
    const cleanForUnverified = await signTestDetection(
      "user-int04a",
      "clean-chart-unverified-add-entry",
      parseChartPositionExtraction({ position_status: "none", positions: [] }, { source: "chart_meta", verified: true }),
    );
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.1-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                trade_bias: "Buy",
                score: 85,
                confidence_pct: 85,
                gates_passed: 5,
                gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
                entry: 3650,
                stop_loss: 3633,
                take_profit: 3713,
              }),
            },
          },
        ],
      },
    });
    const unverifiedAdd = await runAnalysis(
      {
        image_base64: "clean-chart-unverified-add-entry",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "additional_entry",
        chart_position_detection: cleanForUnverified.detection,
        chart_position_detection_token: cleanForUnverified.token,
        open_positions: [],
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase(), userId: "user-int04a" },
    );
    expect(unverifiedAdd.result.execution_authorized).toBe(false);
    expect(unverifiedAdd.result.execution_status).toBe("additional_entry_unverified_exposure");
    expect(unverifiedAdd.result.trade_bias).toBe("WAIT");
    expect(unverifiedAdd.result.entry ?? null).toBeNull();
    expect(isOpenPositionAdvisoryResult(unverifiedAdd.result as any)).toBe(true);

    // Dec 21 10:54-10:57 WAT exact incident screenshot bytes replay (or deterministic fallback bytes)
    const incidentPath = path.resolve(process.cwd(), "../int04a-r1-charts/incident-scan.png");
    const incidentBase64 = existsSync(incidentPath)
      ? readFileSync(incidentPath).toString("base64")
      : "dec21-incident-mt5-xauusd-h1-buy-006";
    const incidentSha = await computeImageSha256(incidentBase64);
    expect(incidentSha.length).toBe(64);

    const incidentSigned = await signTestDetection(
      "user-int04a",
      incidentBase64,
      parseChartPositionExtraction(
        {
          platform: "TradingView", // Reproduces wrong Scan 2 platform string
          position_status: "confirmed",
          chart_current_price: 3649.95,
          positions: [
            {
              instrument: "XAUUSD.x",
              direction: "Buy",
              lot_size: 0.06,
              entry: 3651.82,
              sl: 3633,
              tp: 3713,
              floating_pnl: -11.22,
              floating_pnl_currency: "USD",
              label: "BUY 0.06, -11.22 USD",
              status: "confirmed",
            },
          ],
          ignored_markers: [
            { kind: "historical", description: "4 closed trade arrows Dec 15-18" },
          ],
        },
        { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
      ),
    );

    // Replays Scan 3: AI tries to suggest 85% 5/5 BUY even with open_positions=[] in request_context=new_entry
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.5-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                trade_bias: "Buy",
                score: 85,
                confidence_pct: 85,
                gates_passed: 5,
                gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
                entry: 3649.95,
                stop_loss: 3633,
                take_profit: 3713,
                detected_position: null, // Scan 3 model missed position while TradingView label lied
              }),
            },
          },
        ],
      },
    });
    const scan3AutoUpdates: Record<string, any>[] = [];
    const scan3Out = await runAnalysis(
      {
        image_base64: incidentBase64,
        image_mime: "image/png",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "new_entry",
        platform: "TradingView",
        chart_position_detection: incidentSigned.detection,
        chart_position_detection_token: incidentSigned.token,
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase({ autoPostUpdates: scan3AutoUpdates }), userId: "user-int04a" },
    );

    // Verified chart extraction overrides model blind-spot -> withholds Buy 0.07 & blocks auto-post
    expect(scan3Out.result.chart_detection_status).toBe("confirmed");
    expect(scan3Out.result.execution_authorized).toBe(false);
    expect(scan3Out.result.trade_bias).toBe("WAIT");
    expect(scan3Out.result.entry ?? null).toBeNull();
    expect(scan3Out.result.suggested_lot_size).toBeUndefined();
    expect(scan3Out.result.market_opportunity).toMatchObject({
      bias: "Buy",
      score: 85,
      gates_passed: 5,
      alignment: "aligned",
    });
    expect(scan3AutoUpdates).toHaveLength(0);

    // Saved trade hydration preserves detected_positions, market_opportunity & execution flags
    const hydrated = buildSavedScanResultFromTradeRow(adminState.insertedTrades[adminState.insertedTrades.length - 1]);
    expect(hydrated.chart_detection_status).toBe("confirmed");
    expect(hydrated.execution_authorized).toBe(false);
    expect(hydrated.detected_positions).toHaveLength(1);
    expect(hydrated.market_opportunity).toMatchObject({ bias: "Buy", alignment: "aligned" });
  });

  it("flags Dec 21 incorrect entry OCR (3654.69 vs -11.22 USD -> expected -28.44 USD) without overwriting values and preserves confirmed position existence", async () => {
    const incidentLiveExtract = parseChartPositionExtraction(
      {
        pair: "XAUUSD",
        timeframe: "H1",
        platform: "MetaTrader",
        confidence: 0.95,
        position_status: "confirmed",
        current_price: 3649.95,
        positions: [
          {
            instrument: "XAUUSD",
            direction: "Buy",
            entry: 3654.69,
            current_price: 3649.95,
            sl: 3633,
            tp: 3713,
            lot_size: 0.06,
            floating_pnl: -11.22,
            floating_pnl_currency: "USD",
            label: "BUY 0.06, -11.22 USD",
            status: "confirmed",
          },
        ],
        ignored_historical_markers: [
          "Historical trade execution markers with blue and red arrows and connecting dotted lines",
        ],
      },
      { fallbackPair: "XAUUSD", source: "chart_meta", verified: true },
    );

    expect(incidentLiveExtract.status).toBe("confirmed");
    const pos = incidentLiveExtract.positions[0]!;
    expect(pos.entry).toBe(3654.69);
    expect(pos.numeric_verification).toMatchObject({
      status: "inconsistent",
      contract_size: 100,
      contract_spec_source: "standard_metal",
      expected_floating_pnl: -28.44,
      observed_floating_pnl: -11.22,
      discrepancy_amount: 17.22,
      implied_entry_from_pnl: 3651.82,
      uncertain_fields: ["entry", "current_price"],
    });
    expect(pos.numeric_verification?.uncertain_fields).not.toContain("direction");
    expect(pos.numeric_verification?.uncertain_fields).not.toContain("lot_size");
    expect(pos.numeric_verification?.message).toContain("-28.44 USD");
    expect(pos.numeric_verification?.message).toContain("-11.22 USD");
    expect(pos.numeric_verification?.message).toContain("entry and current_price");

    const verifiedActual = verifyChartPositionNumericConsistency({
      instrument: "XAUUSD",
      direction: "Buy",
      entry: 3651.82,
      current_price: 3649.95,
      lot_size: 0.06,
      floating_pnl: -11.22,
      floating_pnl_currency: "USD",
      label: "BUY 0.06, -11.22 USD",
    });
    expect(verifiedActual.status).toBe("verified");
    expect(verifiedActual.expected_floating_pnl).toBe(-11.22);
    expect(verifiedActual.discrepancy_amount).toBe(0);

    const signedBadEntry = await signTestDetection("user-int04a", "bad-entry-3654-add", incidentLiveExtract);
    geminiChatMock.mockResolvedValueOnce({
      ok: true,
      model: "gemini-3.5-flash-lite",
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                trade_bias: "Buy",
                score: 85,
                confidence_pct: 85,
                gates_passed: 5,
                gates: { g1: { pass: true }, g2: { pass: true }, g3: { pass: true }, g4: { pass: true }, g5: { pass: true } },
                entry: 3649.95,
                stop_loss: 3633,
                take_profit: 3713,
              }),
            },
          },
        ],
      },
    });
    const addOut = await runAnalysis(
      {
        image_base64: "bad-entry-3654-add",
        image_mime: "image/jpeg",
        market: "Gold",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        request_context: "additional_entry",
        chart_position_detection: signedBadEntry.detection,
        chart_position_detection_token: signedBadEntry.token,
        open_positions: [],
        pay_with: "credits",
      } as any,
      { supabase: makePropUserSupabase(), userId: "user-int04a" },
    );
    expect(addOut.result.execution_authorized).toBe(false);
    expect(addOut.result.execution_status).toBe("additional_entry_unverified_exposure");
    expect(addOut.result.trade_bias).toBe("WAIT");
    expect(addOut.result.entry ?? null).toBeNull();
    expect(addOut.result.market_opportunity).toMatchObject({
      bias: "Buy",
      score: 85,
      gates_passed: 5,
      alignment: "aligned",
    });

    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: addOut.trade_id,
        data: addOut.result,
        isPropFirm: true,
        pair: "XAUUSD",
        timeframe: "H1",
      }),
    );
    expect(html).toContain("3654.69");
    expect(html).toContain("needs confirmation");
    expect(html).toContain("Market opportunity assessment");
    expect(html).not.toContain("Share this setup to the community feed");
  });

  it("handles currency conversion, unknown contract specifications, and all 4 stored live extraction fixtures cleanly", () => {
    expect(resolveVerifiedInstrumentSpec("US30", "Indices").contractSize).toBeNull();
    expect(resolveVerifiedInstrumentSpec("BTCUSD", "Crypto").contractSize).toBeNull();
    expect(resolveVerifiedInstrumentSpec("AAPL", "Stocks").contractSize).toBeNull();
    expect(resolveVerifiedInstrumentSpec("XAUUSDCENT", "Gold").contractSize).toBeNull();

    const idxCheck = verifyChartPositionNumericConsistency(
      {
        instrument: "US30",
        direction: "Buy",
        entry: 42500,
        current_price: 42550,
        lot_size: 0.1,
        floating_pnl: 50,
        floating_pnl_currency: "USD",
      },
      { market: "Indices" },
    );
    expect(idxCheck.status).toBe("unavailable_spec");
    expect(idxCheck.contract_size).toBeNull();
    expect(idxCheck.message).toContain("unverified");

    const jpyNoRate = verifyChartPositionNumericConsistency({
      instrument: "EURJPY",
      direction: "Sell",
      entry: 160.0,
      current_price: 159.0,
      lot_size: 0.1,
      floating_pnl: 62.89,
      floating_pnl_currency: "USD",
    });
    expect(jpyNoRate.status).toBe("unavailable_spec");
    expect(jpyNoRate.message).toContain("JPY to USD conversion rate");

    const jpyWithRate = reverifyChartPositionDetection(
      parseChartPositionExtraction({
        position_status: "confirmed",
        positions: [
          {
            instrument: "EURJPY",
            direction: "Sell",
            entry: 160.0,
            current_price: 159.0,
            lot_size: 0.1,
            floating_pnl: 62.89,
            floating_pnl_currency: "USD",
            label: "SELL 0.10, +62.89 USD",
          },
        ],
      }),
      { market: "Forex", fxRateByPair: { "JPY:USD": 1 / 159.0 } },
    );
    expect(jpyWithRate.positions[0]?.numeric_verification?.status).toBe("verified");
    expect(jpyWithRate.positions[0]?.numeric_verification?.expected_floating_pnl).toBe(62.89);

    const cleanLive = parseChartPositionExtraction({
      pair: "EURUSD",
      timeframe: "H1",
      platform: "TradingView",
      position_status: "none",
      positions: [],
    });
    expect(cleanLive.status).toBe("none");

    const histLive = parseChartPositionExtraction({
      pair: "XAUUSD",
      timeframe: "H1",
      platform: "TradingView",
      position_status: "none",
      current_price: 3656.55,
      positions: [],
      ignored_historical_markers: [
        "Historical trade markers with red/blue arrows and dotted diagonal connecting lines",
      ],
    });
    expect(histLive.status).toBe("none");
    expect(histLive.ignored_historical_markers).toHaveLength(1);

    const pendingLive = parseChartPositionExtraction({
      pair: "XAUUSD",
      timeframe: "M15",
      platform: "MetaTrader",
      position_status: "none",
      current_price: 3622.76,
      positions: [],
      ignored_pending_orders: ["SELL LIMIT"],
    });
    expect(pendingLive.status).toBe("none");
    expect(pendingLive.ignored_pending_orders).toEqual(["SELL LIMIT"]);

    const missingFieldsCheck = verifyChartPositionNumericConsistency({
      instrument: "EURUSD",
      direction: "Buy",
      entry: null,
      current_price: 1.085,
      sl: 1.081,
      tp: 1.092,
      lot_size: 0.1,
      floating_pnl: null,
      floating_pnl_currency: "USD",
    });
    expect(missingFieldsCheck.status).toBe("unverified_missing_fields");
    expect(missingFieldsCheck.uncertain_fields).toEqual(["entry", "floating_pnl"]);

    // Uncertain missing numeric fields cannot silently authorize additional_entry either
    const missingCtx = buildAdditionalEntryExposureContext({
      pair: "EURUSD",
      userPositions: [],
      chartPositions: [
        {
          instrument: "EURUSD",
          direction: "Buy",
          entry: null,
          current_price: 1.085,
          sl: 1.081,
          tp: 1.092,
          lot_size: 0.1,
          floating_pnl: null,
          floating_pnl_currency: "USD",
          label: null,
          status: "confirmed",
          reason: null,
          numeric_verification: missingFieldsCheck,
        },
      ],
      intendedDirection: "Buy",
    });
    expect(missingCtx.has_verified_position_context).toBe(false);
    expect(missingCtx.exposure_source).toBe("unverified");
  });

  it("fails securely when no attestation signing secret is available and preserves DB cross-isolate idempotency semantics", async () => {
    const validSha = await computeImageSha256("chart-bytes");
    const validDetection = parseChartPositionExtraction({ position_status: "none", positions: [] });
    const signedToken = await signChartPositionDetection({
      userId: "user-int04a",
      imageSha256: validSha,
      detection: validDetection,
    });
    expect(
      await verifyChartPositionDetection({
        userId: "user-int04a",
        imageSha256: validSha,
        detection: validDetection,
        token: signedToken,
      }),
    ).toBeTruthy();

    vi.unstubAllEnvs();
    vi.stubEnv("POSITION_DETECTION_HMAC_SECRET", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("PUSH_DISPATCH_SECRET", "");
    vi.stubEnv("GEMINI_API_KEY", "");

    await expect(
      signChartPositionDetection({
        userId: "user-int04a",
        imageSha256: validSha,
        detection: validDetection,
      }),
    ).rejects.toThrow("missing_position_attestation_secret");

    expect(
      await verifyChartPositionDetection({
        userId: "user-int04a",
        imageSha256: validSha,
        detection: validDetection,
        token: signedToken,
      }),
    ).toBeNull();

    const failClosedResolved = await resolveVerifiedChartPositionDetection({
      userId: "user-int04a",
      imageBase64: "chart-bytes",
      imageMime: "image/jpeg",
      pair: "XAUUSD",
      geminiKeys: ["test-key"],
      clientDetection: validDetection,
      clientToken: signedToken,
    });
    expect(failClosedResolved.detection.status).toBe("unknown");
    expect(failClosedResolved.detection.source).toBe("unavailable");
    expect(failClosedResolved.detection.reason).toBe("position_attestation_secret_unavailable");
    expect(failClosedResolved.detection.verified).toBe(false);
    expect(failClosedResolved.token).toBeNull();
    expect(failClosedResolved.fallbackCalled).toBe(false);
  });
});
