import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCommunityOutcomeNotificationCopy,
  communityOutcomePostUrl,
  computeCommunityOutcomeCadence,
  computeNextFollowUpIso,
  DAY_MS,
  evaluateCommunityOutcomeEligibility,
  HOUR_MS,
  MAX_AUTO_COMMUNITY_CYCLES,
  MAX_FOLLOW_UP_GAP_MS,
  type CommunityTradeEligibilityInput,
} from "@/lib/community-outcome-reminders";
import {
  createSupabaseCommunityOutcomeStore,
  dispatchDueCommunityOutcomeRemindersWithStore,
  type CommunityOutcomeReminderRow,
  type CommunityOutcomeStore,
} from "@/lib/community-outcome-reminders.server";
import { parseNotificationDestination } from "@/lib/notification-links";
import { handlePushDispatchRequest } from "@/lib/push-dispatch.server";
import {
  MAX_REMINDER_RETRIES,
  REMINDER_LEASE_MS,
  RETRY_BACKOFF_MS,
} from "@/lib/scan-reminders.server";
import type { Creator, FeedTrade } from "@/lib/feed";

const { forceAppShellNotifOpen, currentSession, mockNotifications } = vi.hoisted(() => ({
  forceAppShellNotifOpen: { value: false },
  currentSession: {
    value: { user: { id: "creator-1" } } as { user: { id: string } } | null,
  },
  mockNotifications: {
    value: [] as Array<{
      id: string;
      type: string;
      title: string;
      body: string;
      url: string;
      read_at: string | null;
      created_at: string;
    }>,
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    default: actual,
    useState: ((init: unknown) => {
      if (forceAppShellNotifOpen.value && init === false) {
        return actual.useState(true);
      }
      return actual.useState(init);
    }) as typeof actual.useState,
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: "/" } }),
  Link: ({
    children,
    to,
    search,
    hash,
    ...rest
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
    hash?: string;
    [key: string]: unknown;
  }) => {
    const qs =
      search && Object.keys(search).length > 0
        ? `?${new URLSearchParams(search).toString()}`
        : "";
    const hashSuffix = hash ? `#${hash}` : "";
    const href = `${to}${qs}${hashSuffix}`;
    return React.createElement(
      "a",
      {
        href,
        "data-to": to,
        "data-search": search ? JSON.stringify(search) : undefined,
        "data-hash": hash ?? undefined,
        className: typeof rest.className === "string" ? rest.className : undefined,
      },
      children,
    );
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useMutation: (opts: { mutationFn: (vars: unknown) => Promise<unknown> }) => ({
    mutate: (vars: unknown) => opts?.mutationFn?.(vars),
    mutateAsync: opts?.mutationFn,
    isPending: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), refetchQueries: vi.fn() }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: vi.fn(), auth: { getSession: vi.fn() } },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => currentSession.value,
  useMyProfile: () => ({
    data: {
      id: "creator-1",
      credits: 250,
      account_size: 10000,
      risk_per_trade_pct: 1,
      account_currency: "USD",
    },
  }),
}));

vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual,
    useNotifications: () => ({ data: mockNotifications.value }),
    useMarkNotificationsRead: () => ({ mutate: vi.fn() }),
  };
});

