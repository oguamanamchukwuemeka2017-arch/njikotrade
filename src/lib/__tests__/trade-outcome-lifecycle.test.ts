import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildTradeProofObjectPath,
  isValidLegacyUploadObjectPath,
  isValidTradeProofObjectPath,
  isVerifiedPerformanceTrade,
} from "@/lib/trade-outcomes";
import { reportTradeOutcomeWithDeps } from "@/lib/settlement.functions";

const USER_1 = "11111111-1111-4111-8111-111111111111";
const USER_2 = "22222222-2222-4222-8222-222222222222";
const USER_LEGACY = "33333333-3333-4333-8333-333333333333";
const ADMIN_1 = "99999999-9999-4999-8999-999999999999";

const TRADE_A = "aaaaaaa1-1111-4111-8111-111111111111";
const TRADE_B = "aaaaaaa2-1111-4111-8111-111111111111";
const TRADE_C = "aaaaaaa3-1111-4111-8111-111111111111";
const TRADE_PENDING = "aaaaaaa4-1111-4111-8111-111111111111";
const TRADE_HIST = "aaaaaaa5-1111-4111-8111-111111111111";
const TRADE_SETTLE_V = "aaaaaaa7-1111-4111-8111-111111111111";
const TRADE_SETTLE_REUSE = "aaaaaaa8-1111-4111-8111-111111111111";
const TRADE_CONC_1 = "aaaaaaa9-1111-4111-8111-111111111111";
const TRADE_CONC_2 = "aaaaaa10-1111-4111-8111-111111111111";

describe("trade-outcomes helpers", () => {
  it("validates strict per-user/per-trade proof paths and legacy upload paths consistently", () => {
    const valid = buildTradeProofObjectPath(USER_1, TRADE_A, "win-proof.png");
    expect(valid).toBe(`${USER_1}/proofs/${TRADE_A}/win-proof.png`);
    expect(isValidTradeProofObjectPath(USER_1, TRADE_A, valid)).toBe(true);

    expect(isValidTradeProofObjectPath(USER_2, TRADE_A, valid)).toBe(false);
    expect(isValidTradeProofObjectPath(USER_1, TRADE_B, valid)).toBe(false);
    expect(
      isValidTradeProofObjectPath(USER_1, TRADE_A, `${USER_1}/proofs/${TRADE_A}/../other.png`),
    ).toBe(false);
    expect(
      isValidTradeProofObjectPath(USER_1, TRADE_A, `${USER_1}/proofs/${TRADE_A}/script.js`),
    ).toBe(false);
    expect(isValidTradeProofObjectPath(USER_1, TRADE_A, `${USER_1}/loose.png`)).toBe(false);

    // Legacy upload path `<userId>/<uuid>.<ext>` used by SettleTradeControls screenshot verification.
    expect(isValidLegacyUploadObjectPath(USER_1, `${USER_1}/shot-123.png`)).toBe(true);
    expect(isValidLegacyUploadObjectPath(USER_2, `${USER_1}/shot-123.png`)).toBe(false);
    expect(isValidLegacyUploadObjectPath(USER_1, `${USER_1}/sub/shot-123.png`)).toBe(false);
    expect(isValidLegacyUploadObjectPath(USER_1, `${USER_1}/../shot-123.png`)).toBe(false);
    expect(isValidLegacyUploadObjectPath(USER_1, `${USER_1}/shot-123.svg`)).toBe(false);
  });

  it("distinguishes verified historical/admin outcomes from user_reported and legacy self_reported outcomes", () => {
    expect(
      isVerifiedPerformanceTrade({
        settled_at: "2026-12-12T00:00:00Z",
        settlement_verified: false,
        outcome_provenance: "user_reported",
        verification_method: "user_reported",
        status: "WIN",
      }),
    ).toBe(false);

    expect(
      isVerifiedPerformanceTrade({
        settled_at: "2026-12-10T00:00:00Z",
        settlement_verified: false,
        outcome_provenance: null,
        verification_method: "self_reported",
        status: "LOSS",
      }),
    ).toBe(false);

    expect(
      isVerifiedPerformanceTrade({
        settled_at: "2026-12-10T00:00:00Z",
        settlement_verified: true,
        outcome_provenance: null,
        verification_method: "screenshot",
        status: "WIN",
      }),
    ).toBe(true);

    // Option B2-C: historical pre-0018 admin_review records remain labelled legacy unverified
    // in cards/breakdowns, but are excluded from verified leaderboard statistics.
    expect(
      isVerifiedPerformanceTrade({
        settled_at: "2026-12-10T00:00:00Z",
        settlement_verified: true,
        outcome_provenance: null,
        verification_method: "admin_review",
        status: "LOSS",
      }),
    ).toBe(false);
  });
});

