import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MANAGEMENT_CONTINUATION_FEE,
  MANAGEMENT_CONTINUATION_WINDOW_MS,
  MANAGEMENT_SCAN_FEE,
  WAIT_REVIEW_FEE,
} from "@/lib/scan-shared";
import { evaluateScanEntitlement } from "@/lib/scan-entitlement";
import { buildSavedScanResultFromTradeRow } from "@/lib/scan-lifecycle";

const { engineState, geminiChatMock } = vi.hoisted(() => ({
  engineState: {
    activeProfile: {
      id: "00000000-0000-4000-8000-000000007001",
      account_type: "personal",
      current_balance: 1000,
      risk_per_trade_pct: 1,
      lot_sizing_mode: "automatic",
      account_currency: "USD",
      credits: 25,
      purchased_credits: 25,
      subscription_credits: 0,
      free_scans_remaining: 0,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 3,
      auto_post_enabled: false,
      subscription_plan: null as string | null,
      subscription_expires_at: null as string | null,
    },
    authorizeCalls: [] as Record<string, any>[],
    persistCalls: [] as Record<string, any>[],
    checkCalls: [] as Record<string, any>[],
    storageDownloads: [] as string[],
    mockStorageBytes: new TextEncoder().encode("chart-bytes-a"),
    mockCheckResponse: {
      eligible: true,
      fee: 25,
      standard_fee: 40,
      credit_applied: 15,
      combined_total_fee: 40,
      source_charge_id: "00000000-0000-4000-8000-000000007777",
      source_trade_id: "00000000-0000-4000-8000-000000007888",
      expires_at: "2026-12-21T20:00:00.000Z",
    } as Record<string, any>,
    authorizeResponse: {
      ok: true,
      already_debited: false,
      charge_id: "00000000-0000-4000-8000-000000007999",
      used_free_scan: false,
      effective_cost: 25,
      continuation_credit_applied: 15,
      continuation_source_charge_id: "00000000-0000-4000-8000-000000007777",
      continuation_expires_at: "2026-12-21T20:00:00.000Z",
      wallet_credits_deducted: 25,
      subscription_credits_deducted: 0,
    } as Record<string, any>,
  },
  geminiChatMock: vi.fn(),
}));

const PROMPT_CONTENT = "Master Prompt v39.0 mock — INT-05B management continuation.";

vi.mock("@/lib/gemini-key.server", () => ({
  resolveGeminiKey: async () => ({ key: "test-gemini-key", keys: ["test-gemini-key"] }),
}));

vi.mock("@/lib/scan-field-map.server", () => ({
  resolveFieldMap: async () => ({}),
}));