vi.mock("@/components/ActiveWatches", () => ({
  ActiveWatches: () => null,
  useActiveWatches: () => ({ data: [] }),
  useWatchDueChime: () => undefined,
}));
vi.mock("@/components/PushPrompt", () => ({ PushPrompt: () => null }));
vi.mock("@/components/OnboardingTour", () => ({ OnboardingTour: () => null }));
vi.mock("@/lib/bonus", () => ({ useSignupBonusClaim: () => undefined }));
vi.mock("@/lib/referral", () => ({ useReferralAttach: () => undefined }));
vi.mock("@/components/FreeTrialBanner", () => ({
  FreeTrialPill: () => null,
  FreeTrialBanner: () => null,
}));
vi.mock("@/lib/tutorials", () => ({ useUnreadVideoCount: () => 0 }));
vi.mock("@/lib/alert-sound", () => ({ primeAlertSound: vi.fn() }));
vi.mock("@/lib/follow", () => ({
  useFollowMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/social", () => ({
  useLikeMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/ads", () => ({
  useAdNetworks: () => ({ data: [] }),
  usePostAdUnlockStatus: () => ({ data: { used: 0, limit: 3, remaining: 3 } }),
  useClaimPostAdUnlock: () => ({ mutateAsync: vi.fn(), isPending: false }),
  playRewardedAd: vi.fn(),
}));
vi.mock("@/lib/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/feed")>();
  return {
    ...actual,
    useMyLikes: () => ({ data: new Set<string>() }),
  };
});
vi.mock("@/components/CreatorLink", () => ({
  CreatorLink: ({ children }: { children: React.ReactNode }) =>
    React.createElement("span", null, children),
}));
vi.mock("@/components/CommentsSheet", () => ({ CommentsSheet: () => null }));
vi.mock("@/components/ShareSheet", () => ({ ShareSheet: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { AppShell } from "@/components/AppShell";
import { TradeCard } from "@/components/TradeCard";

const USER_1 = "11111111-1111-4111-8111-111111111111";
const USER_2 = "22222222-2222-4222-8222-222222222222";
const USER_OPT_OUT = "33333333-3333-4333-8333-333333333333";
const USER_GLOBAL_OPT_OUT = "44444444-4444-4444-8444-444444444444";

const TRADE_SHARED_INSERT = "aaaa1111-1111-4111-8111-111111111111";
const TRADE_PRIVATE_THEN_SHARED = "aaaa2222-2222-4222-8222-222222222222";
const TRADE_PRIVATE_ONLY = "aaaa3333-3333-4333-8333-333333333333";
const TRADE_WAIT = "aaaa4444-4444-4444-8444-444444444444";
const TRADE_CONDITIONAL = "aaaa5555-5555-4555-8555-555555555555";
const TRADE_CANCEL_MATRIX = "aaaa6666-6666-4666-8666-666666666666";
const TRADE_UNPUBLISH = "aaaa7777-7777-4777-8777-777777777777";
const TRADE_INVALIDATE = "aaaa8888-8888-4888-8888-888888888888";
const TRADE_DELETE_CASCADE = "aaaa9999-9999-4999-8999-999999999999";
const TRADE_OPT_OUT_1 = "aaab1111-1111-4111-8111-111111111111";
const TRADE_OPT_OUT_2 = "aaab2222-2222-4222-8222-222222222222";
const TRADE_GLOBAL_OPT_OUT = "aaab3333-3333-4333-8333-333333333333";
const TRADE_FAILED_NOTIFIED = "aaab4444-4444-4444-8444-444444444444";

describe("A. 0019_community_outcome_reminders.sql PGlite trigger, constraints & cascading", () => {
  const db = new PGlite();

  beforeAll(async () => {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
        auto_scan_reminders boolean NOT NULL DEFAULT true
      );

      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        pair text NOT NULL,
        trade_type text NOT NULL DEFAULT 'Single',
        timeframe text,
        shared boolean NOT NULL DEFAULT false,
        unpublished_at timestamptz,
        settled_at timestamptz,
        user_outcome text,
        invalidation_triggered boolean DEFAULT false,
        status text NOT NULL DEFAULT 'graded',
        trade_bias text,
        execution_state text DEFAULT 'OPEN',
        execution_updated_at timestamptz,
        likes_count integer NOT NULL DEFAULT 0,
        comments_count integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        type text NOT NULL,
        trade_id uuid REFERENCES public.trades(id) ON DELETE CASCADE,
        title text NOT NULL,
        body text NOT NULL,
        url text NOT NULL,
        read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT SELECT ON public.profiles, public.trades, public.notifications TO authenticated;

      INSERT INTO auth.users (id) VALUES ('${USER_1}'), ('${USER_2}'), ('${USER_OPT_OUT}'), ('${USER_GLOBAL_OPT_OUT}');
      INSERT INTO public.profiles (id, auto_scan_reminders) VALUES
        ('${USER_1}', true),
        ('${USER_2}', true),
        ('${USER_OPT_OUT}', true),
        ('${USER_GLOBAL_OPT_OUT}', false);
    `);

    await db.exec(
      readFileSync(
        new URL("../../../drizzle/migrations/0019_community_outcome_reminders.sql", import.meta.url),
        "utf8",
      ),
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("auto-creates Cycle 1 initial_open reminder on shared actionable insert and shared=false->true update", async () => {
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'XAUUSD', 'Scalp', '15m', true, 'graded', 'BUY')`,
      [TRADE_SHARED_INSERT, USER_1],
    );

    const r1 = await db.query<{
      cycle_number: number;
      reminder_stage: string;
      status: string;
      dismissed: boolean;
      delay_hours: number;
    }>(
      `SELECT cycle_number, reminder_stage, status, dismissed,
              ROUND(EXTRACT(EPOCH FROM (remind_at - created_at)) / 3600.0)::int AS delay_hours
       FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );
    expect(r1.rows).toEqual([
      {
        cycle_number: 1,
        reminder_stage: "initial_open",
        status: "pending",
        dismissed: false,
        delay_hours: 2,
      },
    ]);

    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'EURUSD', 'Swing', 'H4', false, 'graded', 'SELL')`,
      [TRADE_PRIVATE_THEN_SHARED, USER_1],
    );

    const beforeShare = await db.query(
      `SELECT id FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_PRIVATE_THEN_SHARED],
    );
    expect(beforeShare.rows).toHaveLength(0);

    await db.query(`UPDATE public.trades SET shared = true WHERE id = $1::uuid`, [
      TRADE_PRIVATE_THEN_SHARED,
    ]);

    const afterShare = await db.query<{
      cycle_number: number;
      reminder_stage: string;
      status: string;
      delay_hours: number;
    }>(
      `SELECT cycle_number, reminder_stage, status,
              ROUND(EXTRACT(EPOCH FROM (remind_at - created_at)) / 3600.0)::int AS delay_hours
       FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_PRIVATE_THEN_SHARED],
    );
    expect(afterShare.rows).toEqual([
      {
        cycle_number: 1,
        reminder_stage: "initial_open",
        status: "pending",
        delay_hours: 12,
      },
    ]);
  });

  it("does NOT create reminders for private trades or WAIT / CONDITIONAL trades", async () => {
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES
         ($1::uuid, $4::uuid, 'GBPUSD', 'Single', 'H1', false, 'graded', 'BUY'),
         ($2::uuid, $4::uuid, 'USDJPY', 'Single', 'H1', true, 'graded', 'WAIT'),
         ($3::uuid, $4::uuid, 'BTCUSD', 'Swing', '4h', true, 'graded', 'CONDITIONAL')`,
      [TRADE_PRIVATE_ONLY, TRADE_WAIT, TRADE_CONDITIONAL, USER_1],
    );

    const rows = await db.query(
      `SELECT trade_id FROM public.community_outcome_reminders WHERE trade_id IN ($1::uuid, $2::uuid, $3::uuid)`,
      [TRADE_PRIVATE_ONLY, TRADE_WAIT, TRADE_CONDITIONAL],
    );
    expect(rows.rows).toHaveLength(0);
  });

  it("does NOT create or alter reminders on unrelated updates like likes_count or comments_count", async () => {
    const before = await db.query<{
      id: string;
      reminder_stage: string;
      remind_at: string;
      updated_at: string;
    }>(
      `SELECT id, reminder_stage, remind_at::text, updated_at::text
       FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );

    await db.query(
      `UPDATE public.trades SET likes_count = likes_count + 5, comments_count = comments_count + 3 WHERE id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );

    const after = await db.query<{
      id: string;
      reminder_stage: string;
      remind_at: string;
      updated_at: string;
    }>(
      `SELECT id, reminder_stage, remind_at::text, updated_at::text
       FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it("reschedules IN_TRADE -> stage='in_trade' with followUpDelay and OPEN -> stage='still_running'", async () => {
    const t0 = await db.query<{ remind_at: string }>(
      `SELECT remind_at::text FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );

    // Creator selects IN_TRADE (Scalp followUpDelay = 4h)
    await db.query(
      `UPDATE public.trades
       SET execution_state = 'IN_TRADE', execution_updated_at = now() + interval '1 second'
       WHERE id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );

    const inTradeRow = await db.query<{
      cycle_number: number;
      reminder_stage: string;
      status: string;
      remind_at: string;
      followup_hours: number;
    }>(
      `SELECT cycle_number, reminder_stage, status, remind_at::text,
              ROUND(EXTRACT(EPOCH FROM (remind_at - updated_at)) / 3600.0)::int AS followup_hours
       FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_SHARED_INSERT],
    );
    expect(inTradeRow.rows).toHaveLength(1);
    expect(inTradeRow.rows[0].cycle_number).toBe(1);
    expect(inTradeRow.rows[0].reminder_stage).toBe("in_trade");
    expect(inTradeRow.rows[0].status).toBe("pending");
    expect(inTradeRow.rows[0].followup_hours).toBe(4);
    expect(inTradeRow.rows[0].remind_at).not.toBe(t0.rows[0].remind_at);

    // Creator selects OPEN ("STILL RUNNING", updating execution_updated_at) on Swing trade -> stage='still_running' (24h)
    await db.query(
      `UPDATE public.trades
       SET execution_state = 'OPEN', execution_updated_at = now() + interval '2 seconds'
       WHERE id = $1::uuid`,
      [TRADE_PRIVATE_THEN_SHARED],
    );

    const stillRunningRow = await db.query<{
      cycle_number: number;
      reminder_stage: string;
      status: string;
      followup_hours: number;
    }>(
      `SELECT cycle_number, reminder_stage, status,
              ROUND(EXTRACT(EPOCH FROM (remind_at - updated_at)) / 3600.0)::int AS followup_hours
       FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_PRIVATE_THEN_SHARED],
    );
    expect(stillRunningRow.rows).toEqual([
      {
        cycle_number: 1,
        reminder_stage: "still_running",
        status: "pending",
        followup_hours: 24,
      },
    ]);
  });

  it("immediately cancels active reminders on WIN/LOSS/BE/VOID, unpublish, or invalidation, and cascades on DELETE", async () => {
    for (const outcome of ["WIN", "LOSS", "BE", "VOID"] as const) {
      await db.query(
        `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
         VALUES ($1::uuid, $2::uuid, 'GBPUSD', 'Single', 'H1', true, 'graded', 'BUY')`,
        [TRADE_CANCEL_MATRIX, USER_1],
      );
      await db.query(
        `UPDATE public.trades
         SET status = $2, user_outcome = $2, settled_at = now()
         WHERE id = $1::uuid`,
        [TRADE_CANCEL_MATRIX, outcome],
      );
      const res = await db.query<{ status: string; dismissed: boolean; cancelled_reason: string }>(
        `SELECT status, dismissed, cancelled_reason FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
        [TRADE_CANCEL_MATRIX],
      );
      expect(res.rows[0]).toEqual({
        status: "cancelled",
        dismissed: true,
        cancelled_reason: "outcome_finalized",
      });
      await db.query(`DELETE FROM public.trades WHERE id = $1::uuid`, [TRADE_CANCEL_MATRIX]);
    }

    // Unpublish (shared=false, unpublished_at set)
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'USDCHF', 'Single', 'H1', true, 'graded', 'SELL')`,
      [TRADE_UNPUBLISH, USER_1],
    );
    await db.query(
      `UPDATE public.trades SET shared = false, unpublished_at = now() WHERE id = $1::uuid`,
      [TRADE_UNPUBLISH],
    );
    const unpub = await db.query<{ status: string; dismissed: boolean; cancelled_reason: string }>(
      `SELECT status, dismissed, cancelled_reason FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_UNPUBLISH],
    );
    expect(unpub.rows[0]).toEqual({
      status: "cancelled",
      dismissed: true,
      cancelled_reason: "unpublished",
    });

    // Invalidation
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'AUDUSD', 'Single', 'H1', true, 'graded', 'BUY')`,
      [TRADE_INVALIDATE, USER_1],
    );
    await db.query(
      `UPDATE public.trades SET invalidation_triggered = true WHERE id = $1::uuid`,
      [TRADE_INVALIDATE],
    );
    const inv = await db.query<{ status: string; dismissed: boolean; cancelled_reason: string }>(
      `SELECT status, dismissed, cancelled_reason FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_INVALIDATE],
    );
    expect(inv.rows[0]).toEqual({
      status: "cancelled",
      dismissed: true,
      cancelled_reason: "setup_invalidated",
    });

    // Trade delete cascades reminder deletion
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'NZDUSD', 'Single', 'H1', true, 'graded', 'BUY')`,
      [TRADE_DELETE_CASCADE, USER_1],
    );
    const beforeDel = await db.query(
      `SELECT id FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_DELETE_CASCADE],
    );
    expect(beforeDel.rows).toHaveLength(1);
    await db.query(`DELETE FROM public.trades WHERE id = $1::uuid`, [TRADE_DELETE_CASCADE]);
    const afterDel = await db.query(
      `SELECT id FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_DELETE_CASCADE],
    );
    expect(afterDel.rows).toHaveLength(0);
  });

  it("enforces uniqueness on (trade_id, cycle_number), active reminders per trade, and notification community_reminder_id", async () => {
    const existing = await db.query<{ id: string }>(
      `SELECT id FROM public.community_outcome_reminders WHERE trade_id = $1::uuid AND cycle_number = 1`,
      [TRADE_SHARED_INSERT],
    );
    const reminderId = existing.rows[0].id;

    // Duplicate (trade_id, cycle_number)
    await expect(
      db.query(
        `INSERT INTO public.community_outcome_reminders (
           trade_id, user_id, pair, cycle_number, reminder_stage, status, remind_at
         ) VALUES ($1::uuid, $2::uuid, 'XAUUSD', 1, 'follow_up', 'pending', now() + interval '1 hour')`,
        [TRADE_SHARED_INSERT, USER_1],
      ),
    ).rejects.toThrow(/uq_community_reminders_trade_cycle|duplicate key|unique/i);

    // Duplicate active reminder for the same trade (different cycle_number, still pending/dismissed=false)
    await expect(
      db.query(
        `INSERT INTO public.community_outcome_reminders (
           trade_id, user_id, pair, cycle_number, reminder_stage, status, remind_at
         ) VALUES ($1::uuid, $2::uuid, 'XAUUSD', 2, 'follow_up', 'pending', now() + interval '2 hour')`,
        [TRADE_SHARED_INSERT, USER_1],
      ),
    ).rejects.toThrow(/uq_community_reminders_active_trade|duplicate key|unique/i);

    // Duplicate inbox notification for the same community_reminder_id
    await db.query(
      `INSERT INTO public.notifications (user_id, type, trade_id, community_reminder_id, title, body, url)
       VALUES ($1::uuid, 'community_outcome_reminder', $2::uuid, $3::uuid, 'Title', 'Body', '/?trade=' || $2 || '#trade-' || $2)`,
      [USER_1, TRADE_SHARED_INSERT, reminderId],
    );
    await expect(
      db.query(
        `INSERT INTO public.notifications (user_id, type, trade_id, community_reminder_id, title, body, url)
         VALUES ($1::uuid, 'community_outcome_reminder', $2::uuid, $3::uuid, 'Title 2', 'Body 2', '/?trade=' || $2 || '#trade-' || $2)`,
        [USER_1, TRADE_SHARED_INSERT, reminderId],
      ),
    ).rejects.toThrow(/uq_notifications_community_reminder_id|duplicate key|unique/i);
  });

  it("respects profiles.community_outcome_reminders = false by skipping creation and cancelling existing reminders", async () => {
    await db.query(
      `UPDATE public.profiles SET community_outcome_reminders = false WHERE id = $1::uuid`,
      [USER_OPT_OUT],
    );
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'EURJPY', 'Single', 'H1', true, 'graded', 'BUY')`,
      [TRADE_OPT_OUT_1, USER_OPT_OUT],
    );
    const createdWhenOff = await db.query(
      `SELECT id FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_OPT_OUT_1],
    );
    expect(createdWhenOff.rows).toHaveLength(0);

    // Enable, create trade with active reminder, disable pref, then refresh execution state -> cancels active reminder
    await db.query(
      `UPDATE public.profiles SET community_outcome_reminders = true WHERE id = $1::uuid`,
      [USER_OPT_OUT],
    );
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'GBPJPY', 'Single', 'H1', true, 'graded', 'SELL')`,
      [TRADE_OPT_OUT_2, USER_OPT_OUT],
    );
    const activeBefore = await db.query<{ status: string }>(
      `SELECT status FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_OPT_OUT_2],
    );
    expect(activeBefore.rows).toEqual([{ status: "pending" }]);

    await db.query(
      `UPDATE public.profiles SET community_outcome_reminders = false WHERE id = $1::uuid`,
      [USER_OPT_OUT],
    );
    await db.query(
      `UPDATE public.trades SET execution_state = 'IN_TRADE', execution_updated_at = now() WHERE id = $1::uuid`,
      [TRADE_OPT_OUT_2],
    );
    const afterOptOut = await db.query<{ status: string; dismissed: boolean; cancelled_reason: string }>(
      `SELECT status, dismissed, cancelled_reason FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_OPT_OUT_2],
    );
    expect(afterOptOut.rows).toEqual([
      { status: "cancelled", dismissed: true, cancelled_reason: "notifications_disabled" },
    ]);
  });

  it("Safeguard A: terminal failed rows with notified_at set do not block follow-up cycles via uq_community_reminders_active_trade", async () => {
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'USDCAD', 'Single', 'H1', true, 'graded', 'BUY')`,
      [TRADE_FAILED_NOTIFIED, USER_1],
    );
    await db.query(
      `UPDATE public.community_outcome_reminders
       SET status = 'failed', dismissed = false, notified_at = now(), last_error = 'permanent_push_failure'
       WHERE trade_id = $1::uuid AND cycle_number = 1`,
      [TRADE_FAILED_NOTIFIED],
    );

    await db.query(
      `INSERT INTO public.community_outcome_reminders (
         trade_id, user_id, pair, trade_type, timeframe, cycle_number, reminder_stage, status, remind_at
       ) VALUES ($1::uuid, $2::uuid, 'USDCAD', 'Single', 'H1', 2, 'follow_up', 'pending', now() + interval '4 hour')`,
      [TRADE_FAILED_NOTIFIED, USER_1],
    );

    const rows = await db.query<{ cycle_number: number; status: string }>(
      `SELECT cycle_number, status FROM public.community_outcome_reminders WHERE trade_id = $1::uuid ORDER BY cycle_number`,
      [TRADE_FAILED_NOTIFIED],
    );
    expect(rows.rows).toEqual([
      { cycle_number: 1, status: "failed" },
      { cycle_number: 2, status: "pending" },
    ]);
  });

  it("Safeguard B: backfills community_outcome_reminders=false for global auto_scan_reminders=false and enforces opt-out in trigger", async () => {
    const prof = await db.query<{
      community_outcome_reminders: boolean;
      auto_scan_reminders: boolean;
    }>(
      `SELECT community_outcome_reminders, auto_scan_reminders FROM public.profiles WHERE id = $1::uuid`,
      [USER_GLOBAL_OPT_OUT],
    );
    expect(prof.rows).toEqual([
      { community_outcome_reminders: false, auto_scan_reminders: false },
    ]);

    // Even if community_outcome_reminders is true while auto_scan_reminders stays false, trigger stays opted out
    await db.query(
      `UPDATE public.profiles SET community_outcome_reminders = true WHERE id = $1::uuid`,
      [USER_GLOBAL_OPT_OUT],
    );
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, trade_type, timeframe, shared, status, trade_bias)
       VALUES ($1::uuid, $2::uuid, 'AUDUSD', 'Single', 'H1', true, 'graded', 'BUY')`,
      [TRADE_GLOBAL_OPT_OUT, USER_GLOBAL_OPT_OUT],
    );
    const created = await db.query(
      `SELECT id FROM public.community_outcome_reminders WHERE trade_id = $1::uuid`,
      [TRADE_GLOBAL_OPT_OUT],
    );
    expect(created.rows).toHaveLength(0);
  });

  it("Safeguard B runtime store treats auto_scan_reminders=false as opted out even when community_outcome_reminders=true", async () => {
    const mockClient = {
      from: (table: string) => ({
        select: () => ({
          in: async () => {
            expect(table).toBe("profiles");
            return {
              data: [
                { id: "u-global-off", community_outcome_reminders: true, auto_scan_reminders: false },
                { id: "u-comm-off", community_outcome_reminders: false, auto_scan_reminders: true },
                { id: "u-both-on", community_outcome_reminders: true, auto_scan_reminders: true },
              ],
              error: null,
            };
          },
        }),
      }),
    };
    const store = createSupabaseCommunityOutcomeStore(mockClient);
    const prefs = await store.loadCreatorPrefsByUserId(["u-global-off", "u-comm-off", "u-both-on"]);
    expect(prefs).toEqual({
      "u-global-off": false,
      "u-comm-off": false,
      "u-both-on": true,
    });
  });
});

describe("B. Pure helpers (community-outcome-reminders.ts & notification-links.ts)", () => {
  it("computes cadence and exponential follow-up backoff capped at 72h across Scalp/Single/Swing/Position", () => {
    expect(computeCommunityOutcomeCadence("Scalp", "H1")).toEqual({
      bucket: "scalp",
      initialDelayMs: 2 * HOUR_MS,
      followUpDelayMs: 4 * HOUR_MS,
      maxTradeAgeMs: 14 * DAY_MS,
    });
    expect(computeCommunityOutcomeCadence("Single", "H1")).toEqual({
      bucket: "single",
      initialDelayMs: 4 * HOUR_MS,
      followUpDelayMs: 8 * HOUR_MS,
      maxTradeAgeMs: 14 * DAY_MS,
    });
    expect(computeCommunityOutcomeCadence("Swing", "H1")).toEqual({
      bucket: "swing",
      initialDelayMs: 12 * HOUR_MS,
      followUpDelayMs: 24 * HOUR_MS,
      maxTradeAgeMs: 30 * DAY_MS,
    });
    expect(computeCommunityOutcomeCadence("Position", "H1")).toEqual({
      bucket: "position",
      initialDelayMs: 24 * HOUR_MS,
      followUpDelayMs: 48 * HOUR_MS,
      maxTradeAgeMs: 30 * DAY_MS,
    });

    // Timeframe fallback when tradeType is omitted/custom
    expect(computeCommunityOutcomeCadence(null, "15m").bucket).toBe("scalp");
    expect(computeCommunityOutcomeCadence(null, "4h").bucket).toBe("swing");
    expect(computeCommunityOutcomeCadence(null, "1w").bucket).toBe("position");

    const nowMs = Date.parse("2026-12-12T00:00:00.000Z");
    // Scalp: 4h -> 8h -> 16h
    expect(Date.parse(computeNextFollowUpIso("Scalp", "15m", 1, nowMs)) - nowMs).toBe(4 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Scalp", "15m", 2, nowMs)) - nowMs).toBe(8 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Scalp", "15m", 3, nowMs)) - nowMs).toBe(16 * HOUR_MS);

    // Single: 8h -> 16h -> 32h
    expect(Date.parse(computeNextFollowUpIso("Single", "1h", 1, nowMs)) - nowMs).toBe(8 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Single", "1h", 2, nowMs)) - nowMs).toBe(16 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Single", "1h", 3, nowMs)) - nowMs).toBe(32 * HOUR_MS);

    // Swing: 24h -> 48h -> capped at 72h (would be 96h)
    expect(Date.parse(computeNextFollowUpIso("Swing", "4h", 1, nowMs)) - nowMs).toBe(24 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Swing", "4h", 2, nowMs)) - nowMs).toBe(48 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Swing", "4h", 3, nowMs)) - nowMs).toBe(MAX_FOLLOW_UP_GAP_MS);

    // Position: 48h -> capped at 72h -> capped at 72h
    expect(Date.parse(computeNextFollowUpIso("Position", "1w", 1, nowMs)) - nowMs).toBe(48 * HOUR_MS);
    expect(Date.parse(computeNextFollowUpIso("Position", "1w", 2, nowMs)) - nowMs).toBe(MAX_FOLLOW_UP_GAP_MS);
    expect(Date.parse(computeNextFollowUpIso("Position", "1w", 3, nowMs)) - nowMs).toBe(MAX_FOLLOW_UP_GAP_MS);
  });

  it("evaluates eligibility across owner mismatch, unpublished, finalized, invalidated, expired age, and disabled prefs", () => {
    const nowMs = Date.parse("2026-12-12T12:00:00.000Z");
    const baseTrade: CommunityTradeEligibilityInput = {
      id: "t-1",
      user_id: "creator-1",
      shared: true,
      unpublished_at: null,
      pair: "XAUUSD",
      trade_type: "Single",
      timeframe: "H1",
      status: "graded",
      execution_state: "OPEN",
      user_outcome: null,
      settled_at: null,
      invalidation_triggered: false,
      trade_bias: "BUY",
      created_at: "2026-12-12T06:00:00.000Z",
    };

    expect(evaluateCommunityOutcomeEligibility(baseTrade, "creator-1", true, nowMs)).toEqual({
      eligible: true,
    });
    expect(evaluateCommunityOutcomeEligibility(null, "creator-1", true, nowMs)).toEqual({
      eligible: false,
      reason: "trade_missing",
    });
    expect(evaluateCommunityOutcomeEligibility(baseTrade, "other-user", true, nowMs)).toEqual({
      eligible: false,
      reason: "owner_mismatch",
    });
    expect(
      evaluateCommunityOutcomeEligibility({ ...baseTrade, shared: false }, "creator-1", true, nowMs),
    ).toEqual({ eligible: false, reason: "unpublished" });
    expect(
      evaluateCommunityOutcomeEligibility(
        { ...baseTrade, unpublished_at: "2026-12-12T08:00:00.000Z" },
        "creator-1",
        true,
        nowMs,
      ),
    ).toEqual({ eligible: false, reason: "unpublished" });
    expect(
      evaluateCommunityOutcomeEligibility(
        { ...baseTrade, user_outcome: "WIN" },
        "creator-1",
        true,
        nowMs,
      ),
    ).toEqual({ eligible: false, reason: "outcome_finalized" });
    expect(
      evaluateCommunityOutcomeEligibility(
        { ...baseTrade, settled_at: "2026-12-12T08:00:00.000Z" },
        "creator-1",
        true,
        nowMs,
      ),
    ).toEqual({ eligible: false, reason: "outcome_finalized" });
    expect(
      evaluateCommunityOutcomeEligibility({ ...baseTrade, status: "VOID" }, "creator-1", true, nowMs),
    ).toEqual({ eligible: false, reason: "trade_closed" });
    expect(
      evaluateCommunityOutcomeEligibility(
        { ...baseTrade, invalidation_triggered: true },
        "creator-1",
        true,
        nowMs,
      ),
    ).toEqual({ eligible: false, reason: "setup_invalidated" });
    expect(
      evaluateCommunityOutcomeEligibility(
        { ...baseTrade, trade_bias: "CONDITIONAL" },
        "creator-1",
        true,
        nowMs,
      ),
    ).toEqual({ eligible: false, reason: "not_actionable" });
    expect(
      evaluateCommunityOutcomeEligibility(
        { ...baseTrade, created_at: new Date(nowMs - 15 * DAY_MS).toISOString() },
        "creator-1",
        true,
        nowMs,
      ),
    ).toEqual({ eligible: false, reason: "trade_expired" });
    expect(evaluateCommunityOutcomeEligibility(baseTrade, "creator-1", false, nowMs)).toEqual({
      eligible: false,
      reason: "notifications_disabled",
    });
  });

  it("parses safe internal notification destinations and rejects external or protocol-relative URLs", () => {
    const tradeId = "11111111-1111-4111-8111-111111111111";
    expect(parseNotificationDestination("/")).toEqual({ to: "/", href: "/" });
    expect(parseNotificationDestination("/scan")).toEqual({ to: "/scan", href: "/scan" });
    expect(parseNotificationDestination("/learn?topic=rr")).toEqual({
      to: "/learn",
      search: { topic: "rr" },
      href: "/learn?topic=rr",
    });

    const tradeUrl = communityOutcomePostUrl(tradeId);
    expect(tradeUrl).toBe(`/?trade=${tradeId}#trade-${tradeId}`);
    expect(parseNotificationDestination(tradeUrl)).toEqual({
      to: "/",
      search: { trade: tradeId },
      hash: `trade-${tradeId}`,
      href: `/?trade=${tradeId}#trade-${tradeId}`,
    });

    expect(parseNotificationDestination("https://evil.example/phish")).toEqual({ to: "/", href: "/" });
    expect(parseNotificationDestination("//evil.example/phish")).toEqual({ to: "/", href: "/" });
    expect(parseNotificationDestination("javascript:alert(1)")).toEqual({ to: "/", href: "/" });
    expect(parseNotificationDestination("")).toEqual({ to: "/", href: "/" });
    expect(parseNotificationDestination(null)).toEqual({ to: "/", href: "/" });
  });
});

