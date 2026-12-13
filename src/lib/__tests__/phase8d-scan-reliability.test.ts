import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { geminiChat, resetModelHealth } from "@/lib/gemini-fetch.server";
import { dispatchPushBatchWithCap, dispatchPushSubscriptions } from "@/lib/push.server";
import {
  buildSavedScanResultFromTradeRow,
  describeScanProgressHeader,
  formatScanErrorMessage,
  runQueuedScanLoop,
  selectReusableRecentJob,
  type ScanPhase,
} from "@/lib/scan-lifecycle";
import {
  matchesScanJobInputsAndIdentity,
  recoverCompletedScanJob,
  STALE_RUNNING_JOB_MS,
} from "@/lib/scan-recovery.server";
import { evaluateScanEntitlement } from "@/lib/scan-entitlement";
import { persistScanJobCompletion } from "@/lib/scan-engine.server";

describe("Phase 8D: Bounded Gemini retry & failover behavior", () => {
  beforeEach(() => resetModelHealth());
  afterEach(() => vi.restoreAllMocks());

  it("handles slow provider responses inside totalBudgetMs and transient 503 failover cleanly", async () => {
    const modelsCalled: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        const body = JSON.parse(init.body);
        modelsCalled.push(body.model);
        if (body.model === "m1") {
          return new Response('{"error":{"code":503}}', { status: 503 });
        }
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"trade_bias":"Buy","score":75}' } }] }),
          { status: 200 },
        );
      }),
    );

    const res = await geminiChat(
      { messages: [] },
      { apiKey: ["k1", "k2"], models: ["m1", "m2"], timeoutMs: 5_000, attemptsPerModel: 3, totalBudgetMs: 5_000 },
    );
    expect(res.ok).toBe(true);
    expect(modelsCalled).toEqual(["m1", "m2"]);
  });

  it("stops instead of repeating global 503 overload across backup keys, while still failing over backup keys on 401/429", async () => {
    const calls503: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: any) => {
        calls503.push(`${init.headers.Authorization}:${JSON.parse(init.body).model}`);
        return new Response("overloaded", { status: 503 });
      }),
    );

    const overloadRes = await geminiChat(
      {},
      { apiKey: ["key1", "key2"], models: ["m1", "m2"], attemptsPerModel: 2, totalBudgetMs: 10_000 },
    );
    expect(overloadRes.ok).toBe(false);
    // Does not repeat the entire overloaded model chain on key2.
    expect(calls503.some((c) => c.startsWith("Bearer key2"))).toBe(false);

    resetModelHealth();
    const calls401: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: any) => {
        const key = init.headers.Authorization;
        calls401.push(key);
        if (key === "Bearer bad-key") return new Response("unauthorized", { status: 401 });
        return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 });
      }),
    );
    const keyFallbackRes = await geminiChat(
      {},
      { apiKey: ["bad-key", "good-key"], models: ["m1"], attemptsPerModel: 2, totalBudgetMs: 10_000 },
    );
    expect(keyFallbackRes.ok).toBe(true);
    expect(calls401).toEqual(["Bearer bad-key", "Bearer good-key"]);
  });

  it("enforces cumulative totalBudgetMs when a provider repeatedly times out", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        await new Promise((r) => setTimeout(r, 80));
        throw new Error("TimeoutError");
      }),
    );

    const res = await geminiChat(
      {},
      { apiKey: "k1", models: ["only-model"], timeoutMs: 2_000, attemptsPerModel: 3, totalBudgetMs: 90 },
    );
    expect(res.ok).toBe(false);
    expect(attempts).toBeLessThan(3);
  });
});

