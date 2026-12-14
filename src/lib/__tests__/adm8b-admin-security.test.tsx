import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  activateAiPromptVersionServer,
  adjustUserCreditsServer,
  adminResetFreeScansServer,
  changeAdminPinServer,
  getAiPromptForEditServer,
  grantAdminRoleServer,
  issueAdminStepUpServer,
  listAdminAuditLogsServer,
  listAiPromptsServer,
  sanitizeAuditMetadata,
  saveAiPromptVersionServer,
  savePaymentMethodFlagsServer,
  setTradeStatusAdminServer,
  type AdminAuditLogEntry,
  type AdminSecurityDeps,
} from "@/lib/admin-security.server";
import {
  getGeminiConfigSummaryServer,
  savePaymentProviderConfigServer,
  type CredentialDeps,
} from "@/lib/admin-credentials.server";

const ADMIN_ID = "99999999-9999-4999-8999-999999999999";
const ADMIN_2_ID = "88888888-8888-4888-8888-888888888888";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const SESS_A = "aaaaaaaa-0000-4000-8000-000000000001";
const SESS_B = "bbbbbbbb-0000-4000-8000-000000000002";
const SESS_2 = "cccccccc-0000-4000-8000-000000000003";
const SESS_U = "dddddddd-0000-4000-8000-000000000004";
const MASTER_PROMPT_ID = "50d7d8b3-a39b-4a5d-b048-18bc89e23c92";
const TRADE_ID = "aaaaaaa1-1111-4111-8111-111111111111";