function createInMemoryCommunityStore(seed?: {
  reminders?: CommunityOutcomeReminderRow[];
  trades?: Record<string, CommunityTradeEligibilityInput>;
  prefs?: Record<string, boolean>;
  sendPushImpl?: CommunityOutcomeStore["sendPush"];
  onInsertNotification?: (row: {
    user_id: string;
    type: string;
    trade_id: string;
    community_reminder_id: string;
    title: string;
    body: string;
    url: string;
  }) => Promise<void> | void;
}) {
  const reminders: CommunityOutcomeReminderRow[] = (seed?.reminders ?? []).map((r) => ({ ...r }));
  const trades: Record<string, CommunityTradeEligibilityInput> = { ...(seed?.trades ?? {}) };
  const prefs: Record<string, boolean> = { ...(seed?.prefs ?? {}) };
  const pushCalls: Array<{
    userId: string;
    title: string;
    body: string;
    url?: string;
    tag?: string;
  }> = [];
  const notifications: Array<{
    user_id: string;
    type: string;
    trade_id: string;
    community_reminder_id: string;
    title: string;
    body: string;
    url: string;
  }> = [];
  let seq = 1;

  const store: CommunityOutcomeStore = {
    async listDueCandidates({ nowIso, staleLeaseIso, retryBeforeIso, limit }) {
      const nowMs = Date.parse(nowIso);
      const staleMs = Date.parse(staleLeaseIso);
      const retryBeforeMs = Date.parse(retryBeforeIso);
      return reminders
        .filter((r) => {
          if (r.dismissed || r.notified_at !== null) return false;
          if (Date.parse(r.remind_at) > nowMs) return false;
          if (r.status === "pending") return true;
          if (r.status === "processing" && r.processing_at) {
            return Date.parse(r.processing_at) <= staleMs;
          }
          if (r.status === "failed") {
            if (r.retry_count >= MAX_REMINDER_RETRIES) return false;
            if (r.next_retry_at) return Date.parse(r.next_retry_at) <= nowMs;
            return Date.parse(r.updated_at) <= retryBeforeMs;
          }
          return false;
        })
        .sort((a, b) => Date.parse(a.remind_at) - Date.parse(b.remind_at))
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },

    async claimCandidate({ id, expectedStatus, expectedProcessingAt, expectedUpdatedAt, claimIso }) {
      const row = reminders.find((r) => {
        if (r.id !== id || r.dismissed || r.notified_at !== null || r.status !== expectedStatus) {
          return false;
        }
        if (expectedStatus === "processing" && expectedProcessingAt) {
          return r.processing_at === expectedProcessingAt;
        }
        if (expectedStatus === "failed" && expectedUpdatedAt) {
          return r.updated_at === expectedUpdatedAt;
        }
        return true;
      });
      if (!row) return null;
      row.status = "processing";
      row.processing_at = claimIso;
      row.updated_at = claimIso;
      return { ...row };
    },

    async loadTradesById(tradeIds) {
      const out: Record<string, CommunityTradeEligibilityInput> = {};
      for (const id of tradeIds) {
        if (trades[id]) out[id] = { ...trades[id] };
      }
      return out;
    },

    async loadCreatorPrefsByUserId(userIds) {
      const out: Record<string, boolean> = {};
      for (const uid of userIds) {
        out[uid] = prefs[uid] !== false;
      }
      return out;
    },

    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const row = reminders.find(
        (r) => r.id === id && r.status === "processing" && r.processing_at === expectedProcessingAt,
      );
      if (!row) return false;
      row.status = "cancelled";
      row.dismissed = true;
      row.processing_at = null;
      row.next_retry_at = null;
      row.cancelled_reason = cancelledReason;
      row.updated_at = nowIso;
      return true;
    },

    async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
      const row = reminders.find(
        (r) => r.id === id && r.status === "processing" && r.processing_at === expectedProcessingAt,
      );
      if (!row) return false;
      row.status = "sent";
      row.notified_at = nowIso;
      row.push_sent_at = pushSentAt ?? row.push_sent_at ?? null;
      row.processing_at = null;
      row.next_retry_at = null;
      row.last_error = null;
      row.updated_at = nowIso;
      return true;
    },

    async markFailed({ id, expectedProcessingAt, nowIso, retryCount, nextRetryAt, lastError, permanent }) {
      const row = reminders.find(
        (r) => r.id === id && r.status === "processing" && r.processing_at === expectedProcessingAt,
      );
      if (!row) return false;
      row.status = "failed";
      row.dismissed = permanent === true;
      row.retry_count = retryCount;
      row.next_retry_at = permanent === true ? null : nextRetryAt;
      row.last_error = lastError;
      row.processing_at = null;
      row.updated_at = nowIso;
      return true;
    },

    async insertNotification(row) {
      if (seed?.onInsertNotification) {
        await seed.onInsertNotification(row);
      }
      if (notifications.some((n) => n.community_reminder_id === row.community_reminder_id)) {
        return;
      }
      notifications.push({ ...row });
    },

    async insertFollowUpReminder(row) {
      const dupCycle = reminders.some(
        (r) => r.trade_id === row.trade_id && r.cycle_number === row.cycle_number,
      );
      const dupActive = reminders.some(
        (r) =>
          r.trade_id === row.trade_id &&
          !r.dismissed &&
          ["pending", "processing", "failed"].includes(r.status),
      );
      if (dupCycle || dupActive) return;
      reminders.push({
        id: `rem-follow-${seq++}`,
        trade_id: row.trade_id,
        user_id: row.user_id,
        pair: row.pair,
        trade_type: row.trade_type,
        timeframe: row.timeframe,
        cycle_number: row.cycle_number,
        reminder_stage: row.reminder_stage,
        status: "pending",
        remind_at: row.remind_at,
        processing_at: null,
        notified_at: null,
        push_sent_at: null,
        dismissed: false,
        retry_count: 0,
        next_retry_at: null,
        last_error: null,
        cancelled_reason: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    },

    async sendPush(userId, payload) {
      pushCalls.push({ userId, ...payload });
      if (seed?.sendPushImpl) return seed.sendPushImpl(userId, payload);
      return { sent: 1, failed: 0 };
    },
  };

  return { store, reminders, trades, prefs, pushCalls, notifications };
}

