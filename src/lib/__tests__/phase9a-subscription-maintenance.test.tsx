import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleMaintenanceRunRequest } from "@/lib/maintenance.server";
import { handlePushDispatchRequest } from "@/lib/push-dispatch.server";
import { describeSubscriptionState, evaluateScanEntitlement } from "@/lib/scan-entitlement";
import cronWorker, {
  MAINTENANCE_CRON_EXPRESSION,
  MAINTENANCE_DISPATCH_URL,
  REMINDER_CRON_EXPRESSION,
  REMINDER_DISPATCH_URL,
  runMaintenanceCronTick,
} from "../../../workers/reminder-cron/src/index";

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn(),
  };
});

vi.mock("@/lib/payment-flags", () => ({
  usePaymentFlags: () => ({ data: { usd_enabled: true, usdt_enabled: true } }),
}));

vi.mock("@/lib/track", () => ({
  track: vi.fn(),
}));

import { PremiumSubscriptionCard } from "@/components/PremiumSubscriptionCard";

describe("Phase 9A: Daily subscription refills, expiry, reconciliation & privileges (0015 + 0021 + 0022)", () => {
  const db = new PGlite();
  const uWeekly = "00000000-0000-4000-8000-000000000901";
  const uMonthly = "00000000-0000-4000-8000-000000000902";
  const uYearly = "00000000-0000-4000-8000-000000000903";
  const uFull = "00000000-0000-4000-8000-000000000904";
  const uExpired = "00000000-0000-4000-8000-000000000905";
  const uBoundaryExp = "00000000-0000-4000-8000-000000000906";
  const uConcurrent = "00000000-0000-4000-8000-000000000907";
  const uLegacyPre0021 = "00000000-0000-4000-8000-000000000908";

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
        ('${uWeekly}', 'w@example.com'),
        ('${uMonthly}', 'm@example.com'),
        ('${uYearly}', 'y@example.com'),
        ('${uFull}', 'f@example.com'),
        ('${uExpired}', 'e@example.com'),
        ('${uBoundaryExp}', 'b@example.com'),
        ('${uConcurrent}', 'c@example.com'),
        ('${uLegacyPre0021}', 'l@example.com');
    `);

    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0014_three_free_scan_onboarding.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0015_phase4_daily_credits.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0021_idempotent_scan_credit_protection.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0022_daily_refill_and_reconcile_automation.sql", import.meta.url), "utf8"));

    await db.exec(`
      INSERT INTO public.profiles (
        id, handle, credits, purchased_credits, referral_credits,
        free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used, signup_bonus_claimed,
        subscription_plan, subscription_daily_credits, subscription_credits,
        subscription_expires_at, subscription_last_refill_on, subscription_next_refill_at
      ) VALUES
        (
          '${uWeekly}', 'p9_weekly', 250, 200, 50,
          0, 0, 0, true,
          'Weekly Pro', 1500, 500,
          now() + interval '4 days', (now() AT TIME ZONE 'UTC')::date - 1, now() - interval '1 hour'
        ),
        (
          '${uMonthly}', 'p9_monthly', 300, 300, 0,
          0, 0, 0, true,
          'Monthly Pro', 2500, 700,
          now() + interval '15 days', (now() AT TIME ZONE 'UTC')::date - 1, now() - interval '1 hour'
        ),
        (
          '${uYearly}', 'p9_yearly', 600, 400, 100,
          0, 0, 0, true,
          'Yearly Pro', 4000, 1000,
          now() + interval '100 days', (now() AT TIME ZONE 'UTC')::date - 5, now() - interval '5 days'
        ),
        (
          '${uFull}', 'p9_full', 150, 150, 0,
          0, 0, 0, true,
          'Monthly Pro', 2500, 2500,
          now() + interval '10 days', (now() AT TIME ZONE 'UTC')::date - 1, now() - interval '1 hour'
        ),
        (
          '${uExpired}', 'p9_expired', 420, 320, 40,
          0, 0, 0, true,
          'Monthly Pro', 2500, 2100,
          now() - interval '2 hours', (now() AT TIME ZONE 'UTC')::date - 2, now() - interval '1 day'
        ),
        (
          '${uBoundaryExp}', 'p9_boundary', 100, 100, 0,
          0, 0, 0, true,
          'Weekly Pro', 1500, 900,
          now(), (now() AT TIME ZONE 'UTC')::date - 1, now() - interval '1 hour'
        ),
        (
          '${uConcurrent}', 'p9_conc', 200, 200, 0,
          0, 0, 0, true,
          'Weekly Pro', 1500, 1500,
          now() + interval '5 days', (now() AT TIME ZONE 'UTC')::date,
          (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
        ),
        (
          '${uLegacyPre0021}', 'p9_legacy', 971, 26, 0,
          0, 0, 0, true,
          NULL, 0, 0,
          NULL, NULL, NULL
        );

      -- Historical trade belonging to expired subscriber must remain untouched
      INSERT INTO public.trades (user_id, pair, timeframe, trade_type, scan_mode, score)
      VALUES ('${uExpired}', 'EURUSD', 'H1', 'Scalp', 'entry', 72);

      -- Historical pre-0021 failed/timeout job (NO scan_credit_charges row)
      INSERT INTO public.scan_jobs (user_id, status, error_code, started_at, input)
      VALUES ('${uLegacyPre0021}', 'error', 'timeout', now() - interval '2 days', '{}'::jsonb);
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  it("1-5. replenishes Weekly/Monthly/Yearly once per UTC day without stacking, leaves full balance unchanged, clears expired plans, and preserves permanent wallet/trades", async () => {
    const batch1 = await db.query<{ r: any }>("SELECT public.run_daily_subscription_refills(200) AS r");
    expect(batch1.rows[0]!.r).toEqual({
      skipped_busy: false,
      scanned: 6,
      refilled: 3, // uWeekly (+1000), uMonthly (+1800), uYearly (+3000)
      already_full: 1, // uFull (2500 -> 2500, 0 added)
      expired_cleared: 2, // uExpired & uBoundaryExp (expires_at <= now())
      credits_added: 5800,
    });

    // Duplicate invocation immediately after must scan 0 due rows & add 0 credits
    const batch2 = await db.query<{ r: any }>("SELECT public.run_daily_subscription_refills(200) AS r");
    expect(batch2.rows[0]!.r).toEqual({
      skipped_busy: false,
      scanned: 0,
      refilled: 0,
      already_full: 0,
      expired_cleared: 0,
      credits_added: 0,
    });

    // Verify exact balances + permanent wallet credits intact
    const balances = await db.query<{
      id: string;
      subscription_plan: string | null;
      subscription_credits: number;
      credits: number;
      purchased_credits: number;
      referral_credits: number;
    }>(
      `SELECT id, subscription_plan, subscription_credits, credits, purchased_credits, referral_credits
       FROM public.profiles
       WHERE id IN ('${uWeekly}', '${uMonthly}', '${uYearly}', '${uFull}', '${uExpired}', '${uBoundaryExp}')
       ORDER BY handle`,
    );
    const byId = Object.fromEntries(balances.rows.map((r) => [r.id, r]));

    expect(byId[uWeekly]).toMatchObject({ subscription_plan: "Weekly Pro", subscription_credits: 1500, credits: 250, purchased_credits: 200, referral_credits: 50 });
    expect(byId[uMonthly]).toMatchObject({ subscription_plan: "Monthly Pro", subscription_credits: 2500, credits: 300, purchased_credits: 300 });
    expect(byId[uYearly]).toMatchObject({ subscription_plan: "Yearly Pro", subscription_credits: 4000, credits: 600, purchased_credits: 400, referral_credits: 100 });
    expect(byId[uFull]).toMatchObject({ subscription_plan: "Monthly Pro", subscription_credits: 2500, credits: 150, purchased_credits: 150 });
    expect(byId[uExpired]).toMatchObject({ subscription_plan: null, subscription_credits: 0, credits: 420, purchased_credits: 320, referral_credits: 40 });
    expect(byId[uBoundaryExp]).toMatchObject({ subscription_plan: null, subscription_credits: 0, credits: 100, purchased_credits: 100 });

    // Credit transaction records exist ONLY for net credits added > 0 (NOT for uFull, NOT for uExpired)
    const txRows = await db.query<{ user_id: string; amount: number; type: string; credit_source_type: string }>(
      "SELECT user_id, amount, type, credit_source_type FROM public.credit_transactions WHERE type = 'subscription_refill'",
    );
    expect(txRows.rows).toHaveLength(3);
    expect(Object.fromEntries(txRows.rows.map((r) => [r.user_id, r.amount]))).toEqual({
      [uWeekly]: 1000,
      [uMonthly]: 1800,
      [uYearly]: 3000,
    });
    expect(txRows.rows.every((r) => r.credit_source_type === "subscription")).toBe(true);

    // Expired subscriber historical trade & pre-0021 legacy user untouched
    const histTrade = await db.query<{ c: string }>("SELECT count(*) AS c FROM public.trades WHERE user_id = $1", [uExpired]);
    expect(Number(histTrade.rows[0]!.c)).toBe(1);
    const legacyBal = await db.query<{ credits: number }>("SELECT credits FROM public.profiles WHERE id = $1", [uLegacyPre0021]);
    expect(legacyBal.rows[0]!.credits).toBe(971);
  });

  it("6. renewal and plan upgrades switch to current valid entitlement cleanly across refills", async () => {
    // Weekly user upgrades to Monthly Pro (2500 CR) -> next due refill restores 2500 CR
    await db.query(
      "SELECT public.activate_subscription($1, 'Monthly Pro', 2500, 30, 'ntsub_upgrade_1', 12950)",
      [uWeekly],
    );
    await db.query(
      "UPDATE public.profiles SET subscription_credits = 800, subscription_next_refill_at = now() - interval '5 minutes', subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1",
      [uWeekly],
    );
    // Clear prior test's same-day refill row only to simulate next UTC day cleanly
    await db.query("DELETE FROM public.credit_transactions WHERE user_id = $1 AND type = 'subscription_refill'", [uWeekly]);

    const upgSync = await db.query<{ r: any }>("SELECT public.run_daily_subscription_refills(50) AS r");
    expect(upgSync.rows[0]!.r).toMatchObject({ refilled: 1, credits_added: 1700 });
    const prof = await db.query<{ subscription_plan: string; subscription_credits: number }>(
      "SELECT subscription_plan, subscription_credits FROM public.profiles WHERE id = $1",
      [uWeekly],
    );
    expect(prof.rows[0]).toEqual({ subscription_plan: "Monthly Pro", subscription_credits: 2500 });
  });

  it("7 & 8. handles concurrent refill + debit + refund safely and preserves pre-0021 history", async () => {
    // Re-create overdue refill state for uConcurrent and prepare a claimed job
    await db.query(
      "UPDATE public.profiles SET subscription_credits = 400, subscription_next_refill_at = now() - interval '2 minutes', subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1",
      [uConcurrent],
    );
    const jRes = await db.query<{ id: string }>(
      "INSERT INTO public.scan_jobs (user_id, input, status) VALUES ($1, '{}'::jsonb, 'queued') RETURNING id",
      [uConcurrent],
    );
    const jobId = jRes.rows[0]!.id;
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uConcurrent]);
    await db.query("SELECT public.claim_scan_job($1, 25)", [jobId]);
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    const tokRow = await db.query<{ execution_token: string }>(
      "SELECT execution_token FROM public.scan_jobs WHERE id = $1",
      [jobId],
    );

    // Concurrent refill batch + scan debit serialize without race corruption
    const [refillRes, debitRes] = await Promise.all([
      db.query<{ r: any }>("SELECT public.run_daily_subscription_refills(50) AS r"),
      db.query<{ r: any }>(
        "SELECT public.authorize_scan_job_debit($1, $2, 60, 'Concurrent test', $3) AS r",
        [jobId, uConcurrent, tokRow.rows[0]!.execution_token],
      ),
    ]);
    expect(debitRes.rows[0]!.r.ok).toBe(true);
    expect(refillRes.rows[0]!.r.skipped_busy).toBe(false);

    // Since debit ran sync_subscription_refill first OR ran right after refill, balance must be exact 1500 - 60 = 1440!
    const afterDebit = await db.query<{ subscription_credits: number; credits: number }>(
      "SELECT subscription_credits, credits FROM public.profiles WHERE id = $1",
      [uConcurrent],
    );
    expect(afterDebit.rows[0]).toEqual({ subscription_credits: 1440, credits: 200 });

    // Refund restores back to 1500 inside same refill cycle
    const refundRes = await db.query<{ r: any }>(
      "SELECT public.refund_failed_scan_job($1, $2, 'Test fail') AS r",
      [jobId, uConcurrent],
    );
    expect(refundRes.rows[0]!.r).toMatchObject({ refunded: true, confirmed: true, subscription_refunded: 60 });

    // Reconcile stale scan jobs runs cleanly, leaving historical pre-0021 job without charge untouched
    const rec = await db.query<{ r: any }>("SELECT public.reconcile_stale_scan_jobs(50, 210) AS r");
    expect(rec.rows[0]!.r).toEqual({
      skipped_busy: false,
      scanned: 0,
      recovered_completed: 0,
      refunded: 0,
      skipped: 0,
    });
  });

  it("9. rejects expired subscription debits even if background cleanup hasn't run yet", async () => {
    // Re-seed uExpired with un-cleared expired sub credits to simulate pre-sweep scan attempt
    await db.query(
      `UPDATE public.profiles
       SET subscription_plan = 'Monthly Pro',
           subscription_daily_credits = 2500,
           subscription_credits = 2500,
           subscription_expires_at = now() - interval '10 seconds',
           credits = 0
       WHERE id = $1`,
      [uExpired],
    );
    const jExp = await db.query<{ id: string }>(
      "INSERT INTO public.scan_jobs (user_id, input, status) VALUES ($1, '{}'::jsonb, 'queued') RETURNING id",
      [uExpired],
    );
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uExpired]);
    await db.query("SELECT public.claim_scan_job($1, 25)", [jExp.rows[0]!.id]);
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    const tok = (await db.query<{ execution_token: string }>("SELECT execution_token FROM public.scan_jobs WHERE id = $1", [jExp.rows[0]!.id])).rows[0]!.execution_token;

    await expect(
      db.query("SELECT public.authorize_scan_job_debit($1, $2, 60, 'Expired try', $3)", [jExp.rows[0]!.id, uExpired, tok]),
    ).rejects.toThrow("insufficient_credits");
  });

  it("10. enforces service_role-only execution on maintenance RPCs", async () => {
    const privs = await db.query<Record<string, boolean>>(`
      SELECT
        has_function_privilege('anon', 'public.run_daily_subscription_refills(integer)', 'EXECUTE') AS anon_batch,
        has_function_privilege('authenticated', 'public.run_daily_subscription_refills(integer)', 'EXECUTE') AS auth_batch,
        has_function_privilege('service_role', 'public.run_daily_subscription_refills(integer)', 'EXECUTE') AS svc_batch,
        has_function_privilege('authenticated', 'public.sync_subscription_refill(uuid)', 'EXECUTE') AS auth_sync,
        has_function_privilege('authenticated', 'public.reset_subscription_credits()', 'EXECUTE') AS auth_reset,
        has_function_privilege('authenticated', 'public.reconcile_stale_scan_jobs(integer, integer)', 'EXECUTE') AS auth_reconcile
    `);
    expect(privs.rows[0]).toEqual({
      anon_batch: false,
      auth_batch: false,
      svc_batch: true,
      auth_sync: false,
      auth_reset: false,
      auth_reconcile: false,
    });
  });

  it("10b. guards against NULL plan 3VL, stale next_refill_at same-day duplicates, omitted ledgers, and preserves expiry timestamp", async () => {
    // 1) NULL subscription_plan cannot pass validation via SQL three-valued logic
    await db.query(
      `UPDATE public.profiles
       SET subscription_plan = NULL,
           subscription_daily_credits = 2500,
           subscription_credits = 0,
           subscription_expires_at = now() + interval '10 days',
           subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date - 1,
           subscription_next_refill_at = now() - interval '1 hour'
       WHERE id = $1`,
      [uFull],
    );
    const nullPlanRes = await db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [uFull]);
    expect(nullPlanRes.rows[0]!.r).toMatchObject({ refilled: false, reason: "no_active_plan" });

    // 2) Stale subscription_next_refill_at <= now() cannot trigger a duplicate same-day grant when subscription_last_refill_on >= UTC today
    await db.query(
      `UPDATE public.profiles
       SET subscription_plan = 'Monthly Pro',
           subscription_daily_credits = 2500,
           subscription_credits = 400,
           subscription_expires_at = now() + interval '10 days',
           subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date,
           subscription_next_refill_at = now() - interval '2 hours'
       WHERE id = $1`,
      [uFull],
    );
    const staleNextRes = await db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [uFull]);
    expect(staleNextRes.rows[0]!.r).toMatchObject({ refilled: false, reason: "not_due", subscription_credits: 400 });
    const batchSkipStale = await db.query<{ r: any }>("SELECT public.run_daily_subscription_refills(50) AS r");
    expect(batchSkipStale.rows[0]!.r).toMatchObject({ refilled: 0, credits_added: 0 });

    // 3) Genuine replenishment (>0 added) always writes a credit_transactions audit row
    await db.query(
      `UPDATE public.profiles
       SET subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date - 1,
           subscription_next_refill_at = now() - interval '2 hours'
       WHERE id = $1`,
      [uFull],
    );
    const beforeLedger = await db.query<{ c: string }>(
      "SELECT count(*) AS c FROM public.credit_transactions WHERE user_id = $1 AND type = 'subscription_refill'",
      [uFull],
    );
    const genuineRes = await db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [uFull]);
    expect(genuineRes.rows[0]!.r).toMatchObject({ refilled: true, credits_added: 2100, subscription_credits: 2500 });
    const afterLedger = await db.query<{ c: string }>(
      "SELECT count(*) AS c FROM public.credit_transactions WHERE user_id = $1 AND type = 'subscription_refill'",
      [uFull],
    );
    expect(Number(afterLedger.rows[0]!.c)).toBe(Number(beforeLedger.rows[0]!.c) + 1);

    // 4) Expiry preserves original subscription_expires_at while clearing active plan/credits
    const expRes = await db.query<{ subscription_expires_at: string | null; subscription_plan: string | null; subscription_credits: number }>(
      "SELECT subscription_expires_at, subscription_plan, subscription_credits FROM public.profiles WHERE id = $1",
      [uExpired],
    );
    expect(expRes.rows[0]!.subscription_expires_at).not.toBeNull();
    expect(expRes.rows[0]!.subscription_plan).toBeNull();
    expect(expRes.rows[0]!.subscription_credits).toBe(0);
    expect(
      describeSubscriptionState({
        subscription_plan: expRes.rows[0]!.subscription_plan,
        subscription_expires_at: expRes.rows[0]!.subscription_expires_at,
        subscription_credits: expRes.rows[0]!.subscription_credits,
        credits: 420,
      }).status,
    ).toBe("expired");
  });
});

