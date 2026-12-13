import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), auth: { getSession: vi.fn() } },
}));
vi.mock("@/lib/session", () => ({
  useSession: () => null,
  useMyProfile: () => ({ data: null }),
}));

import { handleMaintenanceRunRequest } from "@/lib/maintenance.server";
import { handlePushDispatchRequest } from "@/lib/push-dispatch.server";
import {
  collectFreshReminderNotifications,
  parseNotificationDestination,
} from "@/lib/notifications";
import {
  buildSubscriptionNotificationCopy,
  evaluateSubscriptionNotificationEligibility,
  getSubscriptionAdvanceReminderDays,
  SUBSCRIPTION_NOTIFICATION_URL,
} from "@/lib/subscription-notifications";
import {
  dispatchDueSubscriptionNotificationsWithStore,
  type SubscriptionNotificationRow,
  type SubscriptionNotificationStore,
} from "@/lib/subscription-notifications.server";
import { creditFromTransaction } from "@/lib/payments/credit.server";
import { SUBSCRIPTION_PLANS } from "@/lib/payments/packs";

function createInMemoryStore(opts?: {
  rows?: SubscriptionNotificationRow[];
  profiles?: Record<string, any>;
  sendPush?: SubscriptionNotificationStore["sendPush"];
}) {
  const rows: SubscriptionNotificationRow[] = (opts?.rows ?? []).map((r) => ({ ...r }));
  const profiles: Record<string, any> = { ...(opts?.profiles ?? {}) };
  const notifications: Array<{
    id: string;
    user_id: string;
    type: string;
    subscription_notification_id: string;
    title: string;
    body: string;
    url: string;
  }> = [];

  const store: SubscriptionNotificationStore = {
    async listDueCandidates({ nowIso, staleLeaseIso, retryBeforeIso, limit, userId }) {
      return rows
        .filter((r) => {
          if (userId && r.user_id !== userId) return false;
          if (r.dismissed || r.notified_at != null) return false;
          if (r.remind_at > nowIso) return false;
          if (r.status === "pending") return true;
          if (r.status === "processing" && r.processing_at && r.processing_at <= staleLeaseIso) return true;
          if (
            r.status === "failed" &&
            r.retry_count < 3 &&
            ((r.next_retry_at && r.next_retry_at <= nowIso) ||
              (!r.next_retry_at && r.updated_at <= retryBeforeIso))
          ) {
            return true;
          }
          return false;
        })
        .sort((a, b) => a.remind_at.localeCompare(b.remind_at))
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
    async claimCandidate({ id, expectedStatus, expectedProcessingAt, expectedUpdatedAt, claimIso }) {
      const target = rows.find((r) => r.id === id);
      if (
        !target ||
        target.dismissed ||
        target.notified_at != null ||
        target.status !== expectedStatus ||
        (target.processing_at ?? null) !== expectedProcessingAt ||
        target.updated_at !== expectedUpdatedAt
      ) {
        return null;
      }
      target.status = "processing";
      target.processing_at = claimIso;
      target.updated_at = claimIso;
      return { ...target };
    },
    async loadProfilesByUserId(userIds) {
      const out: Record<string, any> = {};
      for (const uid of userIds) {
        if (profiles[uid]) out[uid] = { ...profiles[uid] };
      }
      return out;
    },
    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const target = rows.find((r) => r.id === id);
      if (!target || target.status !== "processing" || target.processing_at !== expectedProcessingAt) {
        return false;
      }
      target.status = "cancelled";
      target.dismissed = true;
      target.cancelled_reason = cancelledReason;
      target.processing_at = null;
      target.updated_at = nowIso;
      return true;
    },
    async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
      const target = rows.find((r) => r.id === id);
      if (!target || target.status !== "processing" || target.processing_at !== expectedProcessingAt) {
        return false;
      }
      target.status = "sent";
      target.notified_at = nowIso;
      target.push_sent_at = pushSentAt;
      target.processing_at = null;
      target.last_error = null;
      target.next_retry_at = null;
      target.updated_at = nowIso;
      return true;
    },
    async markFailed({
      id,
      expectedProcessingAt,
      nowIso,
      retryCount,
      nextRetryAt,
      lastError,
      permanent,
      notifiedAt,
    }) {
      const target = rows.find((r) => r.id === id);
      if (!target || target.status !== "processing" || target.processing_at !== expectedProcessingAt) {
        return false;
      }
      target.status = "failed";
      target.retry_count = retryCount;
      target.next_retry_at = nextRetryAt;
      target.last_error = lastError;
      target.dismissed = permanent;
      target.notified_at = notifiedAt ?? null;
      target.processing_at = null;
      target.updated_at = nowIso;
      return true;
    },
    async insertNotification(row) {
      if (
        notifications.some(
          (n) => n.subscription_notification_id === row.subscription_notification_id,
        )
      ) {
        return;
      }
      notifications.push({
        id: `notif-${notifications.length + 1}`,
        ...row,
      });
    },
    async sendPush(userId, payload) {
      if (opts?.sendPush) return opts.sendPush(userId, payload);
      return { sent: 1, failed: 0 };
    },
  };

  return { store, rows, profiles, notifications };
}