function makeReminderRow(overrides: Partial<CommunityOutcomeReminderRow> = {}): CommunityOutcomeReminderRow {
  return {
    id: "rem-1",
    trade_id: "11111111-1111-4111-8111-111111111111",
    user_id: "creator-1",
    pair: "XAUUSD",
    trade_type: "Scalp",
    timeframe: "15m",
    cycle_number: 1,
    reminder_stage: "initial_open",
    status: "pending",
    remind_at: "2026-12-12T10:00:00.000Z",
    processing_at: null,
    notified_at: null,
    push_sent_at: null,
    dismissed: false,
    retry_count: 0,
    next_retry_at: null,
    last_error: null,
    cancelled_reason: null,
    created_at: "2026-12-12T08:00:00.000Z",
    updated_at: "2026-12-12T08:00:00.000Z",
    ...overrides,
  };
}

function makeEligibilityTrade(
  overrides: Partial<CommunityTradeEligibilityInput> = {},
): CommunityTradeEligibilityInput {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "creator-1",
    shared: true,
    unpublished_at: null,
    pair: "XAUUSD",
    trade_type: "Scalp",
    timeframe: "15m",
    status: "graded",
    execution_state: "OPEN",
    user_outcome: null,
    settled_at: null,
    invalidation_triggered: false,
    trade_bias: "BUY",
    created_at: "2026-12-12T08:00:00.000Z",
    ...overrides,
  };
}

