import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  clearPendingScanRequest,
  createClientRequestId,
  formatScanErrorMessage,
  loadOrCreatePendingScanRequest,
  matchesIdempotentScanInput,
  PENDING_SCAN_REQUEST_KEY,
  runQueuedScanLoop,
  ScanLifecycleError,
} from "@/lib/scan-lifecycle";
import { recoverCompletedScanJob, STALE_RUNNING_JOB_MS } from "@/lib/scan-recovery.server";

describe("Phase 8D-2: Postgres job-level credit accounting, fencing, free/sub boundaries & reconciliation (migration 0021)", () => {
  const db = new PGlite();
  const uPaid = "00000000-0000-4000-8000-000000000801";
  const uFree = "00000000-0000-4000-8000-000000000802";
  const uMixed = "00000000-0000-4000-8000-000000000803";
  const uSubBoundary = "00000000-0000-4000-8000-000000000804";
  const uOther = "00000000-0000-4000-8000-000000000805";
  const uFreeExpired = "00000000-0000-4000-8000-000000000806";
  const uFreeOrder = "00000000-0000-4000-8000-000000000807";

  const makeTradePayload = (jobId: string | null, overrideBias = "Buy", directChargeId: string | null = null) => ({
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    trade_type: "Scalp",
    status: "graded",
    shared: false,
    scan_mode: "entry",
    scanned_at: new Date().toISOString(),
    scan_duration_ms: 1400,
    scan_audit: {
      ...(jobId ? { scan_job_id: jobId } : { scan_job_id: null }),
      ...(directChargeId ? { direct_charge_id: directChargeId } : {}),
    },
    entry: overrideBias === "WAIT" ? null : 2750,
    sl: overrideBias === "WAIT" ? null : 2735,
    tp: overrideBias === "WAIT" ? null : 2780,
    tp1: overrideBias === "WAIT" ? null : 2780,
    direction: overrideBias === "Sell" ? "short" : "long",
    score: overrideBias === "WAIT" ? 45 : 75,
    gates: { trend_ema_sync: { pass: true } },
    gates_passed: overrideBias === "WAIT" ? 2 : 4,
    invalidation_triggered: false,
    confidence_pct: overrideBias === "WAIT" ? 45 : 75,
    trade_bias: overrideBias,
    risk_reward_ratio: overrideBias === "WAIT" ? null : 2.0,
    risk_assessment: "Respect structural invalidation.",
    overall_rationale: "Structured chart setup.",
    flags: [],
    image_url: "user/chart.png",
  });

  async function createClaimedScanJob(userId: string, idempotencyKey: string | null = null) {
    const res = await db.query<{ id: string }>(
      `INSERT INTO public.scan_jobs (user_id, input, status, idempotency_key)
       VALUES ($1, $2::jsonb, 'queued', $3)
       RETURNING id`,
      [
        userId,
        JSON.stringify({ pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry" }),
        idempotencyKey,
      ],
    );
    const jobId = res.rows[0]!.id;
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userId]);
    const claimed = await db.query<{ r: boolean }>("SELECT public.claim_scan_job($1, 25) AS r", [jobId]);
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    expect(claimed.rows[0]!.r).toBe(true);
    const tokRow = await db.query<{ execution_token: string }>(
      "SELECT execution_token FROM public.scan_jobs WHERE id = $1",
      [jobId],
    );
    return { jobId, executionToken: tokRow.rows[0]!.execution_token };
  }

  beforeAll(async () => {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;

      CREATE OR REPLACE FUNCTION public.update_updated_at_column()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at := now();
        RETURN NEW;
      END;
      $$;

      CREATE TABLE public.user_roles (user_id uuid, role text);
      CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role text)
      RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role);
      $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        handle text UNIQUE,
        display_name text,
        avatar_url text,
        credits integer NOT NULL DEFAULT 0,
        purchased_credits integer NOT NULL DEFAULT 0,
        free_scans_remaining integer NOT NULL DEFAULT 3,
        free_scans_expires_at timestamptz,
        last_daily_free_on date,
        signup_bonus_claimed boolean NOT NULL DEFAULT false,
        onboarding_ad_scans_allowed integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_used integer NOT NULL DEFAULT 0,
        referral_credits integer NOT NULL DEFAULT 0,
        referral_count integer NOT NULL DEFAULT 0,
        referral_credits_earned integer NOT NULL DEFAULT 0,
        creator_earnings_ngn integer NOT NULL DEFAULT 0,
        creator_access_granted boolean NOT NULL DEFAULT false,
        payout_approved boolean NOT NULL DEFAULT false,
        settled_trades integer NOT NULL DEFAULT 0,
        win_rate numeric NOT NULL DEFAULT 0,
        roi numeric NOT NULL DEFAULT 0,
        max_drawdown numeric NOT NULL DEFAULT 0,
        followers_count integer NOT NULL DEFAULT 0,
        following_count integer NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        win_streak integer NOT NULL DEFAULT 0,
        subscription_credits integer NOT NULL DEFAULT 0,
        subscription_plan text,
        subscription_daily_credits integer NOT NULL DEFAULT 0,
        subscription_expires_at timestamptz,
        subscription_next_refill_at timestamptz,
        wallet_usd numeric NOT NULL DEFAULT 0,
        timezone text
      );

      CREATE TABLE public.device_bonus_claims (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        fingerprint text NOT NULL UNIQUE,
        ip_hash text,
        user_id uuid NOT NULL,
        amount integer NOT NULL DEFAULT 500,
        created_at timestamptz NOT NULL DEFAULT now()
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
        market text,
        pair text,
        timeframe text,
        trade_type text,
        status text,
        shared boolean DEFAULT false,
        scan_mode text,
        scanned_at timestamptz,
        scan_duration_ms integer,
        scan_audit jsonb,
        entry numeric,
        sl numeric,
        tp numeric,
        tp1 numeric,
        tp2 numeric,
        tp3 numeric,
        pending_order_type text,
        pending_entry numeric,
        pending_sl numeric,
        pending_tp numeric,
        pending_lot_size numeric,
        direction text,
        score integer,
        gates jsonb,
        gates_passed integer,
        invalidation_triggered boolean DEFAULT false,
        invalidation_reason text,
        confidence_pct integer,
        trade_bias text,
        risk_reward_ratio numeric,
        risk_assessment text,
        prop_firm_notes text,
        overall_rationale text,
        flags jsonb,
        image_url text,
        position_key text,
        open_position jsonb,
        detected_position jsonb,
        management_action text,
        management_new_sl numeric,
        management_reasoning text,
        management_invalidation text,
        management_next_check text,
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
        finished_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION public.consume_free_scan() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN -1; END $$;
      CREATE OR REPLACE FUNCTION public.consume_onboarding_ad_scan(_trade_type text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END $$;
      CREATE OR REPLACE FUNCTION public.spend_purchased_portion(_user_id uuid, _amount integer) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      CREATE OR REPLACE FUNCTION public.guard_subscription_fields() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER guard_subscription_fields BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_subscription_fields();

      INSERT INTO auth.users (id, email) VALUES
        ('${uPaid}', 'paid@example.com'),
        ('${uFree}', 'free@example.com'),
        ('${uMixed}', 'mixed@example.com'),
        ('${uSubBoundary}', 'sub@example.com'),
        ('${uOther}', 'other@example.com'),
        ('${uFreeExpired}', 'freeexp@example.com'),
        ('${uFreeOrder}', 'freeorder@example.com');
    `);

    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0014_three_free_scan_onboarding.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0015_phase4_daily_credits.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0021_idempotent_scan_credit_protection.sql", import.meta.url), "utf8"));

    await db.exec(`
      INSERT INTO public.profiles (
        id, handle, credits, purchased_credits, referral_credits,
        free_scans_remaining, free_scans_expires_at, onboarding_free_scans_granted, onboarding_free_scans_used, signup_bonus_claimed,
        subscription_credits, subscription_daily_credits, subscription_plan, subscription_expires_at,
        subscription_last_refill_on, subscription_next_refill_at
      ) VALUES
        (
          '${uPaid}', 'u_paid', 400, 240, 30,
          0, NULL, 0, 0, true,
          0, 0, NULL, NULL, NULL, NULL
        ),
        (
          '${uFree}', 'u_free', 0, 0, 0,
          3, now() + interval '7 days', 3, 0, true,
          0, 0, NULL, NULL, NULL, NULL
        ),
        (
          '${uMixed}', 'u_mixed', 100, 80, 15,
          0, NULL, 0, 0, true,
          20, 1500, 'Weekly Pro', now() + interval '4 days',
          (now() AT TIME ZONE 'UTC')::date,
          (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
        ),
        (
          '${uSubBoundary}', 'u_sub', 50, 50, 0,
          0, NULL, 0, 0, true,
          120, 1500, 'Weekly Pro', now() + interval '4 days',
          (now() AT TIME ZONE 'UTC')::date,
          (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
        ),
        (
          '${uOther}', 'u_other', 300, 300, 0,
          0, NULL, 0, 0, true,
          0, 0, NULL, NULL, NULL, NULL
        ),
        (
          '${uFreeExpired}', 'u_free_exp', 0, 0, 0,
          3, now() + interval '5 minutes', 3, 0, true,
          0, 0, NULL, NULL, NULL, NULL
        ),
        (
          '${uFreeOrder}', 'u_free_ord', 0, 0, 0,
          3, now() + interval '7 days', 3, 0, true,
          0, 0, NULL, NULL, NULL, NULL
        );

      INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
      VALUES ('${uSubBoundary}', 'subscription', 1500, 'Weekly Pro initial', 'ref_init_sub', 'purchased');
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  it("1. enforces strict running state, non-null matching execution token, strict charge-job binding, and legitimate idempotent retrieval", async () => {
    // Non-running ('queued') job is blocked even with fake/null token
    const qRes = await db.query<{ id: string }>(
      "INSERT INTO public.scan_jobs (user_id, input, status) VALUES ($1, '{}'::jsonb, 'queued') RETURNING id",
      [uPaid],
    );
    const queuedJobId = qRes.rows[0]!.id;
    const queuedBlock = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'not running', '00000000-0000-4000-8000-000000000001') AS r",
      [queuedJobId, uPaid],
    );
    expect(queuedBlock.rows[0]!.r).toEqual({ ok: false, blocked: true, reason: "job_not_running" });

    // Claimed running job requires non-null matching execution token
    const { jobId, executionToken } = await createClaimedScanJob(uPaid, createClientRequestId());

    const nullTokDebit = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'null token', NULL) AS r",
      [jobId, uPaid],
    );
    expect(nullTokDebit.rows[0]!.r).toEqual({ ok: false, blocked: true, reason: "missing_execution_token" });

    const wrongTokDebit = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'wrong token', '00000000-0000-4000-8000-999999999999') AS r",
      [jobId, uPaid],
    );
    expect(wrongTokDebit.rows[0]!.r).toEqual({ ok: false, blocked: true, reason: "stale_execution_token" });

    const d1 = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'XAUUSD Scalp scan', $3) AS r",
      [jobId, uPaid, executionToken],
    );
    expect(d1.rows[0]!.r).toMatchObject({
      ok: true,
      already_debited: false,
      used_free_scan: false,
      wallet_credits_deducted: 60,
    });
    const chargeId = d1.rows[0]!.r.charge_id;

    // Retrying debit with same valid token is idempotent (no double charge)
    const d2 = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'XAUUSD Scalp retry', $3) AS r",
      [jobId, uPaid, executionToken],
    );
    expect(d2.rows[0]!.r).toMatchObject({ ok: true, already_debited: true, charge_id: chargeId });

    // Completion rejects missing/wrong charge ID or missing/stale execution token (no permissive OR)
    const missingChargePersist = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, NULL, $2, $3, $4::jsonb, NULL) AS r",
      [jobId, uPaid, executionToken, JSON.stringify(makeTradePayload(jobId))],
    );
    expect(missingChargePersist.rows[0]!.r).toEqual({ ok: false, aborted: true, reason: "missing_charge_id" });

    const wrongChargePersist = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, '00000000-0000-4000-8000-777777777777', $2, $3, $4::jsonb, NULL) AS r",
      [jobId, uPaid, executionToken, JSON.stringify(makeTradePayload(jobId))],
    );
    expect(wrongChargePersist.rows[0]!.r).toEqual({ ok: false, aborted: true, reason: "charge_job_mismatch_or_missing" });

    const nullTokPersist = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, NULL, $4::jsonb, NULL) AS r",
      [jobId, chargeId, uPaid, JSON.stringify(makeTradePayload(jobId))],
    );
    expect(nullTokPersist.rows[0]!.r).toEqual({ ok: false, aborted: true, reason: "missing_execution_token" });

    // Valid execution succeeds once
    const saved = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, $6::jsonb) AS r",
      [jobId, chargeId, uPaid, executionToken, JSON.stringify(makeTradePayload(jobId)), JSON.stringify({ score: 75 })],
    );
    expect(saved.rows[0]!.r).toMatchObject({ ok: true, already_completed: false, aborted: false });
    const tradeId = saved.rows[0]!.r.trade_id;

    // Legitimate idempotent retrieval with matching token returns saved trade without duplicate insert
    const idemSave = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, NULL) AS r",
      [jobId, chargeId, uPaid, executionToken, JSON.stringify(makeTradePayload(jobId))],
    );
    expect(idemSave.rows[0]!.r).toEqual({ ok: true, already_completed: true, aborted: false, trade_id: tradeId });

    // Stale/wrong token on done job is still rejected
    const staleDonePersist = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, '00000000-0000-4000-8000-888888888888', $4::jsonb, NULL) AS r",
      [jobId, chargeId, uPaid, JSON.stringify(makeTradePayload(jobId))],
    );
    expect(staleDonePersist.rows[0]!.r).toEqual({ ok: false, aborted: true, reason: "stale_execution_token" });

    // Refund with mismatched (jobId, wrongChargeId) is rejected via strict identity check
    const mismatchedRefund = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'mismatch', '00000000-0000-4000-8000-777777777777') AS r",
      [queuedJobId, uPaid],
    );
    expect(mismatchedRefund.rows[0]!.r).toMatchObject({ refunded: false, confirmed: false, reason: "charge_job_mismatch" });

    const prof = await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uPaid]);
    expect(prof.rows[0]!.credits).toBe(340);
  });

  it("1b. direct-analysis path without job_id requires authorized direct charge and enforces idempotency key without duplicate analyses", async () => {
    // Cannot persist uncharged trade when job_id IS NULL and charge_id IS NULL
    const bypass = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade(NULL, NULL, $1, NULL, $2::jsonb, NULL) AS r",
      [uPaid, JSON.stringify(makeTradePayload(null))],
    );
    expect(bypass.rows[0]!.r).toEqual({ ok: false, aborted: true, reason: "missing_authorized_charge" });

    const directKey = createClientRequestId();
    const dAuth = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit(NULL, $1, 60, 'Direct scan', NULL, $2) AS r",
      [uPaid, directKey],
    );
    expect(dAuth.rows[0]!.r).toMatchObject({ ok: true, already_debited: false });
    const directChargeId = dAuth.rows[0]!.r.charge_id;

    // Concurrent in-progress duplicate direct request with same key is blocked before double-charging
    const dupInFlight = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit(NULL, $1, 60, 'Direct dup', NULL, $2) AS r",
      [uPaid, directKey],
    );
    expect(dupInFlight.rows[0]!.r).toMatchObject({
      ok: false,
      blocked: true,
      reason: "direct_scan_in_progress",
      charge_id: directChargeId,
    });

    const dSave = await db.query<{ r: any }>(
      "SELECT public.persist_completed_scan_trade(NULL, $1, $2, NULL, $3::jsonb, NULL) AS r",
      [directChargeId, uPaid, JSON.stringify(makeTradePayload(null, "Buy", directChargeId))],
    );
    expect(dSave.rows[0]!.r).toMatchObject({ ok: true, already_completed: false, aborted: false });
    const directTradeId = dSave.rows[0]!.r.trade_id;

    // Retrying direct scan with same idempotency_key after completion returns existing trade without re-charging
    const postComplete = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit(NULL, $1, 60, 'Direct retry', NULL, $2) AS r",
      [uPaid, directKey],
    );
    expect(postComplete.rows[0]!.r).toEqual({
      ok: true,
      already_completed: true,
      charge_id: directChargeId,
      trade_id: directTradeId,
    });

    const prof = await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uPaid]);
    expect(prof.rows[0]!.credits).toBe(280);
  });

  it("2. free scan restoration only confirms when genuinely restored, preserves expiry/milestones, and handles out-of-order completion/failure", async () => {
    // 2a. Multi-scan out-of-order: Scan 1 starts (used=1, rem=2), Scan 2 completes (used=2, rem=1), then Scan 1 fails & restores -> (used=1, rem=2)
    const s1 = await createClaimedScanJob(uFreeOrder, createClientRequestId());
    const a1 = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Free #1', $3) AS r",
      [s1.jobId, uFreeOrder, s1.executionToken],
    );
    expect(a1.rows[0]!.r).toMatchObject({ ok: true, used_free_scan: true, remaining: 2, used: 1, limit: 3 });

    const s2 = await createClaimedScanJob(uFreeOrder, createClientRequestId());
    const a2 = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Free #2', $3) AS r",
      [s2.jobId, uFreeOrder, s2.executionToken],
    );
    expect(a2.rows[0]!.r).toMatchObject({ ok: true, used_free_scan: true, remaining: 1, used: 2, limit: 3 });
    await db.query(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, NULL)",
      [s2.jobId, a2.rows[0]!.r.charge_id, uFreeOrder, s2.executionToken, JSON.stringify(makeTradePayload(s2.jobId))],
    );

    // Now Scan 1 fails AFTER Scan 2 already completed
    const ref1 = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'Scan 1 failed late', NULL, 'ai_overloaded') AS r",
      [s1.jobId, uFreeOrder],
    );
    expect(ref1.rows[0]!.r).toMatchObject({
      refunded: true,
      confirmed: true,
      refund_status: "free_scan_restored",
      free_scan_restored: true,
    });

    // Retry Scan 1 replacement + Scan 3 succeed without violating onboarding_scan_events_user_step_uidx!
    const sNextA = await createClaimedScanJob(uFreeOrder, createClientRequestId());
    const aNextA = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Free replacement', $3) AS r",
      [sNextA.jobId, uFreeOrder, sNextA.executionToken],
    );
    expect(aNextA.rows[0]!.r).toMatchObject({ ok: true, used_free_scan: true, remaining: 1, used: 2, limit: 3 });
    await db.query(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, NULL)",
      [sNextA.jobId, aNextA.rows[0]!.r.charge_id, uFreeOrder, sNextA.executionToken, JSON.stringify(makeTradePayload(sNextA.jobId))],
    );

    const sNextB = await createClaimedScanJob(uFreeOrder, createClientRequestId());
    const aNextB = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Free #3 final', $3) AS r",
      [sNextB.jobId, uFreeOrder, sNextB.executionToken],
    );
    expect(aNextB.rows[0]!.r).toMatchObject({ ok: true, used_free_scan: true, remaining: 0, used: 3, limit: 3 });
    await db.query(
      "SELECT public.persist_completed_scan_trade($1, $2, $3, $4, $5::jsonb, NULL)",
      [sNextB.jobId, aNextB.rows[0]!.r.charge_id, uFreeOrder, sNextB.executionToken, JSON.stringify(makeTradePayload(sNextB.jobId))],
    );

    // 4th attempt is blocked because all 3 genuine completions used the 3 free scans
    const sBlocked = await createClaimedScanJob(uFreeOrder, createClientRequestId());
    await expect(
      db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'Scan 4', $3)", [sBlocked.jobId, uFreeOrder, sBlocked.executionToken]),
    ).rejects.toThrow("insufficient_credits");

    const eventCount = await db.query<{ c: string }>(
      "SELECT count(*) AS c FROM public.onboarding_scan_events WHERE user_id = $1",
      [uFreeOrder],
    );
    expect(Number(eventCount.rows[0]!.c)).toBe(3);

    // 2b. Expired free-scan allowance must NEVER confirm restoration or mark free_scan_restored
    const sExp = await createClaimedScanJob(uFreeExpired, createClientRequestId());
    await db.query(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Before expiry', $3)",
      [sExp.jobId, uFreeExpired, sExp.executionToken],
    );
    await db.query("UPDATE public.profiles SET free_scans_expires_at = now() - interval '1 minute' WHERE id = $1", [uFreeExpired]);

    const refExp = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'Failed after expiry', NULL, 'timeout') AS r",
      [sExp.jobId, uFreeExpired],
    );
    expect(refExp.rows[0]!.r).toEqual({
      refunded: false,
      already_refunded: false,
      confirmed: false,
      refund_status: "free_scan_not_restored",
      wallet_refunded: 0,
      subscription_refunded: 0,
      free_scan_restored: false,
    });

    // Idempotent retry also keeps confirmed=false & free_scan_restored=false
    const refExpRetry = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'Retry after expiry') AS r",
      [sExp.jobId, uFreeExpired],
    );
    expect(refExpRetry.rows[0]!.r).toMatchObject({
      refunded: false,
      already_refunded: true,
      confirmed: false,
      refund_status: "free_scan_not_restored",
      free_scan_restored: false,
    });

    const expProf = await db.query<{ free_scans_remaining: number; onboarding_free_scans_used: number }>(
      "SELECT free_scans_remaining, onboarding_free_scans_used FROM public.profiles WHERE id = $1",
      [uFreeExpired],
    );
    expect(expProf.rows[0]).toEqual({ free_scans_remaining: 0, onboarding_free_scans_used: 1 });
  });

  it("3 & 5 & 6. restores mixed wallet/purchased/referral/sub debits cleanly under concurrent refund attempts", async () => {
    const jobMix = await createClaimedScanJob(uMixed, createClientRequestId());
    const auth = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Mixed failure test', $3) AS r",
      [jobMix.jobId, uMixed, jobMix.executionToken],
    );
    expect(auth.rows[0]!.r).toMatchObject({
      ok: true,
      used_free_scan: false,
      subscription_credits_deducted: 20,
      wallet_credits_deducted: 40,
      purchased_credits_deducted: 20,
      referral_credits_deducted: 15,
    });

    const [r1, r2, r3] = await Promise.all([
      db.query<{ r: any }>("SELECT public.refund_failed_scan_job($1, $2, 'timeout', NULL, 'timeout') AS r", [jobMix.jobId, uMixed]),
      db.query<{ r: any }>("SELECT public.refund_failed_scan_job($1, $2, 'timeout', NULL, 'timeout') AS r", [jobMix.jobId, uMixed]),
      db.query<{ r: any }>("SELECT public.refund_failed_scan_job($1, $2, 'timeout', NULL, 'timeout') AS r", [jobMix.jobId, uMixed]),
    ]);
    const outcomes = [r1.rows[0]!.r, r2.rows[0]!.r, r3.rows[0]!.r];
    expect(outcomes.filter((o) => o.refunded === true)).toHaveLength(1);
    expect(outcomes.filter((o) => o.already_refunded === true)).toHaveLength(2);
    expect(outcomes.every((o) => o.confirmed === true && o.refund_status === "refunded")).toBe(true);

    const restored = await db.query<{
      credits: number;
      purchased_credits: number;
      referral_credits: number;
      subscription_credits: number;
    }>(
      "SELECT credits, purchased_credits, referral_credits, subscription_credits FROM public.profiles WHERE id = $1",
      [uMixed],
    );
    expect(restored.rows[0]).toEqual({
      credits: 100,
      purchased_credits: 80,
      referral_credits: 15,
      subscription_credits: 20,
    });
  });

  it("3b. enforces exact subscription identity (expiry, renewal tx, null refill snapshots, and partial daily cap)", async () => {
    // Same-day exact match -> full refund
    const jSame = await createClaimedScanJob(uSubBoundary, createClientRequestId());
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'sub same', $3) AS r", [jSame.jobId, uSubBoundary, jSame.executionToken]);
    const refSame = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'same day fail') AS r",
      [jSame.jobId, uSubBoundary],
    );
    expect(refSame.rows[0]!.r).toMatchObject({
      refunded: true,
      confirmed: true,
      partial_refund: false,
      refund_status: "refunded",
      subscription_refunded: 60,
    });

    // Partial daily cap restoration: debit 60, bump sub_credits to 1475 out of 1500 daily limit -> max 25 can restore
    const jCap = await createClaimedScanJob(uSubBoundary, createClientRequestId());
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'sub cap', $3) AS r", [jCap.jobId, uSubBoundary, jCap.executionToken]);
    await db.query("UPDATE public.profiles SET subscription_credits = 1475 WHERE id = $1", [uSubBoundary]);
    const refCap = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'cap test') AS r",
      [jCap.jobId, uSubBoundary],
    );
    expect(refCap.rows[0]!.r).toMatchObject({
      refunded: true,
      confirmed: true,
      partial_refund: true,
      refund_status: "partial_sub_capped",
      subscription_refunded: 25,
      wallet_refunded: 0,
    });

    // Reset sub credits to 100, debit 60, then trigger same-plan renewal via activate_subscription (same plan name 'Weekly Pro', new expiry & tx!)
    await db.query("UPDATE public.profiles SET subscription_credits = 100 WHERE id = $1", [uSubBoundary]);
    const jRenew = await createClaimedScanJob(uSubBoundary, createClientRequestId());
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'before renewal', $3) AS r", [jRenew.jobId, uSubBoundary, jRenew.executionToken]);
    await db.query(
      "SELECT public.activate_subscription($1, 'Weekly Pro', 1500, 7, 'ref_renewal_2', 4950)",
      [uSubBoundary],
    );
    const refRenew = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'after renewal') AS r",
      [jRenew.jobId, uSubBoundary],
    );
    // Zero restored (all 60 were from old subscription entitlement, 0 wallet) -> confirmed=false, refunded=false, sub_expired_not_restored
    expect(refRenew.rows[0]!.r).toMatchObject({
      refunded: false,
      confirmed: false,
      refund_status: "sub_expired_not_restored",
      subscription_refunded: 0,
      wallet_refunded: 0,
      subscription_boundary_skipped: true,
    });

    // Mixed 60 sub + 30 wallet followed by NULL refill snapshot must block sub restoration & restore only 30 wallet
    await db.query("UPDATE public.profiles SET subscription_credits = 60, credits = 50, purchased_credits = 50 WHERE id = $1", [uSubBoundary]);
    const jNullSnap = await createClaimedScanJob(uSubBoundary, createClientRequestId());
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 90, 'mixed null snap', $3) AS r", [jNullSnap.jobId, uSubBoundary, jNullSnap.executionToken]);
    await db.query(
      "UPDATE public.scan_credit_charges SET subscription_refill_on_snapshot = NULL WHERE scan_job_id = $1",
      [jNullSnap.jobId],
    );
    const refNullSnap = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'null refill snap') AS r",
      [jNullSnap.jobId, uSubBoundary],
    );
    expect(refNullSnap.rows[0]!.r).toMatchObject({
      refunded: true,
      confirmed: true,
      partial_refund: true,
      refund_status: "partial_wallet_only_sub_expired",
      wallet_refunded: 30,
      subscription_refunded: 0,
      subscription_boundary_skipped: true,
    });
  });

  it("4 & 8. reconciles stale running, errored-debited, and orphaned direct charges via reconcile_stale_scan_jobs without touching saved completions", async () => {
    // Claim both running jobs BEFORE backdating started_at so creating jStaleSaved does not sweep jStaleFail early
    const jStaleFail = await createClaimedScanJob(uOther, createClientRequestId());
    const jStaleSaved = await createClaimedScanJob(uOther, createClientRequestId());

    // 4a. Stale running job WITHOUT trade -> timeout + refunded
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'stale fail', $3)", [jStaleFail.jobId, uOther, jStaleFail.executionToken]);
    await db.query("UPDATE public.scan_jobs SET started_at = now() - interval '5 minutes' WHERE id = $1", [jStaleFail.jobId]);

    // 4b. Stale running job WITH saved trade -> healed to 'done', NOT refunded
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'stale saved', $3)", [jStaleSaved.jobId, uOther, jStaleSaved.executionToken]);
    await db.query(
      "INSERT INTO public.trades (user_id, pair, timeframe, trade_type, scan_mode, scan_audit, score) VALUES ($1, 'XAUUSD', 'H1', 'Scalp', 'entry', $2::jsonb, 78)",
      [uOther, JSON.stringify({ scan_job_id: jStaleSaved.jobId })],
    );
    await db.query("UPDATE public.scan_jobs SET started_at = now() - interval '5 minutes' WHERE id = $1", [jStaleSaved.jobId]);

    // 4c. Orphaned direct charge older than stale threshold -> refunded cleanly
    const dOrphan = await db.query<{ r: any }>(
      "SELECT public.authorize_scan_job_debit(NULL, $1, 60, 'orphan direct', NULL, $2) AS r",
      [uOther, createClientRequestId()],
    );
    const orphanDirectChargeId = dOrphan.rows[0]!.r.charge_id;
    await db.query(
      "UPDATE public.scan_credit_charges SET created_at = now() - interval '5 minutes' WHERE id = $1",
      [orphanDirectChargeId],
    );

    // Starting balance of uOther=300; minus 3*60=180 -> 120. Two failed/orphaned get refunded (+120 -> 240); 1 saved trade stays charged (-60).
    const rec1 = await db.query<{ r: any }>("SELECT public.reconcile_stale_scan_jobs(25, 210) AS r");
    expect(rec1.rows[0]!.r).toEqual({
      skipped_busy: false,
      scanned: 3,
      recovered_completed: 1,
      refunded: 2,
      skipped: 0,
    });

    // Running reconcile again is idempotent (0 scanned, no duplicate refunds)
    const rec2 = await db.query<{ r: any }>("SELECT public.reconcile_stale_scan_jobs(25, 210) AS r");
    expect(rec2.rows[0]!.r).toEqual({
      skipped_busy: false,
      scanned: 0,
      recovered_completed: 0,
      refunded: 0,
      skipped: 0,
    });

    const bal = await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uOther]);
    expect(bal.rows[0]!.credits).toBe(240);
  });

  it("6 & 11. enforces service_role-only permissions on accounting, reconciliation & legacy debit RPCs and hardens finish_scan_job", async () => {
    const privs = await db.query<Record<string, boolean>>(`
      SELECT
        has_function_privilege('anon', 'public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text)', 'EXECUTE') AS anon_auth,
        has_function_privilege('authenticated', 'public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text)', 'EXECUTE') AS auth_auth,
        has_function_privilege('authenticated', 'public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb)', 'EXECUTE') AS auth_persist,
        has_function_privilege('authenticated', 'public.refund_failed_scan_job(uuid, uuid, text, uuid, text, boolean)', 'EXECUTE') AS auth_refund,
        has_function_privilege('authenticated', 'public.reconcile_stale_scan_jobs(integer, integer)', 'EXECUTE') AS auth_reconcile,
        has_function_privilege('authenticated', 'public.deduct_scan_credits(integer, text)', 'EXECUTE') AS auth_legacy_deduct,
        has_function_privilege('anon', 'public.spend_purchased_portion(uuid, integer)', 'EXECUTE') AS anon_spend_purchased,
        has_function_privilege('service_role', 'public.reconcile_stale_scan_jobs(integer, integer)', 'EXECUTE') AS svc_reconcile
    `);
    expect(privs.rows[0]).toEqual({
      anon_auth: false,
      auth_auth: false,
      auth_persist: false,
      auth_refund: false,
      auth_reconcile: false,
      auth_legacy_deduct: false,
      anon_spend_purchased: false,
      svc_reconcile: true,
    });

    // finish_scan_job rejects marking 'done' when charge was already refunded, and never overwrites 'done' with 'error'
    const jFin = await createClaimedScanJob(uOther, createClientRequestId());
    await db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'fin test', $3)", [jFin.jobId, uOther, jFin.executionToken]);
    await db.query("SELECT public.refund_failed_scan_job($1, $2, 'failed first')", [jFin.jobId, uOther]);
    const fakeTrade = await db.query<{ id: string }>(
      "INSERT INTO public.trades (user_id, pair) VALUES ($1, 'XAUUSD') RETURNING id",
      [uOther],
    );
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uOther]);
    await expect(
      db.query("SELECT public.finish_scan_job($1, 'done', NULL, $2, NULL)", [jFin.jobId, fakeTrade.rows[0]!.id]),
    ).rejects.toThrow("job_already_refunded");
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  });
});

