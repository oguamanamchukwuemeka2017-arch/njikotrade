import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DM_MAX_MESSAGE_LENGTH,
  DM_SECURITY_DISCLOSURE,
  canonicalDmPair,
  dmThreadRealtimeChannelName,
  toSafeDmTradeRef,
} from "@/lib/dm";
import {
  adminGetDmReportEvidenceServer,
  adminResolveDmReportServer,
  dmGetPrivacySettingsWithDeps,
  dmListMessagesCursorWithDeps,
  dmListThreadsCursorWithDeps,
  dmMarkThreadReadWithDeps,
  dmSendMessageWithDeps,
  type AdminDmReportReviewDeps,
  type DmServerDeps,
} from "@/lib/dm.server";
import type { AdminSecurityDeps } from "@/lib/admin-security.server";

describe("CE-05: Secure Private Messaging Database & Privacy Foundation", () => {
  let db: PGlite;
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const userC = "33333333-3333-4333-8333-333333333333";
  const adminUser = "44444444-4444-4444-8444-444444444444";
  const sessA = "a1111111-1111-4111-8111-111111111111";
  const sessB = "b2222222-2222-4222-8222-222222222222";
  const sessC = "c3333333-3333-4333-8333-333333333333";
  const sessExpired = "d4444444-4444-4444-8444-444444444444";
  const sharedTrade = "55555555-5555-4555-8555-555555555555";
  const privateTrade = "66666666-6666-4666-8666-666666666666";

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE TABLE auth.sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        not_after timestamptz
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE TYPE public.app_role AS ENUM ('user', 'admin');
      CREATE TABLE public.user_roles (
        user_id uuid NOT NULL,
        role public.app_role NOT NULL,
        PRIMARY KEY (user_id, role)
      );
      CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
      $$;
      CREATE TABLE public.admin_audit_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        admin_user_id uuid,
        action text NOT NULL,
        resource_type text NOT NULL,
        resource_id text,
        outcome text NOT NULL DEFAULT 'success',
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.record_admin_audit(
        _admin_user_id uuid,
        _action text,
        _resource_type text,
        _resource_id text DEFAULT NULL,
        _outcome text DEFAULT 'success',
        _metadata jsonb DEFAULT '{}'::jsonb
      ) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE _id uuid;
      BEGIN
        INSERT INTO public.admin_audit_logs (admin_user_id, action, resource_type, resource_id, outcome, metadata)
        VALUES (_admin_user_id, _action, _resource_type, _resource_id, _outcome, COALESCE(_metadata, '{}'::jsonb))
        RETURNING id INTO _id;
        RETURN _id;
      END;
      $$;
      CREATE TABLE public.follows (
        follower_id uuid NOT NULL,
        following_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (follower_id, following_id)
      );
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        pair text NOT NULL,
        timeframe text NOT NULL,
        trade_type text NOT NULL,
        status text NOT NULL DEFAULT 'OPEN',
        direction text,
        shared boolean NOT NULL DEFAULT false,
        unpublished_at timestamptz
      );
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    `);

    await db.exec(
      readFileSync(
        new URL("../../../drizzle/migrations/0033_dm_foundation.sql", import.meta.url),
        "utf8",
      ),
    );
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec(`
      DELETE FROM public.admin_audit_logs;
      DELETE FROM public.dm_reports;
      DELETE FROM public.dm_messages;
      DELETE FROM public.dm_threads;
      DELETE FROM public.dm_blocks;
      DELETE FROM public.dm_privacy_settings;
      DELETE FROM public.follows;
      DELETE FROM public.trades;
      DELETE FROM public.user_roles;
      DELETE FROM auth.sessions;
      DELETE FROM auth.users;
      UPDATE public.dm_rate_limit_config
      SET messaging_enabled = true,
          max_new_threads_per_hour = 5,
          max_new_threads_per_day = 15,
          max_messages_per_minute = 12,
          max_messages_per_day = 120,
          pending_request_max_messages = 1,
          max_reports_per_day = 10
      WHERE id = true;
    `);
    await db.query(
      `INSERT INTO auth.users (id) VALUES ($1::uuid), ($2::uuid), ($3::uuid), ($4::uuid)`,
      [userA, userB, userC, adminUser],
    );
    await db.query(
      `INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ($1::uuid, $5::uuid, NULL),
        ($2::uuid, $6::uuid, NULL),
        ($3::uuid, $7::uuid, NULL),
        ($4::uuid, $5::uuid, now() - interval '1 hour')`,
      [sessA, sessB, sessC, sessExpired, userA, userB, userC],
    );
    await db.query(`INSERT INTO public.user_roles (user_id, role) VALUES ($1::uuid, 'admin')`, [
      adminUser,
    ]);
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, timeframe, trade_type, status, direction, shared, unpublished_at)
       VALUES
         ($1::uuid, $3::uuid, 'XAUUSD', 'H1', 'Single', 'OPEN', 'BUY', true, NULL),
         ($2::uuid, $3::uuid, 'EURUSD', 'M15', 'Scalp', 'OPEN', 'SELL', false, NULL)`,
      [sharedTrade, privateTrade, userA],
    );
  });

  it("defaults DB messaging_enabled to false on fresh migration and blocks public access when disabled", async () => {
    // Parse raw DDL default from migration SQL directly
    const sqlText = readFileSync(
      new URL("../../../drizzle/migrations/0033_dm_foundation.sql", import.meta.url),
      "utf8",
    );
    expect(sqlText).toContain("messaging_enabled boolean NOT NULL DEFAULT false");

    await db.query(`UPDATE public.dm_rate_limit_config SET messaging_enabled = false WHERE id = true`);
    await expect(
      db.query(`SELECT public.dm_verify_access($1::uuid, $2::uuid)`, [userA, sessA]),
    ).rejects.toThrow(/messaging_disabled/);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Early access?', NULL, NULL)`,
        [userA, sessA, userB],
      ),
    ).rejects.toThrow(/messaging_disabled/);

    // Direct database / PostgREST access via authenticated role also fails closed when disabled
    await db.query(
      `INSERT INTO public.dm_privacy_settings (user_id, allow_messages_from) VALUES ($1::uuid, 'everyone')`,
      [userA],
    );
    await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userA}', true);`);
      const disabledPrivacyRows = await tx.query(`SELECT user_id FROM public.dm_privacy_settings`);
      expect(disabledPrivacyRows.rows).toHaveLength(0);
      await tx.exec(`SAVEPOINT before_update_denied`);
      await expect(
        tx.query(`UPDATE public.dm_privacy_settings SET allow_messages_from = 'nobody' WHERE user_id = $1::uuid`, [userA]),
      ).rejects.toThrow(/permission denied/);
      await tx.exec(`ROLLBACK TO SAVEPOINT before_update_denied`);
    });

    const readColPrivs = await db.query<{ low_sel: boolean; high_sel: boolean; id_sel: boolean }>(
      `SELECT
         has_column_privilege('authenticated', 'public.dm_threads', 'low_last_read_at', 'SELECT') AS low_sel,
         has_column_privilege('authenticated', 'public.dm_threads', 'high_last_read_at', 'SELECT') AS high_sel,
         has_column_privilege('authenticated', 'public.dm_threads', 'id', 'SELECT') AS id_sel`,
    );
    expect(readColPrivs.rows[0]).toEqual({ low_sel: false, high_sel: false, id_sel: true });
  });

  it("validates pure helpers, E2EE honest disclosure, and safe trade reference projection", () => {
    expect(canonicalDmPair(userB, userA)).toEqual({ lowId: userA, highId: userB });
    expect(dmThreadRealtimeChannelName("thread-1")).toBe("dm-thread:thread-1");
    expect(DM_MAX_MESSAGE_LENGTH).toBe(1000);
    expect(DM_SECURITY_DISCLOSURE).toContain("not end-to-end encrypted");

    expect(
      toSafeDmTradeRef({
        id: sharedTrade,
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Single",
        status: "OPEN",
        direction: "BUY",
        shared: true,
        unpublished_at: null,
      }),
    ).toEqual({
      id: sharedTrade,
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Single",
      status: "OPEN",
      direction: "BUY",
    });

    expect(
      toSafeDmTradeRef({
        id: privateTrade,
        pair: "EURUSD",
        timeframe: "M15",
        trade_type: "Scalp",
        status: "OPEN",
        shared: false,
        unpublished_at: null,
      }),
    ).toBeNull();
  });

  it("enforces strict privacy mode semantics (nobody, followers, following, everyone), request acceptance, rejection cooldown, and single pending message limit", async () => {
    // 1. Default privacy is 'followers': stranger A (not following B) cannot message B
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Hello stranger', NULL, NULL)`,
        [userA, sessA, userB],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);

    // Even if B follows A, under 'followers' mode A STILL cannot message B unless A follows B!
    await db.query(`INSERT INTO public.follows (follower_id, following_id) VALUES ($1::uuid, $2::uuid)`, [
      userB,
      userA,
    ]);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Only followed by recipient, not a follower', NULL, NULL)`,
        [userA, sessA, userB],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);

    // 2. 'nobody' rejects even mutual followers
    await db.query(`INSERT INTO public.follows (follower_id, following_id) VALUES ($1::uuid, $2::uuid)`, [
      userA,
      userB,
    ]);
    await db.query(`INSERT INTO public.dm_privacy_settings (user_id, allow_messages_from) VALUES ($1::uuid, 'nobody')`, [
      userB,
    ]);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Bypass nobody?', NULL, NULL)`,
        [userA, sessA, userB],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);

    // 3. 'following' allows ONLY people B follows (C follows B, but B does NOT follow C -> rejected)
    await db.query(`UPDATE public.dm_privacy_settings SET allow_messages_from = 'following' WHERE user_id = $1::uuid`, [
      userB,
    ]);
    await db.query(`INSERT INTO public.follows (follower_id, following_id) VALUES ($1::uuid, $2::uuid)`, [
      userC,
      userB,
    ]);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'From C follower only', NULL, NULL)`,
        [userC, sessC, userB],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);

    // 4. 'followers' allows C (who follows B) into a 'pending' request; initiator cannot send 2nd message or self-accept
    await db.query(`UPDATE public.dm_privacy_settings SET allow_messages_from = 'followers' WHERE user_id = $1::uuid`, [
      userB,
    ]);
    const reqRes = await db.query<{ res: { thread_id: string; thread_status: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Request from C', $4::uuid, NULL) AS res`,
      [userC, sessC, userB, sharedTrade],
    );
    expect(reqRes.rows[0].res.thread_status).toBe("pending");
    const tid = reqRes.rows[0].res.thread_id;

    // Initiator cannot self-accept
    await expect(
      db.query(`SELECT public.dm_respond_to_request($1::uuid, $2::uuid, $3::uuid, 'accept')`, [userC, sessC, tid]),
    ).rejects.toThrow(/forbidden/);

    // Initiator cannot flood pending request
    await expect(
      db.query(
        `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Spam #2 before accept', NULL, NULL)`,
        [userC, sessC, tid],
      ),
    ).rejects.toThrow(/request_pending_limit/);

    // Recipient rejects -> enforces cooldown on initiator
    await db.query(`SELECT public.dm_respond_to_request($1::uuid, $2::uuid, $3::uuid, 'reject')`, [
      userB,
      sessB,
      tid,
    ]);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Retry after reject', NULL, NULL)`,
        [userC, sessC, userB],
      ),
    ).rejects.toThrow(/request_rejected_cooldown/);

    // 'everyone' on C allows A into pending; B/C accepting opens chat cleanly
    await db.query(
      `INSERT INTO public.dm_privacy_settings (user_id, allow_messages_from) VALUES ($1::uuid, 'everyone') ON CONFLICT (user_id) DO UPDATE SET allow_messages_from = 'everyone'`,
      [userC],
    );
    const reqAC = await db.query<{ res: { thread_id: string; thread_status: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Hi C', NULL, NULL) AS res`,
      [userA, sessA, userC],
    );
    const tidAC = reqAC.rows[0].res.thread_id;
    expect(reqAC.rows[0].res.thread_status).toBe("pending");
    await db.query(`SELECT public.dm_respond_to_request($1::uuid, $2::uuid, $3::uuid, 'accept')`, [
      userC,
      sessC,
      tidAC,
    ]);
    const msg2 = await db.query<{ res: { thread_status: string } }>(
      `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Thanks for accepting!', NULL, NULL) AS res`,
      [userA, sessA, tidAC],
    );
    expect(msg2.rows[0].res.thread_status).toBe("accepted");
  });

  it("enforces session revocation, rate limits, 1000-char limit, blocking, non-cascading FKs, and service_role-only grants", async () => {
    await db.query(`UPDATE public.dm_rate_limit_config SET max_messages_per_minute = 3 WHERE id = true`);
    await db.query(`INSERT INTO public.dm_privacy_settings (user_id, allow_messages_from) VALUES ($1::uuid, 'everyone')`, [
      userB,
    ]);

    // Expired/revoked or missing session fails closed at DB level
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Expired session', NULL, NULL)`,
        [userA, sessExpired, userB],
      ),
    ).rejects.toThrow(/session_revoked/);
    await expect(
      db.query(`SELECT public.dm_verify_access($1::uuid, NULL)`, [userA]),
    ).rejects.toThrow(/session_revoked/);

    const start = await db.query<{ res: { thread_id: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Msg 1', NULL, NULL) AS res`,
      [userA, sessA, userB],
    );
    const tid = start.rows[0].res.thread_id;
    await db.query(`SELECT public.dm_respond_to_request($1::uuid, $2::uuid, $3::uuid, 'accept')`, [
      userB,
      sessB,
      tid,
    ]);

    // Read receipt updates only caller's own timestamp
    await db.query(`SELECT public.dm_mark_thread_read($1::uuid, $2::uuid, $3::uuid)`, [userB, sessB, tid]);
    const rCheck = await db.query<{ high_last_read_at: string | null }>(
      `SELECT high_last_read_at FROM public.dm_threads WHERE id = $1::uuid`,
      [tid],
    );
    expect(rCheck.rows[0].high_last_read_at).not.toBeNull();

    // Non-cascading FK protects messages/threads from accidental user DELETE CASCADE
    await expect(db.query(`DELETE FROM auth.users WHERE id = $1::uuid`, [userB])).rejects.toThrow(
      /violates foreign key constraint/,
    );

    // Over 1000 chars rejected
    await expect(
      db.query(`SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, $4, NULL, NULL)`, [
        userA,
        sessA,
        tid,
        "x".repeat(1001),
      ]),
    ).rejects.toThrow(/invalid_message_length/);

    // Private trade UUID rejected
    await expect(
      db.query(`SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Leak trade?', $4::uuid, NULL)`, [
        userA,
        sessA,
        tid,
        privateTrade,
      ]),
    ).rejects.toThrow(/invalid_trade_reference/);

    // Message rate limit (max 3/min)
    await db.query(`SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Msg 2', NULL, NULL)`, [
      userA,
      sessA,
      tid,
    ]);
    await db.query(`SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Msg 3', NULL, NULL)`, [
      userA,
      sessA,
      tid,
    ]);
    await expect(
      db.query(`SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Msg 4', NULL, NULL)`, [
        userA,
        sessA,
        tid,
      ]),
    ).rejects.toThrow(/rate_limit_messages/);

    // Revoking active session blocks immediate follow-up operations
    await db.query(`DELETE FROM auth.sessions WHERE id = $1::uuid`, [sessA]);
    await expect(
      db.query(`SELECT public.dm_block_user($1::uuid, $2::uuid, $3::uuid, 'after logout')`, [
        userA,
        sessA,
        userB,
      ]),
    ).rejects.toThrow(/session_revoked/);

    // Re-create session A & verify blocking blocks both directions
    await db.query(`INSERT INTO auth.sessions (id, user_id, not_after) VALUES ($1::uuid, $2::uuid, NULL)`, [
      sessA,
      userA,
    ]);
    await db.query(`SELECT public.dm_block_user($1::uuid, $2::uuid, $3::uuid, 'harassment')`, [
      userB,
      sessB,
      userA,
    ]);
    await expect(
      db.query(`SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Blocked try', NULL, NULL)`, [
        userA,
        sessA,
        tid,
      ]),
    ).rejects.toThrow(/messaging_unavailable/);

    // Hardened RPC execute permissions: anon and authenticated cannot invoke DM RPCs directly
    const privs = await db.query<{ anon_exec: boolean; auth_exec: boolean; srv_exec: boolean }>(
      `SELECT
         has_function_privilege('anon', 'public.dm_send_message(uuid,uuid,uuid,text,uuid,uuid)', 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', 'public.dm_send_message(uuid,uuid,uuid,text,uuid,uuid)', 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', 'public.dm_send_message(uuid,uuid,uuid,text,uuid,uuid)', 'EXECUTE') AS srv_exec`,
    );
    expect(privs.rows[0]).toEqual({ anon_exec: false, auth_exec: false, srv_exec: true });

    const verifyPrivs = await db.query<{ anon_exec: boolean; auth_exec: boolean; srv_exec: boolean }>(
      `SELECT
         has_function_privilege('anon', 'public.dm_verify_access(uuid,uuid)', 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', 'public.dm_verify_access(uuid,uuid)', 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', 'public.dm_verify_access(uuid,uuid)', 'EXECUTE') AS srv_exec`,
    );
    expect(verifyPrivs.rows[0]).toEqual({ anon_exec: false, auth_exec: false, srv_exec: true });
  });

  it("enforces server feature gate, revoked session check, mutual read receipts, dynamic trade revalidation, and audited admin abuse review", async () => {
    const mockThread = {
      id: "77777777-7777-4777-8777-777777777777",
      participant_low_id: userA,
      participant_high_id: userB,
      initiator_id: userA,
      recipient_id: userB,
      status: "accepted" as const,
      accepted_at: "2026-12-16T20:00:00Z",
      rejected_at: null,
      rejection_cooldown_until: null,
      initial_trade_id: sharedTrade,
      last_message_id: null,
      last_message_at: null,
      last_message_sender_id: null,
      low_last_read_at: "2026-12-16T20:05:00Z",
      high_last_read_at: "2026-12-16T20:06:00Z",
      created_at: "2026-12-16T20:00:00Z",
      updated_at: "2026-12-16T20:00:00Z",
    };

    let featureEnabled = false;
    let tradeStillShared = true;
    const readPrefLookupArgs: string[][] = [];
    const readPrefs = new Map<string, boolean>([
      [userA, true],
      [userB, true],
    ]);

    const mockDeps: DmServerDeps = {
      isFeatureEnabled: () => featureEnabled,
      verifyAccess: async ({ _session_id }) =>
        _session_id === sessA || _session_id === sessB || _session_id === sessC
          ? { data: { ok: true }, error: null }
          : { error: { message: "session_revoked" } },
      callStartThreadRpc: async () => ({ data: {}, error: null }),
      callSendMessageRpc: async (args) => ({ data: args, error: null }),
      callRespondRequestRpc: async () => ({ data: {}, error: null }),
      callMarkThreadReadRpc: async (args) => ({ data: { ok: true, thread: args._thread_id }, error: null }),
      callBlockUserRpc: async () => ({ data: {}, error: null }),
      callUnblockUserRpc: async () => ({ data: {}, error: null }),
      callSubmitReportRpc: async () => ({ data: {}, error: null }),
      loadThreadForParticipant: async () => mockThread,
      listThreadsForUser: async () => [
        mockThread,
        { ...mockThread, id: "88888888-8888-4888-8888-888888888888", initial_trade_id: privateTrade },
      ],
      listMessagesForThread: async () => [
        {
          id: "99999999-9999-4999-8999-999999999991",
          thread_id: mockThread.id,
          sender_id: userA,
          body: "Hello",
          referenced_trade_id: sharedTrade,
          created_at: "2026-12-16T20:01:00Z",
        },
        {
          id: "99999999-9999-4999-8999-999999999992",
          thread_id: mockThread.id,
          sender_id: userB,
          body: "Private ref attempt",
          referenced_trade_id: privateTrade,
          created_at: "2026-12-16T20:00:30Z",
        },
      ],
      loadSafeTradeRefs: async () =>
        tradeStillShared
          ? new Map([
              [
                sharedTrade,
                {
                  id: sharedTrade,
                  pair: "XAUUSD",
                  timeframe: "H1",
                  trade_type: "Single",
                  status: "OPEN",
                  direction: "BUY",
                },
              ],
            ])
          : new Map(),
      loadReadReceiptSettingsForUsers: async (uids) => {
        readPrefLookupArgs.push(uids);
        return new Map(uids.map((u) => [u, readPrefs.get(u) ?? true]));
      },
      getOrCreatePrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "followers",
        read_receipts_enabled: readPrefs.get(uid) ?? true,
        updated_at: "2026-12-16T20:00:00Z",
      }),
      upsertPrivacySettings: async (uid, p) => ({
        user_id: uid,
        allow_messages_from: p.allow_messages_from ?? "followers",
        read_receipts_enabled: p.read_receipts_enabled ?? true,
        updated_at: "2026-12-16T20:00:00Z",
      }),
    };

    // Check 3: Server gate fails closed by default before activation
    const disabledList = await dmListThreadsCursorWithDeps(userA, sessA, {}, mockDeps);
    expect(disabledList).toEqual({ ok: false, reason: "Private messaging is not enabled yet." });
    const disabledPrefs = await dmGetPrivacySettingsWithDeps(userA, sessA, mockDeps);
    expect(disabledPrefs).toEqual({ ok: false, reason: "Private messaging is not enabled yet." });

    // Enable feature for authenticated tests
    featureEnabled = true;

    // Check 8: Revoked/missing session fails closed on reads & writes
    const revokedRead = await dmListMessagesCursorWithDeps(userA, sessExpired, { threadId: mockThread.id }, mockDeps);
    expect(revokedRead).toEqual({
      ok: false,
      reason: "Your session has expired or been signed out. Please sign in again.",
    });

    // Third-party userC rejected from listing thread messages
    const denied = await dmListMessagesCursorWithDeps(userC, sessC, { threadId: mockThread.id }, mockDeps);
    expect(denied.ok).toBe(false);

    // Check 4: Mutual read receipts & no unrelated-user lookup
    const bothOn = await dmListThreadsCursorWithDeps(userA, sessA, { limit: 1 }, mockDeps);
    expect(bothOn.ok).toBe(true);
    if (bothOn.ok) {
      expect(bothOn.threads).toHaveLength(1);
      expect(bothOn.threads[0].self_last_read_at).toBe("2026-12-16T20:05:00Z");
      expect(bothOn.threads[0].other_participant_last_read_at).toBe("2026-12-16T20:06:00Z");
      expect(bothOn.threads[0]).not.toHaveProperty("low_last_read_at");
      expect(bothOn.threads[0]).not.toHaveProperty("high_last_read_at");
      expect(readPrefLookupArgs[0].sort()).toEqual([userA, userB].sort());
    }

    // If userB disables read receipts, A sees null (neither A nor B can read B's read timestamp)
    readPrefs.set(userB, false);
    const peerOff = await dmListThreadsCursorWithDeps(userA, sessA, { limit: 2 }, mockDeps);
    expect(peerOff.ok && peerOff.threads[0].other_participant_last_read_at).toBeNull();

    // If userA disables read receipts, A ALSO stops seeing peer's read receipt
    readPrefs.set(userB, true);
    readPrefs.set(userA, false);
    const selfOff = await dmListThreadsCursorWithDeps(userA, sessA, { limit: 2 }, mockDeps);
    expect(selfOff.ok && selfOff.threads[0].other_participant_last_read_at).toBeNull();
    readPrefs.set(userA, true);

    const markRes = await dmMarkThreadReadWithDeps(userA, sessA, { threadId: mockThread.id }, mockDeps);
    expect(markRes.ok).toBe(true);

    // Check 6: Dynamic trade revalidation clears stale reference when trade is later unpublished
    const okBefore = await dmListMessagesCursorWithDeps(userA, sessA, { threadId: mockThread.id, limit: 1 }, mockDeps);
    expect(okBefore.ok && okBefore.messages[0].referenced_trade).not.toBeNull();

    tradeStillShared = false;
    const afterUnpublishMsgs = await dmListMessagesCursorWithDeps(userA, sessA, { threadId: mockThread.id, limit: 2 }, mockDeps);
    expect(afterUnpublishMsgs.ok).toBe(true);
    if (afterUnpublishMsgs.ok) {
      expect(afterUnpublishMsgs.messages[0].referenced_trade).toBeNull();
      expect(afterUnpublishMsgs.messages[0].referenced_trade_id).toBeNull();
      expect(afterUnpublishMsgs.messages[1].referenced_trade_id).toBeNull();
    }
    const afterUnpublishThreads = await dmListThreadsCursorWithDeps(userA, sessA, { limit: 2 }, mockDeps);
    expect(afterUnpublishThreads.ok).toBe(true);
    if (afterUnpublishThreads.ok) {
      expect(afterUnpublishThreads.threads[0].initial_trade_id).toBeNull();
      expect(afterUnpublishThreads.threads[0].initial_trade).toBeNull();
    }

    // Sender cannot impersonate another user via dmSendMessageWithDeps
    const sent = await dmSendMessageWithDeps(
      userA,
      sessA,
      { threadId: mockThread.id, body: "Authentic", senderId: userB },
      mockDeps,
    );
    expect(sent.ok && (sent.data as { _actor_id: string })._actor_id).toBe(userA);

    // Admin abuse-report evidence requires BOTH admin role AND PIN step-up token + records audit
    const audits: string[] = [];
    const secDeps: AdminSecurityDeps = {
      hasAdminRole: async (uid) => uid === adminUser,
      recordAudit: async (e) => {
        audits.push(`${e.action}:${e.outcome}`);
        return "audit-id";
      },
      hasAdminPin: async () => true,
      getAdminPinLockout: async () => null,
      issueStepUp: async () => ({ ok: true }),
      verifyStepUp: async ({ userId, token, authSessionId }) =>
        userId === adminUser && token === "pin-ok" && authSessionId === "sess-1"
          ? { ok: true, stepup_id: "s1", expires_at: new Date(Date.now() + 60_000).toISOString() }
          : { ok: false, error: "invalid_stepup_token" },
      revokeStepUp: async () => 0,
      setAdminPin: async () => ({ ok: true }),
      listAuditLogs: async () => [],
      listAiPromptsMeta: async () => [],
      getAiPromptById: async () => null,
      insertAiPrompt: async () => ({ id: "p", version_label: "v", char_count: 1, active: true, updated_at: "", created_at: "", kind: "core" }),
      updateAiPrompt: async () => null,
      activateAiPrompt: async () => {},
      listUsers: async () => [],
      adjustCredits: async () => 0,
      resetFreeScans: async () => 0,
      grantAdminRole: async () => {},
      setCreatorFlags: async () => {},
      listTrades: async () => [],
      setTradeStatus: async () => {},
      listPayouts: async () => [],
      resolvePayout: async () => {},
      listUnresolvedTrades: async () => [],
      flagUnresolvedTrades: async () => 0,
      updatePlatformSettings: async () => {},
    };
    const reviewDeps: AdminDmReportReviewDeps = {
      adminSecurityDeps: secDeps,
      fetchReportEvidence: async () => ({ report: { id: "r1" }, context_messages: [] }),
      resolveReport: async (_a, id, st) => ({ ok: true, id, status: st }),
    };

    await expect(
      adminGetDmReportEvidenceServer(
        { actorUserId: userC, authSessionId: "sess-1", stepUpToken: "pin-ok", reportId: "99999999-9999-4999-8999-999999999999" },
        reviewDeps,
      ),
    ).rejects.toThrow("Forbidden");

    await expect(
      adminGetDmReportEvidenceServer(
        { actorUserId: adminUser, authSessionId: "sess-1", stepUpToken: "wrong", reportId: "99999999-9999-4999-8999-999999999999" },
        reviewDeps,
      ),
    ).rejects.toThrow(/ADMIN_STEPUP_REQUIRED/);

    const evidence = await adminGetDmReportEvidenceServer(
      { actorUserId: adminUser, authSessionId: "sess-1", stepUpToken: "pin-ok", reportId: "99999999-9999-4999-8999-999999999999" },
      reviewDeps,
    );
    expect(evidence).toMatchObject({ report: { id: "r1" } });

    const resolved = await adminResolveDmReportServer(
      {
        actorUserId: adminUser,
        authSessionId: "sess-1",
        stepUpToken: "pin-ok",
        reportId: "99999999-9999-4999-8999-999999999999",
        status: "resolved_action",
        resolutionNote: "Confirmed spam",
      },
      reviewDeps,
    );
    expect(resolved).toMatchObject({ ok: true, status: "resolved_action" });
    expect(audits).toContain("dm.report.view:denied");
  });
});