describe("C. Server dispatch & handlePushDispatchRequest integration", () => {
  it("delivers only to verified trade creator with clear copy and deep-link URL", async () => {
    const tradeId = "11111111-1111-4111-8111-111111111111";
    const { store, pushCalls, notifications, reminders } = createInMemoryCommunityStore({
      reminders: [makeReminderRow({ trade_id: tradeId, user_id: "creator-1", pair: "XAUUSD" })],
      trades: {
        [tradeId]: makeEligibilityTrade({ id: tradeId, user_id: "creator-1", pair: "XAUUSD" }),
      },
      prefs: { "creator-1": true, "spectator-1": true },
    });

    const summary = await dispatchDueCommunityOutcomeRemindersWithStore(store, {
      now: new Date("2026-12-12T10:05:00.000Z"),
    });

    expect(summary).toEqual({
      claimed: 1,
      delivered: 1,
      sentRows: 1,
      cancelledRows: 0,
      failedRows: 0,
    });
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0].userId).toBe("creator-1");
    expect(pushCalls[0].title).toBe("How did your XAUUSD trade turn out?");
    expect(pushCalls[0].url).toBe(`/?trade=${tradeId}#trade-${tradeId}`);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      user_id: "creator-1",
      type: "community_outcome_reminder",
      trade_id: tradeId,
      community_reminder_id: "rem-1",
      url: `/?trade=${tradeId}#trade-${tradeId}`,
    });
    expect(reminders[0].status).toBe("sent");
    expect(reminders).toHaveLength(2);
    expect(reminders[1]).toMatchObject({
      cycle_number: 2,
      reminder_stage: "follow_up",
      status: "pending",
    });

    // Also verify copy helper across stages
    expect(
      buildCommunityOutcomeNotificationCopy({
        tradeId,
        pair: "EURUSD",
        stage: "in_trade",
        cycleNumber: 2,
      }).title,
    ).toBe("Update your EURUSD trade outcome");
    expect(
      buildCommunityOutcomeNotificationCopy({
        tradeId,
        pair: "EURUSD",
        stage: "still_running",
        cycleNumber: 2,
      }).title,
    ).toBe("How is your EURUSD setup going?");
  });

  it("schedules follow-up cycles up to cycle 4 max and stops after cycle 4", async () => {
    const tradeId = "22222222-2222-4222-8222-222222222222";
    const { store, reminders } = createInMemoryCommunityStore({
      reminders: [
        makeReminderRow({
          id: "rem-c1",
          trade_id: tradeId,
          cycle_number: 1,
          remind_at: "2026-12-12T10:00:00.000Z",
        }),
      ],
      trades: { [tradeId]: makeEligibilityTrade({ id: tradeId, trade_type: "Scalp" }) },
      prefs: { "creator-1": true },
    });

    // Cycle 1 -> schedules cycle 2 (+4h)
    await dispatchDueCommunityOutcomeRemindersWithStore(store, {
      now: new Date("2026-12-12T10:00:00.000Z"),
    });
    expect(reminders).toHaveLength(2);
    expect(reminders[1].cycle_number).toBe(2);
    expect(reminders[1].remind_at).toBe("2026-12-12T14:00:00.000Z");

    // Cycle 2 -> schedules cycle 3 (+8h)
    await dispatchDueCommunityOutcomeRemindersWithStore(store, {
      now: new Date("2026-12-12T14:00:00.000Z"),
    });
    expect(reminders).toHaveLength(3);
    expect(reminders[2].cycle_number).toBe(3);
    expect(reminders[2].remind_at).toBe("2026-12-12T22:00:00.000Z");

    // Cycle 3 -> schedules cycle 4 (+16h)
    await dispatchDueCommunityOutcomeRemindersWithStore(store, {
      now: new Date("2026-12-12T22:00:00.000Z"),
    });
    expect(reminders).toHaveLength(4);
    expect(reminders[3].cycle_number).toBe(MAX_AUTO_COMMUNITY_CYCLES);
    expect(reminders[3].remind_at).toBe("2026-12-13T14:00:00.000Z");

    // Cycle 4 -> sends cycle 4, does NOT schedule cycle 5
    const c4 = await dispatchDueCommunityOutcomeRemindersWithStore(store, {
      now: new Date("2026-12-13T14:00:00.000Z"),
    });
    expect(c4.sentRows).toBe(1);
    expect(reminders).toHaveLength(4);
    expect(reminders.every((r) => r.status === "sent")).toBe(true);
  });

  it("prevents duplicate pushes on concurrent dispatch, reclaims stale leases, and skips re-push when push_sent_at is set", async () => {
    const tradeId = "33333333-3333-4333-8333-333333333333";
    const { store, pushCalls, notifications } = createInMemoryCommunityStore({
      reminders: [
        makeReminderRow({
          id: "rem-conc",
          trade_id: tradeId,
          remind_at: "2026-12-12T10:00:00.000Z",
        }),
      ],
      trades: { [tradeId]: makeEligibilityTrade({ id: tradeId }) },
      prefs: { "creator-1": true },
      sendPushImpl: async () => {
        await new Promise((r) => setTimeout(r, 15));
        return { sent: 1, failed: 0 };
      },
    });

    const [a, b] = await Promise.all([
      dispatchDueCommunityOutcomeRemindersWithStore(store, {
        now: new Date("2026-12-12T10:01:00.000Z"),
      }),
      dispatchDueCommunityOutcomeRemindersWithStore(store, {
        now: new Date("2026-12-12T10:01:00.000Z"),
      }),
    ]);
    expect(a.sentRows + b.sentRows).toBe(1);
    expect(pushCalls).toHaveLength(1);
    expect(notifications).toHaveLength(1);

    // Stale lease reclaim where push_sent_at was already recorded: must NOT re-push, must finalize sent + insert notification once
    const staleAt = new Date(
      Date.parse("2026-12-12T11:00:00.000Z") - REMINDER_LEASE_MS - 10_000,
    ).toISOString();
    const reclaimStore = createInMemoryCommunityStore({
      reminders: [
        makeReminderRow({
          id: "rem-stale",
          trade_id: tradeId,
          status: "processing",
          processing_at: staleAt,
          push_sent_at: "2026-12-12T10:54:00.000Z",
          updated_at: staleAt,
        }),
      ],
      trades: { [tradeId]: makeEligibilityTrade({ id: tradeId }) },
      prefs: { "creator-1": true },
    });

    const reclaimed = await dispatchDueCommunityOutcomeRemindersWithStore(reclaimStore.store, {
      now: new Date("2026-12-12T11:00:00.000Z"),
    });
    expect(reclaimed.sentRows).toBe(1);
    expect(reclaimStore.pushCalls).toHaveLength(0);
    expect(reclaimStore.notifications).toHaveLength(1);
    expect(reclaimStore.reminders[0].status).toBe("sent");
  });

  it("applies retry backoff on transient push errors, stops on permanent failure, and cancels ineligible reminders pre-send", async () => {
    const tTransient = "44444444-4444-4444-8444-444444444444";
    const tPerm = "55555555-5555-4555-8555-555555555555";
    const tFinal = "66666666-6666-4666-8666-666666666666";
    const tUnpub = "77777777-7777-4777-8777-777777777777";
    const tOptOut = "88888888-8888-4888-8888-888888888888";
    const tMismatch = "99999999-9999-4999-8999-999999999999";

    const nowMs = Date.parse("2026-12-12T10:00:00.000Z");
    const { store, reminders, pushCalls } = createInMemoryCommunityStore({
      reminders: [
        makeReminderRow({ id: "r-transient", trade_id: tTransient }),
        makeReminderRow({ id: "r-perm", trade_id: tPerm }),
        makeReminderRow({ id: "r-final", trade_id: tFinal }),
        makeReminderRow({ id: "r-unpub", trade_id: tUnpub }),
        makeReminderRow({ id: "r-optout", trade_id: tOptOut, user_id: "opt-out-user" }),
        makeReminderRow({ id: "r-mismatch", trade_id: tMismatch, user_id: "wrong-user" }),
      ],
      trades: {
        [tTransient]: makeEligibilityTrade({ id: tTransient }),
        [tPerm]: makeEligibilityTrade({ id: tPerm }),
        [tFinal]: makeEligibilityTrade({ id: tFinal, user_outcome: "WIN", settled_at: "2026-12-12T09:30:00.000Z" }),
        [tUnpub]: makeEligibilityTrade({ id: tUnpub, shared: false }),
        [tOptOut]: makeEligibilityTrade({ id: tOptOut, user_id: "opt-out-user" }),
        [tMismatch]: makeEligibilityTrade({ id: tMismatch, user_id: "creator-1" }),
      },
      prefs: { "creator-1": true, "opt-out-user": false },
      sendPushImpl: async (_uid, payload) => {
        if (payload.tag?.includes(tTransient)) {
          return { sent: 0, failed: 1, transientFailed: 1, permanentFailed: 0 };
        }
        return { sent: 0, failed: 1, transientFailed: 0, permanentFailed: 1 };
      },
    });

    const summary = await dispatchDueCommunityOutcomeRemindersWithStore(store, {
      now: new Date(nowMs),
    });

    expect(summary).toEqual({
      claimed: 6,
      delivered: 0,
      sentRows: 0,
      cancelledRows: 4,
      failedRows: 2,
    });
    // Pre-send cancellation means push is NEVER called for finalized/unpublished/disabled/owner-mismatched rows
    expect(pushCalls).toHaveLength(2);

    const byId = Object.fromEntries(reminders.map((r) => [r.id, r]));
    expect(byId["r-final"]).toMatchObject({ status: "cancelled", dismissed: true, cancelled_reason: "outcome_finalized" });
    expect(byId["r-unpub"]).toMatchObject({ status: "cancelled", dismissed: true, cancelled_reason: "unpublished" });
    expect(byId["r-optout"]).toMatchObject({ status: "cancelled", dismissed: true, cancelled_reason: "notifications_disabled" });
    expect(byId["r-mismatch"]).toMatchObject({ status: "cancelled", dismissed: true, cancelled_reason: "owner_mismatch" });

    expect(byId["r-perm"]).toMatchObject({
      status: "failed",
      dismissed: true,
      retry_count: 1,
      next_retry_at: null,
      last_error: "permanent_push_failure",
    });

    expect(byId["r-transient"]).toMatchObject({
      status: "failed",
      dismissed: false,
      retry_count: 1,
      next_retry_at: new Date(nowMs + RETRY_BACKOFF_MS[0]).toISOString(),
      last_error: "transient_push_failure",
    });

    // Exhaust retries for r-transient
    const secondRetryMs = nowMs + RETRY_BACKOFF_MS[0] + 1000;
    await dispatchDueCommunityOutcomeRemindersWithStore(store, { now: new Date(secondRetryMs) });
    expect(byId["r-transient"].retry_count).toBe(2);
    expect(byId["r-transient"].dismissed).toBe(false);
    expect(byId["r-transient"].next_retry_at).toBe(
      new Date(secondRetryMs + RETRY_BACKOFF_MS[1]).toISOString(),
    );

    const thirdRetryMs = secondRetryMs + RETRY_BACKOFF_MS[1] + 1000;
    await dispatchDueCommunityOutcomeRemindersWithStore(store, { now: new Date(thirdRetryMs) });
    expect(byId["r-transient"].retry_count).toBe(MAX_REMINDER_RETRIES);
    expect(byId["r-transient"].dismissed).toBe(true);
    expect(byId["r-transient"].next_retry_at).toBeNull();
    expect(byId["r-transient"].last_error).toBe("retry_limit_exceeded");
  });

  it("handlePushDispatchRequest scope=reminders runs both scan alerts & community reminders without engagement/payment reconciliation", async () => {
    const scanSpy = vi.fn(async () => ({
      claimed: 2,
      delivered: 1,
      sentRows: 1,
      cancelledRows: 1,
      failedRows: 0,
    }));
    const communitySpy = vi.fn(async () => ({
      claimed: 3,
      delivered: 2,
      sentRows: 2,
      cancelledRows: 1,
      failedRows: 0,
    }));
    const engSpy = vi.fn();
    const paySpy = vi.fn();

    const req = new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
      method: "POST",
      headers: { "x-dispatch-secret": "dispatch-secret-1" },
    });

    const res = await handlePushDispatchRequest(req, {
      expectedSecret: () => "dispatch-secret-1",
      dispatchDueScanAlerts: scanSpy,
      dispatchDueCommunityOutcomeReminders: communitySpy,
      campaignForNow: engSpy,
      runEngagementCampaign: engSpy,
      createDefaultRecoveryDeps: paySpy,
      reconcileDuePendingPayments: paySpy,
      logger: { info: vi.fn(), error: vi.fn() },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      scope: "reminders",
      processed: 5,
      delivered: 3,
      alerts: { claimed: 2, delivered: 1, sentRows: 1, cancelledRows: 1, failedRows: 0 },
      communityReminders: { claimed: 3, delivered: 2, sentRows: 2, cancelledRows: 1, failedRows: 0 },
    });
    expect(scanSpy).toHaveBeenCalledWith({ limit: 200 });
    expect(communitySpy).toHaveBeenCalledWith({ limit: 100 });
    expect(engSpy).not.toHaveBeenCalled();
    expect(paySpy).not.toHaveBeenCalled();
  });
});

