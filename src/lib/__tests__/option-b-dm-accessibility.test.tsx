import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}));

import { friendlyDmError } from "@/lib/dm";
import { dmGetPrivacySettingsWithDeps, dmResolveRecipientThreadWithDeps, type DmServerDeps } from "@/lib/dm.server";
import { buildDmPushPayload } from "@/lib/dm-push.server";
import { buildFcmV1Message } from "@/lib/native-push.server";
import { DmInboxView } from "@/components/DmInboxView";
import { DmThreadView } from "@/components/DmThreadView";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: any) => (
    <a href={typeof to === "string" ? to : "#"} {...rest}>
      {children}
    </a>
  ),
}));

describe("Option B: Community Messaging Accessibility & Privacy Preservation (Migration 0039)", () => {
  let db: PGlite;
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const userC = "33333333-3333-4333-8333-333333333333";
  const userD = "44444444-4444-4444-8444-444444444444";
  const sessA = "a1111111-1111-4111-8111-111111111111";
  const sessB = "b2222222-2222-4222-8222-222222222222";
  const sessC = "c3333333-3333-4333-8333-333333333333";
  const sessD = "d4444444-4444-4444-8444-444444444444";
  const sharedTrade = "55555555-5555-4555-8555-555555555555";

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, deleted_at timestamptz, banned_until timestamptz);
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
      readFileSync(new URL("../../../drizzle/migrations/0033_dm_foundation.sql", import.meta.url), "utf8"),
    );
    await db.exec(
      readFileSync(new URL("../../../drizzle/migrations/0034_dm_realtime_and_notifications.sql", import.meta.url), "utf8"),
    );

    // Seed explicit privacy settings BEFORE applying 0039 to verify existing preferences are never overwritten.
    await db.query(`INSERT INTO auth.users (id) VALUES ($1::uuid), ($2::uuid), ($3::uuid), ($4::uuid)`, [
      userA,
      userB,
      userC,
      userD,
    ]);
    await db.query(
      `INSERT INTO public.dm_privacy_settings (user_id, allow_messages_from) VALUES
        ($1::uuid, 'followers'),
        ($2::uuid, 'following'),
        ($3::uuid, 'nobody')`,
      [userB, userC, userD],
    );

    // Apply 0036 (pilot functions) and 0039 (Option B default everyone)
    await db.exec(
      readFileSync(new URL("../../../drizzle/migrations/0036_dm_restricted_pilot.sql", import.meta.url), "utf8"),
    );
    await db.exec(
      readFileSync(new URL("../../../drizzle/migrations/0039_dm_default_everyone_requests.sql", import.meta.url), "utf8"),
    );
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec(`
      DELETE FROM public.dm_reports;
      DELETE FROM public.dm_messages;
      DELETE FROM public.dm_threads;
      DELETE FROM public.dm_blocks;
      DELETE FROM public.follows;
      DELETE FROM public.trades;
      DELETE FROM auth.sessions;
      UPDATE public.dm_rate_limit_config
      SET messaging_enabled = true,
          pilot_enabled = false,
          max_new_threads_per_hour = 5,
          max_new_threads_per_day = 15,
          max_messages_per_minute = 12,
          max_messages_per_day = 120,
          pending_request_max_messages = 1,
          max_reports_per_day = 10
      WHERE id = true;
    `);
    await db.query(
      `INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ($1::uuid, $5::uuid, NULL),
        ($2::uuid, $6::uuid, NULL),
        ($3::uuid, $7::uuid, NULL),
        ($4::uuid, $8::uuid, NULL)`,
      [sessA, sessB, sessC, sessD, userA, userB, userC, userD],
    );
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, timeframe, trade_type, status, direction, shared, unpublished_at)
       VALUES ($1::uuid, $2::uuid, 'XAUUSD', 'H1', 'Single', 'OPEN', 'BUY', true, NULL)`,
      [sharedTrade, userA],
    );
  });

  it("preserves previously saved privacy rows and sets column DEFAULT to 'everyone' for newly created rows", async () => {
    const saved = await db.query<{ user_id: string; allow_messages_from: string }>(
      `SELECT user_id, allow_messages_from FROM public.dm_privacy_settings ORDER BY user_id`,
    );
    expect(saved.rows).toEqual([
      { user_id: userB, allow_messages_from: "followers" },
      { user_id: userC, allow_messages_from: "following" },
      { user_id: userD, allow_messages_from: "nobody" },
    ]);

    // Inserting a row without specifying allow_messages_from now defaults to 'everyone'
    await db.query(
      `INSERT INTO public.dm_privacy_settings (user_id, read_receipts_enabled) VALUES ($1::uuid, false)`,
      [userA],
    );
    const created = await db.query<{ allow_messages_from: string; read_receipts_enabled: boolean }>(
      `SELECT allow_messages_from, read_receipts_enabled FROM public.dm_privacy_settings WHERE user_id = $1::uuid`,
      [userA],
    );
    expect(created.rows[0]).toEqual({
      allow_messages_from: "everyone",
      read_receipts_enabled: false,
    });
  });

  it("routes unfamiliar traders on missing preference records into Message Requests with 1-message limit, while preserving followers, following, nobody, existing chats, blocking, cooldowns, trade refs, and rate limits", async () => {
    // Delete userA's privacy row so userA has NO dm_privacy_settings row (simulating all unconfigured users)
    await db.query(`DELETE FROM public.dm_privacy_settings WHERE user_id = $1::uuid`, [userA]);

    // 1. Unconfigured userA can be contacted by unfamiliar userC -> enters 'pending' (Requests) with trade reference
    const startRes = await db.query<{
      res: { thread_id: string; thread_status: string; message_id: string };
    }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Nice XAUUSD setup!', $4::uuid, NULL) AS res`,
      [userC, sessC, userA, sharedTrade],
    );
    expect(startRes.rows[0].res.thread_status).toBe("pending");
    const tidCA = startRes.rows[0].res.thread_id;

    const storedMsg = await db.query<{ referenced_trade_id: string | null }>(
      `SELECT referenced_trade_id FROM public.dm_messages WHERE id = $1::uuid`,
      [startRes.rows[0].res.message_id],
    );
    expect(storedMsg.rows[0]?.referenced_trade_id).toBe(sharedTrade);

    // 2. Maximum one pending message until userA accepts
    await expect(
      db.query(
        `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Second msg before accept', NULL, NULL)`,
        [userC, sessC, tidCA],
      ),
    ).rejects.toThrow(/request_pending_limit/);

    // 3. Once accepted by userA, both participants can message freely
    await db.query(`SELECT public.dm_respond_to_request($1::uuid, $2::uuid, $3::uuid, 'accept')`, [
      userA,
      sessA,
      tidCA,
    ]);
    const replyRes = await db.query<{ res: { thread_status: string } }>(
      `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Thanks, happy to discuss!', NULL, NULL) AS res`,
      [userA, sessA, tidCA],
    );
    expect(replyRes.rows[0].res.thread_status).toBe("accepted");

    // 4. Explicit 'followers', 'following', and 'nobody' settings remain strictly enforced for new conversations
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Not following B yet', NULL, NULL)`,
        [userA, sessA, userB],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'C does not follow B', NULL, NULL)`,
        [userB, sessB, userC],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'D blocks all requests', NULL, NULL)`,
        [userA, sessA, userD],
      ),
    ).rejects.toThrow(/recipient_privacy_restricted/);

    // Verify 'followers' allows follower A->B as pending request, and 'following' allows followed user B once C follows B
    await db.query(`INSERT INTO public.follows (follower_id, following_id) VALUES ($1::uuid, $2::uuid)`, [
      userA,
      userB,
    ]);
    const followerReq = await db.query<{ res: { thread_status: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Follower A->B', NULL, NULL) AS res`,
      [userA, sessA, userB],
    );
    expect(followerReq.rows[0].res.thread_status).toBe("pending");

    await db.query(`INSERT INTO public.follows (follower_id, following_id) VALUES ($1::uuid, $2::uuid)`, [
      userC,
      userB,
    ]);
    const followingDirect = await db.query<{ res: { thread_status: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'C follows B', NULL, NULL) AS res`,
      [userB, sessB, userC],
    );
    expect(followingDirect.rows[0].res.thread_status).toBe("accepted");

    // 5. Existing accepted conversation remains accessible even if userA tightens privacy to 'nobody' later
    await db.query(
      `INSERT INTO public.dm_privacy_settings (user_id, allow_messages_from) VALUES ($1::uuid, 'nobody')`,
      [userA],
    );
    const existingSend = await db.query<{ res: { thread_status: string } }>(
      `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Existing chat continues', NULL, NULL) AS res`,
      [userC, sessC, tidCA],
    );
    expect(existingSend.rows[0].res.thread_status).toBe("accepted");

    // 6. Blocking stops messaging across existing & new threads
    await db.query(`SELECT public.dm_block_user($1::uuid, $2::uuid, $3::uuid, 'spam')`, [
      userA,
      sessA,
      userC,
    ]);
    await expect(
      db.query(
        `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Blocked retry', NULL, NULL)`,
        [userC, sessC, tidCA],
      ),
    ).rejects.toThrow(/messaging_unavailable/);

    // 7. Rejection cooldown + anti-spam hourly thread limit still enforced
    await db.query(`DELETE FROM public.dm_privacy_settings WHERE user_id = $1::uuid`, [userA]);
    const reqDA = await db.query<{ res: { thread_id: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Request from D', NULL, NULL) AS res`,
      [userD, sessD, userA],
    );
    await db.query(`SELECT public.dm_respond_to_request($1::uuid, $2::uuid, $3::uuid, 'reject')`, [
      userA,
      sessA,
      reqDA.rows[0].res.thread_id,
    ]);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Cooldown bypass?', NULL, NULL)`,
        [userD, sessD, userA],
      ),
    ).rejects.toThrow(/request_rejected_cooldown/);

    await db.query(`UPDATE public.dm_rate_limit_config SET max_new_threads_per_hour = 1 WHERE id = true`);
    await db.query(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'First thread in hour', NULL, NULL)`,
      [userB, sessB, userA],
    );
    // Reset userA followed-by check by creating another target or tightening thread rate limit against userB->userD (nobody vs rate limit)
    await db.query(`INSERT INTO public.follows (follower_id, following_id) VALUES ($1::uuid, $2::uuid)`, [
      userB,
      userB,
    ]).catch(() => {});
    await db.query(`DELETE FROM public.dm_privacy_settings WHERE user_id = $1::uuid`, [userD]);
    await expect(
      db.query(
        `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'Second new thread in hour', NULL, NULL)`,
        [userB, sessB, userD],
      ),
    ).rejects.toThrow(/rate_limit_new_threads/);
  });

  it("uses clear privacy-restriction wording, exposes 'everyone' default in UI & server resolver, and keeps generic push payloads", async () => {
    expect(friendlyDmError("recipient_privacy_restricted")).toBe(
      "Message requests for this account are restricted by the trader's privacy settings.",
    );

    const mockDeps: DmServerDeps = {
      isFeatureEnabled: () => true,
      verifyAccess: async () => ({ error: null }),
      callStartThreadRpc: async () => ({ data: {}, error: null }),
      callSendMessageRpc: async () => ({ data: {}, error: null }),
      callRespondRequestRpc: async () => ({ data: {}, error: null }),
      callMarkThreadReadRpc: async () => ({ data: {}, error: null }),
      callBlockUserRpc: async () => ({ data: {}, error: null }),
      callUnblockUserRpc: async () => ({ data: {}, error: null }),
      callSubmitReportRpc: async () => ({ data: {}, error: null }),
      loadThreadForParticipant: async () => null,
      loadThreadByPair: async () => null,
      listThreadsForUser: async () => [],
      listMessagesForThread: async () => [],
      loadSafeTradeRefs: async () => new Map(),
      loadReadReceiptSettingsForUsers: async () => new Map(),
      loadParticipantProfiles: async () =>
        new Map([[userB, { id: userB, handle: "traderb", display_name: "Trader B", avatar_url: null }]]),
      checkCanInitiateContact: async () => ({
        canStart: false,
        unavailableCode: "recipient_privacy_restricted",
      }),
      getOrCreatePrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "everyone",
        read_receipts_enabled: true,
        message_notifications_enabled: true,
        updated_at: "2026-12-19T00:00:00Z",
      }),
      upsertPrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "everyone",
        read_receipts_enabled: true,
        message_notifications_enabled: true,
        updated_at: "2026-12-19T00:00:00Z",
      }),
    };

    const prefsRes = await dmGetPrivacySettingsWithDeps(userA, "sess-a", mockDeps);
    expect(prefsRes.ok && prefsRes.settings.allow_messages_from).toBe("everyone");

    const resolved = await dmResolveRecipientThreadWithDeps(userA, "sess-a", { recipientId: userB }, mockDeps);
    expect(resolved.ok && resolved.canStart).toBe(false);
    expect(resolved.ok && resolved.unavailableReason).toBe(
      "Message requests for this account are restricted by the trader's privacy settings.",
    );

    const threadHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        isNewCompose={true}
        recipientProfile={{ id: userB, handle: "traderb", display_name: "Trader B", avatar_url: null }}
        composeCanStart={false}
        composeUnavailableReason="Message requests for this account are restricted by the trader's privacy settings."
        messagesNewestFirst={[]}
        outbox={[]}
        hasMoreOlder={false}
        isLoading={false}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        onRetryMessage={vi.fn()}
        onRespondRequest={vi.fn()}
        onBlockPeer={vi.fn()}
        onUnblockPeer={vi.fn()}
        onSubmitReport={vi.fn()}
        onRetryLoad={vi.fn()}
      />,
    );
    expect(threadHtml).toContain("restricted by the trader&#x27;s privacy settings");
    expect(threadHtml).toContain("Restricted by this trader&#x27;s privacy settings");
    expect(threadHtml).not.toContain("Messaging is currently unavailable in this conversation");

    const inboxHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        activeTab="inbox"
        onTabChange={vi.fn()}
        inboxThreads={[]}
        requestThreads={[]}
        inboxUnread={0}
        requestsUnread={0}
        pendingRequestsTotal={0}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        onRespondRequest={vi.fn()}
        onChangePrivacyMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
      />,
    );
    expect(inboxHtml).toContain("Who can message you:");
    expect(inboxHtml).toContain("Everyone");
    expect(inboxHtml).toContain("Privacy &amp; safety");

    const payload = buildDmPushPayload(userA, userB);
    const fcm = buildFcmV1Message({ token: "tok", payload }) as {
      message: { notification: { body: string }; data: { url: string; channelId: string } };
    };
    expect(fcm.message.notification.body).toBe("You have a new private message. Open NjikoTrade to view.");
    expect(fcm.message.data.channelId).toBe("njikotrade_alerts_v2");
  });
});