describe("Phase 8D-2: Submission identity persistence, mismatch guard & transparent error wording", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("5. persists clientRequestId across retries/refreshes for identical inputs and rotates on changed inputs", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });

    const sigA = "Forex|XAUUSD|H1|Scalp|entry||pathA|abc|100";
    const req1 = loadOrCreatePendingScanRequest(sigA, 1_000);
    const reqReload = loadOrCreatePendingScanRequest(sigA, 2_000);
    expect(reqReload.clientRequestId).toBe(req1.clientRequestId);
    expect(store.get(PENDING_SCAN_REQUEST_KEY)).toBeTruthy();

    // Changing any scan input mints a brand-new clientRequestId immediately
    const sigB = "Forex|EURUSD|M15|Scalp|entry||pathB|def|100";
    const reqChanged = loadOrCreatePendingScanRequest(sigB, 3_000);
    expect(reqChanged.clientRequestId).not.toBe(req1.clientRequestId);

    clearPendingScanRequest(reqChanged.clientRequestId);
    expect(store.has(PENDING_SCAN_REQUEST_KEY)).toBe(false);

    // Server input mismatch check rejects different inputs under the same idempotency_key
    expect(
      matchesIdempotentScanInput(
        { pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry", market: "Forex", image_path: "a.jpg" },
        { pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry", market: "Forex", image_path: "a.jpg" },
      ),
    ).toBe(true);
    expect(
      matchesIdempotentScanInput(
        { pair: "XAUUSD", timeframe: "H1", trade_type: "Scalp", scan_mode: "entry", market: "Forex", image_path: "a.jpg" },
        { pair: "EURUSD", timeframe: "M15", trade_type: "Scalp", scan_mode: "entry", market: "Forex", image_path: "a.jpg" },
      ),
    ).toBe(false);
  });

  it("3 & 14. accurately formats partial and non-restored outcomes without falsely claiming full refunds", () => {
    expect(
      formatScanErrorMessage("timeout", 60, { refundConfirmed: false, refundStatus: "free_scan_not_restored" }),
    ).toContain("expired or no longer eligible");
    expect(
      formatScanErrorMessage("timeout", 60, { refundConfirmed: false, refundStatus: "free_scan_not_restored" }).toLowerCase(),
    ).not.toContain("was restored");

    expect(
      formatScanErrorMessage("timeout", 60, { refundConfirmed: false, refundStatus: "sub_expired_not_restored" }),
    ).toContain("No wallet credits were deducted");
    expect(
      formatScanErrorMessage("timeout", 60, { refundConfirmed: false, refundStatus: "sub_expired_not_restored" }).toLowerCase(),
    ).not.toContain("your credits were restored");

    expect(
      formatScanErrorMessage("ai_overloaded", 60, { refundConfirmed: true, refundStatus: "partial_sub_capped" }),
    ).toContain("partial refund");

    expect(
      formatScanErrorMessage("idempotency_key_input_mismatch", 60),
    ).toContain("scan inputs changed");
  });

  it("14b. queued loop preserves confirmed refund metadata & stale job recovery preserves refund flags", async () => {
    let nowMs = 0;
    let caught: unknown;
    try {
      await runQueuedScanLoop({
        jobId: "job-err-meta",
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms;
        },
        runJob: async () => ({
          status: "error",
          error_code: "ai_overloaded",
          refund_confirmed: false,
          refund_status: "free_scan_not_restored",
        }),
        getJobStatus: async () => ({ status: "error", error_code: "ai_overloaded" }),
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ScanLifecycleError);
    expect((caught as ScanLifecycleError).refundConfirmed).toBe(false);
    expect((caught as ScanLifecycleError).refundStatus).toBe("free_scan_not_restored");

    const staleStart = Date.now() - (STALE_RUNNING_JOB_MS + 10_000);
    const orphanRefund = await recoverCompletedScanJob({
      job: {
        id: "job-stale-refund",
        status: "running",
        trade_id: null,
        started_at: new Date(staleStart).toISOString(),
        created_at: new Date(staleStart).toISOString(),
      },
      userId: "u-1",
      findTradeByJobId: async () => null,
      findTradeByImagePath: async () => null,
      persistReconciliation: async () => {},
      refundStaleTimeout: async () => ({ confirmed: true, refund_status: "partial_sub_capped" }),
    });
    expect(orphanRefund).toMatchObject({
      recovered: true,
      status: "error",
      error_code: "timeout",
      refund_confirmed: true,
      refund_status: "partial_sub_capped",
    });
  });
});

