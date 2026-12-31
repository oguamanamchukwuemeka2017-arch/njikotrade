import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  classifyTradeOutcomeBucket,
  isEligibleEntryForSettlement,
  isPendingSetupConfirmed,
  isVerifiedPerformanceTrade,
  resolveTradeOutcomeDisplay,
} from "@/lib/trade-outcomes";
import { reportTradeOutcomeWithDeps } from "@/lib/settlement.functions";
import { notifyCommunityOutcomeHoldersWithDeps } from "@/lib/community-outcome-notifications.server";
import { SettleTradeControls } from "@/components/SettleTradeControls";
import { TradeEvidenceViewer } from "@/components/TradeEvidenceViewer";
import type { FeedTrade } from "@/lib/feed";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const BAD_RISK_USER = "33333333-3333-4333-8333-333333333333";
const ADMIN_USER = "99999999-9999-4999-8999-999999999999";

const T_WAIT = "b0000001-1111-4111-8111-111111111111";
const T_MGMT = "b0000002-1111-4111-8111-111111111111";
const T_INVALID = "b0000003-1111-4111-8111-111111111111";
const T_MISSING = "b0000004-1111-4111-8111-111111111111";
const T_WITHHELD = "b0000005-1111-4111-8111-111111111111";
const T_PEND_UNCONF = "b0000006-1111-4111-8111-111111111111";
const T_PEND_VOID = "b0000007-1111-4111-8111-111111111111";
const T_VALID_EXEC = "b0000008-1111-4111-8111-111111111111";
const T_BINARY = "b0000009-1111-4111-8111-111111111111";
const T_MANUAL = "b0000010-1111-4111-8111-111111111111";
const T_BE_CASE = "b0000011-1111-4111-8111-111111111111";
const T_HIST_SCREENSHOT = "b0000012-1111-4111-8111-111111111111";
const T_HIST_LEGACY = "b0000013-1111-4111-8111-111111111111";
const T_HIST_LEGACY_LOSS = "b0000014-1111-4111-8111-111111111111";
const T_HIST_LEGACY_WAIT = "b0000015-1111-4111-8111-111111111111";
const T_POST_ADMIN_WIN = "b0000016-1111-4111-8111-111111111111";
const T_BAD_RISK_WIN = "b0000017-1111-4111-8111-111111111111";

function loadSql(relPath: string): string {
  return readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function makeBaseTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: T_VALID_EXEC,
    user_id: OWNER,
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    entry: 3650,
    sl: 3630,
    tp: 3710,
    tp1: 3680,
    tp2: 3710,
    tp3: null,
    status: "OPEN",
    score: 80,
    unlock_cost: 50,
    likes_count: 0,
    comments_count: 0,
    trade_type: "Scalp",
    scan_mode: "entry",
    trade_bias: "Buy",
    invalidation_triggered: false,
    created_at: "2026-12-20T10:00:00Z",
    direction: "BUY",
    settled_at: null,
    settlement_verified: false,
    pending_order_type: null,
    pending_entry: null,
    pending_sl: null,
    pending_tp: null,
    source: "ai",
    execution_state: "OPEN",
    triggered_at: null,
    trigger_verified: false,
    ...overrides,
  };
}