describe("reportTradeOutcomeWithDeps server handler", () => {
  it("allows owner to report execution states and user-reported final outcomes with optional proof", async () => {
    const callReportOutcomeRpc = vi.fn().mockResolvedValue({
      data: {
        trade_id: TRADE_A,
        execution_state: "IN_TRADE",
        status: "WIN",
        user_outcome: "WIN",
        outcome_provenance: "user_reported",
        outcome_reported_at: "2026-12-12T08:00:00Z",
      },
      error: null,
    });

    const res = await reportTradeOutcomeWithDeps(
      USER_1,
      { tradeId: TRADE_A, action: "WIN", note: "Closed at TP1" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_A,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
          user_outcome: null,
        }),
        callReportOutcomeRpc,
      },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.outcome_provenance).toBe("user_reported");
      expect(res.settlement_verified).toBe(false);
      expect(res.user_outcome).toBe("WIN");
    }
    expect(callReportOutcomeRpc).toHaveBeenCalledWith({
      _trade_id: TRADE_A,
      _user_id: USER_1,
      _action: "WIN",
      _proof_path: null,
      _note: "Closed at TP1",
    });
  });

  it("rejects non-owners, cross-trade proof paths, proof on OPEN/IN_TRADE, and already-settled trades", async () => {
    const rpcSpy = vi.fn();

    const nonOwner = await reportTradeOutcomeWithDeps(
      USER_2,
      { tradeId: TRADE_A, action: "WIN" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_A,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(nonOwner).toEqual({
      ok: false,
      reason: "Only the trade creator can report its outcome.",
    });

    const badProof = await reportTradeOutcomeWithDeps(
      USER_1,
      {
        tradeId: TRADE_A,
        action: "WIN",
        proof_path: `${USER_1}/proofs/${TRADE_B}/stolen.png`,
      },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_A,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(badProof).toEqual({
      ok: false,
      reason: "Proof screenshot must belong to your account and this exact trade.",
    });

    const openWithProof = await reportTradeOutcomeWithDeps(
      USER_1,
      {
        tradeId: TRADE_A,
        action: "IN_TRADE",
        proof_path: `${USER_1}/proofs/${TRADE_A}/p.png`,
      },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_A,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(openWithProof).toEqual({
      ok: false,
      reason: "Proof screenshots can only be attached when reporting a final outcome.",
    });

    const settled = await reportTradeOutcomeWithDeps(
      USER_1,
      { tradeId: TRADE_A, action: "LOSS" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_A,
          user_id: USER_1,
          status: "LOSS",
          settled_at: "2026-12-12T07:00:00Z",
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(settled).toEqual({
      ok: false,
      reason: "An outcome has already been recorded for this trade.",
    });
    expect(rpcSpy).not.toHaveBeenCalled();
  });
});

describe("0018_trade_outcome_lifecycle.sql PGlite security & statistics isolation", () => {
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

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        settled_trades integer NOT NULL DEFAULT 0,
        win_rate numeric NOT NULL DEFAULT 0,
        win_streak integer NOT NULL DEFAULT 0,
        roi numeric NOT NULL DEFAULT 0,
        max_drawdown numeric NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        risk_per_trade_pct numeric NOT NULL DEFAULT 1
      );

      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        pair text NOT NULL,
        status text NOT NULL DEFAULT 'PENDING',
        shared boolean NOT NULL DEFAULT false,
        unlock_cost integer NOT NULL DEFAULT 50,
        entry numeric,
        sl numeric,
        tp numeric,
        pending_order_type text,
        pending_entry numeric,
        pending_sl numeric,
        pending_tp numeric,
        risk_reward_ratio numeric,
        image_url text,
        settled_at timestamptz,
        settlement_verified boolean NOT NULL DEFAULT false,
        settlement_proof_path text,
        settlement_note text,
        verification_method text,
        trigger_verified boolean NOT NULL DEFAULT false,
        trigger_proof_path text,
        trigger_note text,
        triggered_at timestamptz,
        unresolved boolean NOT NULL DEFAULT false,
        unresolved_at timestamptz,
        closed_at timestamptz,
        result_r numeric,
        result_currency numeric,
        CONSTRAINT trades_verification_method_check CHECK (
          verification_method IS NULL
          OR verification_method = ANY (ARRAY['screenshot'::text, 'admin_review'::text, 'self_reported'::text])
        )
      );

      CREATE OR REPLACE FUNCTION public.settle_trade(
        _trade_id uuid, _result text, _verified boolean DEFAULT false,
        _proof_path text DEFAULT NULL::text, _note text DEFAULT NULL::text
      ) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
      BEGIN NULL; END;
      $$;
      GRANT EXECUTE ON FUNCTION public.settle_trade(uuid, text, boolean, text, text) TO authenticated;
      GRANT INSERT, SELECT, UPDATE ON public.trades TO authenticated;
      GRANT ALL ON public.trades TO service_role;
      GRANT ALL ON public.profiles TO service_role;

      INSERT INTO auth.users (id) VALUES ('${USER_1}'), ('${USER_2}'), ('${USER_LEGACY}'), ('${ADMIN_1}');
      INSERT INTO public.user_roles (user_id, role) VALUES ('${ADMIN_1}', 'admin');

      -- Existing verified historical stats for USER_1: 1 verified WIN (R:R 2.0 => ROI +2.0%).
      INSERT INTO public.trades (
        id, user_id, pair, status, shared, risk_reward_ratio,
        settled_at, settlement_verified, verification_method
      ) VALUES (
        '${TRADE_HIST}', '${USER_1}', 'XAUUSD', 'WIN', true, 2.0,
        '2026-12-01T10:00:00Z', true, 'screenshot'
      );
      INSERT INTO public.profiles (id, settled_trades, win_rate, win_streak, roi, max_drawdown, unresolved_trades, risk_per_trade_pct)
      VALUES ('${USER_1}', 1, 100.0, 1, 2.00, 0.00, 2, 1);

      -- USER_LEGACY mixes verified historical outcomes with legacy self_reported & unverified rows:
      --   1) screenshot WIN (+2.0R)
      --   2) admin_review LOSS (-1.0R)  -> causes 1.0R drawdown from peak (1 / 102 * 100 = 0.98%)
      --   3) admin_review WIN (+3.0R)  -> final equity = +4.0R, win_streak = 1
      --   4) legacy self_reported LOSS (-1.0R, settlement_verified=false) -> MUST BE EXCLUDED
      --   5) legacy self_reported BE   (0R, settlement_verified=false)    -> MUST BE EXCLUDED
      --   6) legacy unverified BE      (verification_method=NULL, false) -> MUST BE EXCLUDED
      --   7) new user_reported WIN     (+5.0R, outcome_provenance='user_reported') -> handled later
      INSERT INTO public.trades (
        id, user_id, pair, status, shared, risk_reward_ratio,
        settled_at, settlement_verified, verification_method
      ) VALUES
        (gen_random_uuid(), '${USER_LEGACY}', 'EURUSD', 'WIN',  true, 2.0, '2026-12-01T08:00:00Z', true,  'screenshot'),
        (gen_random_uuid(), '${USER_LEGACY}', 'EURUSD', 'LOSS', true, 1.5, '2026-12-02T08:00:00Z', true,  'admin_review'),
        (gen_random_uuid(), '${USER_LEGACY}', 'GBPUSD', 'WIN',  true, 3.0, '2026-12-03T08:00:00Z', true,  'admin_review'),
        (gen_random_uuid(), '${USER_LEGACY}', 'USDJPY', 'LOSS', true, 1.5, '2026-12-04T08:00:00Z', false, 'self_reported'),
        (gen_random_uuid(), '${USER_LEGACY}', 'AUDUSD', 'BE',   true, 1.5, '2026-12-05T08:00:00Z', false, 'self_reported'),
        (gen_random_uuid(), '${USER_LEGACY}', 'USDCAD', 'BE',   true, 1.5, '2026-12-06T08:00:00Z', false, NULL);
      INSERT INTO public.profiles (id, settled_trades, win_rate, win_streak, roi, max_drawdown, unresolved_trades, risk_per_trade_pct)
      VALUES ('${USER_LEGACY}', 0, 0, 0, 0, 0, 0, 1);

      -- Multiple individual trades on the same pair (XAUUSD) plus pending & settle_trade_verified rows.
      INSERT INTO public.trades (id, user_id, pair, status, shared, risk_reward_ratio, unresolved) VALUES
        ('${TRADE_A}', '${USER_1}', 'XAUUSD', 'graded', true, 3.0, true),
        ('${TRADE_B}', '${USER_1}', 'XAUUSD', 'graded', true, 2.5, true),
        ('${TRADE_C}', '${USER_1}', 'EURUSD', 'graded', false, 2.0, false),
        ('${TRADE_SETTLE_V}', '${USER_2}', 'XAUUSD', 'graded', true, 2.0, false),
        ('${TRADE_SETTLE_REUSE}', '${USER_2}', 'EURUSD', 'graded', true, 2.0, false),
        ('${TRADE_CONC_1}', '${USER_2}', 'GBPUSD', 'graded', true, 2.0, false),
        ('${TRADE_CONC_2}', '${USER_2}', 'USDJPY', 'graded', true, 2.0, false);

      INSERT INTO public.profiles (id, settled_trades, win_rate, win_streak, roi, max_drawdown, unresolved_trades, risk_per_trade_pct)
      VALUES ('${USER_2}', 0, 0, 0, 0, 0, 0, 1);

      INSERT INTO public.trades (
        id, user_id, pair, status, shared, pending_order_type, pending_entry, pending_sl, pending_tp
      ) VALUES (
        '${TRADE_PENDING}', '${USER_1}', 'GBPUSD', 'PENDING', true, 'BUY LIMIT', 1.2500, 1.2450, 1.2600
      );
    `);

    await db.exec(
      readFileSync(
        new URL("../../../drizzle/migrations/0018_trade_outcome_lifecycle.sql", import.meta.url),
        "utf8",
      ),
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("preserves historical verified stats on migration without mutating or recalculating them", async () => {
    const prof = await db.query<{
      settled_trades: number;
      win_rate: string;
      win_streak: number;
      roi: string;
      max_drawdown: string;
    }>(`SELECT settled_trades, win_rate::text, win_streak, roi::text, max_drawdown::text FROM public.profiles WHERE id = '${USER_1}'`);
    expect(prof.rows[0].settled_trades).toBe(1);
    expect(Number(prof.rows[0].win_rate)).toBe(100);
    expect(prof.rows[0].win_streak).toBe(1);
    expect(Number(prof.rows[0].roi)).toBe(2);
    expect(Number(prof.rows[0].max_drawdown)).toBe(0);

    const hist = await db.query<{
      outcome_provenance: string | null;
      settlement_verified: boolean;
      status: string;
    }>(`SELECT outcome_provenance, settlement_verified, status FROM public.trades WHERE id = '${TRADE_HIST}'`);
    expect(hist.rows[0]).toEqual({
      outcome_provenance: null,
      settlement_verified: true,
      status: "WIN",
    });
  });

  it("excludes legacy self_reported and unverified rows while preserving verified screenshot & admin_review stats across all 5 metrics", async () => {
    await db.query(`SELECT public.recompute_creator_stats($1::uuid)`, [USER_LEGACY]);

    const legacyProf = await db.query<{
      settled_trades: number;
      win_rate: string;
      win_streak: number;
      roi: string;
      max_drawdown: string;
    }>(
      `SELECT settled_trades, win_rate::text, win_streak, roi::text, max_drawdown::text FROM public.profiles WHERE id = '${USER_LEGACY}'`,
    );

    // Only the 3 verified rows count (WIN +2, LOSS -1, WIN +3):
    //   settled_trades = 3, win_rate = 66.7%, win_streak = 1, roi = 4.00%, max_drawdown = 0.98%
    expect(legacyProf.rows[0].settled_trades).toBe(3);
    expect(Number(legacyProf.rows[0].win_rate)).toBeCloseTo(66.7, 1);
    expect(legacyProf.rows[0].win_streak).toBe(1);
    expect(Number(legacyProf.rows[0].roi)).toBeCloseTo(4.0, 2);
    expect(Number(legacyProf.rows[0].max_drawdown)).toBeCloseTo(0.98, 2);

    // Historical verification_method / outcome_provenance must remain untouched (no bulk backfill).
    const methods = await db.query<{ verification_method: string | null; outcome_provenance: string | null }>(
      `SELECT verification_method, outcome_provenance FROM public.trades WHERE user_id = '${USER_LEGACY}'`,
    );
    expect(methods.rows.every((r) => r.outcome_provenance === null)).toBe(true);
    expect(methods.rows.some((r) => r.verification_method === "self_reported")).toBe(true);
  });

  it("tracks per-trade OPEN/IN_TRADE lifecycles and user-reported outcomes via service_role without altering verified metrics", async () => {
    await db.exec(`SET ROLE service_role;`);

    await db.query(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'OPEN', NULL, NULL)`,
      [TRADE_B, USER_1],
    );
    await db.query(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'IN_TRADE', NULL, NULL)`,
      [TRADE_A, USER_1],
    );
    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'OPEN', NULL, NULL)`, [TRADE_A, USER_1]),
    ).rejects.toThrow(/invalid_state_transition/);

    const execCheck = await db.query<{ id: string; execution_state: string; settled_at: string | null }>(
      `SELECT id, execution_state, settled_at::text FROM public.trades WHERE id IN ('${TRADE_A}', '${TRADE_B}') ORDER BY id`,
    );
    expect(execCheck.rows).toEqual([
      { id: TRADE_A, execution_state: "IN_TRADE", settled_at: null },
      { id: TRADE_B, execution_state: "OPEN", settled_at: null },
    ]);

    // Finalize TRADE_A (IN_TRADE -> WIN) WITHOUT screenshot proof (optional!).
    const winRes = await db.query<{ report_trade_outcome: Record<string, unknown> }>(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'WIN', NULL, 'Took partial + full TP')`,
      [TRADE_A, USER_1],
    );
    expect(winRes.rows[0].report_trade_outcome).toMatchObject({
      trade_id: TRADE_A,
      execution_state: "IN_TRADE",
      status: "WIN",
      user_outcome: "WIN",
      outcome_provenance: "user_reported",
      settlement_verified: false,
    });

    // Finalize TRADE_B directly from OPEN -> LOSS WITH trade-scoped proof path.
    const proofPath = `${USER_1}/proofs/${TRADE_B}/loss-shot.png`;
    const lossRes = await db.query<{ report_trade_outcome: Record<string, unknown> }>(
      `SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'LOSS', $3, 'Stopped out')`,
      [TRADE_B, USER_1, proofPath],
    );
    expect(lossRes.rows[0].report_trade_outcome).toMatchObject({
      trade_id: TRADE_B,
      execution_state: "IN_TRADE",
      status: "LOSS",
      user_outcome: "LOSS",
      outcome_provenance: "user_reported",
      settlement_verified: false,
    });

    await db.exec(`RESET ROLE;`);

    // Verified creator stats MUST remain unchanged (even after recompute_creator_stats!).
    await db.query(`SELECT public.recompute_creator_stats($1::uuid)`, [USER_1]);
    const profAfter = await db.query<{
      settled_trades: number;
      win_rate: string;
      win_streak: number;
      roi: string;
      unresolved_trades: number;
    }>(`SELECT settled_trades, win_rate::text, win_streak, roi::text, unresolved_trades FROM public.profiles WHERE id = '${USER_1}'`);
    expect(profAfter.rows[0]).toEqual({
      settled_trades: 1,
      win_rate: "100.0",
      win_streak: 1,
      roi: "2.00",
      unresolved_trades: 0,
    });

    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'VOID', NULL, NULL)`, [TRADE_A, USER_1]),
    ).rejects.toThrow(/already_settled/);
    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'WIN', $3, NULL)`, [TRADE_C, USER_1, proofPath]),
    ).rejects.toThrow(/invalid_proof_path/);
    await expect(
      db.query(`SELECT public.report_trade_outcome($1::uuid, $2::uuid, 'BE', NULL, NULL)`, [TRADE_C, USER_2]),
    ).rejects.toThrow(/forbidden/);
  });

  it("enforces consistent proof ownership and anti-reuse rules in settle_trade_verified without breaking legacy screenshot verification", async () => {
    await db.exec(`SET ROLE service_role;`);

    // Cross-user proof must fail.
    await expect(
      db.query(
        `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, NULL)`,
        [TRADE_SETTLE_V, USER_2, `${USER_1}/other-user.png`],
      ),
    ).rejects.toThrow(/invalid_proof_path/);

    // Traversal / nested non-proof path must fail.
    await expect(
      db.query(
        `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, NULL)`,
        [TRADE_SETTLE_V, USER_2, `${USER_2}/sub/nested.png`],
      ),
    ).rejects.toThrow(/invalid_proof_path/);

    // Valid legacy upload path `<userId>/<uuid>.png` used by SettleTradeControls succeeds and updates verified stats.
    const legacyShot = `${USER_2}/legacy-verified-win.png`;
    await db.query(
      `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, 'Verified closed profit')`,
      [TRADE_SETTLE_V, USER_2, legacyShot],
    );

    // Reusing the same proof on a different trade MUST be rejected!
    await expect(
      db.query(
        `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, NULL)`,
        [TRADE_SETTLE_REUSE, USER_2, legacyShot],
      ),
    ).rejects.toThrow(/proof_already_used/);

    await db.exec(`RESET ROLE;`);

    const user2Prof = await db.query<{ settled_trades: number; win_rate: string; roi: string }>(
      `SELECT settled_trades, win_rate::text, roi::text FROM public.profiles WHERE id = '${USER_2}'`,
    );
    expect(user2Prof.rows[0]).toEqual({
      settled_trades: 1,
      win_rate: "100.0",
      roi: "2.00",
    });
  });

  it("blocks direct authenticated REST writes to protected outcome fields while preserving share & pending fill updates", async () => {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${USER_1}', false);`);

    // Attacker tries direct REST UPDATE on TRADE_C
    await db.query(`
      UPDATE public.trades
      SET status = 'WIN',
          user_outcome = 'WIN',
          outcome_provenance = 'admin_reviewed',
          settlement_verified = true,
          settled_at = now(),
          settlement_proof_path = '${USER_2}/forged.png',
          execution_state = 'IN_TRADE',
          shared = true,
          unlock_cost = 20
      WHERE id = '${TRADE_C}'
    `);

    // Legitimate pending-trigger promotion by authenticated session MUST still succeed.
    await db.query(`
      UPDATE public.trades
      SET entry = 1.2500,
          sl = 1.2450,
          tp = 1.2600,
          pending_order_type = NULL,
          trigger_verified = true,
          trigger_proof_path = '${USER_1}/fill.png',
          triggered_at = now()
      WHERE id = '${TRADE_PENDING}'
    `);

    // Attacker tries direct REST INSERT of pre-won trade.
    await db.query(`
      INSERT INTO public.trades (
        id, user_id, pair, status, settled_at, settlement_verified, outcome_provenance, user_outcome
      ) VALUES (
        'aaaaaaa6-1111-4111-8111-111111111111', '${USER_1}', 'USDJPY', 'WIN', now(), true, 'admin_reviewed', 'WIN'
      )
    `);

    // Authenticated client must be barred from calling server-only settlement RPCs directly.
    await expect(
      db.query(`SELECT public.report_trade_outcome('${TRADE_C}'::uuid, '${USER_1}'::uuid, 'WIN', NULL, NULL)`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query(`SELECT public.settle_trade('${TRADE_C}'::uuid, 'WIN', true, NULL, NULL)`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query(`SELECT public.settle_trade_verified('${TRADE_C}'::uuid, '${USER_1}'::uuid, 'WIN', true, NULL, NULL)`),
    ).rejects.toThrow(/permission denied/);

    await db.exec(`SELECT set_config('request.jwt.claim.sub', '', false); RESET ROLE;`);

    const tradeCAfter = await db.query<{
      status: string;
      user_outcome: string | null;
      outcome_provenance: string | null;
      settlement_verified: boolean;
      settled_at: string | null;
      settlement_proof_path: string | null;
      shared: boolean;
      unlock_cost: number;
    }>(
      `SELECT status, user_outcome, outcome_provenance, settlement_verified, settled_at::text, settlement_proof_path, shared, unlock_cost FROM public.trades WHERE id = '${TRADE_C}'`,
    );
    expect(tradeCAfter.rows[0]).toEqual({
      status: "graded",
      user_outcome: null,
      outcome_provenance: null,
      settlement_verified: false,
      settled_at: null,
      settlement_proof_path: null,
      shared: true,
      unlock_cost: 20,
    });

    const pendingAfter = await db.query<{
      entry: string;
      pending_order_type: string | null;
      trigger_verified: boolean;
    }>(`SELECT entry::text, pending_order_type, trigger_verified FROM public.trades WHERE id = '${TRADE_PENDING}'`);
    expect(Number(pendingAfter.rows[0].entry)).toBe(1.25);
    expect(pendingAfter.rows[0].pending_order_type).toBeNull();
    expect(pendingAfter.rows[0].trigger_verified).toBe(true);

    const insertedAfter = await db.query<{
      status: string;
      execution_state: string;
      settled_at: string | null;
      settlement_verified: boolean;
      outcome_provenance: string | null;
      user_outcome: string | null;
    }>(
      `SELECT status, execution_state, settled_at::text, settlement_verified, outcome_provenance, user_outcome FROM public.trades WHERE id = 'aaaaaaa6-1111-4111-8111-111111111111'`,
    );
    expect(insertedAfter.rows[0]).toEqual({
      status: "PENDING",
      execution_state: "OPEN",
      settled_at: null,
      settlement_verified: false,
      outcome_provenance: null,
      user_outcome: null,
    });
  });

  it("allows authenticated admin set_trade_status overrides to qualify under verified statistics rules and audits who/when", async () => {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${USER_1}', false);`);
    await expect(
      db.query(`SELECT public.set_trade_status($1::uuid, 'WIN')`, [TRADE_C]),
    ).rejects.toThrow(/forbidden/);

    // Authenticated admin calls SECURITY DEFINER set_trade_status (runs as postgres, bypassing client trigger guard).
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${ADMIN_1}', false);`);
    await db.query(`SELECT public.set_trade_status($1::uuid, 'WIN')`, [TRADE_C]);
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '', false); RESET ROLE;`);

    const cRow = await db.query<{
      status: string;
      user_outcome: string;
      outcome_provenance: string;
      outcome_reported_by: string;
      outcome_reported_at: string | null;
      settlement_verified: boolean;
      verification_method: string;
    }>(
      `SELECT status, user_outcome, outcome_provenance, outcome_reported_by, outcome_reported_at::text, settlement_verified, verification_method FROM public.trades WHERE id = '${TRADE_C}'`,
    );
    expect(cRow.rows[0]).toMatchObject({
      status: "WIN",
      user_outcome: "WIN",
      outcome_provenance: "admin_reviewed",
      outcome_reported_by: ADMIN_1,
      settlement_verified: true,
      verification_method: "admin_review",
    });
    expect(cRow.rows[0].outcome_reported_at).toBeTruthy();

    const prof = await db.query<{ settled_trades: number; win_rate: string; roi: string }>(
      `SELECT settled_trades, win_rate::text, roi::text FROM public.profiles WHERE id = '${USER_1}'`,
    );
    expect(prof.rows[0]).toEqual({
      settled_trades: 2,
      win_rate: "100.0",
      roi: "4.00",
    });
  });

  it("prevents simultaneous settlement requests on different trades from claiming the same proof path", async () => {
    const sharedLegacyProof = `${USER_2}/concurrent-race-shot.png`;
    await db.exec(`SET ROLE service_role;`);

    const settledResults = await Promise.allSettled([
      db.query(
        `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, NULL)`,
        [TRADE_CONC_1, USER_2, sharedLegacyProof],
      ),
      db.query(
        `SELECT public.settle_trade_verified($1::uuid, $2::uuid, 'WIN', true, $3, NULL)`,
        [TRADE_CONC_2, USER_2, sharedLegacyProof],
      ),
    ]);

    const fulfilled = settledResults.filter((r) => r.status === "fulfilled");
    const rejected = settledResults.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/proof_already_used/);

    // Direct duplicate settlement_proof_path write is also blocked by uq_trades_settlement_proof_path.
    await expect(
      db.query(
        `UPDATE public.trades SET settlement_proof_path = $1 WHERE id = $2::uuid`,
        [sharedLegacyProof, TRADE_SETTLE_REUSE],
      ),
    ).rejects.toThrow(/duplicate key|unique/i);

    await db.exec(`RESET ROLE;`);
  });
});