describe("Phase 9B: SQL migration 0023 (cadence, backfill, renewal cancellation, cleanup compatibility & privileges)", () => {
  const db = new PGlite();
  const uWeekly = "00000000-0000-4000-8000-000000000921";
  const uMonthly = "00000000-0000-4000-8000-000000000922";
  const uYearly = "00000000-0000-4000-8000-000000000923";
  const uLegacyMonthly = "00000000-0000-4000-8000-000000000924";
  const uExpiredBefore = "00000000-0000-4000-8000-000000000925";
  const uInsideWindow = "00000000-0000-4000-8000-000000000926";
  const uOptedOut = "00000000-0000-4000-8000-000000000927";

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

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        handle text UNIQUE,
        credits integer NOT NULL DEFAULT 0,
        purchased_credits integer NOT NULL DEFAULT 0,
        free_scans_remaining integer NOT NULL DEFAULT 0,
        free_scans_expires_at timestamptz,
        last_daily_free_on date,
        signup_bonus_claimed boolean NOT NULL DEFAULT true,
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
        auto_scan_reminders boolean NOT NULL DEFAULT true,
        timezone text
      );
      CREATE TABLE public.device_bonus_claims (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), fingerprint text NOT NULL UNIQUE, ip_hash text, user_id uuid NOT NULL, amount integer NOT NULL DEFAULT 500, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.onboarding_scan_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, step integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.credit_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, scan_job_id uuid, type text NOT NULL, amount integer NOT NULL, description text, reference text, credit_source_type text, created_at timestamptz NOT NULL DEFAULT now());
      CREATE UNIQUE INDEX tx_subscription_reference_unique ON public.credit_transactions (reference) WHERE reference IS NOT NULL AND type = 'subscription';
      CREATE TABLE public.notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        type text NOT NULL,
        title text NOT NULL,
        body text NOT NULL,
        url text NOT NULL DEFAULT '/',
        read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.consume_free_scan() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN -1; END $$;
      CREATE OR REPLACE FUNCTION public.consume_onboarding_ad_scan(_trade_type text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END $$;
      CREATE OR REPLACE FUNCTION public.spend_purchased_portion(_user_id uuid, _amount integer) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;
      CREATE OR REPLACE FUNCTION public.guard_subscription_fields() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER guard_subscription_fields BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_subscription_fields();

      INSERT INTO auth.users (id, email) VALUES
        ('${uWeekly}', 'w9b@example.com'),
        ('${uMonthly}', 'm9b@example.com'),
        ('${uYearly}', 'y9b@example.com'),
        ('${uLegacyMonthly}', 'leg9b@example.com'),
        ('${uExpiredBefore}', 'exp9b@example.com'),
        ('${uInsideWindow}', 'win9b@example.com'),
        ('${uOptedOut}', 'opt9b@example.com');
    `);

    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0014_three_free_scan_onboarding.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0015_phase4_daily_credits.sql", import.meta.url), "utf8"));
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0022_daily_refill_and_reconcile_automation.sql", import.meta.url), "utf8"));

    // Seed pre-migration active + expired + opted-out profiles BEFORE applying 0023
    await db.exec(`
      INSERT INTO public.profiles (
        id, handle, credits, purchased_credits,
        subscription_plan, subscription_daily_credits, subscription_credits,
        subscription_expires_at, auto_scan_reminders
      ) VALUES
        ('${uWeekly}', 'w9b', 100, 100, NULL, 0, 0, NULL, true),
        ('${uMonthly}', 'm9b', 100, 100, NULL, 0, 0, NULL, true),
        ('${uYearly}', 'y9b', 100, 100, NULL, 0, 0, NULL, true),
        -- Legacy Monthly Pro with 4000 CR/day active at migration time
        ('${uLegacyMonthly}', 'leg9b', 971, 26, 'Monthly Pro', 4000, 4000, now() + interval '7 days', true),
        -- Already expired BEFORE Phase 9B: must receive ZERO backfill notifications
        ('${uExpiredBefore}', 'exp9b', 346, 0, 'Monthly Pro', 4000, 0, now() - interval '5 days', true),
        -- Active Monthly Pro already inside BOTH 3d AND 24h windows (12h left): must receive ONLY before_24h + expired
        ('${uInsideWindow}', 'win9b', 50, 0, 'Monthly Pro', 2500, 1000, now() + interval '12 hours', true),
        -- Opted-out user: auto_scan_reminders = false must propagate subscription_notifications = false
        ('${uOptedOut}', 'opt9b', 50, 0, NULL, 0, 0, NULL, false);
    `);

    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0023_subscription_notifications.sql", import.meta.url), "utf8"));
  });

  afterAll(async () => {
    await db.close();
  });

  it("1. enforces no historical backlog, single closest entered reminder on backfill, grandfathered daily credits, and global opt-out propagation", async () => {
    // Expired before Phase 9B -> zero notifications
    const histExp = await db.query(
      "SELECT milestone FROM public.subscription_notifications WHERE user_id = $1",
      [uExpiredBefore],
    );
    expect(histExp.rows).toHaveLength(0);

    // Legacy Monthly Pro (active) -> preserves 4000 daily_credits, schedules before_3d + before_24h + expired, NO historical 'activated'
    const legRows = await db.query<{ milestone: string; daily_credits: number; plan_name: string }>(
      "SELECT milestone, daily_credits, plan_name FROM public.subscription_notifications WHERE user_id = $1 ORDER BY remind_at",
      [uLegacyMonthly],
    );
    expect(legRows.rows.map((r) => r.milestone)).toEqual(["before_3d", "before_24h", "expired"]);
    expect(legRows.rows.every((r) => r.daily_credits === 4000 && r.plan_name === "Monthly Pro")).toBe(true);

    // Active within both 3d & 24h windows -> ONLY before_24h (most relevant) + expired (NOT before_3d, NOT activated)
    const winRows = await db.query<{ milestone: string }>(
      "SELECT milestone FROM public.subscription_notifications WHERE user_id = $1 ORDER BY remind_at",
      [uInsideWindow],
    );
    expect(winRows.rows.map((r) => r.milestone)).toEqual(["before_24h", "expired"]);

    // Global opt-out inherited
    const optPref = await db.query<{ subscription_notifications: boolean }>(
      "SELECT subscription_notifications FROM public.profiles WHERE id = $1",
      [uOptedOut],
    );
    expect(optPref.rows[0]!.subscription_notifications).toBe(false);
  });

  it("2. schedules exact Weekly, Monthly & Yearly cadence on activation, is idempotent on payment webhook retry, and cancels prior reminders on renewal or plan replacement", async () => {
    // Weekly Pro purchase
    await db.query("SELECT public.activate_subscription($1, 'Weekly Pro', 1500, 7, 'ntsub_w_1', 4950)", [uWeekly]);
    const wRows = await db.query<{ milestone: string; source_reference: string }>(
      "SELECT milestone, source_reference FROM public.subscription_notifications WHERE user_id = $1 ORDER BY remind_at",
      [uWeekly],
    );
    expect(wRows.rows.map((r) => r.milestone)).toEqual(["activated", "before_24h", "expired"]);

    // Monthly Pro purchase + webhook retry with identical reference
    await db.query("SELECT public.activate_subscription($1, 'Monthly Pro', 2500, 30, 'ntsub_m_1', 12950)", [uMonthly]);
    await expect(
      db.query("SELECT public.activate_subscription($1, 'Monthly Pro', 2500, 30, 'ntsub_m_1', 12950)", [uMonthly]),
    ).rejects.toThrow(/unique|duplicate/i);
    const mRows = await db.query<{ milestone: string; entitlement_id: string }>(
      "SELECT milestone, entitlement_id FROM public.subscription_notifications WHERE user_id = $1 ORDER BY remind_at",
      [uMonthly],
    );
    expect(mRows.rows.map((r) => r.milestone)).toEqual(["activated", "before_3d", "before_24h", "expired"]);

    // Yearly Pro purchase
    await db.query("SELECT public.activate_subscription($1, 'Yearly Pro', 4000, 365, 'ntsub_y_1', 79950)", [uYearly]);
    const yRows = await db.query<{ milestone: string }>(
      "SELECT milestone FROM public.subscription_notifications WHERE user_id = $1 ORDER BY remind_at",
      [uYearly],
    );
    expect(yRows.rows.map((r) => r.milestone)).toEqual(["activated", "before_7d", "before_24h", "expired"]);

    // Plan replacement (Weekly -> Monthly): prior un-sent Weekly advance/expired rows cancelled with superseded_by_renewal!
    const oldEnt = (
      await db.query<{ subscription_entitlement_id: string }>(
        "SELECT subscription_entitlement_id FROM public.profiles WHERE id = $1",
        [uWeekly],
      )
    ).rows[0]!.subscription_entitlement_id;

    await db.query("SELECT public.activate_subscription($1, 'Monthly Pro', 2500, 30, 'ntsub_w_upgrade', 12950)", [uWeekly]);
    const newEnt = (
      await db.query<{ subscription_entitlement_id: string; subscription_plan: string }>(
        "SELECT subscription_entitlement_id, subscription_plan FROM public.profiles WHERE id = $1",
        [uWeekly],
      )
    ).rows[0]!;
    expect(newEnt.subscription_entitlement_id).not.toBe(oldEnt);
    expect(newEnt.subscription_plan).toBe("Monthly Pro");

    const oldCancelled = await db.query<{ milestone: string; status: string; cancelled_reason: string | null }>(
      "SELECT milestone, status, cancelled_reason FROM public.subscription_notifications WHERE entitlement_id = $1 ORDER BY milestone",
      [oldEnt],
    );
    expect(oldCancelled.rows.length).toBe(3); // includes pending activated + before_24h + expired
    expect(oldCancelled.rows.every((r) => r.status === "cancelled" && r.cancelled_reason === "superseded_by_renewal")).toBe(true);

    const activeAfterReplace = await db.query<{ milestone: string }>(
      "SELECT milestone FROM public.subscription_notifications WHERE entitlement_id = $1 ORDER BY remind_at",
      [newEnt.subscription_entitlement_id],
    );
    expect(activeAfterReplace.rows.map((r) => r.milestone)).toEqual(["activated", "before_3d", "before_24h", "expired"]);
  });

  it("3. survives Phase 9A expiration cleanup occurring before notification dispatch and locks down client RPC/column privileges", async () => {
    // Force uLegacyMonthly to expire and run Phase 9A cleanup FIRST
    await db.query(
      "UPDATE public.profiles SET subscription_expires_at = now() - interval '1 minute' WHERE id = $1",
      [uLegacyMonthly],
    );
    const cleanup = await db.query<{ r: any }>("SELECT public.run_daily_subscription_refills(50) AS r");
    expect(cleanup.rows[0]!.r.expired_cleared).toBeGreaterThanOrEqual(1);

    const profAfter = await db.query<{
      subscription_plan: string | null;
      subscription_daily_credits: number;
      subscription_expires_at: string | null;
    }>(
      "SELECT subscription_plan, subscription_daily_credits, subscription_expires_at FROM public.profiles WHERE id = $1",
      [uLegacyMonthly],
    );
    expect(profAfter.rows[0]!.subscription_plan).toBeNull();
    expect(profAfter.rows[0]!.subscription_daily_credits).toBe(0);
    expect(profAfter.rows[0]!.subscription_expires_at).not.toBeNull();

    // Retained expired row in subscription_notifications STILL holds original Monthly Pro + 4000 CR!
    const retainedExp = await db.query<{ plan_name: string; daily_credits: number }>(
      "SELECT plan_name, daily_credits FROM public.subscription_notifications WHERE user_id = $1 AND milestone = 'expired'",
      [uLegacyMonthly],
    );
    expect(retainedExp.rows[0]).toEqual({ plan_name: "Monthly Pro", daily_credits: 4000 });

    // Lock-down: authenticated cannot forge subscription_entitlement_id, execute schedule RPC, or insert notifications
    const privs = await db.query<Record<string, boolean>>(`
      SELECT
        has_function_privilege('authenticated', 'public.schedule_subscription_notifications(uuid, uuid, text, integer, timestamptz, text, boolean, boolean)', 'EXECUTE') AS auth_sched,
        has_function_privilege('service_role', 'public.schedule_subscription_notifications(uuid, uuid, text, integer, timestamptz, text, boolean, boolean)', 'EXECUTE') AS svc_sched,
        has_table_privilege('authenticated', 'public.subscription_notifications', 'INSERT') AS auth_ins
    `);
    expect(privs.rows[0]).toEqual({ auth_sched: false, svc_sched: true, auth_ins: false });

    // Authenticated user can toggle their own subscription_notifications preference while entitlement_id stays guarded
    await db.exec("GRANT SELECT, UPDATE ON public.profiles TO authenticated");
    const origEnt = (
      await db.query<{ subscription_entitlement_id: string }>(
        "SELECT subscription_entitlement_id FROM public.profiles WHERE id = $1",
        [uMonthly],
      )
    ).rows[0]!.subscription_entitlement_id;
    await db.exec(`
      BEGIN;
      SET LOCAL ROLE authenticated;
      UPDATE public.profiles
        SET subscription_notifications = false,
            subscription_entitlement_id = '99999999-9999-4999-8999-999999999999'
        WHERE id = '${uMonthly}';
      COMMIT;
    `);
    const guarded = await db.query<{ subscription_notifications: boolean; subscription_entitlement_id: string }>(
      "SELECT subscription_notifications, subscription_entitlement_id FROM public.profiles WHERE id = $1",
      [uMonthly],
    );
    expect(guarded.rows[0]).toEqual({
      subscription_notifications: false,
      subscription_entitlement_id: origEnt,
    });

    // Duplicate notification insert for the same subscription_notification_id fails uniquely
    const notifTargetId = (
      await db.query<{ id: string }>(
        "SELECT id FROM public.subscription_notifications WHERE user_id = $1 AND milestone = 'expired' LIMIT 1",
        [uLegacyMonthly],
      )
    ).rows[0]!.id;
    await db.query(
      "INSERT INTO public.notifications (user_id, type, subscription_notification_id, title, body, url) VALUES ($1, 'subscription_expired', $2, 'T', 'B', '/wallet#subscription')",
      [uLegacyMonthly, notifTargetId],
    );
    await expect(
      db.query(
        "INSERT INTO public.notifications (user_id, type, subscription_notification_id, title, body, url) VALUES ($1, 'subscription_expired', $2, 'T2', 'B2', '/wallet#subscription')",
        [uLegacyMonthly, notifTargetId],
      ),
    ).rejects.toThrow(/uq_notifications_subscription_notification_id|duplicate key|unique/i);
  });
});

describe("Phase 9B: Dispatch safety, copy, payment safety, preferences, navigation & scheduler isolation", () => {
  const nowMs = Date.UTC(2026, 11, 13, 14, 0, 0);
  const ent1 = "11111111-1111-4111-8111-111111111111";
  const ent2 = "22222222-2222-4222-8222-222222222222";
  const u1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  it("4. checks cadence helpers, exact copy distinctions (wallet vs sub + grandfathered 4000 CR) & safe /wallet#subscription routing", () => {
    expect(getSubscriptionAdvanceReminderDays("Weekly Pro")).toEqual([1]);
    expect(getSubscriptionAdvanceReminderDays("Monthly Pro")).toEqual([3, 1]);
    expect(getSubscriptionAdvanceReminderDays("Yearly Pro")).toEqual([7, 1]);

    const legacyTomorrow = buildSubscriptionNotificationCopy({
      milestone: "before_24h",
      entitlementId: ent1,
      planName: "Monthly Pro",
      dailyCredits: 4000,
      expiresAtIso: new Date(nowMs + 24 * 3_600_000).toISOString(),
    });
    expect(legacyTomorrow.title).toContain("Monthly Pro expires tomorrow");
    expect(legacyTomorrow.body).toContain("4,000");
    expect(legacyTomorrow.body).toContain("permanent Wallet CR never expire");
    expect(legacyTomorrow.url).toBe(SUBSCRIPTION_NOTIFICATION_URL);

    const expiredCopy = buildSubscriptionNotificationCopy({
      milestone: "expired",
      entitlementId: ent1,
      planName: "Weekly Pro",
      dailyCredits: 1500,
      expiresAtIso: new Date(nowMs).toISOString(),
    });
    expect(expiredCopy.type).toBe("subscription_expired");
    expect(expiredCopy.body).toContain("expired");
    expect(expiredCopy.body).toContain("1,500");
    expect(expiredCopy.body).toContain("permanent Wallet CR never expire");

    const parsedDest = parseNotificationDestination(expiredCopy.url);
    expect(parsedDest).toEqual({
      to: "/wallet",
      hash: "subscription",
      href: "/wallet#subscription",
    });
  });

  it("5. deduplicates repeated/concurrent dispatches, supports multi-device push with 1 inbox record, and falls back to in-app when push is unavailable", async () => {
    const expIso = new Date(nowMs + 24 * 3_600_000).toISOString();
    const row: SubscriptionNotificationRow = {
      id: "sub-row-1",
      user_id: u1,
      entitlement_id: ent1,
      milestone: "before_24h",
      plan_name: "Monthly Pro",
      daily_credits: 2500,
      expires_at: expIso,
      source_reference: "ntsub_test_1",
      status: "pending",
      remind_at: new Date(nowMs - 60_000).toISOString(),
      processing_at: null,
      notified_at: null,
      push_sent_at: null,
      dismissed: false,
      retry_count: 0,
      next_retry_at: null,
      last_error: null,
      cancelled_reason: null,
      created_at: new Date(nowMs - 100_000).toISOString(),
      updated_at: new Date(nowMs - 100_000).toISOString(),
    };

    // Multi-device push (2 devices) still inserts ONLY 1 in-app notification record
    const { store, notifications } = createInMemoryStore({
      rows: [row],
      profiles: {
        [u1]: {
          id: u1,
          subscription_plan: "Monthly Pro",
          subscription_daily_credits: 2500,
          subscription_expires_at: expIso,
          subscription_entitlement_id: ent1,
          subscription_notifications: true,
        },
      },
      sendPush: async () => ({ sent: 2, failed: 0 }),
    });

    const [r1, r2] = await Promise.all([
      dispatchDueSubscriptionNotificationsWithStore(store, { nowMs }),
      dispatchDueSubscriptionNotificationsWithStore(store, { nowMs }),
    ]);
    expect(r1.sentRows + r2.sentRows).toBe(1);
    expect(r1.delivered + r2.delivered).toBe(2);
    expect(notifications).toHaveLength(1);

    // Repeat run after send produces 0
    const r3 = await dispatchDueSubscriptionNotificationsWithStore(store, { nowMs: nowMs + 60_000 });
    expect(r3.claimed).toBe(0);
    expect(notifications).toHaveLength(1);

    // Push unavailable (0 subscribed devices / push_not_configured) still delivers in-app inbox row cleanly!
    const fallbackStore = createInMemoryStore({
      rows: [{ ...row, id: "sub-row-fallback", milestone: "activated", remind_at: new Date(nowMs).toISOString() }],
      profiles: {
        [u1]: {
          id: u1,
          subscription_plan: "Monthly Pro",
          subscription_daily_credits: 2500,
          subscription_expires_at: expIso,
          subscription_entitlement_id: ent1,
          subscription_notifications: true,
        },
      },
      sendPush: async () => ({ sent: 0, failed: 0, totalSubscriptions: 0 } as any),
    });
    const fbRes = await dispatchDueSubscriptionNotificationsWithStore(fallbackStore.store, { nowMs });
    expect(fbRes).toMatchObject({ sentRows: 1, delivered: 0, failedRows: 0 });
    expect(fallbackStore.notifications).toHaveLength(1);
    expect(fallbackStore.notifications[0]!.url).toBe("/wallet#subscription");
  });

  it("6. cancels advance & expired notices when renewed/replaced or opted out, and respects exact expiry boundary", async () => {
    const rowExpIso = new Date(nowMs - 5_000).toISOString();
    const renewedExpIso = new Date(nowMs + 30 * 86_400_000).toISOString();

    // Case A: User renewed (`ent2` & extended expiry) -> old `expired` row MUST cancel!
    const renewedMock = createInMemoryStore({
      rows: [
        {
          id: "sub-old-exp",
          user_id: u1,
          entitlement_id: ent1,
          milestone: "expired",
          plan_name: "Weekly Pro",
          daily_credits: 1500,
          expires_at: rowExpIso,
          source_reference: null,
          status: "pending",
          remind_at: rowExpIso,
          processing_at: null,
          notified_at: null,
          push_sent_at: null,
          dismissed: false,
          retry_count: 0,
          next_retry_at: null,
          last_error: null,
          cancelled_reason: null,
          created_at: new Date(nowMs - 86_400_000).toISOString(),
          updated_at: new Date(nowMs - 86_400_000).toISOString(),
        },
      ],
      profiles: {
        [u1]: {
          id: u1,
          subscription_plan: "Monthly Pro",
          subscription_daily_credits: 2500,
          subscription_expires_at: renewedExpIso,
          subscription_entitlement_id: ent2,
          subscription_notifications: true,
        },
      },
    });
    const outA = await dispatchDueSubscriptionNotificationsWithStore(renewedMock.store, { nowMs });
    expect(outA).toMatchObject({ cancelledRows: 1, sentRows: 0 });
    expect(renewedMock.rows[0]!.cancelled_reason).toBe("superseded_by_renewal");
    expect(renewedMock.notifications).toHaveLength(0);

    // Case B: Preference disabled cancels cleanly & suppresses foreground chime
    const optedOutMock = createInMemoryStore({
      rows: [{ ...renewedMock.rows[0]!, id: "sub-opt-out", status: "pending", dismissed: false, cancelled_reason: null }],
      profiles: {
        [u1]: {
          id: u1,
          subscription_plan: null,
          subscription_daily_credits: 0,
          subscription_expires_at: rowExpIso,
          subscription_entitlement_id: ent1,
          subscription_notifications: false,
        },
      },
    });
    const outB = await dispatchDueSubscriptionNotificationsWithStore(optedOutMock.store, { nowMs });
    expect(outB).toMatchObject({ cancelledRows: 1, sentRows: 0 });
    expect(optedOutMock.rows[0]!.cancelled_reason).toBe("notifications_disabled");

    const seen = new Set<string>();
    const chimeSuppressed = collectFreshReminderNotifications(
      [
        {
          id: "n-sub-1",
          type: "subscription_expired",
          title: "Expired",
          body: "Renew",
          url: "/wallet#subscription",
          read_at: null,
          created_at: new Date(nowMs).toISOString(),
          subscription_notification_id: "sub-opt-out",
        },
      ],
      seen,
      false,
      () => true,
      { subscriptionNotifications: false },
    );
    expect(chimeSuppressed).toHaveLength(0);

    // Case C: Exact expiration boundary checks
    expect(
      evaluateSubscriptionNotificationEligibility({
        milestone: "expired",
        entitlementId: ent1,
        rowExpiresAtIso: new Date(nowMs + 1000).toISOString(),
        profile: {
          id: u1,
          subscription_plan: "Weekly Pro",
          subscription_daily_credits: 1500,
          subscription_expires_at: new Date(nowMs + 1000).toISOString(),
          subscription_entitlement_id: ent1,
          subscription_notifications: true,
        },
        nowMs,
      }),
    ).toEqual({ send: false, reason: "not_yet_due" });

    expect(
      evaluateSubscriptionNotificationEligibility({
        milestone: "before_24h",
        entitlementId: ent1,
        rowExpiresAtIso: new Date(nowMs).toISOString(),
        profile: {
          id: u1,
          subscription_plan: "Weekly Pro",
          subscription_daily_credits: 1500,
          subscription_expires_at: new Date(nowMs).toISOString(),
          subscription_entitlement_id: ent1,
          subscription_notifications: true,
        },
        nowMs,
      }),
    ).toEqual({ send: false, reason: "already_expired" });
  });

  it("7. pending/failed payments never credit or confirm, webhook retries do not duplicate activation notices, and maintenance + reminder endpoints remain independently fault-isolated", async () => {
    const rpcSpy = vi.fn();
    const notifySpy = vi.fn(async () => {});
    vi.resetModules();
    vi.doMock("@/integrations/supabase/client.server", () => ({
      supabaseAdmin: { rpc: rpcSpy },
    }));
    vi.doMock("@/lib/subscription-notifications.server", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/subscription-notifications.server")>();
      return { ...actual, notifyActivatedSubscriptionBestEffort: notifySpy };
    });

    const { creditFromTransaction: mockedCreditFromTransaction } = await import(
      "@/lib/payments/credit.server"
    );

    const pendingRes = await creditFromTransaction({
      status: "pending",
      rawStatus: "processing",
      reference: "ntsub_pending_only",
      amount: SUBSCRIPTION_PLANS.monthly.naira,
      currency: "NGN",
      metadata: { user_id: u1, plan: "monthly" },
    });
    expect(pendingRes).toEqual({ credited: false, reason: "processing" });
    expect(rpcSpy).not.toHaveBeenCalled();

    const failedRes = await creditFromTransaction({
      status: "failed",
      rawStatus: "failed",
      reference: "ntsub_failed_only",
      amount: SUBSCRIPTION_PLANS.monthly.naira,
      currency: "NGN",
      metadata: { user_id: u1, plan: "monthly" },
    });
    expect(failedRes).toEqual({ credited: false, reason: "failed" });
    expect(rpcSpy).not.toHaveBeenCalled();

    // First genuine confirmation calls activate_subscription & triggers best-effort activation notify
    rpcSpy.mockResolvedValueOnce({ error: null });
    const firstSuccess = await mockedCreditFromTransaction({
      status: "success",
      rawStatus: "success",
      reference: "ntsub_real_1",
      amount: SUBSCRIPTION_PLANS.monthly.naira,
      currency: "NGN",
      metadata: { user_id: u1, plan: "monthly" },
    });
    expect(firstSuccess).toMatchObject({ credited: true, plan: "Monthly Pro" });
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledWith(u1);

    // Webhook retry hitting unique constraint on reference still returns credited:true idempotently WITHOUT re-notifying
    rpcSpy.mockResolvedValueOnce({ error: { message: "duplicate key value violates unique constraint tx_subscription_reference_unique" } });
    const retrySuccess = await mockedCreditFromTransaction({
      status: "success",
      rawStatus: "success",
      reference: "ntsub_real_1",
      amount: SUBSCRIPTION_PLANS.monthly.naira,
      currency: "NGN",
      metadata: { user_id: u1, plan: "monthly" },
    });
    expect(retrySuccess).toMatchObject({ credited: true, plan: "Monthly Pro" });
    expect(notifySpy).toHaveBeenCalledTimes(1);

    vi.doUnmock("@/integrations/supabase/client.server");
    vi.doUnmock("@/lib/subscription-notifications.server");

    // Refills & Reconcile failing does NOT stop Subscription Notifications in maintenance.server.ts
    const maintRes = await handleMaintenanceRunRequest(
      new Request("https://njikotrade.com/api/public/maintenance/run", {
        method: "POST",
        headers: { "x-dispatch-secret": "sec-9b" },
      }),
      {
        expectedSecret: () => "sec-9b",
        runDailySubscriptionRefills: async () => {
          throw new Error("refill_down");
        },
        reconcileStaleScanJobs: async () => ({
          skipped_busy: false,
          scanned: 0,
          recovered_completed: 0,
          refunded: 0,
          skipped: 0,
        }),
        dispatchSubscriptionNotifications: async () => ({
          claimed: 3,
          delivered: 2,
          sentRows: 3,
          cancelledRows: 0,
          failedRows: 0,
        }),
        logger: { info: vi.fn(), error: vi.fn() },
      },
    );
    expect(maintRes.status).toBe(200);
    expect(await maintRes.json()).toEqual({
      ok: false,
      task: "all",
      refills: { error: "refill_down" },
      reconcile: { skipped_busy: false, scanned: 0, recovered_completed: 0, refunded: 0, skipped: 0 },
      subscriptionNotifications: {
        claimed: 3,
        delivered: 2,
        sentRows: 3,
        cancelledRows: 0,
        failedRows: 0,
      },
    });

    // Reminder dispatch remains 100% unaffected
    const remRes = await handlePushDispatchRequest(
      new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
        method: "POST",
        headers: { "x-dispatch-secret": "sec-9b" },
      }),
      {
        expectedSecret: () => "sec-9b",
        dispatchDueScanAlerts: async () => ({
          claimed: 1,
          delivered: 1,
          sentRows: 1,
          cancelledRows: 0,
          failedRows: 0,
        }),
      },
    );
    expect(remRes.status).toBe(200);
    expect(await remRes.json()).toMatchObject({ scope: "reminders", processed: 1, delivered: 1 });
  });
});
