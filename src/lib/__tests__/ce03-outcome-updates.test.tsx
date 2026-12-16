import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DID_NOT_TAKE_NOTE,
  isDidNotTakeOutcome,
  isVerifiedPerformanceTrade,
  resolveTradeOutcomeDisplay,
} from "@/lib/trade-outcomes";
import { reportTradeOutcomeWithDeps } from "@/lib/settlement.functions";
import {
  buildCommunityOutcomeUpdateCopy,
  notifyCommunityOutcomeHoldersWithDeps,
  type CommunityOutcomeNotifyDeps,
} from "@/lib/community-outcome-notifications.server";
import { createSupabaseReminderStore } from "@/lib/scan-reminders.server";

const { currentSession } = vi.hoisted(() => ({
  currentSession: { value: { user: { id: "creator-1" } } as { user: { id: string } } | null },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => React.createElement("a", null, children),
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: (opts: { mutationFn: (vars: unknown) => Promise<unknown> }) => ({
    mutate: (vars: unknown) => opts.mutationFn(vars),
    mutateAsync: opts.mutationFn,
    isPending: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), refetchQueries: vi.fn() }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: vi.fn() },
}));
vi.mock("@/lib/session", () => ({
  useSession: () => currentSession.value,
  useMyProfile: () => ({
    data: { account_size: 10000, risk_per_trade_pct: 1, account_currency: "USD", timezone: "Africa/Lagos" },
  }),
}));
vi.mock("@/lib/follow", () => ({ useFollowMutation: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/lib/social", () => ({ useLikeMutation: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/lib/ads", () => ({
  useAdNetworks: () => ({ data: [] }),
  usePostAdUnlockStatus: () => ({ data: { used: 0, limit: 3, remaining: 3 } }),
  useClaimPostAdUnlock: () => ({ mutateAsync: vi.fn(), isPending: false }),
  playRewardedAd: vi.fn(),
}));
vi.mock("@/lib/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/feed")>();
  return { ...actual, useMyLikes: () => ({ data: new Set<string>() }) };
});
vi.mock("@/components/CreatorLink", () => ({
  CreatorLink: ({ children }: { children: React.ReactNode }) => React.createElement("span", null, children),
}));
vi.mock("@/components/CommentsSheet", () => ({ CommentsSheet: () => null }));
vi.mock("@/components/ShareSheet", () => ({ ShareSheet: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { TradeCard } from "@/components/TradeCard";
import type { Creator, FeedTrade } from "@/lib/feed";

const CREATOR: Creator = {
  id: "creator-1",
  handle: "traderone",
  display_name: "Trader One",
  avatar_url: null,
  followers_count: 15,
  win_rate: 75,
};

function makeTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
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
    source: "ai",
    ...overrides,
  };
}

describe("CE-03 Sections 1 & 2: Quick outcome options, auto-post clarity & stats isolation", () => {
  beforeEach(() => {
    currentSession.value = { user: { id: "creator-1" } };
  });

  it("renders all 6 outcome reporting actions and clearly separates Auto AI setup, User-reported execution, and Verified outcomes", () => {
    const autoOpenHtml = renderToStaticMarkup(
      React.createElement(TradeCard, { trade: makeTrade({ source: "ai", execution_state: "OPEN" }), creator: CREATOR, isUnlocked: true }),
    );
    expect(autoOpenHtml).toContain("Auto AI setup");
    expect(autoOpenHtml).toContain("STILL RUNNING");
    expect(autoOpenHtml).toContain("I&#x27;M ALREADY ON THE TRADE");
    expect(autoOpenHtml).toContain("Still Running");
    expect(autoOpenHtml).toContain("WIN");
    expect(autoOpenHtml).toContain("LOSS");
    expect(autoOpenHtml).toContain("BREAK-EVEN");
    expect(autoOpenHtml).toContain("Didn&#x27;t take trade");
    expect(autoOpenHtml).toContain("VOID / CANCELLED");
    expect(autoOpenHtml).toContain("Unfilled or skipped setups are never classified as losses");

    const runningHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeTrade({ source: "ai", execution_state: "IN_TRADE" }),
        creator: CREATOR,
        isUnlocked: true,
      }),
    );
    expect(runningHtml).toContain("Auto AI setup");
    expect(runningHtml).toContain("User-reported in trade");
    expect(runningHtml).toContain("RUNNING");
    expect(runningHtml).toMatch(/disabled=""[^>]*>.*Didn&#x27;t take trade/);
    expect(runningHtml).not.toContain("Verified");

    const manualCallHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeTrade({ source: "manual" }),
        creator: CREATOR,
        isUnlocked: true,
      }),
    );
    expect(manualCallHtml).toContain("Creator call");
    expect(manualCallHtml).not.toContain("Auto AI setup");
  });

  it("identifies Didn't take trade (VOID) cleanly and never promotes user-reported outcomes to verified metrics", () => {
    const notTaken = makeTrade({
      status: "VOID",
      user_outcome: "VOID",
      execution_state: "OPEN",
      outcome_provenance: "user_reported",
      verification_method: "user_reported",
      settled_at: "2026-12-16T12:00:00.000Z",
      settlement_verified: false,
      settlement_note: DID_NOT_TAKE_NOTE,
    });
    expect(isDidNotTakeOutcome(notTaken)).toBe(true);
    expect(resolveTradeOutcomeDisplay(notTaken)).toMatchObject({
      badgeKey: "VOID",
      badgeLabel: "VOID",
      isFinal: true,
      isUserReported: true,
      isVerified: false,
      didNotTake: true,
      isExecutedTrade: false,
    });
    expect(isVerifiedPerformanceTrade(notTaken)).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(TradeCard, { trade: notTaken, creator: CREATOR, isUnlocked: true }),
    );
    expect(html).toContain("Didn&#x27;t take trade");
    expect(html).toContain("User-reported");
    expect(html).not.toContain("Verified");

    for (const outcome of ["WIN", "LOSS", "BE", "VOID"] as const) {
      expect(
        isVerifiedPerformanceTrade({
          status: outcome,
          settled_at: "2026-12-16T12:00:00.000Z",
          settlement_verified: true,
          outcome_provenance: "user_reported",
          verification_method: "user_reported",
        }),
      ).toBe(false);
    }
  });

  it("blocks repeated final outcome submissions cleanly via reportTradeOutcomeWithDeps", async () => {
    const res = await reportTradeOutcomeWithDeps(
      "creator-1",
      {
        tradeId: "11111111-1111-4111-8111-111111111111",
        action: "VOID",
        note: DID_NOT_TAKE_NOTE,
      },
      {
        loadTradeOwnerAndState: async () => ({
          id: "11111111-1111-4111-8111-111111111111",
          user_id: "creator-1",
          status: "VOID",
          settled_at: "2026-12-16T12:00:00.000Z",
          user_outcome: "VOID",
        }),
        callReportOutcomeRpc: vi.fn(),
      },
    );
    expect(res).toEqual({
      ok: false,
      reason: "An outcome has already been recorded for this trade.",
    });
  });

  it("blocks Didn't take trade submissions server-side when trade execution_state is IN_TRADE", async () => {
    const rpcSpy = vi.fn();
    const res = await reportTradeOutcomeWithDeps(
      "creator-1",
      {
        tradeId: "11111111-1111-4111-8111-111111111111",
        action: "VOID",
        note: DID_NOT_TAKE_NOTE,
      },
      {
        loadTradeOwnerAndState: async () => ({
          id: "11111111-1111-4111-8111-111111111111",
          user_id: "creator-1",
          status: "graded",
          execution_state: "IN_TRADE",
          settled_at: null,
          user_outcome: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain("already marked Still Running");
    }
    expect(rpcSpy).not.toHaveBeenCalled();
  });
});

describe("CE-03 Section 3: Community outcome notifications (eligibility, dedup, prefs, exact-post URL)", () => {
  function makeDeps(overrides: Partial<CommunityOutcomeNotifyDeps> = {}): {
    deps: CommunityOutcomeNotifyDeps;
    inserted: any[];
    pushed: Array<{ userIds: string[]; payload: any }>;
  } {
    const inserted: any[] = [];
    const pushed: Array<{ userIds: string[]; payload: any }> = [];
    const deps: CommunityOutcomeNotifyDeps = {
      loadTrade: async (id) => ({
        id,
        user_id: "creator-1",
        pair: "XAUUSD",
        shared: true,
        unpublished_at: null,
      }),
      loadOwnerHandle: async () => "traderone",
      loadSetupEngagerIds: async () => ["creator-1", "holder-1", "liker-2", "holder-1", "optout-3"],
      filterRecipientsByPreferences: async (ids) => ids.filter((id) => id !== "optout-3"),
      findAlreadyNotifiedUserIds: async () => new Set<string>(),
      insertNotifications: async (rows) => {
        inserted.push(...rows);
      },
      sendPushBatch: async (userIds, payload) => {
        pushed.push({ userIds, payload });
        return {
          sent: userIds.length,
          failed: 0,
          permanentFailed: 0,
          transientFailed: 0,
          authFailed: 0,
          gonePruned: 0,
        };
      },
      ...overrides,
    };
    return { deps, inserted, pushed };
  }

  it("informs unlocked/liked holders once with self-reported label and exact-post deep link, excluding self and opt-outs", async () => {
    const tradeId = "22222222-2222-4222-8222-222222222222";
    const { deps, inserted, pushed } = makeDeps({
      findAlreadyNotifiedUserIds: async () => new Set(["liker-2"]), // already notified earlier
    });

    const res = await notifyCommunityOutcomeHoldersWithDeps(
      {
        tradeId,
        ownerId: "creator-1",
        result: "WIN",
        provenance: "user_reported",
      },
      deps,
    );

    expect(res).toEqual({ notified: 1, pushed: 1, skippedReason: null });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      user_id: "holder-1",
      actor_id: "creator-1",
      type: "settlement",
      trade_id: tradeId,
      url: `/?trade=${tradeId}#trade-${tradeId}`,
    });
    expect(inserted[0].title).toContain("(User-reported)");
    expect(inserted[0].body).toContain("self-reported, not verified");

    expect(pushed).toHaveLength(1);
    expect(pushed[0].userIds).toEqual(["holder-1"]);
    expect(pushed[0].payload.url).toBe(`/?trade=${tradeId}#trade-${tradeId}`);
    expect(pushed[0].payload.tag).toBe(`outcome-${tradeId}`);
  });

  it("blocks notifications when a trade is private/unpublished and formats Didn't take trade copy honestly", async () => {
    const tradeId = "33333333-3333-4333-8333-333333333333";
    const { deps, inserted, pushed } = makeDeps({
      loadTrade: async () => ({
        id: tradeId,
        user_id: "creator-1",
        pair: "EURUSD",
        shared: false,
        unpublished_at: "2026-12-16T10:00:00.000Z",
      }),
    });

    const blocked = await notifyCommunityOutcomeHoldersWithDeps(
      { tradeId, ownerId: "creator-1", result: "LOSS", provenance: "user_reported" },
      deps,
    );
    expect(blocked).toEqual({ notified: 0, pushed: 0, skippedReason: "trade_not_public" });
    expect(inserted).toHaveLength(0);
    expect(pushed).toHaveLength(0);

    const copy = buildCommunityOutcomeUpdateCopy({
      tradeId,
      pair: "EURUSD",
      result: "VOID",
      provenance: "user_reported",
      actorHandle: "traderone",
      didNotTake: true,
    });
    expect(copy.title).toContain("Not taken (Void)");
    expect(copy.title).toContain("(User-reported)");
    expect(copy.url).toBe(`/?trade=${tradeId}#trade-${tradeId}`);
    expect(copy.body).not.toContain("2650");
    expect(copy.body).not.toContain("1.08");
  });

  it("deduplicates concurrent notification dispatches for the same trade and omits locked trade levels", async () => {
    const tradeId = "99999999-9999-4999-8999-999999999999";
    const { deps, inserted, pushed } = makeDeps({
      loadSetupEngagerIds: async () => ["holder-1", "liker-2"],
      filterRecipientsByPreferences: async (ids) => ids,
      insertNotifications: async (rows) => {
        await new Promise((r) => setTimeout(r, 20));
        inserted.push(...rows);
      },
    });

    const [a, b] = await Promise.all([
      notifyCommunityOutcomeHoldersWithDeps(
        { tradeId, ownerId: "creator-1", result: "WIN", provenance: "user_reported" },
        deps,
      ),
      notifyCommunityOutcomeHoldersWithDeps(
        { tradeId, ownerId: "creator-1", result: "WIN", provenance: "user_reported" },
        deps,
      ),
    ]);

    expect([a.notified + b.notified]).toEqual([2]);
    expect(inserted).toHaveLength(2); // 1 per recipient, never 4
    expect(pushed).toHaveLength(1);
    expect(JSON.stringify(inserted)).not.toContain("2650");
    expect(JSON.stringify(inserted)).not.toContain("2640");
    expect(JSON.stringify(inserted)).not.toContain("2670");
  });

  it("pushes only for newly inserted recipients on conflict and preserves in-app notifications if push fails", async () => {
    const tradeId = "trade-db-dedup";
    const { deps, pushed } = makeDeps({
      loadSetupEngagerIds: async () => ["holder-1", "liker-2"],
      filterRecipientsByPreferences: async (ids) => ids,
      insertNotifications: async () => ["liker-2"],
    });

    const partial = await notifyCommunityOutcomeHoldersWithDeps(
      { tradeId, ownerId: "creator-1", result: "WIN", provenance: "user_reported" },
      deps,
    );
    expect(partial).toEqual({ notified: 1, pushed: 1, skippedReason: null });
    expect(pushed).toHaveLength(1);
    expect(pushed[0].userIds).toEqual(["liker-2"]);

    const conflictEmpty = makeDeps({
      loadSetupEngagerIds: async () => ["holder-1", "liker-2"],
      filterRecipientsByPreferences: async (ids) => ids,
      insertNotifications: async () => [],
    });
    const skipped = await notifyCommunityOutcomeHoldersWithDeps(
      { tradeId, ownerId: "creator-1", result: "WIN", provenance: "user_reported" },
      conflictEmpty.deps,
    );
    expect(skipped).toEqual({ notified: 0, pushed: 0, skippedReason: "already_notified" });
    expect(conflictEmpty.pushed).toHaveLength(0);

    const pushFailInserted: unknown[] = [];
    const failingPush = makeDeps({
      loadSetupEngagerIds: async () => ["holder-1", "liker-2"],
      filterRecipientsByPreferences: async (ids) => ids,
      insertNotifications: async (rows) => {
        pushFailInserted.push(...rows);
        return rows.map((r) => r.user_id);
      },
      sendPushBatch: async () => {
        throw new Error("Push provider timeout");
      },
    });
    const pushFailedRes = await notifyCommunityOutcomeHoldersWithDeps(
      { tradeId, ownerId: "creator-1", result: "LOSS", provenance: "user_reported" },
      failingPush.deps,
    );
    expect(pushFailedRes).toEqual({ notified: 2, pushed: 0, skippedReason: null });
    expect(pushFailInserted).toHaveLength(2);
  });
});