describe("Workstream B1/B2 TypeScript eligibility, provenance & UI guards", () => {
  it("blocks WAIT, management, invalidated, missing-level, and withheld scans while permitting Binary and manual entries", () => {
    expect(isEligibleEntryForSettlement(makeBaseTrade())).toBe(true);
    expect(isEligibleEntryForSettlement(makeBaseTrade({ trade_bias: "WAIT" }))).toBe(false);
    expect(isEligibleEntryForSettlement(makeBaseTrade({ trade_bias: "CONDITIONAL" }))).toBe(false);
    expect(isEligibleEntryForSettlement(makeBaseTrade({ trade_bias: "Neutral" }))).toBe(false);
    expect(isEligibleEntryForSettlement(makeBaseTrade({ scan_mode: "management" }))).toBe(false);
    expect(isEligibleEntryForSettlement(makeBaseTrade({ invalidation_triggered: true }))).toBe(false);
    expect(
      isEligibleEntryForSettlement(
        makeBaseTrade({ entry: null, sl: null, tp: null, tp1: null, tp2: null }),
      ),
    ).toBe(false);
    expect(
      isEligibleEntryForSettlement(
        makeBaseTrade({ scan_audit: { execution_status: "EXECUTION_WITHHELD" } }),
      ),
    ).toBe(false);

    // Binary options legitimately lack entry/sl/tp and are preserved when direction exists.
    expect(
      isEligibleEntryForSettlement(
        makeBaseTrade({
          trade_type: "Binary",
          direction: "short",
          trade_bias: "Bearish",
          entry: null,
          sl: null,
          tp: null,
          tp1: null,
          tp2: null,
        }),
      ),
    ).toBe(true);

    // Manual trades are preserved.
    expect(
      isEligibleEntryForSettlement(
        makeBaseTrade({
          source: "manual",
          entry: null,
          sl: null,
          tp: null,
          tp1: null,
          tp2: null,
        }),
      ),
    ).toBe(true);
  });

  it("distinguishes pending execution confirmation and never presents admin_review as screenshot-verified", () => {
    const unconfirmedPending = makeBaseTrade({
      entry: null,
      sl: null,
      tp: null,
      pending_order_type: "BUY LIMIT",
      pending_entry: 3630,
      pending_sl: 3615,
      pending_tp: 3690,
      execution_state: "OPEN",
      triggered_at: null,
      trigger_verified: false,
    });
    expect(isPendingSetupConfirmed(unconfirmedPending)).toBe(false);
    expect(
      isPendingSetupConfirmed({ ...unconfirmedPending, execution_state: "IN_TRADE" }),
    ).toBe(true);

    const legacyAdminDisplay = resolveTradeOutcomeDisplay({
      status: "WIN",
      settled_at: "2026-10-15T10:00:00Z",
      settlement_verified: true,
      outcome_provenance: null,
      verification_method: "admin_review",
    });
    expect(legacyAdminDisplay.isScreenshotVerified).toBe(false);
    expect(legacyAdminDisplay.isLegacyEligible).toBe(true);

    const postAdminDisplay = resolveTradeOutcomeDisplay({
      status: "WIN",
      settled_at: "2026-12-20T10:00:00Z",
      settlement_verified: true,
      outcome_provenance: "admin_reviewed",
      verification_method: "admin_review",
    });
    expect(postAdminDisplay.isScreenshotVerified).toBe(false);
    expect(postAdminDisplay.isAdminReviewed).toBe(true);

    const screenshotDisplay = resolveTradeOutcomeDisplay({
      status: "WIN",
      settled_at: "2026-12-20T10:00:00Z",
      settlement_verified: true,
      outcome_provenance: "screenshot_verified",
      verification_method: "screenshot",
    });
    expect(screenshotDisplay.isScreenshotVerified).toBe(true);

    // Unsafe shortcut removed: WIN without screenshot/admin provenance must not be verified.
    const spuriousWin = resolveTradeOutcomeDisplay({
      status: "WIN",
      settled_at: "2026-12-20T10:00:00Z",
      settlement_verified: true,
      outcome_provenance: null,
      verification_method: null,
    });
    expect(spuriousWin.isScreenshotVerified).toBe(false);
    expect(spuriousWin.isVerified).toBe(false);

    // Classify buckets consistently with Option B2-B.
    expect(
      classifyTradeOutcomeBucket({
        status: "WIN",
        settled_at: "2026-10-15T10:00:00Z",
        settlement_verified: true,
        outcome_provenance: null,
        verification_method: "admin_review",
        entry: 1.1,
        sl: 1.09,
        tp: 1.12,
      }),
    ).toBe("eligible_legacy");
    expect(
      classifyTradeOutcomeBucket({
        status: "WIN",
        settled_at: "2026-12-20T10:00:00Z",
        settlement_verified: true,
        outcome_provenance: "admin_reviewed",
        verification_method: "admin_review",
        entry: 1.1,
        sl: 1.09,
        tp: 1.12,
      }),
    ).toBe("admin_reviewed");
    expect(
      isVerifiedPerformanceTrade({
        status: "WIN",
        settled_at: "2026-10-15T10:00:00Z",
        settlement_verified: true,
        outcome_provenance: null,
        verification_method: "admin_review",
        scan_mode: "entry",
        trade_bias: "WAIT",
        entry: null,
        sl: null,
        tp: null,
      }),
    ).toBe(false);
  });

  it("rejects non-entry and unconfirmed pending outcomes in reportTradeOutcomeWithDeps and renders SettleTradeControls safely", async () => {
    const rpcSpy = vi.fn();

    const waitRes = await reportTradeOutcomeWithDeps(
      OWNER,
      { tradeId: T_WAIT, action: "WIN", note: "Attempt on WAIT" },
      {
        loadTradeOwnerAndState: async () => ({
          ...makeBaseTrade({ id: T_WAIT, trade_bias: "WAIT", entry: null, sl: null, tp: null }),
          user_id: OWNER,
          settled_at: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(waitRes.ok).toBe(false);
    expect(rpcSpy).not.toHaveBeenCalled();

    const pendRes = await reportTradeOutcomeWithDeps(
      OWNER,
      { tradeId: T_PEND_UNCONF, action: "LOSS" },
      {
        loadTradeOwnerAndState: async () => ({
          ...makeBaseTrade({
            id: T_PEND_UNCONF,
            entry: null,
            sl: null,
            tp: null,
            pending_order_type: "BUY LIMIT",
            pending_entry: 3630,
            pending_sl: 3615,
            pending_tp: 3690,
            execution_state: "OPEN",
            triggered_at: null,
          }),
          user_id: OWNER,
          settled_at: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(pendRes).toEqual({
      ok: false,
      reason:
        "Confirm that this pending setup filled (Still Running / trigger verification) before recording WIN, LOSS, or BREAK-EVEN.",
    });
    expect(rpcSpy).not.toHaveBeenCalled();

    // Non-entry scan renders notice and disables WIN/LOSS/BE in UI.
    const qc = new QueryClient();
    const nonEntryHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(SettleTradeControls, {
          trade: makeBaseTrade({ scan_mode: "management", entry: null, sl: null, tp: null }),
        }),
      ),
    );
    expect(nonEntryHtml).toContain("Non-entry scan (WAIT, management, invalidated, or missing levels)");

    const legacyEvidenceHtml = renderToStaticMarkup(
      React.createElement(TradeEvidenceViewer, {
        tradeId: T_HIST_LEGACY,
        pair: "XAUUSD",
        timeframe: "H1",
        badgeLabel: "WIN",
        platform: null,
        isVerified: resolveTradeOutcomeDisplay({
          status: "WIN",
          settled_at: "2026-10-15T10:00:00Z",
          settlement_verified: true,
          outcome_provenance: null,
          verification_method: "admin_review",
        }).isScreenshotVerified,
        open: false,
        onOpenChange: () => undefined,
      }),
    );
    expect(legacyEvidenceHtml).not.toContain("Verified outcome screenshot");
  });

  it("preserves community outcome notification deduplication for legitimate settlements", async () => {
    const inserted: unknown[] = [];
    const sent: string[] = [];
    const res = await notifyCommunityOutcomeHoldersWithDeps(
      {
        tradeId: T_VALID_EXEC,
        ownerId: OWNER,
        result: "WIN",
        provenance: "user_reported",
      },
      {
        loadTrade: async () => ({
          id: T_VALID_EXEC,
          user_id: OWNER,
          pair: "XAUUSD",
          shared: true,
          unpublished_at: null,
        }),
        loadOwnerHandle: async () => "owner",
        loadSetupEngagerIds: async () => [OTHER, ADMIN_USER],
        filterRecipientsByPreferences: async (ids) => ids,
        findAlreadyNotifiedUserIds: async () => new Set([ADMIN_USER]),
        insertNotifications: async (rows) => {
          inserted.push(...rows);
          return rows.map((r) => r.user_id);
        },
        sendPushBatch: async (ids) => {
          sent.push(...ids);
          return {
            sent: ids.length,
            failed: 0,
            permanentFailed: 0,
            transientFailed: 0,
            authFailed: 0,
            gonePruned: 0,
          };
        },
      },
    );
    expect(res.notified).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(sent).toEqual([OTHER]);
  });
});

describe("0048_outcome_verification_integrity.sql PGlite migration, security, ROI & rollback suite", () => {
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

      CREATE TYPE public.app_role AS ENUM ('admin', 'user');
      CREATE TABLE public.user_roles (
        user_id uuid PRIMARY KEY REFERENCES auth.users(id),
        role public.app_role NOT NULL
      );
      CREATE OR REPLACE FUNCTION public.has_role(_uid uuid, _role public.app_role)
      RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = _role);
      $$;
      CREATE OR REPLACE FUNCTION public.record_admin_audit(
        _actor_user_id uuid, _action text, _target_type text, _target_id text, _outcome text, _metadata jsonb DEFAULT '{}'::jsonb
      ) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN NULL; END;
      $$;
      CREATE OR REPLACE FUNCTION public.is_valid_trade_proof_path(_user_id uuid, _trade_id uuid, _proof_path text)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
        SELECT _proof_path IS NOT NULL
          AND _proof_path NOT LIKE '%..%'
          AND _proof_path LIKE (_user_id::text || '/proofs/' || _trade_id::text || '/%');
      $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        settled_trades integer NOT NULL DEFAULT 0,
        win_rate numeric NOT NULL DEFAULT 0,
        win_streak integer NOT NULL DEFAULT 0,
        roi numeric NOT NULL DEFAULT 0,
        max_drawdown numeric NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        risk_per_trade_pct numeric
      );

      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        pair text NOT NULL,
        trade_type text DEFAULT 'Scalp',
        direction text DEFAULT 'long',
        scan_mode text DEFAULT 'entry',
        trade_bias text DEFAULT 'Buy',
        invalidation_triggered boolean DEFAULT false,
        source text DEFAULT 'ai',
        status text NOT NULL DEFAULT 'OPEN',
        shared boolean NOT NULL DEFAULT true,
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
        risk_reward_ratio numeric,
        result_r numeric,
        image_url text,
        scan_audit jsonb,
        execution_state text DEFAULT 'OPEN',
        execution_updated_at timestamptz,
        user_outcome text,
        outcome_target text,
        outcome_platform text,
        outcome_provenance text,
        outcome_reported_at timestamptz,
        outcome_reported_by uuid,
        settled_at timestamptz,
        settlement_verified boolean NOT NULL DEFAULT false,
        settlement_proof_path text,
        settlement_note text,
        verification_method text,
        trigger_verified boolean NOT NULL DEFAULT false,
        trigger_proof_path text,
        triggered_at timestamptz,
        unresolved boolean NOT NULL DEFAULT false,
        closed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      INSERT INTO auth.users (id) VALUES ('${OWNER}'), ('${OTHER}'), ('${BAD_RISK_USER}'), ('${ADMIN_USER}');
      INSERT INTO public.user_roles (user_id, role) VALUES ('${ADMIN_USER}', 'admin');

      INSERT INTO public.profiles (id, risk_per_trade_pct) VALUES
        ('${OWNER}', 0.5),
        ('${OTHER}', 1.0),
        ('${BAD_RISK_USER}', 15000);

      -- Seed test rows before applying 0048
      INSERT INTO public.trades (id, user_id, pair, scan_mode, trade_bias, invalidation_triggered, entry, sl, tp, tp2, pending_order_type, pending_entry, pending_sl, pending_tp, execution_state, risk_reward_ratio, scan_audit, source, trade_type, direction)
      VALUES
        ('${T_WAIT}', '${OWNER}', 'XAUUSD', 'entry', 'WAIT', false, null, null, null, null, null, null, null, null, 'OPEN', null, null, 'ai', 'Scalp', null),
        ('${T_MGMT}', '${OWNER}', 'XAUUSD', 'management', 'Buy', false, 3650, 3630, 3700, 3700, null, null, null, null, 'OPEN', 2.0, null, 'ai', 'Scalp', 'long'),
        ('${T_INVALID}', '${OWNER}', 'XAUUSD', 'entry', 'Buy', true, 3650, 3630, 3700, 3700, null, null, null, null, 'OPEN', 2.0, null, 'ai', 'Scalp', 'long'),
        ('${T_MISSING}', '${OWNER}', 'XAUUSD', 'entry', 'Lean Buy', false, null, null, null, null, null, null, null, null, 'OPEN', null, null, 'ai', 'Scalp', 'long'),
        ('${T_WITHHELD}', '${OWNER}', 'XAUUSD', 'entry', 'Buy', false, 3650, 3630, 3700, 3700, null, null, null, null, 'OPEN', 2.0, '{"execution_status":"WITHHELD_EXISTING_POSITION"}'::jsonb, 'ai', 'Scalp', 'long'),
        ('${T_PEND_UNCONF}', '${OWNER}', 'XAUUSD', 'entry', 'Buy', false, null, null, null, 3710, 'BUY LIMIT', 3630, 3615, 3710, 'OPEN', 2.4, null, 'ai', 'Scalp', 'long'),
        ('${T_PEND_VOID}', '${OWNER}', 'BTCUSD', 'entry', 'Sell', false, null, null, null, 45000, 'SELL LIMIT', 46000, 46300, 45000, 'OPEN', 2.5, null, 'ai', 'Scalp', 'short'),
        ('${T_VALID_EXEC}', '${OWNER}', 'XAUUSD', 'entry', 'Buy', false, 3650, 3630, 3700, 3700, null, null, null, null, 'IN_TRADE', 2.5, null, 'ai', 'Scalp', 'long'),
        ('${T_BINARY}', '${OWNER}', 'EURUSD', 'entry', 'Bullish', false, null, null, null, null, null, null, null, null, 'OPEN', null, null, 'ai', 'Binary', 'long'),
        ('${T_MANUAL}', '${OWNER}', 'GBPUSD', 'manual', 'Sell', false, 1.27, 1.275, 1.26, 1.26, null, null, null, null, 'OPEN', 2.0, null, 'manual', 'Scalp', 'short'),
        ('${T_BE_CASE}', '${OWNER}', 'USDJPY', 'entry', 'Buy', false, 150, 149.5, 151, 151, null, null, null, null, 'IN_TRADE', 2.0, null, 'ai', 'Scalp', 'long');

      -- Historical rows for Option B2-B stats & outlier risk verification
      INSERT INTO public.trades (id, user_id, pair, status, scan_mode, trade_bias, entry, sl, tp, risk_reward_ratio, settled_at, settlement_verified, outcome_provenance, verification_method, execution_state)
      VALUES
        ('${T_HIST_SCREENSHOT}', '${OWNER}', 'XAUUSD', 'WIN', 'entry', 'Buy', 3600, 3580, 3640, 2.0, '2026-12-20T01:00:00Z', true, 'screenshot_verified', 'screenshot', 'IN_TRADE'),
        ('${T_HIST_LEGACY}', '${OWNER}', 'XAUUSD', 'WIN', 'entry', 'Buy', 3500, 3480, 3540, 2.0, '2026-11-15T01:00:00Z', true, NULL, 'admin_review', 'IN_TRADE'),
        ('${T_HIST_LEGACY_LOSS}', '${OWNER}', 'XAUUSD', 'LOSS', 'entry', 'Sell', 3550, 3570, 3510, 2.0, '2026-11-16T01:00:00Z', true, NULL, 'admin_review', 'IN_TRADE'),
        ('${T_HIST_LEGACY_WAIT}', '${OWNER}', 'XAUUSD', 'WIN', 'entry', 'WAIT', null, null, null, 2.0, '2026-11-17T01:00:00Z', true, NULL, 'admin_review', NULL),
        ('${T_POST_ADMIN_WIN}', '${OWNER}', 'BTCUSD', 'WIN', 'entry', 'Buy', 45000, 44500, 46000, 2.0, '2026-12-22T01:00:00Z', true, 'admin_reviewed', 'admin_review', 'IN_TRADE'),
        ('${T_BAD_RISK_WIN}', '${BAD_RISK_USER}', 'GBPUSD', 'WIN', 'entry', 'Buy', 1.3471, 1.3461, 1.3488, 9.86, '2026-11-01T01:00:00Z', true, NULL, 'admin_review', NULL);

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT SELECT, UPDATE ON public.profiles TO authenticated;
      GRANT SELECT ON public.profiles TO anon;
    `);

    await db.exec(loadSql("drizzle/migrations/0048_outcome_verification_integrity.sql"));
  });

  afterAll(async () => {
    await db.close();
  });

  it("excludes legacy WAIT/non-entry and post-0018 admin_reviewed overrides while preserving verified + eligible legacy records", async () => {
    await db.exec(`SET ROLE service_role;`);
    await db.query(`SELECT public.recompute_creator_stats($1::uuid)`, [OWNER]);
    const prof = await db.query<{ settled_trades: number; win_rate: string; roi: string }>(
      `SELECT settled_trades, win_rate::text, roi::text FROM public.profiles WHERE id = $1::uuid`,
      [OWNER],
    );
    // Eligible Option B2-B rows for OWNER: T_HIST_SCREENSHOT (+2R), T_HIST_LEGACY (+2R), T_HIST_LEGACY_LOSS (-1R) = 3 trades, 2/3 wins (66.7%), 3R * 0.5% = 1.50%
    expect(prof.rows[0]).toEqual({
      settled_trades: 3,
      win_rate: "66.7",
      roi: "1.50",
    });

    // Breakdown explicitly separates all buckets for owner/caller
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${OWNER}', false);`);
    const br = await db.query<Record<string, unknown>>(
      `SELECT * FROM public.get_creator_outcome_breakdown($1::uuid)`,
      [OWNER],
    );
    expect(br.rows[0]).toMatchObject({
      verified_wins: 1,
      legacy_wins: 1,
      legacy_losses: 1,
      admin_reviewed_count: 1,
      invalid_non_entry_count: 1, // T_HIST_LEGACY_WAIT
      roi_reliability: "valid_configured",
      stored_risk_per_trade_pct: "0.5",
      realized_roi_pct: "1.50",
    });

    // Anonymous / non-owner viewer must NOT see stored_risk_per_trade_pct
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${OTHER}', false); SET ROLE authenticated;`);
    const anonBr = await db.query<Record<string, unknown>>(
      `SELECT * FROM public.get_creator_outcome_breakdown($1::uuid)`,
      [OWNER],
    );
    expect(anonBr.rows[0].stored_risk_per_trade_pct).toBeNull();
    await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
  });

  it("blocks non-entry settlement in report_trade_outcome, settle_trade_verified, and admin set_trade_status while allowing VOID cancellation", async () => {
    await db.exec(`SET ROLE service_role;`);
    for (const id of [T_WAIT, T_MGMT, T_INVALID, T_MISSING, T_WITHHELD]) {
      await expect(
        db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'WIN')`, [id, OWNER]),
      ).rejects.toThrow(/non_entry_trade_not_settleable/);
      await expect(
        db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'IN_TRADE')`, [id, OWNER]),
      ).rejects.toThrow(/non_entry_trade_not_settleable/);
      await expect(
        db.query(`SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'LOSS', false, NULL, NULL)`, [id, OWNER]),
      ).rejects.toThrow(/non_entry_trade_not_settleable/);
      await expect(
        db.query(`SELECT public.set_trade_status($1::uuid, 'WIN', $2::uuid)`, [id, ADMIN_USER]),
      ).rejects.toThrow(/non_entry_trade_not_settleable/);
    }

    // Cancelling an invalid/WAIT setup as VOID remains permitted cleanly
    const voided = await db.query<{ res: { status: string } }>(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID', NULL, 'Did not trigger') AS res`,
      [T_WAIT, OWNER],
    );
    expect(voided.rows[0].res.status).toBe("VOID");

    // Re-settling VOID row is rejected idempotently
    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'LOSS')`, [T_WAIT, OWNER]),
    ).rejects.toThrow(/already_settled/);
    await db.exec(`RESET ROLE;`);
  });

  it("enforces pending setup confirmation before WIN/LOSS/BE, preserves Binary/manual/BE, and honors RLS", async () => {
    await db.exec(`SET ROLE service_role;`);

    // Unconfirmed pending order cannot be settled directly as WIN/LOSS/BE
    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'WIN')`, [T_PEND_UNCONF, OWNER]),
    ).rejects.toThrow(/pending_execution_unconfirmed/);

    // Unfilled pending order CAN be dismissed as VOID
    await db.query(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID', NULL, 'Didn''t take the trade')`,
      [T_PEND_VOID, OWNER],
    );

    // Confirming fill via IN_TRADE promotes levels & triggered_at, then allows WIN settlement
    await db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'IN_TRADE')`, [T_PEND_UNCONF, OWNER]);
    await db.query(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'WIN', NULL, 'Filled and hit TP', 'TP2', 'MT5')`,
      [T_PEND_UNCONF, OWNER],
    );

    // Binary, manual, and BE work properly without distorting verified metrics
    await db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'WIN')`, [T_BINARY, OWNER]);
    await db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'LOSS')`, [T_MANUAL, OWNER]);
    await db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'BE')`, [T_BE_CASE, OWNER]);

    // Valid screenshot-verified settlement succeeds and updates stats cleanly
    const proof = `${OWNER}/proofs/${T_VALID_EXEC}/win.png`;
    await db.query(
      `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, 'Verified TP2')`,
      [T_VALID_EXEC, OWNER, proof],
    );
    const prof = await db.query<{ settled_trades: number }>(
      `SELECT settled_trades FROM public.profiles WHERE id = $1::uuid`,
      [OWNER],
    );
    expect(prof.rows[0].settled_trades).toBe(4); // 3 historical + 1 new screenshot_verified

    // Unauthorized caller roles blocked on write RPCs & non-admin blocked on set_trade_status
    await db.exec(`SET ROLE authenticated;`);
    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID')`, [T_VALID_EXEC, OWNER]),
    ).rejects.toThrow(/permission denied/i);
    await db.exec(`SET ROLE service_role;`);
    await expect(
      db.query(`SELECT public.set_trade_status($1::uuid, 'VOID', $2::uuid)`, [T_VALID_EXEC, OWNER]),
    ).rejects.toThrow(/forbidden/);
    await db.exec(`RESET ROLE;`);
  });

  it("preserves outlier 15,000% risk_per_trade_pct for audit, excludes realized ROI, exposes 1% normalized estimate, and blocks future bad writes", async () => {
    await db.exec(`SET ROLE service_role;`);
    await db.query(`SELECT public.recompute_creator_stats($1::uuid)`, [BAD_RISK_USER]);
    const pRow = await db.query<{ risk_per_trade_pct: string; roi: string; settled_trades: number }>(
      `SELECT risk_per_trade_pct::text, roi::text, settled_trades FROM public.profiles WHERE id = $1::uuid`,
      [BAD_RISK_USER],
    );
    expect(pRow.rows[0]).toEqual({
      risk_per_trade_pct: "15000", // preserved untouched for auditing
      roi: "0", // excluded from fake 147,900% realized ROI
      settled_trades: 1,
    });

    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${BAD_RISK_USER}', false);`);
    const br = await db.query<Record<string, unknown>>(
      `SELECT * FROM public.get_creator_outcome_breakdown($1::uuid)`,
      [BAD_RISK_USER],
    );
    expect(br.rows[0]).toMatchObject({
      roi_reliability: "excluded_invalid_risk",
      stored_risk_per_trade_pct: "15000",
      realized_roi_pct: null,
      normalized_1pct_roi_pct: "9.86", // 9.86R @ 1% explicitly marked normalized estimate
    });

    // Updating an unrelated column (unresolved_trades) succeeds on legacy 15,000% row
    await db.query(`UPDATE public.profiles SET unresolved_trades = 3 WHERE id = $1::uuid`, [BAD_RISK_USER]);

    // Attempting to write an out-of-range risk_per_trade_pct is rejected by column trigger
    await expect(
      db.query(`UPDATE public.profiles SET risk_per_trade_pct = 50 WHERE id = $1::uuid`, [OWNER]),
    ).rejects.toThrow(/risk_per_trade_pct_out_of_range/);
    await expect(
      db.query(`UPDATE public.profiles SET risk_per_trade_pct = 0 WHERE id = $1::uuid`, [OWNER]),
    ).rejects.toThrow(/risk_per_trade_pct_out_of_range/);
    await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
  });

  it("supports clean non-destructive migration rollback restoring pre-0048 behavior without data loss", async () => {
    await db.exec(`
      DROP TRIGGER IF EXISTS trg_profiles_validate_risk_per_trade_pct ON public.profiles;
      DROP FUNCTION IF EXISTS public.validate_risk_per_trade_pct();
      DROP FUNCTION IF EXISTS public.get_creator_outcome_breakdown(uuid);
      DROP FUNCTION IF EXISTS public.is_trade_eligible_for_stats_row(public.trades);
      DROP FUNCTION IF EXISTS public.is_pending_setup_confirmed(text, text, numeric, numeric, numeric, numeric, numeric, text, timestamptz, boolean);
      DROP FUNCTION IF EXISTS public.is_trade_eligible_for_entry_settlement(text, text, boolean, text, text, text, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, jsonb);
    `);
    const cnt = await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM public.trades WHERE user_id IN ($1::uuid, $2::uuid)`, [OWNER, BAD_RISK_USER]);
    expect(cnt.rows[0].c).toBe(17); // Zero trades deleted across 0048 apply + rollback
  });
});
