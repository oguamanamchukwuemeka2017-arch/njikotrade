/**
 * MK-04: Official NjikoTrade Messaging Server Module (@njikotrade_official)
 *
 * Security & Compliance Guarantees:
 * - Live customer-wide broadcasts remain FAIL-CLOSED until `OFFICIAL_BROADCASTS_ENABLED === "true"`
 *   AND `campaign.test_mode === false` AND explicit admin PIN step-up + confirmation phrase match.
 * - Test/synthetic dispatch (`mode: "test"`) only delivers to authorized admins or explicitly
 *   allowlisted synthetic test user IDs — never real non-consenting customers.
 * - Promotional broadcasts never invoke ordinary DM push alerts (`dm_claim_push_notification`)
 *   and respect `marketing_opt_out`, `official_announcements_muted`, and `dm_blocks`.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  recordAdminAuditServer,
  requireAdminStepUp,
  type AdminAuditOutcome,
} from "@/lib/admin-security.server";
import {
  validateCampaignCopy,
  type AdminCampaignRow,
  type StepUpContext,
} from "@/lib/admin-retention.server";
import { OFFICIAL_NJIKOTRADE_USER_ID, extractDmPreviewSnippet } from "@/lib/dm";

export const OFFICIAL_BROADCAST_CONFIRMATION_PHRASE = "CONFIRM OFFICIAL BROADCAST";
export const MAX_TEST_RECIPIENTS = 10;

export function isOfficialLiveBroadcastEnabled(): boolean {
  return (
    (typeof process !== "undefined" ? process.env?.OFFICIAL_BROADCASTS_ENABLED : undefined) ===
    "true"
  );
}

export type OfficialCampaignStats = {
  campaignId: string;
  name: string;
  channel: string;
  segmentKey: string;
  isTransactional: boolean;
  testMode: boolean;
  status: string;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  readCount: number;
  replyCount: number;
  createdAt: string;
};

export type OfficialInboxThreadSummary = {
  threadId: string;
  customerId: string;
  customerHandle: string | null;
  customerDisplayName: string | null;
  status: string;
  lastMessageAt: string | null;
  lastMessageSenderId: string | null;
  latestPreview: string | null;
  isUnreadByOfficial: boolean;
  updatedAt: string;
};

export type OfficialDispatchDeps = {
  requireStepUp: (args: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
  }) => Promise<unknown>;
  audit: (args: {
    adminUserId: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome?: AdminAuditOutcome;
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
  loadCampaign: (campaignId: string) => Promise<AdminCampaignRow | null>;
  loadAuthorizedTestIds: (candidateIds: string[]) => Promise<Set<string>>;
  loadLiveEligibleRecipients: (campaign: AdminCampaignRow) => Promise<string[]>;
  deliverOfficialMessage: (args: {
    _campaign_id: string;
    _recipient_id: string;
    _body: string;
    _category: "service" | "promotional";
    _idempotency_key: string;
  }) => Promise<{ status?: string; skip_reason?: string; deduplicated?: boolean }>;
  markCampaignConfirmed: (
    campaignId: string,
    actorUserId: string,
    phrase: string,
  ) => Promise<void>;
  isLiveEnabled?: () => boolean;
};

export async function createSupabaseOfficialDispatchDeps(): Promise<OfficialDispatchDeps> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;
  return {
    requireStepUp: requireAdminStepUp,
    audit: recordAdminAuditServer,
    async loadCampaign(campaignId) {
      const { data, error } = await admin
        .from("admin_campaigns")
        .select("*")
        .eq("id", campaignId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as AdminCampaignRow | null) ?? null;
    },
    async loadAuthorizedTestIds(candidateIds) {
      if (candidateIds.length === 0) return new Set<string>();
      const [rolesRes, campRes] = await Promise.all([
        supabaseAdmin
          .from("user_roles")
          .select("user_id")
          .eq("role", "admin")
          .in("user_id", candidateIds),
        Promise.resolve(
          (typeof process !== "undefined" ? process.env?.OFFICIAL_TEST_SYNTHETIC_IDS : "") ?? "",
        ),
      ]);
      if (rolesRes.error) throw new Error(rolesRes.error.message);
      const allowed = new Set<string>(
        (rolesRes.data ?? []).map((r: { user_id: string }) => r.user_id),
      );
      for (const raw of campRes.split(",")) {
        const clean = raw.trim().toLowerCase();
        if (clean) allowed.add(clean);
      }
      return allowed;
    },
    async loadLiveEligibleRecipients(_campaign) {
      // Live broadcast recipient resolution remains blocked behind OFFICIAL_BROADCASTS_ENABLED
      return [];
    },
    async deliverOfficialMessage(args) {
      const { data, error } = await admin.rpc("admin_deliver_official_message", args);
      if (error) throw new Error(error.message);
      return (data ?? {}) as { status?: string; skip_reason?: string; deduplicated?: boolean };
    },
    async markCampaignConfirmed(campaignId, actorUserId, phrase) {
      const nowIso = new Date().toISOString();
      const { error } = await admin
        .from("admin_campaigns")
        .update({
          confirmed_send_by: actorUserId,
          confirmed_send_at: nowIso,
          confirmation_phrase: phrase,
          sent_at: nowIso,
          updated_by: actorUserId,
          updated_at: nowIso,
        })
        .eq("id", campaignId);
      if (error) throw new Error(error.message);
    },
  };
}

export async function dispatchOfficialAnnouncementWithDeps(
  actorUserId: string,
  input: {
    campaignId: string;
    mode: "live" | "test";
    recipientIds?: string[];
    confirmationPhrase: string;
  },
  stepUp: StepUpContext | undefined,
  deps: OfficialDispatchDeps,
): Promise<{
  ok: true;
  mode: "live" | "test";
  sent: number;
  skipped: number;
  duplicates: number;
  results: Array<{ userId: string; status: string; skipReason?: string }>;
}> {
  await deps.requireStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "official_messaging.dispatch",
    resourceType: "admin_campaigns",
    resourceId: input.campaignId,
  });

  if (input.confirmationPhrase.trim() !== OFFICIAL_BROADCAST_CONFIRMATION_PHRASE) {
    throw new Error(
      `Explicit confirmation required: enter "${OFFICIAL_BROADCAST_CONFIRMATION_PHRASE}" before dispatching.`,
    );
  }

  const campaign = await deps.loadCampaign(input.campaignId);
  if (!campaign) {
    throw new Error("Campaign not found.");
  }
  if (campaign.channel !== "official_dm") {
    throw new Error("Campaign channel must be official_dm to dispatch via NjikoTrade Official.");
  }
  if (campaign.status === "cancelled") {
    throw new Error("Cancelled campaigns cannot be dispatched.");
  }

  const copyCheck = validateCampaignCopy(campaign.subject, campaign.body);
  if (!copyCheck.ok) {
    throw new Error(`Campaign copy policy violation: ${copyCheck.violations.join(" ")}`);
  }

  const liveEnabled = deps.isLiveEnabled ? deps.isLiveEnabled() : isOfficialLiveBroadcastEnabled();
  if (input.mode === "live") {
    if (!liveEnabled || campaign.test_mode) {
      await deps.audit({
        adminUserId: actorUserId,
        action: "official_messaging.dispatch_live_blocked",
        resourceType: "admin_campaigns",
        resourceId: campaign.id,
        outcome: "denied",
        metadata: { liveEnabled, testMode: campaign.test_mode },
      });
      throw new Error(
        "Live customer-wide official broadcasts are disabled until final owner approval.",
      );
    }
  }

  let targets: string[] = [];
  if (input.mode === "test") {
    const requested = Array.from(
      new Set((input.recipientIds ?? []).map((id) => id.trim()).filter(Boolean)),
    ).slice(0, MAX_TEST_RECIPIENTS);
    if (requested.length === 0) {
      throw new Error("Specify at least one authorized admin or synthetic test recipient ID.");
    }
    const allowedSet = await deps.loadAuthorizedTestIds(requested);
    const unauthorized = requested.filter((id) => !allowedSet.has(id.toLowerCase()) && !allowedSet.has(id));
    if (unauthorized.length > 0) {
      await deps.audit({
        adminUserId: actorUserId,
        action: "official_messaging.dispatch_test_denied",
        resourceType: "admin_campaigns",
        resourceId: campaign.id,
        outcome: "denied",
        metadata: { unauthorizedCount: unauthorized.length },
      });
      throw new Error(
        "Test dispatch is restricted to authorized admin accounts or explicitly allowlisted synthetic test accounts.",
      );
    }
    targets = requested;
  } else {
    targets = await deps.loadLiveEligibleRecipients(campaign);
  }

  const category: "service" | "promotional" = campaign.is_transactional ? "service" : "promotional";
  let sent = 0;
  let skipped = 0;
  let duplicates = 0;
  const results: Array<{ userId: string; status: string; skipReason?: string }> = [];

  for (const uid of targets) {
    const idempotencyKey = `official:${campaign.id}:${uid}`;
    const res = await deps.deliverOfficialMessage({
      _campaign_id: campaign.id,
      _recipient_id: uid,
      _body: campaign.body,
      _category: category,
      _idempotency_key: idempotencyKey,
    });
    const st = res.status ?? "skipped";
    if (st === "sent") sent += 1;
    else if (st === "duplicate" || res.deduplicated) duplicates += 1;
    else skipped += 1;
    results.push({ userId: uid, status: st, ...(res.skip_reason ? { skipReason: res.skip_reason } : {}) });
  }

  await deps.markCampaignConfirmed(campaign.id, actorUserId, OFFICIAL_BROADCAST_CONFIRMATION_PHRASE);
  await deps.audit({
    adminUserId: actorUserId,
    action: input.mode === "live" ? "official_messaging.dispatch_live" : "official_messaging.dispatch_test",
    resourceType: "admin_campaigns",
    resourceId: campaign.id,
    outcome: "success",
    metadata: { category, sent, skipped, duplicates, targetCount: targets.length },
  });

  return { ok: true, mode: input.mode, sent, skipped, duplicates, results };
}

export async function dispatchOfficialAnnouncementServer(
  actorUserId: string,
  input: {
    campaignId: string;
    mode: "live" | "test";
    recipientIds?: string[];
    confirmationPhrase: string;
  },
  stepUp?: StepUpContext,
) {
  return dispatchOfficialAnnouncementWithDeps(
    actorUserId,
    input,
    stepUp,
    await createSupabaseOfficialDispatchDeps(),
  );
}

export async function getOfficialInboxOverviewServer(
  actorUserId: string,
  opts?: { limit?: number },
  stepUp?: StepUpContext,
): Promise<{
  liveBroadcastsEnabled: boolean;
  officialAccount: {
    id: string;
    handle: string;
    displayName: string;
    avatarUrl: string;
    isOfficial: boolean;
  };
  campaignStats: OfficialCampaignStats[];
  threads: OfficialInboxThreadSummary[];
}> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "official_messaging.overview.read",
    resourceType: "dm_threads",
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;
  const limit = Math.min(100, Math.max(10, opts?.limit ?? 40));

  const [campRes, delivRes, threadsRes, officialProfRes] = await Promise.all([
    admin
      .from("admin_campaigns")
      .select("id,name,channel,segment_key,is_transactional,test_mode,status,created_at")
      .eq("channel", "official_dm")
      .order("created_at", { ascending: false })
      .limit(50),
    admin
      .from("admin_campaign_deliveries")
      .select("campaign_id,status,read_at,replied_at")
      .eq("channel", "official_dm")
      .limit(10000),
    admin
      .from("dm_threads")
      .select(
        "id,participant_low_id,participant_high_id,status,is_official_channel,last_message_id,last_message_at,last_message_sender_id,low_last_read_at,high_last_read_at,updated_at",
      )
      .or(
        `is_official_channel.eq.true,participant_low_id.eq.${OFFICIAL_NJIKOTRADE_USER_ID},participant_high_id.eq.${OFFICIAL_NJIKOTRADE_USER_ID}`,
      )
      .order("updated_at", { ascending: false })
      .limit(limit),
    admin
      .from("profiles_public")
      .select("id,handle,display_name,avatar_url,is_official")
      .eq("id", OFFICIAL_NJIKOTRADE_USER_ID)
      .maybeSingle(),
  ]);

  if (campRes.error) throw new Error(campRes.error.message);
  if (delivRes.error) throw new Error(delivRes.error.message);
  if (threadsRes.error) throw new Error(threadsRes.error.message);

  const statsMap = new Map<
    string,
    { sent: number; skipped: number; failed: number; read: number; reply: number }
  >();
  for (const d of (delivRes.data ?? []) as Array<{
    campaign_id: string | null;
    status: string;
    read_at: string | null;
    replied_at: string | null;
  }>) {
    if (!d.campaign_id) continue;
    const entry = statsMap.get(d.campaign_id) ?? {
      sent: 0,
      skipped: 0,
      failed: 0,
      read: 0,
      reply: 0,
    };
    if (d.status === "sent") entry.sent += 1;
    else if (d.status === "skipped") entry.skipped += 1;
    else if (d.status === "failed") entry.failed += 1;
    if (d.read_at) entry.read += 1;
    if (d.replied_at) entry.reply += 1;
    statsMap.set(d.campaign_id, entry);
  }

  const campaignStats: OfficialCampaignStats[] = (campRes.data ?? []).map(
    (c: {
      id: string;
      name: string;
      channel: string;
      segment_key: string;
      is_transactional: boolean;
      test_mode: boolean;
      status: string;
      created_at: string;
    }) => {
      const s = statsMap.get(c.id) ?? { sent: 0, skipped: 0, failed: 0, read: 0, reply: 0 };
      return {
        campaignId: c.id,
        name: c.name,
        channel: c.channel,
        segmentKey: c.segment_key,
        isTransactional: Boolean(c.is_transactional),
        testMode: Boolean(c.test_mode),
        status: c.status,
        sentCount: s.sent,
        skippedCount: s.skipped,
        failedCount: s.failed,
        readCount: s.read,
        replyCount: s.reply,
        createdAt: c.created_at,
      };
    },
  );

  const threadRows = (threadsRes.data ?? []) as Array<{
    id: string;
    participant_low_id: string | null;
    participant_high_id: string | null;
    status: string;
    last_message_id: string | null;
    last_message_at: string | null;
    last_message_sender_id: string | null;
    low_last_read_at: string | null;
    high_last_read_at: string | null;
    updated_at: string;
  }>;

  const customerIds = Array.from(
    new Set(
      threadRows
        .map((t) =>
          t.participant_low_id === OFFICIAL_NJIKOTRADE_USER_ID
            ? t.participant_high_id
            : t.participant_low_id,
        )
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const lastMsgIds = Array.from(
    new Set(threadRows.map((t) => t.last_message_id).filter((id): id is string => Boolean(id))),
  );

  const [custProfilesRes, msgPreviewsRes] = await Promise.all([
    customerIds.length > 0
      ? admin
          .from("profiles_public")
          .select("id,handle,display_name")
          .in("id", customerIds)
      : Promise.resolve({ data: [], error: null }),
    lastMsgIds.length > 0
      ? admin.from("dm_messages").select("id,body").in("id", lastMsgIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const profMap = new Map<string, { handle: string | null; display_name: string | null }>();
  for (const p of (custProfilesRes.data ?? []) as Array<{
    id: string;
    handle: string | null;
    display_name: string | null;
  }>) {
    profMap.set(p.id, p);
  }
  const msgMap = new Map<string, string>();
  for (const m of (msgPreviewsRes.data ?? []) as Array<{ id: string; body: string }>) {
    msgMap.set(m.id, extractDmPreviewSnippet(m.body));
  }

  const threads: OfficialInboxThreadSummary[] = threadRows
    .map((t) => {
      const officialIsLow = t.participant_low_id === OFFICIAL_NJIKOTRADE_USER_ID;
      const customerId = officialIsLow ? t.participant_high_id : t.participant_low_id;
      if (!customerId) return null;
      const prof = profMap.get(customerId);
      const officialReadAt = officialIsLow ? t.low_last_read_at : t.high_last_read_at;
      const unread =
        Boolean(t.last_message_at) &&
        t.last_message_sender_id !== OFFICIAL_NJIKOTRADE_USER_ID &&
        (!officialReadAt ||
          new Date(t.last_message_at!).getTime() > new Date(officialReadAt).getTime());

      return {
        threadId: t.id,
        customerId,
        customerHandle: prof?.handle ?? null,
        customerDisplayName: prof?.display_name ?? null,
        status: t.status,
        lastMessageAt: t.last_message_at,
        lastMessageSenderId: t.last_message_sender_id,
        latestPreview: t.last_message_id ? (msgMap.get(t.last_message_id) ?? null) : null,
        isUnreadByOfficial: unread,
        updatedAt: t.updated_at,
      };
    })
    .filter((x): x is OfficialInboxThreadSummary => Boolean(x));

  const officialProf = officialProfRes.data as {
    id?: string;
    handle?: string;
    display_name?: string;
    avatar_url?: string;
    is_official?: boolean;
  } | null;

  return {
    liveBroadcastsEnabled: isOfficialLiveBroadcastEnabled(),
    officialAccount: {
      id: officialProf?.id ?? OFFICIAL_NJIKOTRADE_USER_ID,
      handle: officialProf?.handle ?? "njikotrade_official",
      displayName: officialProf?.display_name ?? "NjikoTrade Official",
      avatarUrl: officialProf?.avatar_url ?? "/icon-192.png",
      isOfficial: Boolean(officialProf?.is_official ?? true),
    },
    campaignStats,
    threads,
  };
}

export async function getOfficialThreadMessagesAdminServer(
  actorUserId: string,
  threadId: string,
  stepUp?: StepUpContext,
) {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "official_messaging.thread.read",
    resourceType: "dm_threads",
    resourceId: threadId,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;
  const { data: thread, error: threadErr } = await admin
    .from("dm_threads")
    .select("id,is_official_channel,participant_low_id,participant_high_id")
    .eq("id", threadId)
    .maybeSingle();
  if (threadErr) throw new Error(threadErr.message);
  if (
    !thread ||
    (!thread.is_official_channel &&
      thread.participant_low_id !== OFFICIAL_NJIKOTRADE_USER_ID &&
      thread.participant_high_id !== OFFICIAL_NJIKOTRADE_USER_ID)
  ) {
    throw new Error("Official thread not found.");
  }

  const { data: msgs, error: msgErr } = await admin
    .from("dm_messages")
    .select("id,thread_id,sender_id,body,announcement_campaign_id,announcement_category,created_at")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: true })
    .limit(50);
  if (msgErr) throw new Error(msgErr.message);

  return {
    threadId,
    messages: (msgs ?? []) as Array<{
      id: string;
      thread_id: string;
      sender_id: string | null;
      body: string;
      announcement_campaign_id: string | null;
      announcement_category: string | null;
      created_at: string;
    }>,
  };
}

export async function replyOfficialInboxThreadServer(
  actorUserId: string,
  input: { threadId: string; body: string; clientMsgId?: string },
  stepUp?: StepUpContext,
) {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "official_messaging.reply",
    resourceType: "dm_threads",
    resourceId: input.threadId,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;
  const { data, error } = await admin.rpc("admin_reply_official_thread", {
    _admin_id: actorUserId,
    _thread_id: input.threadId,
    _body: input.body,
    _client_msg_id: input.clientMsgId ?? null,
  });
  if (error) throw new Error(error.message);

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "official_messaging.reply",
    resourceType: "dm_threads",
    resourceId: input.threadId,
    outcome: "success",
    metadata: { messageId: (data as { message_id?: string } | null)?.message_id ?? null },
  });

  return data as {
    thread_id: string;
    message_id: string;
    customer_id: string;
    deduplicated: boolean;
  };
}