describe("Phase 9A: Maintenance endpoint authorization, Cron Worker isolation & Wallet UI clarity", () => {
  it("11. rejects unauthenticated / bad-secret / invalid-task maintenance requests and runs isolated tasks cleanly", async () => {
    const reqUnauth = new Request("https://njikotrade.com/api/public/maintenance/run", { method: "POST" });
    const resUnauth = await handleMaintenanceRunRequest(reqUnauth, { expectedSecret: () => "secret-9a" });
    expect(resUnauth.status).toBe(401);

    const reqWrong = new Request("https://njikotrade.com/api/public/maintenance/run", {
      method: "POST",
      headers: { "x-dispatch-secret": "wrong-secret" },
    });
    const resWrong = await handleMaintenanceRunRequest(reqWrong, { expectedSecret: () => "secret-9a" });
    expect(resWrong.status).toBe(401);

    const reqBadTask = new Request("https://njikotrade.com/api/public/maintenance/run?task=bogus", {
      method: "POST",
      headers: { "x-dispatch-secret": "secret-9a" },
    });
    const resBadTask = await handleMaintenanceRunRequest(reqBadTask, { expectedSecret: () => "secret-9a" });
    expect(resBadTask.status).toBe(400);

    // If refills fails, stale scan reconciliation STILL executes cleanly!
    const logs: string[] = [];
    const reqPartial = new Request("https://njikotrade.com/api/public/maintenance/run", {
      method: "POST",
      headers: { "x-dispatch-secret": "secret-9a" },
    });
    const resPartial = await handleMaintenanceRunRequest(reqPartial, {
      expectedSecret: () => "secret-9a",
      runDailySubscriptionRefills: async () => {
        throw new Error("refill_db_blip");
      },
      reconcileStaleScanJobs: async () => ({
        skipped_busy: false,
        scanned: 2,
        recovered_completed: 1,
        refunded: 1,
        skipped: 0,
      }),
      logger: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    });
    expect(resPartial.status).toBe(200);
    const bodyPartial = (await resPartial.json()) as any;
    expect(bodyPartial).toEqual({
      ok: false,
      task: "all",
      refills: { error: "refill_db_blip" },
      reconcile: { skipped_busy: false, scanned: 2, recovered_completed: 1, refunded: 1, skipped: 0 },
    });
    expect(logs.join("\n")).not.toContain("secret-9a");
  });

  it("12. keeps reminder dispatch 100% independent of maintenance and routes Cron Worker strictly by cron expression", async () => {
    // Existing scope=reminders dispatch never triggers maintenance
    const remRes = await handlePushDispatchRequest(
      new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
        method: "POST",
        headers: { "x-dispatch-secret": "sec-r" },
      }),
      {
        expectedSecret: () => "sec-r",
        dispatchDueScanAlerts: async () => ({ claimed: 1, delivered: 1, sentRows: 1, cancelledRows: 0, failedRows: 0 }),
      },
    );
    expect(remRes.status).toBe(200);
    expect(await remRes.json()).toMatchObject({ scope: "reminders", processed: 1, delivered: 1 });

    // Maintenance cron tick targets only MAINTENANCE_DISPATCH_URL cleanly
    const fetchMock = vi.fn(async () => Response.json({ ok: true, refills: { refilled: 2 }, reconcile: { refunded: 1 } }));
    const maintOut = await runMaintenanceCronTick(
      { cron: MAINTENANCE_CRON_EXPRESSION, scheduledTime: 1797062400000 },
      { PUSH_DISPATCH_SECRET: "cron-sec" },
      { fetchImpl: fetchMock as unknown as typeof fetch, logger: { info: vi.fn(), error: vi.fn() } },
    );
    expect(maintOut.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(MAINTENANCE_DISPATCH_URL, expect.any(Object));
    expect(REMINDER_CRON_EXPRESSION).toBe("* * * * *");
    expect(REMINDER_DISPATCH_URL).toContain("scope=reminders");
    expect(typeof cronWorker.scheduled).toBe("function");
  });

  it("13. Wallet/Subscription UI hides expired credits, shows UTC + Nigeria (WAT) refill schedule, and avoids misleading refill countdowns", () => {
    const now = Date.UTC(2026, 11, 13, 12, 0, 0);
    const futureExp = new Date(now + 3 * 86_400_000).toISOString();
    const sameDayExp = new Date(Date.UTC(2026, 11, 13, 21, 0, 0)).toISOString(); // Before next 00:00 UTC!
    const pastExp = new Date(now - 3_600_000).toISOString();

    const activeState = describeSubscriptionState(
      {
        credits: 500,
        subscription_plan: "Monthly Pro",
        subscription_credits: 1800,
        subscription_daily_credits: 2500,
        subscription_expires_at: futureExp,
        subscription_next_refill_at: new Date(Date.UTC(2026, 11, 14, 0, 0, 0)).toISOString(),
      },
      2500,
      now,
    );
    expect(activeState.status).toBe("active");
    expect(activeState.hasNextRefillBeforeExpiry).toBe(true);
    expect(activeState.nextRefillLabel).toContain("01:00 WAT");
    expect(activeState.totalAvailableCredits).toBe(2300);

    // Expiring BEFORE next midnight UTC must NOT claim a next refill!
    const finalDayState = describeSubscriptionState(
      {
        credits: 200,
        subscription_plan: "Weekly Pro",
        subscription_credits: 900,
        subscription_daily_credits: 1500,
        subscription_expires_at: sameDayExp,
        subscription_next_refill_at: new Date(Date.UTC(2026, 11, 14, 0, 0, 0)).toISOString(),
      },
      1500,
      now,
    );
    expect(finalDayState.status).toBe("active");
    expect(finalDayState.hasNextRefillBeforeExpiry).toBe(false);
    expect(finalDayState.endsBeforeNextRefill).toBe(true);

    // Expired subscription displays 0 active sub credits & never leaks expired credits as spendable
    const expiredState = describeSubscriptionState(
      {
        credits: 500,
        subscription_plan: "Yearly Pro",
        subscription_credits: 4000,
        subscription_daily_credits: 4000,
        subscription_expires_at: pastExp,
      },
      4000,
      now,
    );
    expect(expiredState.status).toBe("expired");
    expect(expiredState.remainingDailyCredits).toBe(0);
    expect(expiredState.totalAvailableCredits).toBe(500);
    expect(expiredState.hasNextRefillBeforeExpiry).toBe(false);

    const expiredEntitlement = evaluateScanEntitlement(
      {
        credits: 500,
        subscription_plan: "Yearly Pro",
        subscription_credits: 4000,
        subscription_expires_at: pastExp,
        free_scans_remaining: 0,
        signup_bonus_claimed: true,
      },
      60,
      now,
    );
    expect(expiredEntitlement.hasActiveSubscription).toBe(false);
    expect(expiredEntitlement.subscriptionCredits).toBe(0);
    expect(expiredEntitlement.availablePaidCredits).toBe(500);

    const realFutureExp = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const realPastExp = new Date(Date.now() - 3_600_000).toISOString();
    const realNextMidnight = new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1, 0, 0, 0),
    ).toISOString();

    const expiredHtml = renderToStaticMarkup(
      <PremiumSubscriptionCard
        currency="NGN"
        onCurrencyChange={vi.fn()}
        onCryptoCheckout={vi.fn()}
        activePlan="Monthly Pro"
        expiresAt={realPastExp}
        subscriptionCredits={2500}
        subscriptionDailyCredits={2500}
      />,
    );
    expect(expiredHtml).toContain("Monthly Pro expired");
    expect(expiredHtml).toContain("0 CR active");
    expect(expiredHtml).toContain("Daily refills stopped");
    expect(expiredHtml).not.toContain("2,500 / 2,500 CR today");
    expect(expiredHtml).not.toContain("next refill");

    const activeHtml = renderToStaticMarkup(
      <PremiumSubscriptionCard
        currency="NGN"
        onCurrencyChange={vi.fn()}
        onCryptoCheckout={vi.fn()}
        activePlan="Yearly Pro"
        expiresAt={realFutureExp}
        subscriptionCredits={3100}
        subscriptionDailyCredits={4000}
        nextRefillAt={realNextMidnight}
      />,
    );
    expect(activeHtml).toContain("Yearly Pro active");
    expect(activeHtml).toContain("3,100 / 4,000 CR today");
    expect(activeHtml).toContain("00:00 UTC (01:00 WAT)");
  });
});