describe("CE-03 Section 4: Reminder lifecycle cleanup on terminal vs Still Running outcomes", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        auto_scan_reminders boolean DEFAULT true,
        community_outcome_reminders boolean DEFAULT true,
        unresolved_trades integer DEFAULT 0
      );
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        pair text NOT NULL,
        timeframe text,
        trade_type text DEFAULT 'Single',
        shared boolean DEFAULT false,
        unpublished_at timestamptz,
        status text DEFAULT 'OPEN',
        execution_state text,
        execution_updated_at timestamptz,
        user_outcome text,
        outcome_target text,
        outcome_platform text,
        outcome_provenance text,
        outcome_reported_at timestamptz,
        outcome_reported_by uuid,
        settled_at timestamptz,
        closed_at timestamptz,
        settlement_verified boolean DEFAULT false,
        verification_method text,
        settlement_proof_path text,
        settlement_note text,
        trigger_proof_path text,
        image_url text,
        unresolved boolean DEFAULT false,
        invalidation_triggered boolean DEFAULT false,
        trade_bias text DEFAULT 'BUY',
        tp1 numeric,
        tp2 numeric,
        tp3 numeric,
        tp numeric,
        pending_tp numeric,
        scan_audit jsonb,
        created_at timestamptz DEFAULT now()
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
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT SELECT ON public.profiles, public.trades, public.notifications TO authenticated;
      CREATE TABLE public.scan_alerts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        trade_id uuid,
        scan_job_id uuid,
        pair text NOT NULL,
        timeframe text,
        zone_label text,
        note text,
        remind_at timestamptz NOT NULL,
        reminder_type text NOT NULL,
        status text NOT NULL DEFAULT 'pending',
        processing_at timestamptz,
        notified_at timestamptz,
        push_sent_at timestamptz,
        dismissed boolean NOT NULL DEFAULT false,
        retry_count integer NOT NULL DEFAULT 0,
        next_retry_at timestamptz,
        last_error text,
        cancelled_reason text,
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now()
      );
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

  it("cancels community_outcome_reminders on terminal VOID/LOSS while keeping Still Running (IN_TRADE) and unrelated trades active", async () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    const tClosed = "aaaa1111-1111-4111-8111-111111111111";
    const tRunning = "aaaa2222-2222-4222-8222-222222222222";
    const tOther = "aaaa3333-3333-4333-8333-333333333333";

    await db.query(`INSERT INTO auth.users (id) VALUES ($1::uuid)`, [uid]);
    await db.query(`INSERT INTO public.profiles (id) VALUES ($1::uuid)`, [uid]);
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, timeframe, trade_type, shared, execution_state)
       VALUES
         ($1::uuid, $4::uuid, 'XAUUSD', 'H1', 'Swing', true, 'OPEN'),
         ($2::uuid, $4::uuid, 'EURUSD', 'H1', 'Swing', true, 'OPEN'),
         ($3::uuid, $4::uuid, 'GBPUSD', 'H1', 'Swing', true, 'OPEN')`,
      [tClosed, tRunning, tOther, uid],
    );

    // Report tRunning as IN_TRADE ("Still Running"): reminder remains pending in 'in_trade' stage
    await db.query(
      `UPDATE public.trades SET execution_state = 'IN_TRADE', execution_updated_at = now() WHERE id = $1::uuid`,
      [tRunning],
    );
    // Report tClosed as VOID ("Didn't take the trade"): cancels ONLY tClosed's reminder
    await db.query(
      `UPDATE public.trades
       SET status = 'VOID', user_outcome = 'VOID', settlement_note = 'Didn''t take the trade', settled_at = now()
       WHERE id = $1::uuid`,
      [tClosed],
    );

    const rows = await db.query<{ trade_id: string; status: string; reminder_stage: string; cancelled_reason: string | null }>(
      `SELECT trade_id, status, reminder_stage, cancelled_reason FROM public.community_outcome_reminders ORDER BY trade_id`,
    );

    const byTrade = new Map(rows.rows.map((r) => [r.trade_id, r]));
    expect(byTrade.get(tClosed)).toMatchObject({
      status: "cancelled",
      cancelled_reason: "outcome_finalized",
    });
    expect(byTrade.get(tRunning)).toMatchObject({
      status: "pending",
      reminder_stage: "in_trade",
      cancelled_reason: null,
    });
    expect(byTrade.get(tOther)).toMatchObject({
      status: "pending",
      reminder_stage: "initial_open",
      cancelled_reason: null,
    });
  });

  it("cancels scan_alerts for the closed trade while leaving unrelated trades and manual alerts intact", async () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    const tClosed = "bbbb1111-1111-4111-8111-111111111111";
    const tUnrelated = "bbbb2222-2222-4222-8222-222222222222";

    await db.query(
      `INSERT INTO public.scan_alerts (id, user_id, trade_id, pair, reminder_type, remind_at, status)
       VALUES
         ('cccc1111-1111-4111-8111-111111111111'::uuid, $1::uuid, $2::uuid, 'XAUUSD', 'check_back', now() + interval '1 hour', 'pending'),
         ('cccc2222-2222-4222-8222-222222222222'::uuid, $1::uuid, $2::uuid, 'XAUUSD', 'setup_expiry', now() + interval '2 hours', 'pending'),
         ('cccc3333-3333-4333-8333-333333333333'::uuid, $1::uuid, $3::uuid, 'EURUSD', 'check_back', now() + interval '1 hour', 'pending')`,
      [uid, tClosed, tUnrelated],
    );

    const store = createSupabaseReminderStore({
      from: () => {
        let filterTrade = "";
        let filterTypes: string[] = [];
        let filterUser = "";
        const q: any = {
          update: () => q,
          eq: (c: string, v: any) => {
            if (c === "trade_id") filterTrade = v;
            if (c === "user_id") filterUser = v;
            return q;
          },
          in: (c: string, v: any[]) => {
            if (c === "reminder_type") filterTypes = v;
            return q;
          },
          is: () => q,
          select: async () => {
            const res = await db.query<{ id: string }>(
              `UPDATE public.scan_alerts
               SET status = 'cancelled', dismissed = true, cancelled_reason = 'trade_outcome_reported'
               WHERE trade_id = $1::uuid AND user_id = $2::uuid AND reminder_type = ANY($3::text[])
               RETURNING id`,
              [filterTrade, filterUser, filterTypes],
            );
            return { data: res.rows, error: null };
          },
        };
        return q;
      },
    });

    const cancelled = await store.cancelForTrade({
      tradeId: tClosed,
      userId: uid,
      types: ["check_back", "setup_expiry"],
      cancelledReason: "trade_outcome_reported",
      nowIso: new Date().toISOString(),
    });
    expect(cancelled).toBe(2);

    const after = await db.query<{ trade_id: string; status: string }>(
      `SELECT trade_id, status FROM public.scan_alerts WHERE trade_id IN ($1::uuid, $2::uuid)`,
      [tClosed, tUnrelated],
    );
    expect(after.rows.filter((r) => r.trade_id === tClosed).every((r) => r.status === "cancelled")).toBe(true);
    expect(after.rows.find((r) => r.trade_id === tUnrelated)?.status).toBe("pending");
  });
});

describe("CE-03 Section 5: Migration 0032 atomic notification dedup & report_trade_outcome DB guard", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        unresolved_trades integer DEFAULT 0
      );
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        status text DEFAULT 'OPEN',
        execution_state text,
        execution_updated_at timestamptz,
        user_outcome text,
        outcome_target text,
        outcome_platform text,
        outcome_provenance text,
        outcome_reported_at timestamptz,
        outcome_reported_by uuid,
        settled_at timestamptz,
        closed_at timestamptz,
        settlement_verified boolean DEFAULT false,
        verification_method text,
        settlement_proof_path text,
        settlement_note text,
        trigger_proof_path text,
        image_url text,
        unresolved boolean DEFAULT false,
        tp1 numeric,
        tp2 numeric,
        tp3 numeric,
        tp numeric,
        pending_tp numeric,
        scan_audit jsonb
      );
      CREATE TABLE public.notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
        type text NOT NULL,
        trade_id uuid REFERENCES public.trades(id) ON DELETE CASCADE,
        title text NOT NULL,
        body text NOT NULL,
        url text NOT NULL DEFAULT '/',
        read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.is_valid_trade_proof_path(_uid uuid, _tid uuid, _path text)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT true $$;
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    `);

    await db.exec(
      readFileSync(
        new URL("../../../drizzle/migrations/0032_community_outcome_notification_dedup.sql", import.meta.url),
        "utf8",
      ),
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("enforces atomic ON CONFLICT DO NOTHING RETURNING user_id while keeping unrelated types unrestricted", async () => {
    const owner = "10000000-0000-4000-8000-000000000001";
    const h1 = "20000000-0000-4000-8000-000000000002";
    const h2 = "30000000-0000-4000-8000-000000000003";
    const tid = "40000000-0000-4000-8000-000000000004";

    await db.query(
      `INSERT INTO auth.users (id) VALUES ($1::uuid), ($2::uuid), ($3::uuid) ON CONFLICT DO NOTHING`,
      [owner, h1, h2],
    );
    await db.query(
      `INSERT INTO public.trades (id, user_id, status, execution_state) VALUES ($1::uuid, $2::uuid, 'OPEN', 'OPEN')`,
      [tid, owner],
    );

    const first = await db.query<{ user_id: string }>(
      `SELECT user_id FROM public.insert_community_outcome_notifications($1::uuid[], $2::uuid, $3::uuid, 'settlement', 'T', 'B', '/feed?post=1')`,
      [[h1, h2], owner, tid],
    );
    expect(first.rows.map((r) => r.user_id).sort()).toEqual([h1, h2].sort());

    const second = await db.query<{ user_id: string }>(
      `SELECT user_id FROM public.insert_community_outcome_notifications($1::uuid[], $2::uuid, $3::uuid, 'community_trade_outcome', 'T', 'B', '/feed?post=1')`,
      [[h1, h2], owner, tid],
    );
    expect(second.rows).toHaveLength(0);

    // Unrelated notification types (e.g. scan_alert, community_outcome_reminder) can coexist freely
    await db.query(
      `INSERT INTO public.notifications (user_id, actor_id, type, trade_id, title, body, url)
       VALUES
         ($1::uuid, $2::uuid, 'community_outcome_reminder', $3::uuid, 'Reminder', 'R1', '/feed'),
         ($1::uuid, $2::uuid, 'community_outcome_reminder', $3::uuid, 'Reminder 2', 'R2', '/feed')`,
      [h1, owner, tid],
    );
    const total = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public.notifications WHERE trade_id = $1::uuid`,
      [tid],
    );
    expect(total.rows[0].count).toBe("4");
  });

  it("blocks Didn't take on IN_TRADE inside public.report_trade_outcome while allowing valid VOID cancellations and OPEN didn't-take", async () => {
    const owner = "50000000-0000-4000-8000-000000000005";
    const tInTrade = "60000000-0000-4000-8000-000000000006";
    const tCancelValid = "70000000-0000-4000-8000-000000000007";
    const tOpenNotTaken = "80000000-0000-4000-8000-000000000008";

    await db.query(`INSERT INTO auth.users (id) VALUES ($1::uuid) ON CONFLICT DO NOTHING`, [owner]);
    await db.query(`INSERT INTO public.profiles (id) VALUES ($1::uuid) ON CONFLICT DO NOTHING`, [owner]);
    await db.query(
      `INSERT INTO public.trades (id, user_id, status, execution_state)
       VALUES
         ($1::uuid, $4::uuid, 'OPEN', 'IN_TRADE'),
         ($2::uuid, $4::uuid, 'OPEN', 'IN_TRADE'),
         ($3::uuid, $4::uuid, 'OPEN', 'OPEN')`,
      [tInTrade, tCancelValid, tOpenNotTaken, owner],
    );

    await expect(
      db.query(
        `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID', NULL, 'Didn''t take the trade', NULL, NULL)`,
        [tInTrade, owner],
      ),
    ).rejects.toThrow(/did_not_take_blocked_in_trade/);

    const validVoid = await db.query<{ res: { status: string; execution_state: string } }>(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID', NULL, 'Cancelled manually', NULL, NULL) AS res`,
      [tCancelValid, owner],
    );
    expect(validVoid.rows[0].res).toMatchObject({ status: "VOID", execution_state: "IN_TRADE" });

    const validOpenDnt = await db.query<{ res: { status: string; execution_state: string } }>(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID', NULL, 'Didn''t take the trade', NULL, NULL) AS res`,
      [tOpenNotTaken, owner],
    );
    expect(validOpenDnt.rows[0].res).toMatchObject({ status: "VOID", execution_state: "OPEN" });
  });
});