describe("Phase 8D: Client disconnect, polling, and saved trade recovery", () => {
  it("switches to polling on transport drop and recovers completed trade cleanly", async () => {
    const phases: ScanPhase[] = [];
    let nowMs = 1_000;
    let pollCalls = 0;

    const result = await runQueuedScanLoop({
      jobId: "job-123",
      deadlineMs: 60_000,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
      },
      runJob: async () => {
        throw new Error("Failed to fetch");
      },
      getJobStatus: async () => {
        pollCalls += 1;
        if (pollCalls === 1) return { status: "running" };
        return {
          status: "done",
          trade_id: "trade-999",
          result: { trade_bias: "Buy", score: 78 },
          scanned_at: "2026-12-13T01:00:00.000Z",
        };
      },
      onPhaseChange: (p) => phases.push(p),
    });

    expect(result).toEqual({
      trade_id: "trade-999",
      scan_job_id: "job-123",
      result: { trade_bias: "Buy", score: 78 },
      scanned_at: "2026-12-13T01:00:00.000Z",
      recovered: true,
    });
    expect(phases).toContain("reconnecting");
  });

  it("performs final recovery lookup at deadline instead of falsely failing a finished scan", async () => {
    let nowMs = 10_000;
    const phases: ScanPhase[] = [];

    const result = await runQueuedScanLoop({
      jobId: "job-deadline-win",
      startInPolling: true,
      deadlineMs: 3_000,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
      },
      runJob: async () => ({ status: "running" }),
      getJobStatus: async () => {
        if (nowMs < 13_000) return { status: "running" };
        return {
          status: "done",
          trade_id: "trade-recovered",
          result: { trade_bias: "Sell", score: 74 },
        };
      },
      onPhaseChange: (p) => phases.push(p),
    });

    expect(result.trade_id).toBe("trade-recovered");
    expect(phases[phases.length - 1]).toBe("recovering");
  });

  it("stops boundedly with connection_interrupted on sustained transport failures and formats errors safely", async () => {
    let nowMs = 0;
    await expect(
      runQueuedScanLoop({
        jobId: "job-drop",
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms;
        },
        runJob: async () => {
          throw new Error("socket closed");
        },
        getJobStatus: async () => {
          throw new Error("ECONNRESET");
        },
      }),
    ).rejects.toThrow("connection_interrupted");

    expect(formatScanErrorMessage("connection_interrupted")).toContain("connection dropped");
    expect(formatScanErrorMessage("connection_interrupted")).not.toContain("ECONNRESET");
    for (const code of [
      "timeout",
      "connection_interrupted",
      "ai_overloaded",
      "ai_credits_exhausted",
      "ai_rate_limited",
      "analysis_failed",
    ]) {
      expect(formatScanErrorMessage(code).toLowerCase()).not.toContain("credits refunded");
    }
    expect(formatScanErrorMessage("ai_overloaded")).toContain("temporarily overloaded");
    expect(formatScanErrorMessage("Postgres 503 upstream failure")).toBe(
      "Something went wrong while checking this scan. Please try again.",
    );
    expect(describeScanProgressHeader("reconnecting")).toContain("Connection interrupted");
  });

  it("reconciles falsely timeout-marked or stranded running jobs when a saved trade exists, without double-charging", async () => {
    const persistedPatches: any[] = [];
    const savedTradeRow = {
      id: "trade-saved-1",
      user_id: "user-1",
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Scalp",
      scan_mode: "entry",
      scanned_at: "2026-12-13T00:54:11.000Z",
      created_at: "2026-12-13T00:54:11.000Z",
      score: 72,
      confidence_pct: 72,
      trade_bias: "Sell",
      gates: { trend: { pass: true } },
      gates_passed: 4,
      invalidation_triggered: false,
      invalidation_reason: null,
      risk_reward_ratio: 2.5,
      risk_assessment: "Manage risk cleanly.",
      entry: 3738,
      sl: 3755,
      tp: 3695.5,
      scan_audit: {
        scan_job_id: "job-stranded",
        tp1: 3715,
        tp2: 3695.5,
        tp3: 3680,
      },
    };

    const recovered = await recoverCompletedScanJob({
      job: {
        id: "job-stranded",
        status: "error",
        error_code: "timeout",
        trade_id: null,
        input: { image_path: "user-1/chart.png" },
        created_at: "2026-12-13T00:53:59.000Z",
        started_at: "2026-12-13T00:54:00.000Z",
      },
      userId: "user-1",
      findTradeByJobId: async () => savedTradeRow,
      findTradeByImagePath: async () => null,
      persistReconciliation: async (patch) => {
        persistedPatches.push(patch);
      },
    });

    expect(recovered.recovered).toBe(true);
    if (recovered.recovered && recovered.status === "done") {
      expect(recovered.trade_id).toBe("trade-saved-1");
      expect(recovered.result.score).toBe(72);
      expect(recovered.result.tp1).toBe(3715);
      expect(recovered.result.tp3).toBe(3680);
    }
    expect(persistedPatches).toHaveLength(1);
    expect(persistedPatches[0]).toMatchObject({
      status: "done",
      trade_id: "trade-saved-1",
      error_code: null,
    });

    // Truly orphaned running job with no trade past STALE_RUNNING_JOB_MS transitions cleanly to timeout error.
    const orphanPatches: any[] = [];
    const staleStart = Date.now() - (STALE_RUNNING_JOB_MS + 5_000);
    const orphanRes = await recoverCompletedScanJob({
      job: {
        id: "job-orphan",
        status: "running",
        trade_id: null,
        created_at: new Date(staleStart).toISOString(),
        started_at: new Date(staleStart).toISOString(),
      },
      userId: "user-1",
      findTradeByJobId: async () => null,
      findTradeByImagePath: async () => null,
      persistReconciliation: async (patch) => {
        orphanPatches.push(patch);
      },
    });
    expect(orphanRes).toEqual({
      recovered: true,
      status: "error",
      trade_id: null,
      result: null,
      error_code: "timeout",
      scanned_at: null,
      refund_confirmed: false,
      refund_status: null,
    });
    expect(orphanPatches[0]).toMatchObject({ status: "error", error_code: "timeout" });

    // Image-path fallback must NEVER match another job's scan_audit.scan_job_id or different scan inputs.
    const sameChartDifferentJob = {
      id: "trade-other-job",
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Scalp",
      scan_mode: "entry",
      scan_audit: { scan_job_id: "job-2" },
    };
    const sameChartDifferentTf = {
      id: "trade-other-tf",
      pair: "XAUUSD",
      timeframe: "M15",
      trade_type: "Scalp",
      scan_mode: "entry",
      scan_audit: {},
    };
    const job1 = {
      id: "job-1",
      status: "running",
      input: { image_path: "user-1/same.png", pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry" },
    };
    expect(matchesScanJobInputsAndIdentity(sameChartDifferentJob, job1)).toBe(false);
    expect(matchesScanJobInputsAndIdentity(sameChartDifferentTf, job1)).toBe(false);
    const rejectedFallback = await recoverCompletedScanJob({
      job: job1,
      userId: "user-1",
      findTradeByJobId: async () => null,
      findTradeByImagePath: async () => sameChartDifferentTf,
      persistReconciliation: async () => undefined,
    });
    expect(rejectedFallback.recovered).toBe(false);
  });

  it("reports skipped and truncated deliveries accurately when bounded push batch caps or time budget hit", async () => {
    const subs = Array.from({ length: 35 }, (_, idx) => ({
      id: `sub-${idx}`,
      endpoint: `https://push.example/${idx}`,
      p256dh: "k",
      auth: "a",
    }));

    const capSummary = await dispatchPushBatchWithCap(
      subs,
      { title: "Test", body: "Body" },
      async () => ({ ok: true, status: 201 }),
      undefined,
      { batchSize: 6, maxSubscriptions: 30, budgetMs: 8_000 },
    );
    expect(capSummary.sent).toBe(30);
    expect(capSummary.totalSubscriptions).toBe(35);
    expect(capSummary.skipped).toBe(5);
    expect(capSummary.truncated).toBe(true);

    let nowMs = 0;
    const budgetSummary = await dispatchPushBatchWithCap(
      subs.slice(0, 12),
      { title: "Test", body: "Body" },
      async () => {
        nowMs += 5_000;
        return { ok: true, status: 201 };
      },
      undefined,
      { batchSize: 6, maxSubscriptions: 30, budgetMs: 4_000, now: () => nowMs },
    );
    expect(budgetSummary.sent).toBe(6);
    expect(budgetSummary.skipped).toBe(6);
    expect(budgetSummary.truncated).toBe(true);
  });

  it("preserves scan job persistence idempotency, saved result reconstruction, and credit entitlement rules", async () => {
    const ok = await persistScanJobCompletion({
      jobId: "job-1",
      userId: "user-1",
      status: "done",
      result: { trade_bias: "Buy", score: 75 },
      tradeId: "trade-1",
      errorCode: null,
      rpcFinish: async () => ({ error: null }),
      adminFallbackUpdate: async () => ({ error: null }),
    });
    expect(ok).toBe(true);

    const rebuilt = buildSavedScanResultFromTradeRow({
      trade_type: "Binary",
      scan_mode: "entry",
      score: 70,
      confidence_pct: 70,
      trade_bias: "UP",
      scan_audit: { reminder_sources: { binary_expiry: "5 mins" } },
    });
    expect(rebuilt.mode).toBe("binary");
    expect(rebuilt.binary_expiry).toBe("5 mins");

    // Existing paid/free entitlement behavior remains untouched.
    expect(
      evaluateScanEntitlement(
        {
          free_scans_remaining: 3,
          credits: 0,
          subscription_credits: 0,
          onboarding_free_scans_granted: 3,
        },
        60,
      ).canScan,
    ).toBe(true);

    // Bounded push batch helper keeps failing endpoints from throwing across batches.
    const pushSummary = await dispatchPushSubscriptions(
      [{ id: "s1", endpoint: "https://push.example/ok", p256dh: "k", auth: "a" }],
      { title: "New setup", body: "XAUUSD H1" },
      async () => ({ ok: true, status: 201 }),
    );
    expect(pushSummary.sent).toBe(1);

    // Duplicate-submission & retry idempotency: reuse queued/running/done jobs, recover timed-out jobs, allow retrying true AI failures.
    const sameInput = { pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry" };
    expect(
      selectReusableRecentJob(
        [{ id: "j-run", status: "running", input: sameInput }],
        sameInput,
      ).action,
    ).toBe("reuse");
    expect(
      selectReusableRecentJob(
        [{ id: "j-done", status: "done", trade_id: "t1", input: sameInput }],
        sameInput,
      ).action,
    ).toBe("reuse");
    expect(
      selectReusableRecentJob(
        [{ id: "j-to", status: "error", error_code: "timeout", input: sameInput }],
        sameInput,
      ).action,
    ).toBe("recover_then_reuse");
    expect(
      selectReusableRecentJob(
        [{ id: "j-fail", status: "error", error_code: "ai_overloaded", input: sameInput }],
        sameInput,
      ).action,
    ).toBe("new");
  });
});