describe("Phase 8D-2: Server engine pre-persistence refund, post-persist immunity & WAIT charging", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  function setupServerMocks(opts: {
    geminiResult: any;
    onRefundRpc?: (args: any) => void;
    onPersistRpc?: (args: any) => void;
    throwPostPersist?: boolean;
    throwPersistError?: boolean;
  }) {
    vi.doMock("@/lib/gemini-key.server", () => ({
      resolveGeminiKey: async () => ({ key: "dummy-key", keys: ["dummy-key"] }),
    }));
    vi.doMock("@/lib/gemini-fetch.server", () => ({
      geminiChat: vi.fn(async () => opts.geminiResult),
      GRADING_MODELS: ["gemini-2.5-flash"],
    }));
    vi.doMock("@/lib/follower-alerts.server", () => ({
      notifyFollowersOfNewTrade: vi.fn(async () => {
        if (opts.throwPostPersist) throw new Error("push_fanout_boom");
      }),
    }));
    vi.doMock("@/lib/referral.server", () => ({
      settleReferralAfterScan: vi.fn(async () => {
        if (opts.throwPostPersist) throw new Error("referral_boom");
      }),
    }));

    const makeChain = (table: string) => {
      const chain: any = {
        select: () => chain,
        insert: () => chain,
        update: () => chain,
        eq: () => chain,
        neq: () => chain,
        not: () => chain,
        is: () => chain,
        in: () => chain,
        filter: () => chain,
        or: () => chain,
        gte: () => chain,
        lte: () => chain,
        lt: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({
          data:
            table === "ai_prompts"
              ? { content: "MASTER PROMPT v39.0", version_label: "v39.0" }
              : null,
          error: null,
        }),
        single: async () => ({ data: { id: "trade-created-1" }, error: null }),
        then: (resolve: any) => resolve({ data: [], error: null }),
      };
      return chain;
    };

    const supabaseAdmin = {
      from: (table: string) => makeChain(table),
      rpc: async (fn: string, args: any) => {
        if (fn === "authorize_scan_job_debit") {
          return {
            data: {
              ok: true,
              already_debited: false,
              charge_id: "charge-1",
              used_free_scan: false,
              wallet_credits_deducted: 60,
              subscription_credits_deducted: 0,
            },
            error: null,
          };
        }
        if (fn === "persist_completed_scan_trade") {
          opts.onPersistRpc?.(args);
          if (opts.throwPersistError) {
            return { data: null, error: { code: "57014", message: "db_write_timeout" } };
          }
          return {
            data: { ok: true, already_completed: false, aborted: false, trade_id: "trade-atomic-1" },
            error: null,
          };
        }
        if (fn === "refund_failed_scan_job") {
          opts.onRefundRpc?.(args);
          return {
            data: { refunded: true, confirmed: true, refund_status: "refunded" },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    vi.doMock("@/integrations/supabase/client.server", () => ({
      supabaseAdmin,
    }));

    const userSupabase = {
      from: (table: string) => makeChain(table),
      rpc: async (fn: string) => {
        if (fn === "get_my_profile") {
          return {
            data: [
              {
                id: "u-engine",
                credits: 200,
                purchased_credits: 200,
                free_scans_remaining: 0,
                onboarding_free_scans_granted: 0,
                timezone: "Africa/Lagos",
                auto_post_enabled: true,
              },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    return { userSupabase };
  }

  it("12a. Worker/AI exception after debit refunds charge and marks refundConfirmed=true on thrown error", async () => {
    const refundCalls: any[] = [];
    const { userSupabase } = setupServerMocks({
      geminiResult: { ok: false, status: 503, detail: "high demand" },
      onRefundRpc: (args) => refundCalls.push(args),
    });

    const { runAnalysis } = await import("@/lib/scan-engine.server");
    let caught: any = null;
    try {
      await runAnalysis(
        {
          image_base64: "A".repeat(80),
          image_mime: "image/jpeg",
          market: "Forex",
          pair: "EURUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
        },
        {
          supabase: userSupabase,
          userId: "u-engine",
          scanJobId: "job-fail-after-debit",
          executionToken: "00000000-0000-4000-8000-000000000111",
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught?.message).toBe("ai_overloaded");
    expect(caught?.refundConfirmed).toBe(true);
    expect(caught?.refundStatus).toBe("refunded");
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({
      _job_id: "job-fail-after-debit",
      _charge_id: "charge-1",
      _user_id: "u-engine",
    });
  });

  it("12b. Follower notification and referral failures after trade persistence NEVER trigger a refund", async () => {
    const refundCalls: any[] = [];
    const persistCalls: any[] = [];
    const { userSupabase } = setupServerMocks({
      geminiResult: {
        ok: true,
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  pair: "XAUUSD",
                  timeframe: "H1",
                  score: 75,
                  confidence_pct: 75,
                  trade_bias: "Buy",
                  entry: 2750,
                  stop_loss: 2735,
                  take_profit: 2785,
                  risk_reward_ratio: 2.33,
                  gates: {
                    trend_ema_sync: { pass: true },
                    liquidity_sweep: { pass: true },
                    candle_displacement: { pass: true },
                    premium_discount: { pass: true },
                  },
                  gates_passed: 4,
                  overall_rationale: "Valid bullish continuation.",
                  next_scan_suggestion: "Check back in 60 min.",
                }),
              },
            },
          ],
        },
      },
      onPersistRpc: (args) => persistCalls.push(args),
      onRefundRpc: (args) => refundCalls.push(args),
      throwPostPersist: true,
    });

    const { runAnalysis } = await import("@/lib/scan-engine.server");
    const out = await runAnalysis(
      {
        image_base64: "A".repeat(80),
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
      },
      {
        supabase: userSupabase,
        userId: "u-engine",
        scanJobId: "job-post-persist-ok",
        executionToken: "00000000-0000-4000-8000-000000000112",
      },
    );

    expect(out.trade_id).toBe("trade-atomic-1");
    expect(persistCalls).toHaveLength(1);
    expect(refundCalls).toHaveLength(0);
  });

  it("12c. Post-debit failure outside AI block (before trade persistence) triggers idempotent refund", async () => {
    const refundCalls: any[] = [];
    const { userSupabase } = setupServerMocks({
      geminiResult: {
        ok: true,
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  pair: "XAUUSD",
                  timeframe: "H1",
                  score: 75,
                  confidence_pct: 75,
                  trade_bias: "Buy",
                  entry: 2750,
                  stop_loss: 2735,
                  take_profit: 2785,
                  risk_reward_ratio: 2.33,
                  gates: {
                    trend_ema_sync: { pass: true },
                    liquidity_sweep: { pass: true },
                    candle_displacement: { pass: true },
                    premium_discount: { pass: true },
                  },
                  gates_passed: 4,
                  overall_rationale: "Valid setup.",
                }),
              },
            },
          ],
        },
      },
      onRefundRpc: (args) => refundCalls.push(args),
      throwPersistError: true,
    });

    const { runAnalysis } = await import("@/lib/scan-engine.server");
    let caught: any = null;
    try {
      await runAnalysis(
        {
          image_base64: "A".repeat(80),
          image_mime: "image/jpeg",
          market: "Forex",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
        },
        {
          supabase: userSupabase,
          userId: "u-engine",
          scanJobId: "job-post-debit-err",
          executionToken: "00000000-0000-4000-8000-000000000113",
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeTruthy();
    expect(caught?.refundConfirmed).toBe(true);
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({ _job_id: "job-post-debit-err", _charge_id: "charge-1" });
  });

  it("13. Valid WAIT analysis remains normally charged and persists completion without refund", async () => {
    const refundCalls: any[] = [];
    const persistCalls: any[] = [];
    const { userSupabase } = setupServerMocks({
      geminiResult: {
        ok: true,
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  pair: "EURUSD",
                  timeframe: "H1",
                  score: 48,
                  confidence_pct: 48,
                  trade_bias: "WAIT",
                  no_entry_reason: "Choppy consolidation around mid-range.",
                  gates: {
                    trend_ema_sync: { pass: false },
                    liquidity_sweep: { pass: true },
                    candle_displacement: { pass: false },
                    premium_discount: { pass: true },
                  },
                  gates_passed: 2,
                  overall_rationale: "No clean displacement yet; stay patient.",
                  next_scan_suggestion: "Check back in 90 min.",
                }),
              },
            },
          ],
        },
      },
      onPersistRpc: (args) => persistCalls.push(args),
      onRefundRpc: (args) => refundCalls.push(args),
    });

    const { runAnalysis } = await import("@/lib/scan-engine.server");
    const out = await runAnalysis(
      {
        image_base64: "A".repeat(80),
        image_mime: "image/jpeg",
        market: "Forex",
        pair: "EURUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        scan_mode: "entry",
      },
      {
        supabase: userSupabase,
        userId: "u-engine",
        scanJobId: "job-wait-ok",
        executionToken: "00000000-0000-4000-8000-000000000114",
      },
    );

    expect(out.trade_id).toBe("trade-atomic-1");
    expect(out.result.trade_bias).toBe("WAIT");
    expect(persistCalls).toHaveLength(1);
    expect(refundCalls).toHaveLength(0);
  });
});