const CREATOR: Creator = {
  id: "creator-1",
  handle: "traderone",
  display_name: "Trader One",
  avatar_url: null,
  followers_count: 15,
  win_rate: 75,
};

function makeFeedTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "creator-1",
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    entry: 2650,
    sl: 2640,
    tp: 2670,
    status: "graded",
    score: 80,
    unlock_cost: 50,
    likes_count: 2,
    comments_count: 4,
    trade_type: "Swing",
    created_at: "2026-12-12T10:00:00.000Z",
    scanned_at: "2026-12-12T10:00:00.000Z",
    image_url: null,
    direction: "long",
    settled_at: null,
    settlement_verified: false,
    execution_state: "OPEN",
    user_outcome: null,
    outcome_provenance: null,
    verification_method: null,
    settlement_note: null,
    unresolved: false,
    ...overrides,
  };
}

describe("D. UI verification (AppShell notification links & TradeCard highlight/creator controls)", () => {
  beforeEach(() => {
    currentSession.value = { user: { id: "creator-1" } };
    forceAppShellNotifOpen.value = false;
    mockNotifications.value = [];
  });

  it("AppShell notification menu preserves /scan, /?trade=...#trade-..., and / destinations", () => {
    const tradeId = "11111111-1111-4111-8111-111111111111";
    mockNotifications.value = [
      {
        id: "n-scan",
        type: "scan_reminder",
        title: "Check back on EURUSD",
        body: "Review setup",
        url: "/scan",
        read_at: null,
        created_at: "2026-12-12T10:00:00.000Z",
      },
      {
        id: "n-community",
        type: "community_outcome_reminder",
        title: "How did your XAUUSD trade turn out?",
        body: "Tap to update outcome",
        url: `/?trade=${tradeId}#trade-${tradeId}`,
        read_at: null,
        created_at: "2026-12-12T10:05:00.000Z",
      },
      {
        id: "n-home",
        type: "like",
        title: "New like",
        body: "Someone liked your trade",
        url: "/",
        read_at: "2026-12-12T10:06:00.000Z",
        created_at: "2026-12-12T10:06:00.000Z",
      },
    ];

    let html = "";
    forceAppShellNotifOpen.value = true;
    try {
      html = renderToStaticMarkup(
        React.createElement(AppShell, {
          title: "Feed",
          children: React.createElement("div", null, "Body"),
        }),
      );
    } finally {
      forceAppShellNotifOpen.value = false;
    }

    expect(html).toContain('href="/scan"');
    expect(html).toContain('data-to="/scan"');
    expect(html).toContain(`href="/?trade=${tradeId}#trade-${tradeId}"`);
    expect(html).toContain(`data-hash="trade-${tradeId}"`);
    expect(html).toContain(`&quot;trade&quot;:&quot;${tradeId}&quot;`);
    expect(html).toContain('href="/"');
  });

  it("TradeCard renders id=trade-<id>, applies highlight styling only when highlighted=true, and shows SettleTradeControls only to creator", () => {
    const trade = makeFeedTrade();

    const highlightedCreatorHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade,
        creator: CREATOR,
        isUnlocked: true,
        highlighted: true,
      }),
    );
    expect(highlightedCreatorHtml).toContain(`id="trade-${trade.id}"`);
    expect(highlightedCreatorHtml).toContain("ring-2 ring-primary/70 ring-offset-2 ring-offset-background");
    expect(highlightedCreatorHtml).toContain("Update trade outcome");

    const normalCreatorHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade,
        creator: CREATOR,
        isUnlocked: true,
        highlighted: false,
      }),
    );
    expect(normalCreatorHtml).toContain(`id="trade-${trade.id}"`);
    expect(normalCreatorHtml).not.toContain("ring-2 ring-primary/70");
    expect(normalCreatorHtml).toContain("Update trade outcome");

    currentSession.value = { user: { id: "spectator-99" } };
    const spectatorHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade,
        creator: CREATOR,
        isUnlocked: true,
        highlighted: true,
      }),
    );
    expect(spectatorHtml).toContain(`id="trade-${trade.id}"`);
    expect(spectatorHtml).toContain("ring-2 ring-primary/70");
    expect(spectatorHtml).not.toContain("Update trade outcome");
    expect(spectatorHtml).not.toContain("I&#x27;M ALREADY ON THE TRADE");
  });
});