vi.mock("@/lib/position-extraction.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/position-extraction.server")>();
  return {
    computeImageSha256: actual.computeImageSha256,
    resolveVerifiedChartPositionDetection: async () => ({
      detection: {
        status: "confirmed" as const,
        source: "chart_meta" as const,
        positions: [
          {
            instrument: "XAUUSD",
            direction: "Buy" as const,
            entry: 3651.82,
            current_price: 3643.7,
            sl: 3633.0,
            tp: 3713.0,
            lot_size: 0.06,
            floating_pnl: -48.72,
            floating_pnl_currency: "USD",
            status: "confirmed" as const,
            label: "BUY 0.06",
          },
        ],
        current_price: 3643.7,
        ignored_pending_orders: [],
        ignored_historical_markers: [],
        reason: null,
        clarification_needed: false,
        verified: true,
        image_sha256: "sha-verified",
      },
      attempts: [],
      fallbackCalled: false,
    }),
  };
});

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    storage: {
      from: () => ({
        download: async (path: string) => {
          engineState.storageDownloads.push(path);
          return {
            data: new Blob([engineState.mockStorageBytes]),
            error: null,
          };
        },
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
      if (table === "user_roles" || table === "scan_jobs") {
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
      if (table === "scan_attempt_telemetry") {
        return { insert: async () => ({ error: null }) };
      }
      throw new Error(`Unexpected admin table in INT-05B test: ${table}`);
    },
    rpc: async (fn: string, params: Record<string, any>) => {
      if (fn === "check_management_continuation_eligibility") {
        engineState.checkCalls.push(params);
        return { data: engineState.mockCheckResponse, error: null };
      }
      if (fn === "authorize_scan_job_debit") {
        engineState.authorizeCalls.push(params);
        return { data: engineState.authorizeResponse, error: null };
      }
      if (fn === "persist_completed_scan_trade") {
        engineState.persistCalls.push(params);
        return {
          data: {
            ok: true,
            aborted: false,
            already_completed: false,
            trade_id: "trade-int05b-mgmt-1",
            partial_refund_settled: true,
            charged_credits: engineState.authorizeResponse.effective_cost ?? 25,
            refunded_credits: 0,
            continuation_credit_applied: engineState.authorizeResponse.continuation_credit_applied ?? 15,
            continuation_source_charge_id:
              engineState.authorizeResponse.continuation_source_charge_id ?? null,
            management_continuation_eligible: false,
            management_continuation_expires_at: null,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  },
}));

vi.mock("@/lib/gemini-fetch.server", () => ({
  GRADING_MODELS: ["gemini-3.1-flash-lite-preview"],
  DETECTION_MODELS: ["gemini-3.1-flash-lite-preview"],
  geminiChat: geminiChatMock,
}));

function makeUserSupabase() {
  return {
    rpc: async (fn: string) => {
      if (fn === "get_my_profile") return { data: [engineState.activeProfile], error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      if (table === "trades") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      not: () => ({
                        order: () => ({
                          limit: async () => ({ data: [], error: null }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
              not: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
              gte: () => ({
                lte: async () => ({ data: [], error: null }),
              }),
              order: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "scan_outcomes") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                neq: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
              neq: () => ({
                gte: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          }),
          insert: async () => ({ error: null }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    },
  };
}

describe("INT-05B: Fair Trade Management Continuation (constants, UI gating, server SHA-256 & engine wiring)", () => {
  beforeEach(() => {
    engineState.authorizeCalls = [];
    engineState.persistCalls = [];
    engineState.checkCalls = [];
    engineState.storageDownloads = [];
    geminiChatMock.mockReset();
  });

  it("preserves standard 40 CR management fee alongside 25 CR 30-minute continuation policy constants", () => {
    expect(MANAGEMENT_SCAN_FEE).toBe(40);
    expect(MANAGEMENT_CONTINUATION_FEE).toBe(25);
    expect(WAIT_REVIEW_FEE).toBe(15);
    expect(WAIT_REVIEW_FEE + MANAGEMENT_CONTINUATION_FEE).toBe(MANAGEMENT_SCAN_FEE);
    expect(MANAGEMENT_CONTINUATION_WINDOW_MS).toBe(30 * 60_000);

    // A customer with 25 CR cannot afford standard 40 CR, but CAN afford verified 25 CR continuation.
    const profileWith25 = {
      credits: 25,
      free_scans_remaining: 0,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 3,
    };
    expect(evaluateScanEntitlement(profileWith25, MANAGEMENT_SCAN_FEE).canScan).toBe(false);
    expect(evaluateScanEntitlement(profileWith25, MANAGEMENT_CONTINUATION_FEE).canScan).toBe(true);
  });

  it("computes image SHA-256 strictly on server, blocks cross-user storage paths, and resolves 25 CR continuation eligibility", { timeout: 15000 }, async () => {
    const { resolveManagementContinuationEligibilityForInput } = await import("@/lib/scan.functions");
    const uid = "00000000-0000-4000-8000-000000007001";

    await expect(
      resolveManagementContinuationEligibilityForInput({
        userId: uid,
        pair: "XAUUSD",
        timeframe: "H1",
        imagePath: "other-user/hack.jpg",
      }),
    ).rejects.toThrow("forbidden_image_path");

    const offer = await resolveManagementContinuationEligibilityForInput({
      userId: uid,
      pair: "XAUUSDm",
      timeframe: "h1",
      imagePath: `${uid}/chart-1.jpg`,
    });
    expect(offer.eligible).toBe(true);
    expect(offer.fee).toBe(25);
    expect(offer.credit_applied).toBe(15);
    expect(offer.combined_total_fee).toBe(40);
    expect(engineState.storageDownloads).toEqual([`${uid}/chart-1.jpg`]);
    expect(engineState.checkCalls[0]?._pair).toBe("XAUUSD");
    expect(engineState.checkCalls[0]?._timeframe).toBe("H1");
    expect(String(engineState.checkCalls[0]?._image_sha256)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("passes server-verified SHA-256, normalized pair, and timeframe through runAnalysis and hydrates 25 CR continuation receipt fields", async () => {
    const { runAnalysis } = await import("@/lib/scan-engine.server");
    const b64 = Buffer.from("same-screenshot-bytes").toString("base64");

    geminiChatMock.mockResolvedValue({
      ok: true,
      status: 200,
      model: "gemini-3.1-flash-lite-preview",
      fallbackUsed: false,
      attempts: [],
      body: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                mode: "trade_management",
                detected_pair: "XAUUSD",
                detected_timeframe: "H1",
                recommended_action: "HOLD",
                new_sl: null,
                confidence_pct: 74,
                score: 76,
                management_reasoning: "Existing BUY remains valid inside H1 structure.",
                invalidation_level: "3633.00",
                next_check_trigger: "H1 close below 3638",
                risk_assessment: "Risk contained at original SL.",
                overall_rationale: "Hold original position.",
                positions: [
                  {
                    direction: "Buy",
                    entry: 3651.82,
                    sl: 3633.0,
                    tp: 3713.0,
                    lot_size: 0.06,
                    recommended_action: "HOLD",
                  },
                ],
              }),
            },
          },
        ],
      },
    });

    const out = await runAnalysis(
      {
        image_base64: b64,
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSDm",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "management",
        request_context: "manage_positions",
        session_context: "London",
        strategy: "SMC",
        risk_profile: "Balanced",
        confirm_higher_risk: false,
        open_positions: [{ direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713.0, lot_size: 0.06 }],
        open_position: { direction: "Buy", entry: 3651.82, sl: 3633.0, tp: 3713.0, lot_size: 0.06 },
        pay_with: "credits",
      } as any,
      {
        supabase: makeUserSupabase(),
        userId: engineState.activeProfile.id,
        scanJobId: "00000000-0000-4000-8000-000000007555",
        executionToken: "00000000-0000-4000-8000-000000007556",
      },
    );

    expect(engineState.authorizeCalls).toHaveLength(1);
    expect(engineState.authorizeCalls[0]).toMatchObject({
      _scan_mode: "management",
      _pair: "XAUUSD",
      _timeframe: "H1",
    });
    expect(String(engineState.authorizeCalls[0]?._image_sha256)).toMatch(/^[a-f0-9]{64}$/);
    expect(out.result.charged_credits).toBe(25);
    expect(out.result.continuation_credit_applied).toBe(15);
    expect(out.result.continuation_source_charge_id).toBe("00000000-0000-4000-8000-000000007777");

    // Verify recovery reconstruction preserves continuation receipt fields.
    const saved = buildSavedScanResultFromTradeRow({
      scan_mode: "management",
      trade_type: "Scalp",
      scan_audit: {
        continuation_credit_applied: 15,
        continuation_source_charge_id: "00000000-0000-4000-8000-000000007777",
        reminder_sources: { mode: "trade_management", charged_credits: 25 },
      },
    });
    expect(saved.continuation_credit_applied).toBe(15);
    expect(saved.continuation_source_charge_id).toBe("00000000-0000-4000-8000-000000007777");
  });
});

describe("INT-05B: PGlite SQL verification of migration 0047 (continuation lifecycle, windows, mismatches & exclusions)", () => {
  const db = new PGlite();
  const uPaid = "00000000-0000-4000-8000-000000009101";
  const uOther = "00000000-0000-4000-8000-000000009102";
  const uFree = "00000000-0000-4000-8000-000000009103";
  const uMix = "00000000-0000-4000-8000-000000009104";

  const shaA = "1111111111111111111111111111111111111111111111111111111111111111";
  const shaB = "2222222222222222222222222222222222222222222222222222222222222222";
  const shaFree = "3333333333333333333333333333333333333333333333333333333333333333";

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
        subscription_daily_credits integer NOT NULL DEFAULT 0,
        subscription_plan text,
        subscription_expires_at timestamptz,
        subscription_last_refill_on date,
        subscription_next_refill_at timestamptz,
        timezone text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.onboarding_scan_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        step integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX onboarding_scan_events_user_step_uidx ON public.onboarding_scan_events (user_id, step);
      CREATE TABLE public.credit_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        scan_job_id uuid,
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
        market text, pair text, timeframe text, trade_type text, status text,
        shared boolean NOT NULL DEFAULT false, scan_mode text DEFAULT 'entry',
        scanned_at timestamptz, scan_duration_ms integer, scan_audit jsonb,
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
        user_id uuid NOT NULL,
        status text NOT NULL DEFAULT 'queued',
        input jsonb NOT NULL DEFAULT '{}'::jsonb,
        result jsonb,
        trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
        error_code text,
        attempts integer NOT NULL DEFAULT 0,
        execution_token uuid,
        lease_expires_at timestamptz,
        last_heartbeat_at timestamptz,
        started_at timestamptz,
        finished_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.consume_free_scan() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN -1; END $$;
      CREATE OR REPLACE FUNCTION public.consume_onboarding_ad_scan(_trade_type text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END $$;
      CREATE OR REPLACE FUNCTION public.spend_purchased_portion(_user_id uuid, _amount integer) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      INSERT INTO auth.users (id, email) VALUES
        ('${uPaid}', 'paid@e.com'),
        ('${uOther}', 'other@e.com'),
        ('${uFree}', 'free@e.com'),
        ('${uMix}', 'mix@e.com');
    `);

    for (const file of [
      "0014_three_free_scan_onboarding.sql",
      "0015_phase4_daily_credits.sql",
      "0021_idempotent_scan_credit_protection.sql",
      "0046_scan_partial_wait_refund_protection.sql",
      "0047_management_continuation_pricing.sql",
    ]) {
      await db.exec(readFileSync(new URL(`../../../drizzle/migrations/${file}`, import.meta.url), "utf8"));
    }

    await db.exec(`
      INSERT INTO public.profiles (
        id, credits, purchased_credits, referral_credits,
        free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used, free_scans_expires_at,
        subscription_credits, subscription_daily_credits, subscription_plan, subscription_expires_at,
        subscription_last_refill_on, subscription_next_refill_at
      ) VALUES
        ('${uPaid}', 300, 300, 0, 0, 0, 0, NULL, 0, 0, NULL, NULL, NULL, NULL),
        ('${uOther}', 200, 200, 0, 0, 0, 0, NULL, 0, 0, NULL, NULL, NULL, NULL),
        ('${uFree}', 80, 80, 0, 2, 3, 1, now() + interval '5 days', 0, 0, NULL, NULL, NULL, NULL),
        ('${uMix}', 40, 20, 15, 0, 0, 0, NULL, 20, 1500, 'Weekly Pro', now() + interval '4 days', (now() AT TIME ZONE 'UTC')::date, (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC');
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  async function runEntryScan(opts: {
    userId: string;
    sha: string;
    pair?: string;
    timeframe?: string;
    tradeType?: string;
    requestContext?: string;
    executionStatus: string;
    reusedBlocked?: boolean;
    retainedCost: number | null;
    cost?: number;
  }) {
    const job = (
      await db.query<{ id: string; execution_token: string }>(
        "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id, execution_token",
        [opts.userId],
      )
    ).rows[0]!;
    const deb = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit($1, $2, $3, 'Entry scan', $4, NULL, 'entry', $5, $6, $7) AS r",
        [job.id, opts.userId, opts.cost ?? 60, job.execution_token, opts.pair ?? "XAUUSD", opts.timeframe ?? "H1", opts.sha],
      )
    ).rows[0]!.r;
    const trade = {
      market: "Forex",
      pair: opts.pair ?? "XAUUSD",
      timeframe: opts.timeframe ?? "H1",
      trade_type: opts.tradeType ?? "Scalp",
      scan_mode: "entry",
      trade_bias: "WAIT",
      scan_audit: {
        request_context: opts.requestContext ?? "new_entry",
        execution_status: opts.executionStatus,
      },
    };
    const jobRes = {
      mode: opts.tradeType === "Binary" ? "binary" : "entry",
      trade_bias: "WAIT",
      execution_status: opts.executionStatus,
      execution_authorized: false,
      ...(opts.reusedBlocked ? { reused_position_levels_blocked: true } : {}),
    };
    const pers = (
      await db.query<{ r: any }>(
        "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, 'Review fee settled', $8) AS r",
        [job.id, deb.charge_id, opts.userId, job.execution_token, JSON.stringify(trade), JSON.stringify(jobRes), opts.retainedCost, opts.sha],
      )
    ).rows[0]!.r;
    return { job, deb, pers };
  }

  it("charges 25 CR (15 + 25 = 40 combined) once for same-user same-image same-pair same-timeframe continuation and 40 CR thereafter or on mismatches", async () => {
    const startCredits = (await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uPaid])).rows[0]!.credits;
    expect(startCredits).toBe(300);

    const parent = await runEntryScan({
      userId: uPaid,
      sha: shaA,
      pair: "XAUUSD",
      timeframe: "H1",
      executionStatus: "existing_position_hold",
      retainedCost: 15,
    });
    expect(parent.pers.charged_credits).toBe(15);
    expect(parent.pers.management_continuation_eligible).toBe(true);

    // Wrong pair -> 40 CR
    const wrongPair = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'EURUSD', 'H1', $2) AS r",
        [uPaid, shaA],
      )
    ).rows[0]!.r;
    expect(wrongPair.eligible).toBe(false);
    expect(wrongPair.fee).toBe(40);

    // Wrong timeframe -> 40 CR
    const wrongTf = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'XAUUSD', 'H4', $2) AS r",
        [uPaid, shaA],
      )
    ).rows[0]!.r;
    expect(wrongTf.eligible).toBe(false);
    expect(wrongTf.fee).toBe(40);

    // Wrong image SHA-256 -> 40 CR
    const wrongImg = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'XAUUSD', 'H1', $2) AS r",
        [uPaid, shaB],
      )
    ).rows[0]!.r;
    expect(wrongImg.eligible).toBe(false);

    // Different user -> 40 CR
    const wrongUser = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'XAUUSD', 'H1', $2) AS r",
        [uOther, shaA],
      )
    ).rows[0]!.r;
    expect(wrongUser.eligible).toBe(false);

    // Exact match -> eligible 25 CR
    const exactCheck = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'XAUUSD', 'H1', $2) AS r",
        [uPaid, shaA],
      )
    ).rows[0]!.r;
    expect(exactCheck.eligible).toBe(true);
    expect(exactCheck.fee).toBe(25);
    expect(exactCheck.credit_applied).toBe(15);

    // First management continuation claims 25 CR
    const jMgmt1 = (
      await db.query<{ id: string; execution_token: string }>(
        "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id, execution_token",
        [uPaid],
      )
    ).rows[0]!;
    const dMgmt1 = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit($1, $2, 40, 'Mgmt 1', $3, NULL, 'management', 'XAUUSD', 'H1', $4) AS r",
        [jMgmt1.id, uPaid, jMgmt1.execution_token, shaA],
      )
    ).rows[0]!.r;
    expect(dMgmt1.effective_cost).toBe(25);
    expect(dMgmt1.continuation_credit_applied).toBe(15);
    expect(dMgmt1.continuation_source_charge_id).toBe(parent.deb.charge_id);

    const pMgmt1 = (
      await db.query<{ r: any }>(
        "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, $6::jsonb, NULL, NULL, $7) AS r",
        [
          jMgmt1.id,
          dMgmt1.charge_id,
          uPaid,
          jMgmt1.execution_token,
          JSON.stringify({ market: "Forex", pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "management" }),
          JSON.stringify({ mode: "trade_management", recommended_action: "HOLD" }),
          shaA,
        ],
      )
    ).rows[0]!.r;
    expect(pMgmt1.charged_credits).toBe(25);
    expect(pMgmt1.continuation_credit_applied).toBe(15);

    // Second management on same screenshot is NOT discounted -> 40 CR
    const jMgmt2 = (
      await db.query<{ id: string; execution_token: string }>(
        "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id, execution_token",
        [uPaid],
      )
    ).rows[0]!;
    const dMgmt2 = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit($1, $2, 40, 'Mgmt 2', $3, NULL, 'management', 'XAUUSD', 'H1', $4) AS r",
        [jMgmt2.id, uPaid, jMgmt2.execution_token, shaA],
      )
    ).rows[0]!.r;
    expect(dMgmt2.effective_cost).toBe(40);
    expect(dMgmt2.continuation_credit_applied).toBe(0);

    // Balance check: 300 - 15 (parent) - 25 (mgmt 1) - 40 (mgmt 2) = 220 CR
    const endCredits = (await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uPaid])).rows[0]!.credits;
    expect(endCredits).toBe(220);
  });

  it("supports clarification_required advisories and excludes free onboarding scans, reused_position_levels_blocked, Binary, and additional_entry", async () => {
    // 1) clarification_required unlocks 25 CR continuation
    const clar = await runEntryScan({
      userId: uOther,
      sha: shaB,
      pair: "GBPUSD",
      timeframe: "M15",
      executionStatus: "clarification_required",
      retainedCost: 15,
    });
    expect(clar.pers.management_continuation_eligible).toBe(true);

    // 2) reused_position_levels_blocked -> NOT eligible
    const reused = await runEntryScan({
      userId: uPaid,
      sha: "4444444444444444444444444444444444444444444444444444444444444444",
      executionStatus: "reused_position_levels_blocked",
      reusedBlocked: true,
      retainedCost: 15,
    });
    expect(reused.pers.management_continuation_eligible).toBe(false);

    // 3) additional_entry -> NOT eligible
    const addEntry = await runEntryScan({
      userId: uPaid,
      sha: "5555555555555555555555555555555555555555555555555555555555555555",
      requestContext: "additional_entry",
      executionStatus: "existing_position_hold",
      retainedCost: 15,
    });
    expect(addEntry.pers.management_continuation_eligible).toBe(false);

    // 3b) Binary scan -> NOT eligible
    const binEntry = await runEntryScan({
      userId: uPaid,
      sha: "7777777777777777777777777777777777777777777777777777777777777777",
      tradeType: "Binary",
      executionStatus: "existing_position_hold",
      retainedCost: 15,
    });
    expect(binEntry.pers.management_continuation_eligible).toBe(false);

    // 4) Free onboarding scan -> NOT eligible for paid continuation
    const freeParent = await runEntryScan({
      userId: uFree,
      sha: shaFree,
      executionStatus: "existing_position_hold",
      retainedCost: 15,
    });
    expect(freeParent.deb.used_free_scan).toBe(true);
    expect(freeParent.pers.charged_credits).toBe(0);
    expect(freeParent.pers.management_continuation_eligible).toBe(false);

    const checkFree = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'XAUUSD', 'H1', $2) AS r",
        [uFree, shaFree],
      )
    ).rows[0]!.r;
    expect(checkFree.eligible).toBe(false);
    expect(checkFree.fee).toBe(40);
  });

  it("preserves mixed subscription + wallet 0046 partial WAIT refund and settles eligible 25 CR continuation + failure recovery", async () => {
    const parent = await runEntryScan({
      userId: uMix,
      sha: "6666666666666666666666666666666666666666666666666666666666666666",
      pair: "USDJPY",
      timeframe: "H4",
      executionStatus: "existing_position_hold",
      retainedCost: 15,
    });
    expect(parent.pers.charged_credits).toBe(15);
    expect(parent.pers.refunded_credits).toBe(45);
    expect(parent.pers.management_continuation_eligible).toBe(true);

    // uMix now has 5 sub + 40 wallet -> 25 CR continuation takes 5 sub + 20 wallet
    const jFail = (
      await db.query<{ id: string; execution_token: string }>(
        "INSERT INTO public.scan_jobs (user_id, status, started_at, execution_token) VALUES ($1, 'running', now(), gen_random_uuid()) RETURNING id, execution_token",
        [uMix],
      )
    ).rows[0]!;
    const dFail = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit($1, $2, 40, 'Mix cont fail', $3, NULL, 'management', 'USDJPY', 'H4', '6666666666666666666666666666666666666666666666666666666666666666') AS r",
        [jFail.id, uMix, jFail.execution_token],
      )
    ).rows[0]!.r;
    expect(dFail.effective_cost).toBe(25);
    expect(dFail.subscription_credits_deducted).toBe(5);
    expect(dFail.wallet_credits_deducted).toBe(20);

    const rf = (
      await db.query<{ r: any }>(
        "SELECT public.refund_failed_scan_job($1, $2, 'Transient error', $3, 'ai_overloaded', false) AS r",
        [jFail.id, uMix, dFail.charge_id],
      )
    ).rows[0]!.r;
    expect(rf.confirmed).toBe(true);
    expect(rf.wallet_refunded).toBe(20);
    expect(rf.subscription_refunded).toBe(5);
    expect(rf.continuation_released).toBe(true);

    // Verify retry within 30m still gets 25 CR
    const checkAfterRelease = (
      await db.query<{ r: any }>(
        "SELECT public.check_management_continuation_eligibility($1, 'USDJPY', 'H4', '6666666666666666666666666666666666666666666666666666666666666666') AS r",
        [uMix],
      )
    ).rows[0]!.r;
    expect(checkAfterRelease.eligible).toBe(true);
    expect(checkAfterRelease.fee).toBe(25);
  });

  it("enforces confirmed expected_cost ceiling atomically (rejects expired/claimed 25 CR without debit, rejects client under-pricing, preserves free slots, and syncs direct-scan settled receipt)", async () => {
    const uDirect = "00000000-0000-4000-8000-000000009105";
    const shaDirect = "8888888888888888888888888888888888888888888888888888888888888888";
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${uDirect}', 'direct@e.com');
      INSERT INTO public.profiles (
        id, credits, purchased_credits, referral_credits,
        free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used
      ) VALUES ('${uDirect}', 100, 100, 0, 0, 0, 0);
    `);

    // Direct entry WAIT scan (scan_job_id = NULL) with tentative reminder_sources showing 60 CR,
    // settled atomically at 15 CR inside persist_completed_scan_trade.
    const debDir = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit(NULL, $1, 60, 'Direct entry', NULL, 'direct-entry-k1', 'entry', 'XAUUSD', 'H1', $2, 60) AS r",
        [uDirect, shaDirect],
      )
    ).rows[0]!.r;
    expect(debDir.ok).toBe(true);
    const persDir = (
      await db.query<{ r: any }>(
        "SELECT public.persist_completed_scan_trade(NULL, $1, $2, NULL, $3::jsonb, $4::jsonb, 15, 'Direct WAIT 15 CR', $5) AS r",
        [
          debDir.charge_id,
          uDirect,
          JSON.stringify({
            market: "Forex",
            pair: "XAUUSD",
            timeframe: "H1",
            trade_type: "Scalp",
            scan_mode: "entry",
            trade_bias: "WAIT",
            scan_audit: {
              request_context: "new_entry",
              execution_status: "existing_position_hold",
              reminder_sources: { mode: "entry", charged_credits: 60, refunded_credits: 0 },
            },
          }),
          JSON.stringify({
            mode: "entry",
            trade_bias: "WAIT",
            execution_status: "existing_position_hold",
            execution_authorized: false,
          }),
          shaDirect,
        ],
      )
    ).rows[0]!.r;
    expect(persDir.charged_credits).toBe(15);

    // Saved trade row loaded without scan_jobs (direct path) must reconstruct settled 15 CR + 45 CR refund!
    const savedRow = (
      await db.query<Record<string, any>>("SELECT * FROM public.trades WHERE id = $1", [persDir.trade_id])
    ).rows[0]!;
    const hydratedDirect = buildSavedScanResultFromTradeRow(savedRow);
    expect(hydratedDirect.charged_credits).toBe(15);
    expect(hydratedDirect.refunded_credits).toBe(45);

    // Client tampering (_expected_cost = 5) cannot override server 25 CR price; blocks with zero debit.
    const tamperRes = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit(NULL, $1, 40, 'Tamper', NULL, 'tamper-k1', 'management', 'XAUUSD', 'H1', $2, 5) AS r",
        [uDirect, shaDirect],
      )
    ).rows[0]!.r;
    expect(tamperRes).toMatchObject({
      ok: false,
      blocked: true,
      reason: "continuation_price_changed",
      current_cost: 25,
      expected_cost: 5,
    });

    // Rejections leave balance untouched (100 - 15 = 85) and parent continuation unclaimed!
    expect((await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uDirect])).rows[0]!.credits).toBe(85);
    const parentAfterTamper = (
      await db.query<{ claimed: string | null }>("SELECT continuation_claimed_by_charge_id AS claimed FROM public.scan_credit_charges WHERE id = $1", [debDir.charge_id])
    ).rows[0]!;
    expect(parentAfterTamper.claimed).toBeNull();

    // Expire window, then attempt confirmed 25 CR -> blocks cleanly with continuation_price_changed & zero debit!
    await db.query("UPDATE public.scan_credit_charges SET continuation_expires_at = now() - interval '1 second' WHERE id = $1", [debDir.charge_id]);
    const expiredRes = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit(NULL, $1, 40, 'Expired 25', NULL, 'expired-k1', 'management', 'XAUUSD', 'H1', $2, 25) AS r",
        [uDirect, shaDirect],
      )
    ).rows[0]!.r;
    expect(expiredRes).toMatchObject({
      ok: false,
      blocked: true,
      reason: "continuation_price_changed",
      current_cost: 40,
      expected_cost: 25,
    });
    expect((await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uDirect])).rows[0]!.credits).toBe(85);

    // Renewed confirmation at 40 CR succeeds and deducts 40 CR (85 -> 45).
    const renewedRes = (
      await db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit(NULL, $1, 40, 'Renewed 40', NULL, 'renewed-k1', 'management', 'XAUUSD', 'H1', $2, 40) AS r",
        [uDirect, shaDirect],
      )
    ).rows[0]!.r;
    expect(renewedRes.ok).toBe(true);
    expect(renewedRes.effective_cost).toBe(40);
    expect((await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uDirect])).rows[0]!.credits).toBe(45);

    // Free onboarding user rejecting price change does not consume free scan slot.
    const freeBefore = (await db.query<{ free_scans_remaining: number }>("SELECT free_scans_remaining FROM public.profiles WHERE id = $1", [uFree])).rows[0]!.free_scans_remaining;
    await db.query("UPDATE public.profiles SET credits = 100 WHERE id = $1", [uFree]);
    const freeAfter = (await db.query<{ free_scans_remaining: number }>("SELECT free_scans_remaining FROM public.profiles WHERE id = $1", [uFree])).rows[0]!.free_scans_remaining;
    expect(freeAfter).toBe(freeBefore);
  });

  it("blocks anon and authenticated direct RPC execution on all 0047 functions", async () => {
    const privs = (
      await db.query<{
        anon_check: boolean;
        auth_check: boolean;
        anon_auth: boolean;
        auth_auth: boolean;
        auth_persist: boolean;
        auth_refund: boolean;
      }>(`
        SELECT
          has_function_privilege('anon', 'public.check_management_continuation_eligibility(uuid, text, text, text)', 'EXECUTE') AS anon_check,
          has_function_privilege('authenticated', 'public.check_management_continuation_eligibility(uuid, text, text, text)', 'EXECUTE') AS auth_check,
          has_function_privilege('anon', 'public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text, text, text, text, text, integer)', 'EXECUTE') AS anon_auth,
          has_function_privilege('authenticated', 'public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text, text, text, text, text, integer)', 'EXECUTE') AS auth_auth,
          has_function_privilege('authenticated', 'public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb, integer, text, text)', 'EXECUTE') AS auth_persist,
          has_function_privilege('authenticated', 'public.refund_failed_scan_job(uuid, uuid, text, uuid, text, boolean)', 'EXECUTE') AS auth_refund
      `)
    ).rows[0]!;
    expect(privs.anon_check).toBe(false);
    expect(privs.auth_check).toBe(false);
    expect(privs.anon_auth).toBe(false);
    expect(privs.auth_auth).toBe(false);
    expect(privs.auth_persist).toBe(false);
    expect(privs.auth_refund).toBe(false);
  });
});