describe("ADM-8B-2 SQL security (0026 + 0027 in PGlite)", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      INSERT INTO auth.users (id) VALUES
        ('${ADMIN_ID}'), ('${ADMIN_2_ID}'), ('${USER_ID}');

      CREATE TABLE auth.sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        not_after timestamptz NULL
      );
      INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ('${SESS_A}', '${ADMIN_ID}', now() + interval '1 day'),
        ('${SESS_B}', '${ADMIN_ID}', now() + interval '1 day'),
        ('${SESS_2}', '${ADMIN_2_ID}', now() + interval '1 day'),
        ('${SESS_U}', '${USER_ID}', now() + interval '1 day');

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;

      CREATE TYPE public.app_role AS ENUM ('admin', 'user');
      CREATE TABLE public.user_roles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        role public.app_role NOT NULL,
        UNIQUE (user_id, role)
      );
      INSERT INTO public.user_roles (user_id, role) VALUES
        ('${ADMIN_ID}', 'admin'),
        ('${ADMIN_2_ID}', 'admin');

      CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
      AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        handle text,
        display_name text,
        avatar_url text,
        credits integer NOT NULL DEFAULT 0,
        signup_bonus_claimed boolean NOT NULL DEFAULT false,
        referral_count integer NOT NULL DEFAULT 0,
        referral_credits_earned integer NOT NULL DEFAULT 0,
        creator_access_granted boolean NOT NULL DEFAULT false,
        payout_approved boolean NOT NULL DEFAULT false,
        purchased_credits integer NOT NULL DEFAULT 0,
        cash_ngn integer NOT NULL DEFAULT 0,
        creator_earnings_ngn integer NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        free_scans_remaining integer NOT NULL DEFAULT 0,
        free_scans_expires_at timestamptz,
        onboarding_free_scans_granted integer NOT NULL DEFAULT 0,
        onboarding_free_scans_used integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_used integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_allowed integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.profiles (id, handle, credits) VALUES
        ('${ADMIN_ID}', 'admin', 100),
        ('${ADMIN_2_ID}', 'admin2', 100),
        ('${USER_ID}', 'trader1', 50);

      CREATE TABLE public.credit_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        type text NOT NULL,
        amount integer NOT NULL,
        description text
      );

      CREATE TABLE public.trades (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        pair text,
        timeframe text,
        trade_type text,
        status text,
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
        settlement_verified boolean NOT NULL DEFAULT false,
        verification_method text,
        settlement_note text,
        unresolved boolean NOT NULL DEFAULT false,
        resolution_deadline_at timestamptz,
        unresolved_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.trades (id, user_id, pair, timeframe, status)
        VALUES ('${TRADE_ID}', '${USER_ID}', 'XAUUSD', 'H1', 'OPEN');

      CREATE TABLE public.creator_payouts (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        amount_ngn integer NOT NULL,
        payout_details text,
        status text NOT NULL DEFAULT 'pending',
        admin_note text,
        requested_at timestamptz NOT NULL DEFAULT now(),
        paid_at timestamptz
      );

      CREATE OR REPLACE FUNCTION public.recompute_creator_stats(_user_id uuid)
      RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;

      CREATE TABLE public.ai_prompts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        version_label text NOT NULL,
        content text NOT NULL,
        char_count integer NOT NULL,
        active boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        kind text NOT NULL DEFAULT 'scan'
      );
      INSERT INTO public.ai_prompts (id, version_label, content, char_count, active)
        VALUES ('${MASTER_PROMPT_ID}', 'v39.0-njikotrade-production', 'PROPRIETARY_MASTER_PROMPT_V39', 29, true);

      CREATE TABLE public.ai_provider_config (
        provider text PRIMARY KEY,
        api_key text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.ai_provider_config (provider, api_key)
        VALUES ('gemini', 'AIzaSyTestSecretKey1234567890');

      CREATE TABLE public.payment_provider_config (
        provider text PRIMARY KEY,
        public_key text,
        secret_key text,
        webhook_url text,
        live boolean NOT NULL DEFAULT false,
        public_key_test text,
        secret_key_test text,
        public_key_live text,
        secret_key_live text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.payment_provider_config (provider, secret_key_live, live)
        VALUES ('korapay', 'sk_live_secret_123456', true);

      CREATE TABLE public.platform_settings (
        id boolean PRIMARY KEY DEFAULT true,
        usd_enabled boolean NOT NULL DEFAULT true,
        usdt_enabled boolean NOT NULL DEFAULT true,
        creator_revenue_share_pct integer NOT NULL DEFAULT 30,
        whatsapp_url text,
        telegram_url text,
        youtube_url text,
        instagram_url text,
        tiktok_url text,
        x_url text,
        support_whatsapp_url text,
        support_telegram_url text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.platform_settings (id) VALUES (true);
      CREATE POLICY "platform_settings singleton read" ON public.platform_settings FOR SELECT TO anon, authenticated USING (id = true);
      CREATE POLICY "platform_settings admin write" ON public.platform_settings FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));

      CREATE TABLE public.scan_field_map (
        id text PRIMARY KEY DEFAULT 'default',
        mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.scan_field_map (id, mapping) VALUES ('default', '{}'::jsonb);
      CREATE POLICY "Admins can read scan field map" ON public.scan_field_map FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
      CREATE POLICY "Admins can update scan field map" ON public.scan_field_map FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

      CREATE TABLE public.monetization_settings (
        id boolean PRIMARY KEY DEFAULT true,
        gate_enabled boolean NOT NULL DEFAULT true,
        daily_free_scans integer NOT NULL DEFAULT 2,
        daily_ad_unlocks integer NOT NULL DEFAULT 2,
        min_stop_xauusd numeric NOT NULL DEFAULT 8,
        min_stop_btcusd numeric NOT NULL DEFAULT 60,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.monetization_settings (id) VALUES (true);
      CREATE POLICY "monetization settings readable" ON public.monetization_settings FOR SELECT TO anon, authenticated USING (id = true);
      CREATE POLICY "admins manage monetization settings" ON public.monetization_settings FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));

      CREATE TABLE public.ad_networks (
        network text PRIMARY KEY,
        enabled boolean NOT NULL DEFAULT false,
        credentials jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.ad_networks (network, enabled) VALUES ('adsterra', true);
      CREATE POLICY "ad networks readable" ON public.ad_networks FOR SELECT TO public USING (true);
      CREATE POLICY "admins manage ad networks" ON public.ad_networks FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'));

      CREATE TABLE public.social_links (
        platform text PRIMARY KEY,
        url text,
        channel_id text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.social_links (platform, url) VALUES ('youtube', 'https://youtube.com/@njikotrade');
      CREATE POLICY "Social links are public" ON public.social_links FOR SELECT TO public USING (true);
      CREATE POLICY "Admins manage social links" ON public.social_links FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));

      CREATE TABLE public.tutorial_links (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title text NOT NULL,
        url text NOT NULL,
        description text,
        topic text NOT NULL DEFAULT 'General',
        duration text,
        sort_order integer NOT NULL DEFAULT 0
      );
      INSERT INTO public.tutorial_links (title, url) VALUES ('Intro', 'https://youtu.be/dQw4w9WgXcQ');
      CREATE POLICY "Tutorial links are public" ON public.tutorial_links FOR SELECT TO public USING (true);
      CREATE POLICY "Admins insert tutorial links" ON public.tutorial_links FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));

      CREATE FUNCTION public.flag_unresolved_trades() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END; $$;

      CREATE TABLE public.admin_pins (
        user_id uuid PRIMARY KEY,
        pin_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      -- Preserve pre-existing production-style bcrypt PIN row for ADMIN_ID ("739204")
      INSERT INTO public.admin_pins (user_id, pin_hash)
        VALUES ('${ADMIN_ID}', extensions.crypt('739204', extensions.gen_salt('bf', 4)));

      CREATE FUNCTION public.set_admin_pin(_pin text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.admin_delete_trades_before_today() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END; $$;
      CREATE FUNCTION public.adjust_credits(_user_id uuid, _delta integer, _description text) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END; $$;
      CREATE FUNCTION public.admin_reset_free_scans(_user_id uuid, _count integer DEFAULT 3) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END; $$;
      CREATE FUNCTION public.grant_admin_role(_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.set_trade_status(_trade_id uuid, _status text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.admin_resolve_payout(_payout_id uuid, _status text, _note text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.admin_set_creator_flags(_user_id uuid, _creator_access boolean DEFAULT NULL, _payout_approved boolean DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.admin_list_users(_search text DEFAULT NULL, _limit integer DEFAULT 50) RETURNS SETOF public.profiles LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.admin_list_payouts(_status text DEFAULT NULL) RETURNS SETOF public.creator_payouts LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.admin_list_unresolved_trades() RETURNS SETOF public.trades LANGUAGE plpgsql AS $$ BEGIN END; $$;
    `);

    const sql0026 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0026_adm8b1_protect_credentials.sql"),
      "utf8",
    );
    const sql0027 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0027_adm8b2_prompts_stepup_audit.sql"),
      "utf8",
    );
    await db.exec(sql0026);
    await db.exec(sql0027);
  }, 30_000);

  afterAll(async () => {
    await db.close();
  });

  it("blocks anon and authenticated (including admin JWT) from ai_prompts, credentials, admin_pins, stepup_sessions, and locked RPCs while preserving Master Prompt v39.0", async () => {
    const privs = await db.query<{
      anon_prompts: boolean;
      auth_prompts: boolean;
      svc_prompts: boolean;
      auth_adjust: boolean;
      auth_grant: boolean;
      auth_trade: boolean;
      auth_verify_pin: boolean;
      old_set_pin_exists: boolean;
    }>(`
      SELECT
        has_table_privilege('anon', 'public.ai_prompts', 'SELECT') AS anon_prompts,
        has_table_privilege('authenticated', 'public.ai_prompts', 'SELECT') AS auth_prompts,
        has_table_privilege('service_role', 'public.ai_prompts', 'SELECT') AS svc_prompts,
        has_function_privilege('authenticated', 'public.adjust_credits(uuid, integer, text, uuid)', 'EXECUTE') AS auth_adjust,
        has_function_privilege('authenticated', 'public.grant_admin_role(uuid, uuid)', 'EXECUTE') AS auth_grant,
        has_function_privilege('authenticated', 'public.set_trade_status(uuid, text, uuid)', 'EXECUTE') AS auth_trade,
        has_function_privilege('authenticated', 'public.verify_admin_pin(text)', 'EXECUTE') AS auth_verify_pin,
        EXISTS (
          SELECT 1 FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'set_admin_pin'
        ) AS old_set_pin_exists
    `);
    expect(privs.rows[0]).toEqual({
      anon_prompts: false,
      auth_prompts: false,
      svc_prompts: true,
      auth_adjust: false,
      auth_grant: false,
      auth_trade: false,
      auth_verify_pin: false,
      old_set_pin_exists: false,
    });

    // Even an authenticated admin session cannot read ai_prompts or mutate platform_settings/user_roles directly.
    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);`);
    await expect(db.query("SELECT content FROM public.ai_prompts")).rejects.toThrow(/permission denied/);
    await db.exec("ROLLBACK;");

    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);`);
    await expect(db.query("UPDATE public.platform_settings SET usd_enabled = false")).rejects.toThrow(/permission denied/);
    await db.exec("ROLLBACK;");

    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);`);
    await expect(db.query(`INSERT INTO public.user_roles (user_id, role) VALUES ('${USER_ID}', 'admin')`)).rejects.toThrow(/permission denied/);
    await db.exec("ROLLBACK;");

    // Customer reads remain intact on public/singleton config tables, while direct client writes & scan_field_map / flag_unresolved_trades are blocked.
    const runAsAuth = async (uid: string, sql: string) => {
      await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', true);`);
      try {
        return await db.query(sql);
      } finally {
        await db.exec("ROLLBACK;").catch(() => {});
      }
    };

    expect((await runAsAuth(USER_ID, "SELECT usd_enabled, usdt_enabled FROM public.platform_settings WHERE id = true")).rows).toHaveLength(1);
    expect((await runAsAuth(USER_ID, "SELECT gate_enabled FROM public.monetization_settings WHERE id = true")).rows).toHaveLength(1);
    expect((await runAsAuth(USER_ID, "SELECT network FROM public.ad_networks")).rows).toHaveLength(1);
    expect((await runAsAuth(USER_ID, "SELECT platform FROM public.social_links")).rows).toHaveLength(1);
    expect((await runAsAuth(USER_ID, "SELECT title FROM public.tutorial_links")).rows).toHaveLength(1);
    await expect(runAsAuth(USER_ID, "SELECT mapping FROM public.scan_field_map")).rejects.toThrow(/permission denied/);
    await expect(runAsAuth(USER_ID, "UPDATE public.monetization_settings SET daily_free_scans = 99")).rejects.toThrow(/permission denied/);
    await expect(runAsAuth(USER_ID, "UPDATE public.ad_networks SET enabled = false")).rejects.toThrow(/permission denied/);
    await expect(runAsAuth(USER_ID, "UPDATE public.social_links SET url = 'https://evil.example'")).rejects.toThrow(/permission denied/);
    await expect(runAsAuth(USER_ID, "DELETE FROM public.tutorial_links")).rejects.toThrow(/permission denied/);
    await expect(runAsAuth(USER_ID, "SELECT public.flag_unresolved_trades()")).rejects.toThrow(/permission denied/);

    // service_role (scan-engine.server.ts) still reads Master Prompt v39.0 intact.
    const promptRow = await db.query<{ version_label: string; content: string; active: boolean }>(
      `SELECT version_label, content, active FROM public.ai_prompts WHERE id = '${MASTER_PROMPT_ID}'`,
    );
    expect(promptRow.rows[0]).toEqual({
      version_label: "v39.0-njikotrade-production",
      content: "PROPRIETARY_MASTER_PROMPT_V39",
      active: true,
    });
  });

  it("enforces step-up session binding, expiration, revocation, brute-force lockout, PIN rotation, and admin enrollment", async () => {
    // Fail-closed when auth_session_id is missing or non-UUID.
    const missingSessIssue = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.issue_admin_stepup_for_user('${ADMIN_ID}', '739204', NULL, 900) AS res`,
    );
    expect(missingSessIssue.rows[0].res).toMatchObject({ ok: false, error: "missing_auth_session" });

    // Existing production-style PIN hash works after migration 0027 when paired with live auth.sessions row.
    const issued = await db.query<{ res: { ok: boolean; token?: string; expires_at?: string } }>(
      `SELECT public.issue_admin_stepup_for_user('${ADMIN_ID}', '739204', '${SESS_A}', 900) AS res`,
    );
    expect(issued.rows[0].res.ok).toBe(true);
    const tokenA = issued.rows[0].res.token!;
    expect(tokenA.length).toBeGreaterThanOrEqual(64);

    // Valid token + matching live session succeeds.
    const okCheck = await db.query<{ res: { ok: boolean } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_ID}', '${tokenA}', '${SESS_A}') AS res`,
    );
    expect(okCheck.rows[0].res.ok).toBe(true);

    // Missing auth session id fails closed even with a valid token.
    const missingSessVerify = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_ID}', '${tokenA}', NULL) AS res`,
    );
    expect(missingSessVerify.rows[0].res).toMatchObject({ ok: false, error: "missing_auth_session" });

    // Wrong session rejected.
    const badSess = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_ID}', '${tokenA}', '${SESS_B}') AS res`,
    );
    expect(badSess.rows[0].res).toMatchObject({ ok: false, error: "session_mismatch" });

    // Wrong admin user rejected (even with their own valid session, or with another user's session).
    const badActorSess = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_2_ID}', '${tokenA}', '${SESS_A}') AS res`,
    );
    expect(badActorSess.rows[0].res).toMatchObject({ ok: false, error: "auth_session_revoked" });

    const badActor = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_2_ID}', '${tokenA}', '${SESS_2}') AS res`,
    );
    expect(badActor.rows[0].res).toMatchObject({ ok: false, error: "user_mismatch" });

    // Non-admin rejected.
    await expect(
      db.query(
        `SELECT public.issue_admin_stepup_for_user('${USER_ID}', '739204', '${SESS_U}', 900) AS res`,
      ),
    ).rejects.toThrow(/forbidden/);

    // Deleting auth.sessions row (sign-out/revocation) immediately invalidates step-up token.
    await db.query(`DELETE FROM auth.sessions WHERE id = '${SESS_A}'`);
    const revokedAuthSess = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_ID}', '${tokenA}', '${SESS_A}') AS res`,
    );
    expect(revokedAuthSess.rows[0].res).toMatchObject({ ok: false, error: "auth_session_revoked" });
    await db.query(`INSERT INTO auth.sessions (id, user_id, not_after) VALUES ('${SESS_A}', '${ADMIN_ID}', now() + interval '1 day')`);

    // Expired step-up token rejected.
    await db.query(
      `UPDATE public.admin_stepup_sessions SET expires_at = now() - interval '1 second' WHERE user_id = '${ADMIN_ID}'`,
    );
    const expired = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_ID}', '${tokenA}', '${SESS_A}') AS res`,
    );
    expect(expired.rows[0].res).toMatchObject({ ok: false, error: "token_expired" });

    // Fresh token issued, then changing PIN requires current_pin + live auth_session_id and revokes prior tokens.
    const issued2 = await db.query<{ res: { ok: boolean; token: string } }>(
      `SELECT public.issue_admin_stepup_for_user('${ADMIN_ID}', '739204', '${SESS_A}', 900) AS res`,
    );
    const token2 = issued2.rows[0].res.token;

    const badChange = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.set_admin_pin_for_user('${ADMIN_ID}', '846291', NULL, '${SESS_A}') AS res`,
    );
    expect(badChange.rows[0].res).toMatchObject({ ok: false, error: "invalid_current_pin" });

    const goodChange = await db.query<{ res: { ok: boolean; revoked_sessions: number } }>(
      `SELECT public.set_admin_pin_for_user('${ADMIN_ID}', '846291', '739204', '${SESS_A}') AS res`,
    );
    expect(goodChange.rows[0].res).toMatchObject({ ok: true });
    expect(goodChange.rows[0].res.revoked_sessions).toBeGreaterThanOrEqual(1);

    const revokedCheck = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_ID}', '${token2}', '${SESS_A}') AS res`,
    );
    expect(revokedCheck.rows[0].res).toMatchObject({ ok: false, error: "token_revoked" });

    // Atomic in-transaction audit logs are committed alongside SQL mutations (never exposing secrets/prompt content).
    await db.query(`SELECT public.adjust_credits('${USER_ID}', 25, 'Bonus', '${ADMIN_ID}')`);
    await db.query(`SELECT public.set_trade_status('${TRADE_ID}', 'WIN', '${ADMIN_ID}')`);
    await db.query(
      `SELECT public.admin_save_ai_prompt_version('${ADMIN_ID}', NULL, 'v40-atomic', 'SENSITIVE_ATOMIC_PROMPT_TEXT')`,
    );
    await db.query(
      `SELECT public.admin_upsert_payment_provider_config('${ADMIN_ID}', 'korapay', '{"webhook_url":"https://njikotrade.com/hook"}'::jsonb)`,
    );
    const atomicLogs = await db.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM public.admin_audit_logs WHERE admin_user_id = '${ADMIN_ID}' ORDER BY created_at DESC`,
    );
    const atomicActions = atomicLogs.rows.map((r) => r.action);
    expect(atomicActions).toEqual(
      expect.arrayContaining([
        "admin.pin.change",
        "user.credits.adjust",
        "trade.status.override",
        "ai_prompt.create",
        "payment_provider.save",
      ]),
    );
    expect(JSON.stringify(atomicLogs.rows)).not.toContain("SENSITIVE_ATOMIC_PROMPT_TEXT");

    // Admin without an existing PIN (ADMIN_2_ID) can enroll without current_pin, and then brute-force lockout triggers at 5 failures.
    const enroll = await db.query<{ res: { ok: boolean; revoked_sessions: number } }>(
      `SELECT public.set_admin_pin_for_user('${ADMIN_2_ID}', '519372', NULL, '${SESS_2}') AS res`,
    );
    expect(enroll.rows[0].res).toMatchObject({ ok: true, revoked_sessions: 0 });

    // Removing admin role immediately invalidates step-up access.
    const issuedAdmin2 = await db.query<{ res: { ok: boolean; token: string } }>(
      `SELECT public.issue_admin_stepup_for_user('${ADMIN_2_ID}', '519372', '${SESS_2}', 900) AS res`,
    );
    const tokenAdmin2 = issuedAdmin2.rows[0].res.token;
    await db.query(`DELETE FROM public.user_roles WHERE user_id = '${ADMIN_2_ID}' AND role = 'admin'`);
    const roleRemoved = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.verify_admin_stepup_for_user('${ADMIN_2_ID}', '${tokenAdmin2}', '${SESS_2}') AS res`,
    );
    expect(roleRemoved.rows[0].res).toMatchObject({ ok: false, error: "forbidden" });
    await db.query(`INSERT INTO public.user_roles (user_id, role) VALUES ('${ADMIN_2_ID}', 'admin')`);

    for (let i = 1; i <= 4; i++) {
      const fail = await db.query<{ res: { ok: boolean; error: string; failed_attempts: number } }>(
        `SELECT public.issue_admin_stepup_for_user('${ADMIN_2_ID}', '000000', '${SESS_2}', 900) AS res`,
      );
      expect(fail.rows[0].res).toMatchObject({ ok: false, error: "invalid_pin", failed_attempts: i });
    }
    const locked = await db.query<{ res: { ok: boolean; error: string; failed_attempts: number } }>(
      `SELECT public.issue_admin_stepup_for_user('${ADMIN_2_ID}', '000000', '${SESS_2}', 900) AS res`,
    );
    expect(locked.rows[0].res).toMatchObject({ ok: false, error: "pin_locked", failed_attempts: 5 });

    // Even the correct PIN is rejected while locked out.
    const whileLocked = await db.query<{ res: { ok: boolean; error: string } }>(
      `SELECT public.issue_admin_stepup_for_user('${ADMIN_2_ID}', '519372', '${SESS_2}', 900) AS res`,
    );
    expect(whileLocked.rows[0].res).toMatchObject({ ok: false, error: "pin_locked" });
  });

  it("enforces immutable admin_audit_logs with metadata sanitization and admin-only reads", async () => {
    const auditRes = await db.query<{ id: string }>(
      `SELECT public.record_admin_audit('${ADMIN_ID}', 'ai_prompt.update', 'ai_prompts', '${MASTER_PROMPT_ID}', 'success', $1::jsonb) AS id`,
      [JSON.stringify({ version_label: "v39", content: "SECRET_PROMPT", api_key: "AIzaSySecret123456", token: "tok_abc" })],
    );
    const auditId = auditRes.rows[0].id;

    const stored = await db.query<{ metadata: Record<string, string> }>(
      `SELECT metadata FROM public.admin_audit_logs WHERE id = '${auditId}'`,
    );
    expect(stored.rows[0].metadata).toEqual({
      version_label: "v39",
      content: "[REDACTED]",
      api_key: "[REDACTED]",
      token: "[REDACTED]",
    });

    // Immutability trigger blocks UPDATE and DELETE even for privileged roles.
    await expect(db.query(`UPDATE public.admin_audit_logs SET outcome = 'denied' WHERE id = '${auditId}'`)).rejects.toThrow(/admin_audit_logs_immutable/);
    await expect(db.query(`DELETE FROM public.admin_audit_logs WHERE id = '${auditId}'`)).rejects.toThrow(/admin_audit_logs_immutable/);

    // Client INSERT/UPDATE/DELETE blocked; non-admin SELECT returns zero rows.
    await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${USER_ID}', true);`);
    const nonAdminRead = await db.query("SELECT id FROM public.admin_audit_logs");
    expect(nonAdminRead.rows).toHaveLength(0);
    await expect(
      db.query("INSERT INTO public.admin_audit_logs (action, resource_type, outcome) VALUES ('forged', 'x', 'success')"),
    ).rejects.toThrow(/permission denied/);
    await db.exec("ROLLBACK;");
  });
});

