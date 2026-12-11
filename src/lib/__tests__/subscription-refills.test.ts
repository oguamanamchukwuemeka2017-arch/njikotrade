import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAN_LIST } from "../payments/packs";

const db = new PGlite();
const userId = "00000000-0000-4000-8000-000000000001";
const legacySubUserId = "00000000-0000-4000-8000-000000000002";

beforeAll(async () => {
  await db.exec(`
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY,
      credits integer DEFAULT 123,
      purchased_credits integer DEFAULT 100,
      free_scans_remaining integer DEFAULT 0,
      free_scans_expires_at timestamptz,
      last_daily_free_on date,
      signup_bonus_claimed boolean DEFAULT true,
      onboarding_ad_scans_allowed integer DEFAULT 0,
      onboarding_ad_scans_used integer DEFAULT 0,
      onboarding_free_scans_granted integer DEFAULT 0,
      onboarding_free_scans_used integer DEFAULT 0,
      referral_credits integer DEFAULT 23,
      referral_count integer DEFAULT 0,
      referral_credits_earned integer DEFAULT 0,
      creator_earnings_ngn integer DEFAULT 0,
      creator_access_granted boolean DEFAULT false,
      payout_approved boolean DEFAULT false,
      settled_trades integer DEFAULT 0,
      win_rate numeric DEFAULT 0,
      roi numeric DEFAULT 0,
      max_drawdown numeric DEFAULT 0,
      followers_count integer DEFAULT 0,
      following_count integer DEFAULT 0,
      unresolved_trades integer DEFAULT 0,
      win_streak integer DEFAULT 0,
      wallet_usd numeric DEFAULT 0,
      timezone text,
      subscription_plan text,
      subscription_daily_credits integer DEFAULT 0,
      subscription_credits integer DEFAULT 0,
      subscription_next_refill_at timestamptz,
      subscription_expires_at timestamptz
    );
    CREATE TABLE public.credit_transactions (
      user_id uuid, type text, amount integer, description text,
      reference text UNIQUE, credit_source_type text
    );
    INSERT INTO public.profiles (id, credits, purchased_credits, referral_credits) VALUES
      ('${userId}', 123, 100, 23),
      ('${legacySubUserId}', 971, 26, 0);
    UPDATE public.profiles SET
      subscription_plan = 'Monthly Pro',
      subscription_daily_credits = 4000,
      subscription_credits = 3940,
      subscription_next_refill_at = now() - interval '2 days',
      subscription_expires_at = now() + interval '9 days'
    WHERE id = '${legacySubUserId}';
  `);
  await db.exec(readFileSync(new URL("../../../drizzle/migrations/0007_daily_subscription_refills.sql", import.meta.url), "utf8"));
  await db.exec(readFileSync(new URL("../../../drizzle/migrations/0015_phase4_daily_credits.sql", import.meta.url), "utf8"));
  await db.exec(`
    CREATE TRIGGER guard_subscription_fields
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_subscription_fields();
  `);
});
afterAll(async () => { await db.close(); });

