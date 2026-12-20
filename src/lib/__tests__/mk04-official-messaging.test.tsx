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

import { OfficialVerifiedBadge } from "@/components/OfficialVerifiedBadge";
import { DmInboxView } from "@/components/DmInboxView";
import { DmThreadView } from "@/components/DmThreadView";
import { DmPrivacySettingsCard } from "@/components/DmPrivacySettingsCard";
import { OFFICIAL_NJIKOTRADE_USER_ID } from "@/lib/dm";
import {
  INITIAL_LIVE_BATCH_LIMIT,
  OFFICIAL_BROADCAST_CONFIRMATION_PHRASE,
  dispatchOfficialAnnouncementWithDeps,
  isOfficialLiveBroadcastEnabled,
  type OfficialDispatchDeps,
} from "@/lib/official-messaging.server";
import {
  assertNotReactivationTransactional,
  checkDeliveryEligibility,
  type AdminCampaignRow,
} from "@/lib/admin-retention.server";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: any) => (
    <a href={typeof to === "string" ? to : "#"} {...rest}>
      {children}
    </a>
  ),
}));

describe("MK-04: Official NjikoTrade Messaging, Verification Badge, Deduplication & Consent", () => {
  let db: PGlite;
  const officialId = OFFICIAL_NJIKOTRADE_USER_ID;
  const adminUser = "44444444-4444-4444-8444-444444444444";
  const custA = "11111111-1111-4111-8111-111111111111";
  const custB = "22222222-2222-4222-8222-222222222222";
  const custC = "33333333-3333-4333-8333-333333333333";
  const sessAdmin = "a4444444-4444-4444-8444-444444444444";
  const sessA = "a1111111-1111-4111-8111-111111111111";
  const sessB = "b2222222-2222-4222-8222-222222222222";
  const promoCampId = "77777777-7777-4777-8777-777777777777";
  const serviceCampId = "88888888-8888-4888-8888-888888888888";

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        instance_id uuid,
        aud varchar,
        role varchar,
        email varchar,
        email_confirmed_at timestamptz,
        raw_app_meta_data jsonb,
        raw_user_meta_data jsonb,
        created_at timestamptz,
        updated_at timestamptz,
        deleted_at timestamptz,
        banned_until timestamptz,
        is_sso_user boolean NOT NULL DEFAULT false,
        is_anonymous boolean NOT NULL DEFAULT false
      );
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
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        handle text UNIQUE NOT NULL,
        display_name text,
        avatar_url text,
        credits integer NOT NULL DEFAULT 0,
        followers_count integer NOT NULL DEFAULT 0,
        following_count integer NOT NULL DEFAULT 0,
        win_rate numeric NOT NULL DEFAULT 0,
        roi numeric NOT NULL DEFAULT 0,
        max_drawdown numeric NOT NULL DEFAULT 0,
        settled_trades integer NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        signup_bonus_claimed boolean NOT NULL DEFAULT false,
        free_scans_remaining integer NOT NULL DEFAULT 0,
        onboarding_free_scans_granted integer NOT NULL DEFAULT 0,
        onboarding_free_scans_used integer NOT NULL DEFAULT 0,
        marketing_opt_out boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE VIEW public.profiles_public AS
        SELECT id, handle, display_name, avatar_url, followers_count, following_count,
               win_rate, roi, max_drawdown, settled_trades, unresolved_trades, created_at
        FROM public.profiles;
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
      CREATE TABLE public.admin_campaigns (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind text NOT NULL CHECK (kind IN ('reactivation', 'engagement')),
        template_key text NOT NULL,
        name text NOT NULL,
        channel text NOT NULL CHECK (channel IN ('email', 'push', 'in_app')),
        segment_key text NOT NULL,
        subject text,
        body text NOT NULL,
        status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'paused', 'cancelled')),
        is_transactional boolean NOT NULL DEFAULT false,
        test_mode boolean NOT NULL DEFAULT true,
        scheduled_for timestamptz,
        frequency_cap_hours integer NOT NULL DEFAULT 72,
        quiet_hours_start integer NOT NULL DEFAULT 22,
        quiet_hours_end integer NOT NULL DEFAULT 7,
        estimated_audience integer NOT NULL DEFAULT 0,
        created_by uuid,
        updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.admin_campaign_deliveries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id uuid REFERENCES public.admin_campaigns(id) ON DELETE CASCADE,
        user_id uuid,
        channel text NOT NULL,
        status text NOT NULL CHECK (status IN ('queued', 'sent', 'skipped', 'failed', 'cancelled')),
        skip_reason text,
        idempotency_key text UNIQUE,
        error_detail text,
        created_at timestamptz NOT NULL DEFAULT now(),
        sent_at timestamptz
      );
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    `);

    for (const mig of [
      "../../../drizzle/migrations/0033_dm_foundation.sql",
      "../../../drizzle/migrations/0034_dm_realtime_and_notifications.sql",
      "../../../drizzle/migrations/0036_dm_restricted_pilot.sql",
      "../../../drizzle/migrations/0039_dm_default_everyone_requests.sql",
      "../../../drizzle/migrations/0040_mk04_official_messaging.sql",
      "../../../drizzle/migrations/0041_mk04_controlled_broadcast_activation.sql",
    ]) {
      await db.exec(readFileSync(new URL(mig, import.meta.url), "utf8"));
    }
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec(`
      DELETE FROM public.admin_campaign_deliveries;
      DELETE FROM public.admin_campaigns;
      DELETE FROM public.dm_messages;
      DELETE FROM public.dm_threads;
      DELETE FROM public.dm_blocks;
      DELETE FROM public.dm_privacy_settings WHERE user_id <> '${officialId}';
      DELETE FROM public.follows;
      DELETE FROM public.user_roles;
      DELETE FROM public.profiles WHERE id <> '${officialId}';
      DELETE FROM auth.sessions;
      DELETE FROM auth.users WHERE id <> '${officialId}';
      UPDATE public.dm_rate_limit_config
      SET messaging_enabled = true,
          pilot_enabled = false,
          max_new_threads_per_hour = 5,
          max_new_threads_per_day = 15,
          max_messages_per_minute = 12,
          max_messages_per_day = 120,
          pending_request_max_messages = 1
      WHERE id = true;
    `);

    await db.query(
      `INSERT INTO auth.users (id, email) VALUES ($1::uuid, 'admin@test.com'), ($2::uuid, 'a@test.com'), ($3::uuid, 'b@test.com'), ($4::uuid, 'c@test.com')`,
      [adminUser, custA, custB, custC],
    );
    await db.query(
      `INSERT INTO public.profiles (id, handle, display_name, marketing_opt_out) VALUES
        ($1::uuid, 'admin_tester', 'Admin Tester', false),
        ($2::uuid, 'njikotrade', 'Legacy Handle Holder', false),
        ($3::uuid, 'cust_b', 'Opted Out B', true),
        ($4::uuid, 'cust_c', 'Customer C', false)`,
      [adminUser, custA, custB, custC],
    );
    await db.query(`INSERT INTO public.user_roles (user_id, role) VALUES ($1::uuid, 'admin')`, [
      adminUser,
    ]);
    await db.query(
      `INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ($1::uuid, $4::uuid, NULL),
        ($2::uuid, $5::uuid, NULL),
        ($3::uuid, $6::uuid, NULL)`,
      [sessAdmin, sessA, sessB, adminUser, custA, custB],
    );
    await db.query(
      `INSERT INTO public.admin_campaigns (id, kind, template_key, name, channel, segment_key, body, is_transactional, test_mode) VALUES
        ($1::uuid, 'reactivation', 'welcome_back', 'Promo Reactivation', 'official_dm', 'all_eligible', 'Come back to NjikoTrade!', false, true),
        ($2::uuid, 'engagement', 'service_notice', 'Important Service Notice', 'official_dm', 'all_eligible', 'Scheduled maintenance window notice.', true, true)`,
      [promoCampId, serviceCampId],
    );
  });

  it("seeds @njikotrade_official cleanly without overwriting legacy accounts and blocks badge/identity impersonation", async () => {
    const offRes = await db.query<{
      id: string;
      handle: string;
      display_name: string;
      avatar_url: string;
      is_official: boolean;
    }>(
      `SELECT id, handle, display_name, avatar_url, is_official FROM public.profiles_public WHERE id = $1::uuid`,
      [officialId],
    );
    expect(offRes.rows[0]).toEqual({
      id: officialId,
      handle: "njikotrade_official",
      display_name: "NjikoTrade Official",
      avatar_url: "/icon-192.png",
      is_official: true,
    });

    // Legacy @njikotrade holder remained untouched and non-official
    const legacyRes = await db.query<{ handle: string; is_official: boolean }>(
      `SELECT handle, is_official FROM public.profiles_public WHERE id = $1::uuid`,
      [custA],
    );
    expect(legacyRes.rows[0]).toEqual({ handle: "njikotrade", is_official: false });

    // Authenticated client cannot claim is_official or spoof reserved official identity
    await db.query(`GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated`);
    await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.role', 'authenticated', true);`);
      await tx.exec(`SAVEPOINT s1`);
      await expect(
        tx.query(`UPDATE public.profiles SET is_official = true WHERE id = $1::uuid`, [custC]),
      ).rejects.toThrow(/official_badge_protected/);
      await tx.exec(`ROLLBACK TO SAVEPOINT s1`);

      await tx.exec(`SAVEPOINT s2`);
      await expect(
        tx.query(`UPDATE public.profiles SET handle = 'njikotradeofficial' WHERE id = $1::uuid`, [custC]),
      ).rejects.toThrow(/official_identity_reserved/);
      await tx.exec(`ROLLBACK TO SAVEPOINT s2`);

      await tx.exec(`SAVEPOINT s3`);
      await expect(
        tx.query(`UPDATE public.profiles SET display_name = 'NjikoTrade Official Support' WHERE id = $1::uuid`, [custC]),
      ).rejects.toThrow(/official_identity_reserved/);
      await tx.exec(`ROLLBACK TO SAVEPOINT s3`);
    });
  });

  it("delivers deduped official messages into Inbox, tracks read/reply stats, allows customer & admin replies, and enforces opt-out/mute/block + P2P limits", async () => {
    // 1. Deliver promotional campaign to custA -> creates official_channel accepted thread
    const d1 = await db.query<{ res: { status: string; thread_id: string; message_id: string } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Promo hello!', 'promotional', $3) AS res`,
      [promoCampId, custA, `official:${promoCampId}:${custA}`],
    );
    expect(d1.rows[0].res.status).toBe("sent");
    const tidA = d1.rows[0].res.thread_id;

    // Duplicate campaign delivery blocked at DB level
    const dDup = await db.query<{ res: { status: string; deduplicated: boolean } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Promo hello!', 'promotional', $3) AS res`,
      [promoCampId, custA, `official:${promoCampId}:${custA}:retry`],
    );
    expect(dDup.rows[0].res).toMatchObject({ status: "duplicate", deduplicated: true });

    // 2. CustB opted out of marketing -> skipped for promotional, delivered for service notice
    const promoOptOut = await db.query<{ res: { status: string; skip_reason: string } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Promo!', 'promotional', $3) AS res`,
      [promoCampId, custB, `official:${promoCampId}:${custB}`],
    );
    expect(promoOptOut.rows[0].res).toEqual({ status: "skipped", skip_reason: "marketing_opt_out" });

    const serviceDelivered = await db.query<{ res: { status: string } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Service update', 'service', $3) AS res`,
      [serviceCampId, custB, `official:${serviceCampId}:${custB}`],
    );
    expect(serviceDelivered.rows[0].res.status).toBe("sent");

    // 3. CustC mutes promotional official updates -> skipped for promotional
    await db.query(
      `INSERT INTO public.dm_privacy_settings (user_id, official_announcements_muted) VALUES ($1::uuid, true)`,
      [custC],
    );
    const mutedSkip = await db.query<{ res: { status: string; skip_reason: string } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Promo!', 'promotional', $3) AS res`,
      [promoCampId, custC, `official:${promoCampId}:${custC}`],
    );
    expect(mutedSkip.rows[0].res).toEqual({ status: "skipped", skip_reason: "official_muted" });

    // 4. Read + Customer Reply + Admin Reply tracking on custA's official thread
    await db.query(`SELECT public.dm_mark_thread_read($1::uuid, $2::uuid, $3::uuid)`, [
      custA,
      sessA,
      tidA,
    ]);
    await db.query(
      `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'Customer feedback reply!', NULL, NULL)`,
      [custA, sessA, tidA],
    );

    const statsRow = await db.query<{ read_at: string | null; replied_at: string | null }>(
      `SELECT read_at, replied_at FROM public.admin_campaign_deliveries WHERE campaign_id = $1::uuid AND user_id = $2::uuid`,
      [promoCampId, custA],
    );
    expect(statsRow.rows[0]?.read_at).toBeTruthy();
    expect(statsRow.rows[0]?.replied_at).toBeTruthy();

    // Non-admin cannot call admin_reply_official_thread; authorized admin CAN reply as official account
    await expect(
      db.query(
        `SELECT public.admin_reply_official_thread($1::uuid, $2::uuid, 'Fake official reply', NULL)`,
        [custB, tidA],
      ),
    ).rejects.toThrow(/forbidden/);

    const adminReply = await db.query<{ res: { customer_id: string; deduplicated: boolean } }>(
      `SELECT public.admin_reply_official_thread($1::uuid, $2::uuid, 'Thanks for your feedback!', NULL) AS res`,
      [adminUser, tidA],
    );
    expect(adminReply.rows[0].res).toMatchObject({ customer_id: custA, deduplicated: false });

    // 5. Blocking official account stops BOTH promotional & service deliveries
    await db.query(`SELECT public.dm_block_user($1::uuid, $2::uuid, $3::uuid, 'no contact')`, [
      custA,
      sessA,
      officialId,
    ]);
    const blockedService = await db.query<{ res: { status: string; skip_reason: string } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Service', 'service', $3) AS res`,
      [serviceCampId, custA, `official:${serviceCampId}:${custA}`],
    );
    expect(blockedService.rows[0].res).toEqual({ status: "skipped", skip_reason: "blocked_official" });

    // 6. Ordinary P2P DM still enters 'pending' request and enforces max 1 message limit
    const p2p = await db.query<{ res: { thread_id: string; thread_status: string } }>(
      `SELECT public.dm_start_or_request_thread($1::uuid, $2::uuid, $3::uuid, 'P2P hi', NULL, NULL) AS res`,
      [custA, sessA, custB],
    );
    expect(p2p.rows[0].res.thread_status).toBe("pending");
    await expect(
      db.query(
        `SELECT public.dm_send_message($1::uuid, $2::uuid, $3::uuid, 'P2P msg 2', NULL, NULL)`,
        [custA, sessA, p2p.rows[0].res.thread_id],
      ),
    ).rejects.toThrow(/request_pending_limit/);
  });

  it("locks live official broadcasts fail-closed, requires PIN+phrase, and preserves promo consent & gold badge UI", async () => {
    expect(isOfficialLiveBroadcastEnabled()).toBe(false);

    const promoCampaign: AdminCampaignRow = {
      id: promoCampId,
      kind: "reactivation",
      template_key: "welcome_back",
      name: "Promo",
      channel: "official_dm",
      segment_key: "all_eligible",
      subject: "Subject",
      body: "Official announcement body",
      status: "draft",
      is_transactional: false,
      test_mode: true,
      scheduled_for: null,
      frequency_cap_hours: 72,
      quiet_hours_start: 22,
      quiet_hours_end: 7,
      estimated_audience: 1,
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    };

    const delivered: string[] = [];
    const deps: OfficialDispatchDeps = {
      requireStepUp: vi.fn(async () => ({ verified: true })),
      audit: vi.fn(async () => undefined),
      loadCampaign: async () => promoCampaign,
      loadAuthorizedTestIds: async () => new Set([adminUser]),
      loadLiveEligibleRecipients: async () => [custA, custB],
      deliverOfficialMessage: async (args) => {
        delivered.push(args._recipient_id);
        return { status: "sent" };
      },
      markCampaignConfirmed: vi.fn(async () => undefined),
    };

    // Wrong confirmation phrase fails
    await expect(
      dispatchOfficialAnnouncementWithDeps(
        adminUser,
        {
          campaignId: promoCampId,
          mode: "test",
          recipientIds: [adminUser],
          confirmationPhrase: "wrong",
        },
        { stepUpToken: "ok" },
        deps,
      ),
    ).rejects.toThrow(/Explicit confirmation required/);

    // Live broadcast blocked until owner approval / env release
    await expect(
      dispatchOfficialAnnouncementWithDeps(
        adminUser,
        {
          campaignId: promoCampId,
          mode: "live",
          confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE,
        },
        { stepUpToken: "ok" },
        deps,
      ),
    ).rejects.toThrow(/Live customer-wide official broadcasts are disabled/);

    // Non-admin real customer blocked in test mode
    await expect(
      dispatchOfficialAnnouncementWithDeps(
        adminUser,
        {
          campaignId: promoCampId,
          mode: "test",
          recipientIds: [custA],
          confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE,
        },
        { stepUpToken: "ok" },
        deps,
      ),
    ).rejects.toThrow(/restricted to authorized admin/);

    // Authorized admin test send succeeds without hitting customers
    const testRes = await dispatchOfficialAnnouncementWithDeps(
      adminUser,
      {
        campaignId: promoCampId,
        mode: "test",
        recipientIds: [adminUser],
        confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE,
      },
      { stepUpToken: "ok" },
      deps,
    );
    expect(testRes).toMatchObject({ ok: true, mode: "test", sent: 1, skipped: 0 });
    expect(delivered).toEqual([adminUser]);

    // Check checkDeliveryEligibility honors officialMuted on promotional official_dm
    expect(
      checkDeliveryEligibility({
        isTransactional: false,
        isAdmin: false,
        channel: "official_dm",
        marketingOptOut: false,
        officialMuted: true,
        notificationsEnabled: true,
        lastDeliveredAtMs: null,
        frequencyCapHours: 24,
        quietHoursStart: 22,
        quietHoursEnd: 7,
        userLocalHour: 12,
        existingIdempotencyKeys: new Set(),
        idempotencyKey: "k1",
      }),
    ).toEqual({ eligible: false, skipReason: "official_muted" });

    // Gold badge + Official DM inbox/thread + mute toggle render cleanly
    const badgeHtml = renderToStaticMarkup(<OfficialVerifiedBadge showLabel />);
    expect(badgeHtml).toContain("Official");
    expect(badgeHtml).toContain("text-amber-300");

    const inboxHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled={true}
        isAuthenticated={true}
        userId={custA}
        activeTab="inbox"
        onTabChange={vi.fn()}
        inboxThreads={[
          {
            id: "t-official",
            participant_low_id: officialId,
            participant_high_id: custA,
            initiator_id: officialId,
            recipient_id: custA,
            status: "accepted",
            is_official_channel: true,
            accepted_at: "2026-12-20T00:00:00Z",
            rejected_at: null,
            rejection_cooldown_until: null,
            initial_trade_id: null,
            initial_trade: null,
            last_message_id: "m1",
            last_message_at: "2026-12-20T00:00:00Z",
            last_message_sender_id: officialId,
            self_last_read_at: null,
            other_participant_last_read_at: null,
            is_unread: true,
            other_participant: {
              id: officialId,
              handle: "njikotrade_official",
              display_name: "NjikoTrade Official",
              avatar_url: "/icon-192.png",
              is_official: true,
            },
            latest_message_preview: "Welcome back",
            created_at: "2026-12-20T00:00:00Z",
            updated_at: "2026-12-20T00:00:00Z",
          },
        ]}
        requestThreads={[]}
        inboxUnread={1}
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
    expect(inboxHtml).toContain("NjikoTrade Official");
    expect(inboxHtml).toContain("Verified NjikoTrade Official account");

    const threadHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={true}
        isAuthenticated={true}
        userId={custA}
        isNewCompose={false}
        thread={{
          id: "t-official",
          participant_low_id: officialId,
          participant_high_id: custA,
          initiator_id: officialId,
          recipient_id: custA,
          status: "accepted",
          is_official_channel: true,
          accepted_at: "2026-12-20T00:00:00Z",
          rejected_at: null,
          rejection_cooldown_until: null,
          initial_trade_id: null,
          initial_trade: null,
          last_message_id: "m1",
          last_message_at: "2026-12-20T00:00:00Z",
          last_message_sender_id: officialId,
          self_last_read_at: null,
          other_participant_last_read_at: null,
          is_unread: false,
          other_participant: {
            id: officialId,
            handle: "njikotrade_official",
            display_name: "NjikoTrade Official",
            avatar_url: "/icon-192.png",
            is_official: true,
          },
          latest_message_preview: null,
          created_at: "2026-12-20T00:00:00Z",
          updated_at: "2026-12-20T00:00:00Z",
        }}
        messagesNewestFirst={[
          {
            id: "m1",
            thread_id: "t-official",
            sender_id: officialId,
            body: "Official maintenance window tonight.",
            referenced_trade_id: null,
            announcement_category: "service",
            created_at: "2026-12-20T00:00:00Z",
          },
        ]}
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
    expect(threadHtml).toContain("Service Notice");
    expect(threadHtml).toContain("Official NjikoTrade Channel");

    const privHtml = renderToStaticMarkup(
      <DmPrivacySettingsCard
        allowMessagesFrom="everyone"
        readReceiptsEnabled={true}
        officialAnnouncementsMuted={false}
        onChangeMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
        onToggleOfficialMuted={vi.fn()}
      />,
    );
    expect(privHtml).toContain("Mute promotional NjikoTrade Official updates");
  });

  it("enforces immutable test_mode, reactivation classification, emergency kill switch, and 25-customer initial batch cap", async () => {
    // 1. DB triggers & constraints: test campaign cannot flip to live; reactivation cannot be transactional
    await expect(
      db.query(`UPDATE public.admin_campaigns SET test_mode = false WHERE id = $1::uuid`, [promoCampId]),
    ).rejects.toThrow(/test_campaign_cannot_become_live/);

    await expect(
      db.query(
        `INSERT INTO public.admin_campaigns (kind, template_key, name, channel, segment_key, body, is_transactional, test_mode)
         VALUES ('reactivation', 'welcome_back', 'Bad Classif', 'official_dm', 'inactive_14d', 'Hi', true, false)`,
      ),
    ).rejects.toThrow(/admin_campaigns_reactivation_not_transactional/);

    // 2. Application classification guard covers reactivation segments/kinds/templates
    expect(() =>
      assertNotReactivationTransactional({
        kind: "reactivation",
        segmentKey: "inactive_14d",
        templateKey: "welcome_back",
        isTransactional: true,
      }),
    ).toThrow(/Customer reactivation messages cannot be classified as essential transactional/);
    expect(() =>
      assertNotReactivationTransactional({
        kind: "engagement",
        segmentKey: "never_scanned",
        templateKey: "custom",
        isTransactional: true,
      }),
    ).toThrow(/Customer reactivation messages cannot be classified as essential transactional/);

    // 3. DB Emergency Kill Switch blocks live campaign delivery atomically
    const liveCampId = "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a";
    await db.query(
      `INSERT INTO public.admin_campaigns (id, kind, template_key, name, channel, segment_key, body, is_transactional, test_mode)
       VALUES ($1::uuid, 'reactivation', 'welcome_back', 'Live Promo Batch', 'official_dm', 'inactive_14d', 'Controlled live update.', false, false)`,
      [liveCampId],
    );

    const pauseRes = await db.query<{ admin_set_official_broadcasts_enabled: { official_broadcasts_enabled: boolean } }>(
      `SELECT public.admin_set_official_broadcasts_enabled($1::uuid, false, 'Emergency pause verification')`,
      [adminUser],
    );
    expect(pauseRes.rows[0].admin_set_official_broadcasts_enabled.official_broadcasts_enabled).toBe(false);

    await expect(
      db.query(
        `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Hello', 'promotional', 'official:live:1')`,
        [liveCampId, custA],
      ),
    ).rejects.toThrow(/official_broadcasts_kill_switch_active/);

    // Resuming kill switch restores delivery
    await db.query(`SELECT public.admin_set_official_broadcasts_enabled($1::uuid, true, NULL)`, [adminUser]);
    const liveDeliv = await db.query<{ admin_deliver_official_message: { status: string } }>(
      `SELECT public.admin_deliver_official_message($1::uuid, $2::uuid, 'Controlled live update.', 'promotional', 'official:live:1')`,
      [liveCampId, custA],
    );
    expect(liveDeliv.rows[0].admin_deliver_official_message.status).toBe("sent");

    // 4. Server live batch cap (max 25 initial, expandable after stats review; test_mode rejected; kill switch respected)
    const testCampaign: AdminCampaignRow = {
      id: promoCampId,
      kind: "reactivation",
      template_key: "welcome_back",
      name: "Test",
      channel: "official_dm",
      segment_key: "inactive_14d",
      subject: "Subj",
      body: "Body",
      status: "draft",
      is_transactional: false,
      test_mode: true,
      scheduled_for: null,
      frequency_cap_hours: 72,
      quiet_hours_start: 22,
      quiet_hours_end: 7,
      estimated_audience: 1,
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    };
    const liveCampaign: AdminCampaignRow = { ...testCampaign, id: liveCampId, test_mode: false };

    let killOpen = false;
    let priorSent = 0;
    const deliveredBatch: string[] = [];
    const liveDeps: OfficialDispatchDeps = {
      requireStepUp: vi.fn(async () => ({ verified: true })),
      audit: vi.fn(async () => undefined),
      loadCampaign: async (cid) => (cid === liveCampId ? liveCampaign : testCampaign),
      loadAuthorizedTestIds: async () => new Set([adminUser]),
      loadLiveEligibleRecipients: async (_c, batchSize) =>
        Array.from({ length: batchSize }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`),
      isDbKillSwitchOpen: async () => killOpen,
      loadPriorLiveSentCount: async () => priorSent,
      deliverOfficialMessage: async (args) => {
        deliveredBatch.push(args._recipient_id);
        return { status: "sent" };
      },
      markCampaignConfirmed: vi.fn(async () => undefined),
      isLiveEnabled: () => true,
    };

    // Kill switch blocks live even when env is enabled
    await expect(
      dispatchOfficialAnnouncementWithDeps(
        adminUser,
        { campaignId: liveCampId, mode: "live", batchSize: 25, confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE },
        { stepUpToken: "ok" },
        liveDeps,
      ),
    ).rejects.toThrow(/paused by the emergency kill switch/);

    killOpen = true;
    // Test campaign cannot become live even when broadcasts are unlocked
    await expect(
      dispatchOfficialAnnouncementWithDeps(
        adminUser,
        { campaignId: promoCampId, mode: "live", batchSize: 25, confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE },
        { stepUpToken: "ok" },
        liveDeps,
      ),
    ).rejects.toThrow(/Test-mode campaigns cannot be sent as live broadcasts/);

    // Initial live batch > 25 rejected
    await expect(
      dispatchOfficialAnnouncementWithDeps(
        adminUser,
        { campaignId: liveCampId, mode: "live", batchSize: 50, confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE },
        { stepUpToken: "ok" },
        liveDeps,
      ),
    ).rejects.toThrow(new RegExp(`capped at ${INITIAL_LIVE_BATCH_LIMIT} eligible customers`));

    // Initial 25 batch succeeds
    const initialRes = await dispatchOfficialAnnouncementWithDeps(
      adminUser,
      { campaignId: liveCampId, mode: "live", batchSize: 25, confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE },
      { stepUpToken: "ok" },
      liveDeps,
    );
    expect(initialRes.sent).toBe(25);
    expect(deliveredBatch).toHaveLength(25);

    // After reviewing stats (priorSent > 0), batch expansion to 50 succeeds
    priorSent = 25;
    const nextRes = await dispatchOfficialAnnouncementWithDeps(
      adminUser,
      { campaignId: liveCampId, mode: "live", batchSize: 50, confirmationPhrase: OFFICIAL_BROADCAST_CONFIRMATION_PHRASE },
      { stepUpToken: "ok" },
      liveDeps,
    );
    expect(nextRes.sent).toBe(50);
  });
});
