import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isVerifiedPerformanceTrade, resolveTradeOutcomeDisplay } from "@/lib/trade-outcomes";

const FOUNDER = "11111111-1111-4111-8111-111111111111";
const VERIFIED_TRADER = "22222222-2222-4222-8222-222222222222";
const MIXED_TRADER = "33333333-3333-4333-8333-333333333333";

function loadSql(relPath: string): string {
  return readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Workstream B3 Option B2-C & Leaderboard Option L1", () => {
  it("excludes pre-0018 admin_review records from TypeScript isVerifiedPerformanceTrade while preserving legacy display metadata", () => {
    const legacyAdminTrade = {
      status: "WIN",
      settled_at: "2026-11-15T01:00:00Z",
      settlement_verified: true,
      outcome_provenance: null,
      verification_method: "admin_review",
      scan_mode: "entry",
      trade_bias: "Buy",
      entry: 3500,
      sl: 3480,
      tp: 3540,
      execution_state: "IN_TRADE",
    };
    expect(isVerifiedPerformanceTrade(legacyAdminTrade)).toBe(false);
    const disp = resolveTradeOutcomeDisplay(legacyAdminTrade);
    expect(disp.isScreenshotVerified).toBe(false);
    expect(disp.isLegacyEligible).toBe(true);

    expect(
      isVerifiedPerformanceTrade({
        ...legacyAdminTrade,
        outcome_provenance: "screenshot_verified",
        verification_method: "screenshot",
      }),
    ).toBe(true);
  });

  describe("Isolated PostgreSQL (0048 -> 0049 Option B2-C & L1)", () => {
    let db: PGlite;

    beforeAll(async () => {
      db = new PGlite();
      await db.exec(`
        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN;
        CREATE TABLE auth.users (id uuid PRIMARY KEY);
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
        $$;
        CREATE TABLE public.user_roles (
          user_id uuid PRIMARY KEY REFERENCES auth.users(id),
          role text NOT NULL
        );
        CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role text) RETURNS boolean
        LANGUAGE sql STABLE AS $$
          SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role);
        $$;
        CREATE TABLE public.profiles (
          id uuid PRIMARY KEY REFERENCES auth.users(id),
          handle text,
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
        INSERT INTO auth.users (id) VALUES ('${FOUNDER}'), ('${VERIFIED_TRADER}'), ('${MIXED_TRADER}');
        INSERT INTO public.profiles (id, handle, risk_per_trade_pct) VALUES
          ('${FOUNDER}', 'joshdehustler2017', 1.0),
          ('${VERIFIED_TRADER}', 'rinnfx', 1.0),
          ('${MIXED_TRADER}', 'pkemzy6', 0.5);
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
        GRANT SELECT, UPDATE ON public.profiles TO authenticated;
        GRANT SELECT ON public.profiles TO anon;
      `);

      // Seed 12 pre-0018 admin_review wins on FOUNDER, 10 screenshot wins on VERIFIED_TRADER, 2 screenshot + 3 admin_review on MIXED_TRADER
      for (let i = 0; i < 12; i++) {
        await db.query(
          `INSERT INTO public.trades (user_id, pair, status, scan_mode, trade_bias, entry, sl, tp, risk_reward_ratio, settled_at, settlement_verified, outcome_provenance, verification_method, execution_state)
           VALUES ($1::uuid, 'XAUUSD', 'WIN', 'entry', 'Buy', 3600, 3580, 3640, 2.0, '2026-11-10T01:00:00Z', true, NULL, 'admin_review', 'IN_TRADE')`,
          [FOUNDER],
        );
      }
      for (let i = 0; i < 10; i++) {
        await db.query(
          `INSERT INTO public.trades (user_id, pair, status, scan_mode, trade_bias, entry, sl, tp, risk_reward_ratio, settled_at, settlement_verified, outcome_provenance, verification_method, execution_state)
           VALUES ($1::uuid, 'XAUUSD', 'WIN', 'entry', 'Buy', 3600, 3580, 3630, 1.5, '2026-12-20T01:00:00Z', true, 'screenshot_verified', 'screenshot', 'IN_TRADE')`,
          [VERIFIED_TRADER],
        );
      }
      for (let i = 0; i < 2; i++) {
        await db.query(
          `INSERT INTO public.trades (user_id, pair, status, scan_mode, trade_bias, entry, sl, tp, risk_reward_ratio, settled_at, settlement_verified, outcome_provenance, verification_method, execution_state)
           VALUES ($1::uuid, 'XAUUSD', 'WIN', 'entry', 'Buy', 3600, 3580, 3655.6, 2.78, '2026-12-21T01:00:00Z', true, 'screenshot_verified', 'screenshot', 'IN_TRADE')`,
          [MIXED_TRADER],
        );
      }
      for (let i = 0; i < 3; i++) {
        await db.query(
          `INSERT INTO public.trades (user_id, pair, status, scan_mode, trade_bias, entry, sl, tp, risk_reward_ratio, settled_at, settlement_verified, outcome_provenance, verification_method, execution_state)
           VALUES ($1::uuid, 'XAUUSD', 'WIN', 'entry', 'Buy', 3500, 3480, 3540, 2.0, '2026-11-12T01:00:00Z', true, NULL, 'admin_review', 'IN_TRADE')`,
          [MIXED_TRADER],
        );
      }

      await db.exec(loadSql("drizzle/migrations/0048_outcome_verification_integrity.sql"));
    });

    afterAll(async () => {
      await db.close();
    });

    it("separates legacy admin outcomes under 0049 without deleting any trade row and enforces Option L1 (10+ screenshot-verified)", async () => {
      await db.exec(`SET ROLE service_role;`);

      // Under 0048 (Option B2-B), FOUNDER qualified with 12 legacy admin trades
      const before = await db.query<{ handle: string; settled_trades: number; roi: string }>(
        `SELECT handle, settled_trades, roi::text FROM public.profiles ORDER BY handle`,
      );
      expect(before.rows).toEqual([
        { handle: "joshdehustler2017", settled_trades: 12, roi: "24.00" },
        { handle: "pkemzy6", settled_trades: 5, roi: "5.78" },
        { handle: "rinnfx", settled_trades: 10, roi: "15.00" },
      ]);

      // Apply candidate migration 0049 (Option B2-C) as migration owner, then query under service_role
      await db.exec(`RESET ROLE;`);
      await db.exec(loadSql("drizzle/migrations/0049_legacy_admin_outcome_separation.sql"));
      await db.exec(`SET ROLE service_role;`);

      // All 27 historical trade rows preserved intact
      const cnt = await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM public.trades`);
      expect(cnt.rows[0].c).toBe(27);

      // Headline stats now strictly reflect screenshot-verified trades only
      const after = await db.query<{ handle: string; settled_trades: number; win_rate: string; roi: string }>(
        `SELECT handle, settled_trades, win_rate::text, roi::text FROM public.profiles ORDER BY handle`,
      );
      expect(after.rows).toEqual([
        { handle: "joshdehustler2017", settled_trades: 0, win_rate: "0", roi: "0.00" },
        { handle: "pkemzy6", settled_trades: 2, win_rate: "100.0", roi: "2.78" },
        { handle: "rinnfx", settled_trades: 10, win_rate: "100.0", roi: "15.00" },
      ]);

      // Option L1 leaderboard qualification (settled_trades >= 10) retains only VERIFIED_TRADER
      const l1 = await db.query<{ handle: string }>(
        `SELECT handle FROM public.profiles WHERE settled_trades >= 10 ORDER BY roi DESC`,
      );
      expect(l1.rows).toEqual([{ handle: "rinnfx" }]);

      // Legacy admin records remain cleanly separated & visible inside get_creator_outcome_breakdown
      const founderBr = await db.query<Record<string, unknown>>(
        `SELECT verified_wins, legacy_wins, normalized_1pct_roi_pct FROM public.get_creator_outcome_breakdown($1::uuid)`,
        [FOUNDER],
      );
      expect(founderBr.rows[0]).toEqual({
        verified_wins: 0,
        legacy_wins: 12,
        normalized_1pct_roi_pct: "0.00",
      });

      const mixedBr = await db.query<Record<string, unknown>>(
        `SELECT verified_wins, legacy_wins, realized_roi_pct, normalized_1pct_roi_pct FROM public.get_creator_outcome_breakdown($1::uuid)`,
        [MIXED_TRADER],
      );
      expect(mixedBr.rows[0]).toEqual({
        verified_wins: 2,
        legacy_wins: 3,
        realized_roi_pct: "2.78",
        normalized_1pct_roi_pct: "5.56",
      });

      // Verify clean non-destructive rollback back to 0048 restores Option B2-B identically
      await db.exec(`RESET ROLE;`);
      await db.exec(loadSql("drizzle/migrations/0048_outcome_verification_integrity.sql"));
      await db.exec(`SET ROLE service_role;`);
      const restored = await db.query<{ settled_trades: number }>(
        `SELECT settled_trades FROM public.profiles WHERE id = $1::uuid`,
        [FOUNDER],
      );
      expect(restored.rows[0].settled_trades).toBe(12);
      await db.exec(`RESET ROLE;`);
    });
  });
});