describe("ADM-8B-2 Server enforcement, prompt protection, audit trail & static boundary", () => {
  function makeServerHarness(validToken = "valid-stepup-token-0123456789abcdef0123456789abcdef") {
    const audits: AdminAuditLogEntry[] = [];
    let activeStepUp = true;
    const prompts = [
      {
        id: MASTER_PROMPT_ID,
        version_label: "v39.0-njikotrade-production",
        content: "SECRET_MASTER_PROMPT_V39_CONTENT",
        char_count: 32,
        active: true,
        updated_at: "2026-12-14T00:00:00Z",
        created_at: "2026-12-01T00:00:00Z",
        kind: "scan",
      },
    ];

    const deps: AdminSecurityDeps = {
      hasAdminRole: vi.fn(async (id) => id === ADMIN_ID),
      recordAudit: vi.fn(async (entry) => {
        const rec: AdminAuditLogEntry = {
          id: `audit-${audits.length + 1}`,
          admin_user_id: entry.adminUserId,
          action: entry.action,
          resource_type: entry.resourceType,
          resource_id: entry.resourceId ?? null,
          outcome: entry.outcome,
          metadata: sanitizeAuditMetadata(entry.metadata ?? {}) as AdminAuditLogEntry["metadata"],
          created_at: "2026-12-14T20:00:00Z",
        };
        audits.push(rec);
        return rec.id;
      }),
      hasAdminPin: vi.fn(async () => true),
      getAdminPinLockout: vi.fn(async () => null),
      issueStepUp: vi.fn(async ({ pin }) =>
        pin === "739204"
          ? { ok: true, token: validToken, expires_at: "2026-12-14T20:15:00Z" }
          : { ok: false, reason: "invalid_pin", remaining_attempts: 4 },
      ),
      verifyStepUp: vi.fn(async ({ userId, token }) => {
        if (userId !== ADMIN_ID) return { ok: false, reason: "forbidden" };
        if (!token) return { ok: false, reason: "missing_stepup" };
        if (!activeStepUp || token !== validToken) return { ok: false, reason: "stepup_revoked" };
        return { ok: true, stepup_id: "step-1", expires_at: "2026-12-14T20:15:00Z" };
      }),
      revokeStepUp: vi.fn(async () => {
        activeStepUp = false;
        return 1;
      }),
      setAdminPin: vi.fn(async ({ currentPin }) => {
        if (currentPin !== "739204") return { ok: false, reason: "invalid_current_pin", remaining_attempts: 4 };
        activeStepUp = false;
        return { ok: true, rotated: true };
      }),
      listAuditLogs: vi.fn(async () => audits),
      listAiPromptsMeta: vi.fn(async () => prompts.map(({ content: _c, ...meta }) => meta)),
      getAiPromptById: vi.fn(async (id) => prompts.find((p) => p.id === id) ?? null),
      insertAiPrompt: vi.fn(async ({ versionLabel, content, charCount }) => {
        const meta = {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          version_label: versionLabel,
          char_count: charCount,
          active: false,
          updated_at: "2026-12-14T20:00:00Z",
          created_at: "2026-12-14T20:00:00Z",
          kind: "scan",
        };
        prompts.push({ ...meta, content });
        return meta;
      }),
      updateAiPrompt: vi.fn(async (id, { versionLabel, content, charCount }) => {
        const target = prompts.find((p) => p.id === id);
        if (!target) return null;
        target.version_label = versionLabel;
        target.content = content;
        target.char_count = charCount;
        const { content: _c, ...meta } = target;
        return meta;
      }),
      activateAiPrompt: vi.fn(async (id) => {
        for (const p of prompts) p.active = p.id === id;
      }),
      listUsers: vi.fn(async () => []),
      adjustCredits: vi.fn(async () => 200),
      resetFreeScans: vi.fn(async () => 3),
      grantAdminRole: vi.fn(async () => {}),
      setCreatorFlags: vi.fn(async () => {}),
      listTrades: vi.fn(async () => []),
      setTradeStatus: vi.fn(async () => {}),
      listPayouts: vi.fn(async () => []),
      resolvePayout: vi.fn(async () => {}),
      listUnresolvedTrades: vi.fn(async () => []),
      flagUnresolvedTrades: vi.fn(async () => 0),
      updatePlatformSettings: vi.fn(async () => {}),
    };

    return { deps, audits, validToken, revoke: () => { activeStepUp = false; } };
  }

  it("rejects missing/revoked step-up and non-admin callers while logging denied audit events without leaking PINs or prompt contents", async () => {
    const { deps, audits, validToken, revoke } = makeServerHarness();

    await expect(
      listAiPromptsServer({ actorUserId: USER_ID, stepUpToken: validToken }, deps),
    ).rejects.toThrow(/Forbidden/);
    await expect(
      adjustUserCreditsServer({ actorUserId: ADMIN_ID, userId: USER_ID, delta: 100 }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);
    await expect(
      adminResetFreeScansServer({ actorUserId: ADMIN_ID, userId: USER_ID, count: 3, stepUpToken: "wrong" }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);
    await expect(
      grantAdminRoleServer({ actorUserId: ADMIN_ID, userId: USER_ID }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);
    await expect(
      setTradeStatusAdminServer({ actorUserId: ADMIN_ID, tradeId: TRADE_ID, status: "WIN" }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);
    await expect(
      savePaymentMethodFlagsServer({ actorUserId: ADMIN_ID, patch: { usd_enabled: false } }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);

    expect(audits.every((a) => a.outcome === "denied")).toBe(true);
    expect(deps.adjustCredits).not.toHaveBeenCalled();

    // Missing authSessionId must fail closed even with a valid step-up token.
    await expect(
      listAiPromptsServer({ actorUserId: ADMIN_ID, authSessionId: null, stepUpToken: validToken }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);

    // Issue valid step-up, read prompt metadata (no content), edit prompt, and verify audit has zero prompt content or PIN.
    const issued = await issueAdminStepUpServer({ actorUserId: ADMIN_ID, authSessionId: SESS_A, pin: "739204" }, deps);
    expect(issued.ok).toBe(true);

    const metas = await listAiPromptsServer({ actorUserId: ADMIN_ID, authSessionId: SESS_A, stepUpToken: validToken }, deps);
    expect(JSON.stringify(metas)).not.toContain("SECRET_MASTER_PROMPT_V39_CONTENT");

    const detail = await getAiPromptForEditServer(
      { actorUserId: ADMIN_ID, authSessionId: SESS_A, stepUpToken: validToken, id: MASTER_PROMPT_ID },
      deps,
    );
    expect(detail.content).toBe("SECRET_MASTER_PROMPT_V39_CONTENT");

    await saveAiPromptVersionServer(
      { actorUserId: ADMIN_ID, authSessionId: SESS_A, stepUpToken: validToken, versionLabel: "v40-draft", content: "TOP_SECRET_DRAFT_PROMPT" },
      deps,
    );
    await activateAiPromptVersionServer(
      { actorUserId: ADMIN_ID, authSessionId: SESS_A, stepUpToken: validToken, id: MASTER_PROMPT_ID },
      deps,
    );

    const logs = await listAdminAuditLogsServer({ actorUserId: ADMIN_ID, authSessionId: SESS_A, stepUpToken: validToken }, deps);
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain("739204");
    expect(serializedLogs).not.toContain(validToken);
    expect(serializedLogs).not.toContain("SECRET_MASTER_PROMPT_V39_CONTENT");
    expect(serializedLogs).not.toContain("TOP_SECRET_DRAFT_PROMPT");

    // Changing PIN requires live authSessionId and revokes step-up, blocking subsequent step-up reuse.
    const missingPinSess = await changeAdminPinServer({ actorUserId: ADMIN_ID, newPin: "112233", currentPin: "739204" }, deps);
    expect(missingPinSess).toEqual({ ok: false, error: "missing_auth_session" });

    const pinChange = await changeAdminPinServer({ actorUserId: ADMIN_ID, newPin: "112233", currentPin: "739204", authSessionId: SESS_A }, deps);
    expect(pinChange.ok).toBe(true);
    revoke();
    await expect(
      listAiPromptsServer({ actorUserId: ADMIN_ID, authSessionId: SESS_A, stepUpToken: validToken }, deps),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);
  });

  it("enforces step-up on credential summaries and writes while keeping secrets masked and write-only", async () => {
    const audits: unknown[] = [];
    const credDeps: CredentialDeps = {
      hasAdminRole: vi.fn(async (id) => id === ADMIN_ID),
      verifyStepUp: vi.fn(async ({ stepUpToken }) => {
        if (stepUpToken !== "ok-token") throw new Error("ADMIN_STEPUP_REQUIRED: step-up required");
      }),
      recordAudit: vi.fn(async (entry) => { audits.push(entry); }),
      getGeminiRow: vi.fn(async () => ({ api_key: "AIzaSySecretKey9999999999", updated_at: "t" })),
      upsertGeminiRow: vi.fn(async () => {}),
      invalidateGeminiCache: vi.fn(),
      resolveGeminiStatus: vi.fn(async () => ({ key: "AIzaSySecretKey9999999999", source: "admin" as const })),
      pingGemini: vi.fn(async () => ({ ok: true, detail: "ok" })),
      getPaymentProviderRow: vi.fn(async () => ({ provider: "korapay", secret_key_live: "sk_live_SECRET1234", live: true })),
      upsertPaymentProviderRow: vi.fn(async () => {}),
      invalidatePaymentCache: vi.fn(),
    };

    await expect(
      getGeminiConfigSummaryServer(ADMIN_ID, credDeps, { stepUpToken: "bad" }),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);

    const summary = await getGeminiConfigSummaryServer(ADMIN_ID, credDeps, { stepUpToken: "ok-token" });
    expect(summary.customConfigured).toBe(true);
    expect(JSON.stringify(summary)).not.toContain("AIzaSySecretKey9999999999");

    await savePaymentProviderConfigServer(
      ADMIN_ID,
      { provider: "korapay", secretKeyLive: "sk_live_NEWSECRET5678" },
      credDeps,
      { stepUpToken: "ok-token" },
    );
    expect(JSON.stringify(audits)).not.toContain("sk_live_NEWSECRET5678");
  });

  it("browser routes and admin components no longer use sessionStorage Admin PIN trust or direct admin table writes", () => {
    const root = process.cwd();
    const adminSrc = fs.readFileSync(path.join(root, "src/routes/admin.tsx"), "utf8");
    const settingsSrc = fs.readFileSync(path.join(root, "src/routes/settings.tsx"), "utf8");
    const fieldMapSrc = fs.readFileSync(path.join(root, "src/components/admin/FieldMapCard.tsx"), "utf8");
    const minStopSrc = fs.readFileSync(path.join(root, "src/components/admin/MinStopCard.tsx"), "utf8");
    const monetizationSrc = fs.readFileSync(path.join(root, "src/components/admin/MonetizationCard.tsx"), "utf8");
    const videoLibSrc = fs.readFileSync(path.join(root, "src/components/admin/VideoLibraryCard.tsx"), "utf8");

    expect(adminSrc).not.toContain("PIN_STORAGE_KEY");
    expect(adminSrc).not.toContain("sessionStorage.setItem");
    expect(adminSrc).not.toMatch(/from\(\s*"(ai_prompts|ai_provider_config|payment_provider_config)"/);
    expect(adminSrc).not.toMatch(/from\(\s*"social_links"[\s\S]{0,120}\.upsert/);
    expect(fieldMapSrc).not.toContain("scan_field_map");
    expect(minStopSrc).not.toMatch(/\.update\(/);
    expect(monetizationSrc).not.toMatch(/\.(update|upsert)\(/);
    expect(videoLibSrc).not.toMatch(/\.(insert|update|delete)\(/);
    expect(settingsSrc).not.toContain("verify_admin_pin");
    expect(settingsSrc).not.toContain("set_admin_pin");
  });
});