describe("daily subscription refill database rules (Phase 4)", () => {
  for (const plan of PLAN_LIST) {
    it(`${plan.name} (${plan.dailyCredits} CR/day) grants allowance, prevents same-day duplicate & retroactive grants, and preserves wallet balances`, async () => {
      await db.query("SELECT public.activate_subscription($1,$2,$3,$4,$5,$6)", [userId, plan.name, plan.dailyCredits, plan.days, `test-${plan.id}`, plan.naira]);
      const activated = await db.query<{
        subscription_credits: number;
        subscription_daily_credits: number;
        credits: number;
        purchased_credits: number;
        next_midnight: boolean;
        refilled_today: boolean;
      }>(
        `SELECT subscription_credits, subscription_daily_credits, credits, purchased_credits,
          subscription_next_refill_at = (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS next_midnight,
          subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date AS refilled_today
        FROM public.profiles WHERE id = $1`,
        [userId],
      );
      expect(activated.rows[0]).toEqual({
        subscription_credits: plan.dailyCredits,
        subscription_daily_credits: plan.dailyCredits,
        credits: 123,
        purchased_credits: 100,
        next_midnight: true,
        refilled_today: true,
      });

      // Spend some credits on the same day -> repeated sync/reset MUST NOT grant duplicate same-day credits.
      await db.query("UPDATE public.profiles SET subscription_credits = 99 WHERE id = $1", [userId]);
      const sameDaySync = await db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [userId]);
      expect(sameDaySync.rows[0]?.r).toMatchObject({ refilled: false, reason: "not_due", subscription_credits: 99 });
      await db.exec("SELECT public.reset_subscription_credits();");
      const afterSameDay = await db.query<{ subscription_credits: number }>("SELECT subscription_credits FROM public.profiles WHERE id = $1", [userId]);
      expect(afterSameDay.rows[0]?.subscription_credits).toBe(99);

      // Simulate 5 missed days (overdue by 5 days, partial unused 77 CR remaining):
      // Refill grants EXACTLY 1x daily allowance (no stacking, no 5x retroactive grant) and keeps permanent credits intact.
      await db.query(
        "UPDATE public.profiles SET subscription_credits = 77, subscription_next_refill_at = now() - interval '5 days', subscription_last_refill_on = ((now() AT TIME ZONE 'UTC')::date - 5) WHERE id = $1",
        [userId],
      );
      const [c1, c2] = await Promise.all([
        db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [userId]),
        db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [userId]),
      ]);
      const refillCount = [c1.rows[0]?.r, c2.rows[0]?.r].filter((r) => r?.refilled === true).length;
      expect(refillCount).toBe(1);

      await db.exec("SELECT public.reset_subscription_credits(); SELECT public.reset_subscription_credits();");
      const refilled = await db.query<{ subscription_credits: number; credits: number; purchased_credits: number }>(
        "SELECT subscription_credits, credits, purchased_credits FROM public.profiles WHERE id = $1",
        [userId],
      );
      expect(refilled.rows[0]).toEqual({ subscription_credits: plan.dailyCredits, credits: 123, purchased_credits: 100 });
    });
  }

  it("preserves legacy active subscriber's existing daily allowance without retroactive stacking and expires stale plans safely", async () => {
    await db.query(
      "UPDATE public.profiles SET subscription_plan = 'Monthly Pro', subscription_daily_credits = 4000, subscription_credits = 3940, subscription_next_refill_at = now() - interval '2 days', subscription_last_refill_on = (now() AT TIME ZONE 'UTC')::date - 3, subscription_expires_at = now() + interval '9 days' WHERE id = $1",
      [legacySubUserId],
    );
    const before = await db.query<{ subscription_daily_credits: number; credits: number; purchased_credits: number }>(
      "SELECT subscription_daily_credits, credits, purchased_credits FROM public.profiles WHERE id = $1",
      [legacySubUserId],
    );
    expect(before.rows[0]).toEqual({ subscription_daily_credits: 4000, credits: 971, purchased_credits: 26 });

    const syncLegacy = await db.query<{ r: any }>("SELECT public.sync_subscription_refill($1) AS r", [legacySubUserId]);
    expect(syncLegacy.rows[0]?.r).toMatchObject({ refilled: true, subscription_credits: 4000 });

    const afterLegacy = await db.query<{ subscription_credits: number; credits: number; purchased_credits: number }>(
      "SELECT subscription_credits, credits, purchased_credits FROM public.profiles WHERE id = $1",
      [legacySubUserId],
    );
    expect(afterLegacy.rows[0]).toEqual({ subscription_credits: 4000, credits: 971, purchased_credits: 26 });

    // Expiry clears subscription_* fields while leaving permanent credits & purchased_credits untouched.
    await db.query("UPDATE public.profiles SET subscription_expires_at = now() - interval '1 second' WHERE id = $1", [userId]);
    await db.exec("SELECT public.reset_subscription_credits();");
    const result = await db.query(
      "SELECT subscription_credits, subscription_daily_credits, subscription_plan, subscription_next_refill_at, credits, purchased_credits FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(result.rows[0]).toEqual({
      subscription_credits: 0,
      subscription_daily_credits: 0,
      subscription_plan: null,
      subscription_next_refill_at: null,
      credits: 123,
      purchased_credits: 100,
    });
  });

  it("enforces service_role-only execution and blocks client tampering of subscription_last_refill_on", async () => {
    const privs = await db.query<{
      anon_sync: boolean;
      auth_sync: boolean;
      auth_reset: boolean;
      auth_activate: boolean;
      svc_sync: boolean;
      svc_reset: boolean;
    }>(`
      SELECT
        has_function_privilege('anon', 'public.sync_subscription_refill(uuid)', 'EXECUTE') AS anon_sync,
        has_function_privilege('authenticated', 'public.sync_subscription_refill(uuid)', 'EXECUTE') AS auth_sync,
        has_function_privilege('authenticated', 'public.reset_subscription_credits()', 'EXECUTE') AS auth_reset,
        has_function_privilege('authenticated', 'public.activate_subscription(uuid, text, integer, integer, text, integer)', 'EXECUTE') AS auth_activate,
        has_function_privilege('service_role', 'public.sync_subscription_refill(uuid)', 'EXECUTE') AS svc_sync,
        has_function_privilege('service_role', 'public.reset_subscription_credits()', 'EXECUTE') AS svc_reset
    `);
    expect(privs.rows[0]).toEqual({
      anon_sync: false,
      auth_sync: false,
      auth_reset: false,
      auth_activate: false,
      svc_sync: true,
      svc_reset: true,
    });

    await db.exec("GRANT SELECT, UPDATE ON public.profiles TO authenticated");
    await db.exec(`
      BEGIN;
      SET LOCAL ROLE authenticated;
      UPDATE public.profiles
        SET subscription_credits = 99999,
            subscription_last_refill_on = '2000-01-01',
            credits = 99999,
            timezone = 'Africa/Lagos'
        WHERE id = '${userId}';
      COMMIT;
    `);
    const guarded = await db.query<{ subscription_credits: number; credits: number; timezone: string }>(
      "SELECT subscription_credits, credits, timezone FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(guarded.rows[0]).toEqual({ subscription_credits: 0, credits: 123, timezone: "Africa/Lagos" });
  });
});
