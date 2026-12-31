import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const geminiChatMock = vi.fn();
const state = {
  insertedTrades: [] as Record<string, any>[],
  sharedUpdates: [] as Record<string, any>[],
  followerAlerts: 0,
  telemetryInserts: [] as Record<string, any>[],
  refundCalls: [] as Record<string, any>[],
  restoreFreeScanCalls: 0,
  refundFailedJobResult: {
    confirmed: true,
    refunded: true,
    refund_status: "refunded",
  } as Record<string, any> | null,
  refundFailedJobError: null as any,
  persistRpcOverride: null as Record<string, any> | null,
  authorizeFreeScan: false,
  claimResult: true,
  jobRow: {
    id: "job-int04b6-1",
    user_id: "u-int04b6",
    status: "queued",
    trade_id: null as string | null,
    error_code: null as string | null,
    execution_token: "exec-tok-1",
    started_at: null as string | null,
    created_at: "2026-12-21T18:00:00.000Z",
    input: {
      market: "Commodities",
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Scalp",
      scan_mode: "entry",
      image_path: "u-int04b6/chart.png",
      image_mime: "image/png",
    },
    result: null as any,
  },
  liveJobOverride: null as Record<string, any> | null,
  chargeRowOverride: null as Record<string, any> | null,
  isAdminUser: false,
  adminStepUpAllowed: false,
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

vi.mock("@/lib/scan-field-map.server", () => ({
  resolveFieldMap: vi.fn(async () => ({})),
}));

vi.mock("@/lib/follower-alerts.server", () => ({
  notifyFollowersOfNewTrade: vi.fn(async () => {
    state.followerAlerts += 1;
  }),
}));

vi.mock("@/lib/referral.server", () => ({
  settleReferralAfterScan: vi.fn(async () => undefined),
}));

vi.mock("@/lib/admin-security.server", () => ({
  requireAdminStepUp: vi.fn(async () => {
    if (!state.adminStepUpAllowed) {
      throw new Error("admin_step_up_required");
    }
  }),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    storage: {
      from: () => ({
        download: async () => ({
          data: new Blob(["PNG"], { type: "image/png" }),
          error: null,
        }),
      }),
    },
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
      if (table === "user_roles") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: state.isAdminUser ? { role: "admin" } : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "scan_job_telemetry") {
        return {
          insert: async (row: Record<string, any>) => {
            state.telemetryInserts.push(row);
            return { error: null };
          },
          select: () => ({
            gte: () => ({
              order: () => ({
                limit: async () => ({
                  data: state.telemetryInserts,
                  error: null,
                }),
              }),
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
                  data: state.liveJobOverride ?? state.jobRow,
                  error: null,
                }),
              }),
              maybeSingle: async () => ({
                data: state.liveJobOverride ?? state.jobRow,
                error: null,
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                neq: async () => ({ error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "scan_credit_charges") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: state.chargeRowOverride,
                  error: null,
                }),
              }),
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
        return {
          data: {
            ok: true,
            charge_id: "chg-int04b6",
            used_free_scan: state.authorizeFreeScan,
            remaining: state.authorizeFreeScan ? 2 : 0,
            used: state.authorizeFreeScan ? 1 : 0,
            limit: 3,
          },
          error: null,
        };
      }
      if (fn === "persist_completed_scan_trade") {
        if (state.persistRpcOverride) {
          return { data: state.persistRpcOverride, error: null };
        }
        const id = `trade-int04b6-${state.insertedTrades.length + 1}`;
        state.insertedTrades.push({ id, ...params._trade });
        return { data: { ok: true, trade_id: id }, error: null };
      }
      if (fn === "refund_failed_scan_job") {
        state.refundCalls.push(params);
        return { data: state.refundFailedJobResult, error: state.refundFailedJobError };
      }
      if (fn === "restore_free_scan") {
        state.restoreFreeScanCalls += 1;
        return { error: null };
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

import {
  GRADING_MODELS,
  resetModelHealth,
} from "@/lib/gemini-fetch.server";
import {
  createScanExecutionBudget,
  DEFAULT_SCAN_LEASE_MS,
  getAdminScanTelemetryServer,
  PERSIST_AND_REFUND_RESERVE_MS,
  sanitizeScanAttemptTelemetry,
} from "@/lib/scan-durability.server";
import { formatScanErrorMessage } from "@/lib/scan-lifecycle";
import { STALE_RUNNING_JOB_MS } from "@/lib/scan-recovery.server";
import { resetPositionExtractionCacheForTest } from "@/lib/position-extraction.server";
import { processScanJob, runAnalysis } from "@/lib/scan-engine.server";

function makeUserSupabase() {
  const profile = {
    id: "u-int04b6",
    account_type: "personal",
    instrument_type: "Commodities",
    account_size: 10000,
    current_balance: 10000,
    account_currency: "USD",
    risk_per_trade_pct: 1,
    risk_profile: "Balanced",
    lot_sizing_mode: "automatic",
    user_timezone: "Africa/Lagos",
    auto_post_enabled: true,
    credits_balance: 500,
    subscription_credits: 0,
  };
  const chain = (table: string): any => ({
    select: () => chain(table),
    eq: () => chain(table),
    neq: () => chain(table),
    not: () => chain(table),
    gte: () => chain(table),
    lte: () => chain(table),
    order: () => chain(table),
    limit: () => chain(table),
    insert: async () => ({ data: null, error: null }),
    update: (patch: Record<string, any>) => {
      if (table === "trades" && patch.shared) state.sharedUpdates.push(patch);
      return chain(table);
    },
    maybeSingle: async () => ({
      data: table === "scan_jobs" ? state.jobRow : table === "profiles" ? profile : null,
      error: null,
    }),
    then: (resolve: any) => resolve({ data: [], error: null }),
  });
  return {
    from: chain,
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") return { data: [profile], error: null };
      if (fn === "claim_scan_job") return { data: state.claimResult, error: null };
      if (fn === "finish_scan_job") return { error: null };
      return { data: null, error: null };
    },
  } as any;
}

const VALID_SAMPLE_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("INT-04B-6: AI Service Reliability & Scan Execution Protection", () => {
  beforeEach(() => {
    vi.stubEnv("POSITION_DETECTION_HMAC_SECRET", "int04b6-test-secret");
    resetModelHealth();
    resetPositionExtractionCacheForTest();
    geminiChatMock.mockReset();
    state.insertedTrades = [];
    state.sharedUpdates = [];
    state.followerAlerts = 0;
    state.telemetryInserts = [];
    state.refundCalls = [];
    state.restoreFreeScanCalls = 0;
    state.refundFailedJobResult = { confirmed: true, refunded: true, refund_status: "refunded" };
    state.refundFailedJobError = null;
    state.persistRpcOverride = null;
    state.authorizeFreeScan = false;
    state.claimResult = true;
    state.liveJobOverride = null;
    state.chargeRowOverride = null;
    state.isAdminUser = false;
    state.adminStepUpAllowed = false;
    state.jobRow = {
      ...state.jobRow,
      status: "queued",
      trade_id: null,
      error_code: null,
      execution_token: "exec-tok-1",
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("1 & 2. aligns lease/execution budget below STALE_RUNNING_JOB_MS and completes slow ordinary scans safely", async () => {
    expect(DEFAULT_SCAN_LEASE_MS).toBe(180_000);
    expect(DEFAULT_SCAN_LEASE_MS).toBeLessThan(STALE_RUNNING_JOB_MS);

    let nowMs = 1_000_000;
    const budget = createScanExecutionBudget({ scanStartedMs: nowMs, now: () => nowMs });
    expect(budget.aiDeadlineMs).toBe(nowMs + DEFAULT_SCAN_LEASE_MS - PERSIST_AND_REFUND_RESERVE_MS);
    expect(budget.allocateExtractionBudgetMs()).toBe(28_000);

    // Simulate slow extraction (25s) + grading starting at +25s -> still has 140s before aiDeadlineMs
    nowMs += 25_000;
    expect(budget.allocateGradingBudgetMs()).toBe(115_000);

    // End-to-end slow-but-successful runAnalysis
    let evalNow = 5_000_000;
    geminiChatMock.mockImplementation(async (req: any) => {
      const msg = JSON.stringify(req?.messages ?? []);
      if (msg.includes("Extract ONLY visible open-position markers")) {
        evalNow += 25_000; // 25s extraction
        return {
          ok: true,
          model: "gemini-3.5-flash-lite",
          attempts: [{ model: "gemini-3.5-flash-lite", attempt: 1, http_status: 200, duration_ms: 25_000, fallback_used: false, classification: "ok" }],
          body: { choices: [{ message: { content: JSON.stringify({ position_status: "none", current_price: 3652, positions: [] }) } }] },
        };
      }
      evalNow += 50_000; // 50s slow grading response
      return {
        ok: true,
        model: "gemini-3.1-flash-lite",
        fallbackUsed: false,
        attempts: [{ model: "gemini-3.1-flash-lite", attempt: 1, http_status: 200, duration_ms: 50_000, fallback_used: false, classification: "ok" }],
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  detected_pair: "XAUUSD",
                  detected_timeframe: "H1",
                  trade_bias: "Buy",
                  entry: 3650,
                  // Part 5 v39.0 XAUUSD H1 minimum stop floor is 25pt (legacy fixture 3638 was 12pt; R:R 2.0 >= 1.5 customer floor)
                  stop_loss: 3625,
                  take_profit: 3700,
                  score: 80,
                  confidence_pct: 80,
                  gates_passed: 5,
                  gates: {
                    trend_ema_sync: { passed: true, detail: "Up" },
                    liquidity_sweep: { passed: true, detail: "Swept" },
                    candle_displacement: { passed: true, detail: "Strong" },
                    premium_discount: { passed: true, detail: "Discount" },
                    correlation_sync: { passed: true, detail: "Aligned" },
                  },
                  overall_rationale: "Clean bullish trend continuation.",
                }),
              },
            },
          ],
        },
      };
    });

    const out = await runAnalysis(
      {
        market: "Commodities",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
        image_base64: VALID_SAMPLE_B64,
        image_mime: "image/png",
      } as any,
      { supabase: makeUserSupabase(), userId: "u-int04b6", now: () => evalNow },
    );

    expect(out.trade_id).toBe("trade-int04b6-1");
    expect(out.result.trade_bias).toBe("Buy");
    expect(state.telemetryInserts).toHaveLength(1);
    expect(state.telemetryInserts[0].final_status).toBe("done");
    expect(state.telemetryInserts[0].actor_cohort).toBe("customer");
    expect(state.telemetryInserts[0].attempts.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(state.telemetryInserts[0])).not.toContain("Master Prompt");
    expect(JSON.stringify(state.telemetryInserts[0])).not.toContain("u-int04b6");
  });

  it("3 & 6. stops redundant retries on multi-model HTTP 503 overload while preserving GRADING_MODELS order", async () => {
    const calledModels: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        calledModels.push(JSON.parse(init.body).model);
        return new Response('{"error":{"code":503}}', { status: 503 });
      }),
    );

    const { geminiChat: realGeminiChat } = await vi.importActual<
      typeof import("@/lib/gemini-fetch.server")
    >("@/lib/gemini-fetch.server");

    const res = await realGeminiChat(
      { messages: [] },
      {
        apiKey: ["k1"],
        models: [...GRADING_MODELS],
        attemptsPerModel: 3,
        timeoutMs: 10_000,
        totalBudgetMs: 30_000,
      },
    );

    expect(res.ok).toBe(false);
    // Exact 1 call per model across all 3 models — no 3x backoff loop on final 3.6-flash model
    expect(calledModels).toEqual([...GRADING_MODELS]);
    expect(res.overloadDetected).toBe(true);
    expect(res.attempts?.every((a) => a.http_status === 503 && a.classification === "overload")).toBe(true);
  });

  it("4 & 5. maps HTTP 429 rate-limit and timeout exhaustion cleanly with paid credit refund", async () => {
    geminiChatMock.mockImplementation(async (req: any) => {
      const msg = JSON.stringify(req?.messages ?? []);
      if (msg.includes("Extract ONLY visible open-position markers")) {
        return {
          ok: true,
          model: "gemini-3.5-flash-lite",
          body: { choices: [{ message: { content: JSON.stringify({ position_status: "none", positions: [] }) } }] },
        };
      }
      return {
        ok: false,
        status: 429,
        detail: "RESOURCE_EXHAUSTED",
        retryable: true,
        attempts: [{ model: "gemini-3.1-flash-lite", attempt: 1, http_status: 429, duration_ms: 400, fallback_used: false, classification: "rate_limit" }],
      };
    });

    await expect(
      runAnalysis(
        {
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          image_base64: VALID_SAMPLE_B64,
          image_mime: "image/png",
        } as any,
        { supabase: makeUserSupabase(), userId: "u-int04b6" },
      ),
    ).rejects.toMatchObject({ message: "ai_rate_limited", refundConfirmed: true, refundStatus: "refunded" });
    expect(state.refundCalls).toHaveLength(1);
    expect(formatScanErrorMessage("ai_rate_limited", 60, { refundConfirmed: true, refundStatus: "refunded" })).toContain(
      "Your credits were restored.",
    );

    // Timeout exhaustion
    state.refundCalls = [];
    geminiChatMock.mockImplementation(async (req: any) => {
      const msg = JSON.stringify(req?.messages ?? []);
      if (msg.includes("Extract ONLY visible open-position markers")) {
        return {
          ok: true,
          model: "gemini-3.5-flash-lite",
          body: { choices: [{ message: { content: JSON.stringify({ position_status: "none", positions: [] }) } }] },
        };
      }
      return {
        ok: false,
        status: 0,
        detail: "TimeoutError",
        retryable: true,
        attempts: [{ model: "gemini-3.1-flash-lite", attempt: 1, http_status: 0, duration_ms: 60_000, fallback_used: false, classification: "timeout" }],
      };
    });

    await expect(
      runAnalysis(
        {
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          image_base64: VALID_SAMPLE_B64,
          image_mime: "image/png",
        } as any,
        { supabase: makeUserSupabase(), userId: "u-int04b6" },
      ),
    ).rejects.toMatchObject({ message: "ai_overloaded", refundConfirmed: true });
    expect(state.refundCalls).toHaveLength(1);
  });

  it("7. skips extraction if budget is nearly exhausted, and aborts cleanly before grading if deadline expired", async () => {
    let nowMs = 10_000_000;
    const budget = createScanExecutionBudget({ scanStartedMs: nowMs, leaseMs: 60_000, reserveMs: 15_000, now: () => nowMs });
    // aiDeadlineMs is +45s; reserve 45s for grading -> extraction gets 0
    expect(budget.allocateExtractionBudgetMs()).toBe(0);

    // Simulate runAnalysis under 90s lease (aiDeadline +75s, extract gets 28s), where slow extraction consumes 74s
    geminiChatMock.mockImplementation(async (req: any) => {
      const msg = JSON.stringify(req?.messages ?? []);
      if (msg.includes("Extract ONLY visible open-position markers")) {
        nowMs += 74_000;
        return {
          ok: true,
          model: "gemini-3.5-flash-lite",
          body: { choices: [{ message: { content: JSON.stringify({ position_status: "none", positions: [] }) } }] },
        };
      }
      throw new Error("Should not call grading after AI deadline expired");
    });

    await expect(
      runAnalysis(
        {
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          image_base64: VALID_SAMPLE_B64,
          image_mime: "image/png",
        } as any,
        { supabase: makeUserSupabase(), userId: "u-int04b6", leaseMs: 90_000, now: () => nowMs },
      ),
    ).rejects.toMatchObject({ message: "timeout", refundConfirmed: true });
    expect(state.refundCalls).toHaveLength(1);
  });

  it("8, 9 & 10. blocks late responses after expired lease/fencing abort, never double-posts to Community, and prevents duplicate job execution", async () => {
    let nowMs = 20_000_000;
    geminiChatMock.mockImplementation(async (req: any) => {
      const msg = JSON.stringify(req?.messages ?? []);
      if (msg.includes("Extract ONLY visible open-position markers")) {
        return {
          ok: true,
          model: "gemini-3.5-flash-lite",
          body: { choices: [{ message: { content: JSON.stringify({ position_status: "none", positions: [] }) } }] },
        };
      }
      // Late provider response returns AFTER lease expiration + job transitioned to error
      nowMs += 200_000;
      state.liveJobOverride = { status: "error", execution_token: "exec-tok-1" };
      state.chargeRowOverride = { debit_status: "refunded", refund_status: "refunded", free_scan_restored: false };
      return {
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
                  entry: 3650,
                  stop_loss: 3638,
                  take_profit: 3680,
                  score: 85,
                  confidence_pct: 85,
                  gates_passed: 5,
                }),
              },
            },
          ],
        },
      };
    });

    const jobRes = await processScanJob("job-int04b6-1", {
      supabase: makeUserSupabase(),
      userId: "u-int04b6",
      leaseMs: 180_000,
      now: () => nowMs,
    });

    expect(jobRes.status).toBe("error");
    expect(state.insertedTrades).toHaveLength(0);
    expect(state.sharedUpdates).toHaveLength(0);
    expect(state.followerAlerts).toBe(0);
    // Fencing abort must NOT trigger a second refund when charge is already refunded
    expect(state.refundCalls).toHaveLength(0);
    expect(jobRes.refund_confirmed).toBe(true);
    expect(jobRes.refund_status).toBe("refunded");

    // Duplicate concurrent claim denied
    state.claimResult = false;
    const dup = await processScanJob("job-int04b6-1", {
      supabase: makeUserSupabase(),
      userId: "u-int04b6",
    });
    expect(dup).toEqual({ status: "queued" });

    // Authoritative claim deadline check: delay between claim_scan_job (started_at) and runAnalysis reduces remaining budget instead of resetting clock
    const claimStart = 30_000_000;
    let clockAfterDownload = claimStart + 165_000; // Download took 165s of a 180s lease (past aiDeadlineMs!)
    state.jobRow = {
      ...state.jobRow,
      id: "job-claim-anchored",
      status: "queued",
      execution_token: "exec-tok-2",
      started_at: new Date(claimStart).toISOString(),
    };
    state.liveJobOverride = {
      ...state.jobRow,
      started_at: new Date(claimStart).toISOString(),
      lease_expires_at: new Date(claimStart + 180_000).toISOString(),
    };
    state.claimResult = true;
    state.refundCalls = [];
    geminiChatMock.mockReset();

    const anchoredErr = await processScanJob("job-claim-anchored", {
      supabase: makeUserSupabase(),
      userId: "u-int04b6",
      now: () => clockAfterDownload,
    });
    expect(anchoredErr.status).toBe("error");
    expect(anchoredErr.error_code).toBe("timeout");
    expect(geminiChatMock).not.toHaveBeenCalled();
    expect(state.refundCalls).toHaveLength(1);
  });

  it("11, 12 & 13. verifies free onboarding scan restoration and truthful refund confirmation on refund failure", async () => {
    state.authorizeFreeScan = true;
    state.refundFailedJobResult = {
      confirmed: true,
      refunded: true,
      refund_status: "free_scan_restored",
    };

    geminiChatMock.mockImplementation(async (req: any) => {
      const msg = JSON.stringify(req?.messages ?? []);
      if (msg.includes("Extract ONLY visible open-position markers")) {
        return { ok: true, model: "gemini-3.5-flash-lite", body: { choices: [{ message: { content: JSON.stringify({ position_status: "none", positions: [] }) } }] } };
      }
      return { ok: false, status: 503, detail: "UNAVAILABLE", retryable: true };
    });

    await expect(
      runAnalysis(
        {
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          image_base64: VALID_SAMPLE_B64,
          image_mime: "image/png",
        } as any,
        { supabase: makeUserSupabase(), userId: "u-int04b6" },
      ),
    ).rejects.toMatchObject({
      message: "ai_overloaded",
      refundConfirmed: true,
      refundStatus: "free_scan_restored",
    });
    expect(formatScanErrorMessage("ai_overloaded", 60, { refundConfirmed: true, refundStatus: "free_scan_restored" })).toContain(
      "Your free onboarding scan was restored.",
    );

    // Unconfirmed refund must NOT display restored claim
    state.refundFailedJobResult = null;
    state.refundFailedJobError = { message: "rpc unavailable" };
    await expect(
      runAnalysis(
        {
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          image_base64: VALID_SAMPLE_B64,
          image_mime: "image/png",
        } as any,
        { supabase: makeUserSupabase(), userId: "u-int04b6" },
      ),
    ).rejects.toMatchObject({
      message: "ai_overloaded",
      refundConfirmed: false,
      refundStatus: null,
    });
    expect(formatScanErrorMessage("ai_overloaded", 60, { refundConfirmed: false, refundStatus: null })).toContain(
      "restoration is pending reconciliation",
    );
  });

  it("14. enforces privacy-safe telemetry sanitization, admin-only access, and RLS lockdown in migration 0045", async () => {
    const dirty = sanitizeScanAttemptTelemetry([
      {
        stage: "grade",
        model: "gemini-3.1-flash-lite",
        attempt: 1,
        http_status: 503,
        duration_ms: 1400,
        fallback_used: false,
        classification: "overload",
        // @ts-expect-error verifying runtime strip of unexpected secret/PII keys
        prompt: "SECRET MASTER PROMPT",
        apiKey: "AIzaSecret",
        userId: "u-123",
      },
    ]);
    expect(dirty[0]).toEqual({
      stage: "grade",
      model: "gemini-3.1-flash-lite",
      attempt: 1,
      http_status: 503,
      duration_ms: 1400,
      fallback_used: false,
      classification: "overload",
    });

    await expect(getAdminScanTelemetryServer({ actorUserId: "u-nonadmin" })).rejects.toThrow(
      "admin_step_up_required",
    );
    state.adminStepUpAllowed = true;
    state.telemetryInserts.push({
      actor_cohort: "customer",
      final_status: "error",
      responding_model: null,
      fallback_used: false,
      overload_detected: true,
      attempts: dirty,
    });
    const stats = await getAdminScanTelemetryServer({ actorUserId: "u-admin", stepUpToken: "ok" });
    expect(stats.http503Attempts).toBe(1);
    expect(stats.customerRuns.overloaded).toBe(1);

    const migPath = path.resolve(
      process.cwd(),
      "drizzle/migrations/0045_scan_attempt_telemetry.sql",
    );
    const sql = fs.readFileSync(migPath, "utf8");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON public.scan_job_telemetry FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE ON public.scan_job_telemetry TO service_role");
  });
});
