import {
  DM_PAGE_SIZE_DEFAULT,
  DM_PAGE_SIZE_MAX,
  DmAdminListReportsInput,
  DmBlockInput,
  DmListMessagesInput,
  DmListThreadsInput,
  DmMarkReadInput,
  DmResolveRecipientInput,
  DmRespondRequestInput,
  DmSendMessageInput,
  DmStartThreadInput,
  DmSubmitReportInput,
  DmThreadContextInput,
  DmUpdatePrivacyInput,
  canonicalDmPair,
  computeDmUnreadCounts,
  extractDmPreviewSnippet,
  friendlyDmError,
  isDmThreadUnread,
  toSafeDmTradeRef,
  type DmParticipantProfile,
  type DmPrivacyMode,
  type DmReportCategory,
  type DmReportStatus,
  type DmSafeTradeRef,
  type DmThreadStatus,
} from "@/lib/dm";
import {
  defaultAdminSecurityDeps,
  requireAdminStepUp,
  type AdminSecurityDeps,
} from "@/lib/admin-security.server";

export type DmThreadRecord = {
  id: string;
  participant_low_id: string | null;
  participant_high_id: string | null;
  initiator_id: string | null;
  recipient_id: string | null;
  status: DmThreadStatus;
  is_official_channel?: boolean;
  last_official_campaign_id?: string | null;
  accepted_at: string | null;
  rejected_at: string | null;
  rejection_cooldown_until: string | null;
  initial_trade_id: string | null;
  last_message_id: string | null;
  last_message_at: string | null;
  last_message_sender_id: string | null;
  low_last_read_at?: string | null;
  high_last_read_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type DmThreadPublicView = {
  id: string;
  participant_low_id: string | null;
  participant_high_id: string | null;
  initiator_id: string | null;
  recipient_id: string | null;
  status: DmThreadStatus | "unavailable";
  is_official_channel?: boolean;
  actor_blocked_peer?: boolean;
  accepted_at: string | null;
  rejected_at: string | null;
  rejection_cooldown_until: string | null;
  initial_trade_id: string | null;
  initial_trade: DmSafeTradeRef | null;
  last_message_id: string | null;
  last_message_at: string | null;
  last_message_sender_id: string | null;
  self_last_read_at: string | null;
  other_participant_last_read_at: string | null;
  is_unread: boolean;
  other_participant: DmParticipantProfile | null;
  latest_message_preview: string | null;
  created_at: string;
  updated_at: string;
};

export type DmMessageRecord = {
  id: string;
  thread_id: string;
  sender_id: string | null;
  body: string;
  referenced_trade_id: string | null;
  referenced_trade?: DmSafeTradeRef | null;
  referenced_trade_unavailable?: boolean;
  announcement_campaign_id?: string | null;
  announcement_category?: "service" | "promotional" | null;
  created_at: string;
};

export type DmPrivacySettingsRecord = {
  user_id: string;
  allow_messages_from: DmPrivacyMode;
  read_receipts_enabled: boolean;
  message_notifications_enabled?: boolean;
  official_announcements_muted?: boolean;
  updated_at: string;
};

export type DmBlockedUserRow = {
  blocked_id: string;
  reason: string | null;
  created_at: string;
};

export type DmBlockedUserView = {
  blocked_id: string;
  reason: string | null;
  created_at: string;
  profile: DmParticipantProfile | null;
};

export type AdminDmReportListItem = {
  id: string;
  reporter_id: string;
  reported_user_id: string;
  thread_id: string;
  message_id: string | null;
  category: DmReportCategory;
  details: string | null;
  message_excerpt: string | null;
  status: DmReportStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  resolution_note: string | null;
  created_at: string;
  reporter_profile: DmParticipantProfile | null;
  reported_profile: DmParticipantProfile | null;
  reported_creator_access: boolean;
};

export type DmJsonValue =
  | string
  | number
  | boolean
  | null
  | DmJsonValue[]
  | { [key: string]: DmJsonValue };

export type DmServerDeps = {
  /**
   * Dual-layer server-enforced feature gate defaulting to disabled (false) until explicit CE-07 launch,
   * or restricted 2-account pilot allowlist when pilot mode is explicitly enabled.
   */
  isFeatureEnabled?: (actorUserId?: string | null) => boolean | Promise<boolean>;
  isPilotPeerAllowed?: (
    actorUserId: string,
    peerUserId: string,
  ) => boolean | Promise<boolean>;
  /**
   * Authoritative server/DB verification of both active auth.sessions and dm_rate_limit_config.messaging_enabled.
   */
  verifyAccess: (args: {
    _actor_id: string;
    _session_id: string | null;
  }) => Promise<{ data?: DmJsonValue; error: { message: string } | null }>;
  callStartThreadRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _recipient_id: string;
    _body: string;
    _trade_id: string | null;
    _client_msg_id: string | null;
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  callSendMessageRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _thread_id: string;
    _body: string;
    _trade_id: string | null;
    _client_msg_id: string | null;
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  callRespondRequestRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _thread_id: string;
    _decision: "accept" | "reject";
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  callMarkThreadReadRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _thread_id: string;
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  callBlockUserRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _target_id: string;
    _reason: string | null;
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  callUnblockUserRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _target_id: string;
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  callSubmitReportRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _thread_id: string;
    _message_id: string | null;
    _category: string;
    _details: string | null;
  }) => Promise<{ data: DmJsonValue; error: { message: string } | null }>;
  loadThreadForParticipant: (threadId: string) => Promise<DmThreadRecord | null>;
  loadThreadByPair?: (lowId: string, highId: string) => Promise<DmThreadRecord | null>;
  listThreadsForUser: (args: {
    userId: string;
    status?: "accepted" | "pending";
    scope?: "inbox" | "requests";
    limit: number;
    cursor?: { activityAt: string; id: string };
  }) => Promise<DmThreadRecord[]>;
  listMessagesForThread: (args: {
    threadId: string;
    limit: number;
    cursor?: { createdAt: string; id: string };
  }) => Promise<DmMessageRecord[]>;
  loadSafeTradeRefs: (tradeIds: string[]) => Promise<Map<string, DmSafeTradeRef>>;
  /**
   * Loads read_receipts_enabled ONLY for participants of caller's already-authorized threads (never arbitrary users).
   */
  loadReadReceiptSettingsForUsers: (userIds: string[]) => Promise<Map<string, boolean>>;
  loadParticipantProfiles?: (userIds: string[]) => Promise<Map<string, DmParticipantProfile>>;
  loadMessagePreviews?: (messageIds: string[]) => Promise<Map<string, string>>;
  hasActorBlockedTarget?: (actorId: string, targetId: string) => Promise<boolean>;
  checkCanInitiateContact?: (
    actorId: string,
    recipientId: string,
  ) => Promise<{ canStart: boolean; unavailableCode: string | null }>;
  getOrCreatePrivacySettings: (userId: string) => Promise<DmPrivacySettingsRecord>;
      upsertPrivacySettings: (
    userId: string,
    patch: {
      allow_messages_from?: DmPrivacyMode;
      read_receipts_enabled?: boolean;
      message_notifications_enabled?: boolean;
      official_announcements_muted?: boolean;
    },
  ) => Promise<DmPrivacySettingsRecord>;
  listBlockedUsers?: (actorUserId: string) => Promise<DmBlockedUserRow[]>;
  notifyNewMessage?: (input: {
    threadId: string;
    messageId: string;
    senderId: string;
    deduplicated?: boolean;
  }) => Promise<unknown>;
};

export function parseDmPilotUserIds(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => uuidRe.test(s)),
  );
}

export function isDmActorAllowedByEnv(actorUserId?: string | null): {
  mode: "disabled" | "global" | "pilot";
  allowed: boolean;
} {
  const globalOn =
    (typeof process !== "undefined" ? process.env?.DM_ENABLED : undefined) === "true";
  if (globalOn) return { mode: "global", allowed: true };

  const pilotOn =
    (typeof process !== "undefined" ? process.env?.DM_PILOT_ENABLED : undefined) === "true";
  if (!pilotOn || !actorUserId) return { mode: "disabled", allowed: false };

  const allowlist = parseDmPilotUserIds(
    typeof process !== "undefined" ? process.env?.DM_PILOT_USER_IDS : undefined,
  );
  return {
    mode: "pilot",
    allowed: allowlist.has(actorUserId.trim().toLowerCase()),
  };
}

async function ensureDmAccess(
  actorUserId: string,
  authSessionId: string | null,
  deps: DmServerDeps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const envEnabled = deps.isFeatureEnabled
    ? await deps.isFeatureEnabled(actorUserId)
    : isDmActorAllowedByEnv(actorUserId).allowed;
  if (!envEnabled) {
    return { ok: false, reason: friendlyDmError("messaging_disabled") };
  }
  const { error } = await deps.verifyAccess({
    _actor_id: actorUserId,
    _session_id: authSessionId,
  });
  if (error) {
    return { ok: false, reason: friendlyDmError(error.message) };
  }
  return { ok: true };
}

async function maybeNotifyDmRecipient(
  deps: DmServerDeps,
  senderId: string,
  rpcResult: unknown,
): Promise<void> {
  if (!deps.notifyNewMessage || !rpcResult || typeof rpcResult !== "object") return;
  const r = rpcResult as {
    thread_id?: string;
    message_id?: string;
    deduplicated?: boolean;
  };
  if (!r.thread_id || !r.message_id || r.deduplicated) return;
  await deps
    .notifyNewMessage({
      threadId: r.thread_id,
      messageId: r.message_id,
      senderId,
      deduplicated: Boolean(r.deduplicated),
    })
    .catch(() => {});
}

export async function dmStartOrRequestThreadWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmStartThreadInput.parse(rawInput);
  if (input.recipientId === actorUserId) {
    return { ok: false as const, reason: friendlyDmError("invalid_recipient") };
  }
  if (deps.isPilotPeerAllowed) {
    const peerAllowed = await deps.isPilotPeerAllowed(actorUserId, input.recipientId);
    if (!peerAllowed) {
      return { ok: false as const, reason: friendlyDmError("messaging_disabled") };
    }
  }
  const { data, error } = await deps.callStartThreadRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _recipient_id: input.recipientId,
    _body: input.body,
    _trade_id: input.tradeId ?? null,
    _client_msg_id: input.clientMsgId ?? null,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  await maybeNotifyDmRecipient(deps, actorUserId, data);
  return { ok: true as const, data };
}

export async function dmSendMessageWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmSendMessageInput.parse(rawInput);
  const { data, error } = await deps.callSendMessageRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _thread_id: input.threadId,
    _body: input.body,
    _trade_id: input.tradeId ?? null,
    _client_msg_id: input.clientMsgId ?? null,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  await maybeNotifyDmRecipient(deps, actorUserId, data);
  return { ok: true as const, data };
}

export async function dmRespondToRequestWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmRespondRequestInput.parse(rawInput);
  const { data, error } = await deps.callRespondRequestRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _thread_id: input.threadId,
    _decision: input.decision,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  return { ok: true as const, data };
}

export async function dmMarkThreadReadWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmMarkReadInput.parse(rawInput);
  const { data, error } = await deps.callMarkThreadReadRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _thread_id: input.threadId,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  return { ok: true as const, data };
}

export async function dmBlockUserWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmBlockInput.parse(rawInput);
  if (input.targetUserId === actorUserId) {
    return { ok: false as const, reason: friendlyDmError("invalid_recipient") };
  }
  const { data, error } = await deps.callBlockUserRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _target_id: input.targetUserId,
    _reason: input.reason?.trim() || null,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  return { ok: true as const, data };
}

export async function dmUnblockUserWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  targetUserId: string,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const { data, error } = await deps.callUnblockUserRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _target_id: targetUserId,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  return { ok: true as const, data };
}

export async function dmSubmitReportWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmSubmitReportInput.parse(rawInput);
  const { data, error } = await deps.callSubmitReportRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _thread_id: input.threadId,
    _message_id: input.messageId ?? null,
    _category: input.category,
    _details: input.details?.trim() || null,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
  return { ok: true as const, data };
}

export async function dmListBlockedUsersWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  deps: DmServerDeps,
): Promise<
  { ok: true; blocked: DmBlockedUserView[] } | { ok: false; reason: string; blocked: DmBlockedUserView[] }
> {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return { ok: false, reason: gate.reason, blocked: [] };

  const rows = deps.listBlockedUsers ? await deps.listBlockedUsers(actorUserId) : [];
  if (rows.length === 0) return { ok: true, blocked: [] };
  const profiles = deps.loadParticipantProfiles
    ? await deps.loadParticipantProfiles(rows.map((r) => r.blocked_id))
    : new Map<string, DmParticipantProfile>();
  return {
    ok: true,
    blocked: rows.map((r) => ({
      blocked_id: r.blocked_id,
      reason: r.reason ?? null,
      created_at: r.created_at,
      profile: profiles.get(r.blocked_id) ?? null,
    })),
  };
}

export async function dmListThreadsCursorWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmListThreadsInput.parse(rawInput);
  const limit = Math.min(Math.max(input.limit ?? DM_PAGE_SIZE_DEFAULT, 1), DM_PAGE_SIZE_MAX);
  const rows = await deps.listThreadsForUser({
    userId: actorUserId,
    status: input.status,
    scope: input.scope,
    limit: limit + 1,
    cursor: input.cursor,
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  // Dynamic trade-reference revalidation for initial_trade_id
  const initialTradeIds = Array.from(
    new Set(items.map((t) => t.initial_trade_id).filter((id): id is string => Boolean(id))),
  );
  const safeInitialRefs =
    initialTradeIds.length > 0 ? await deps.loadSafeTradeRefs(initialTradeIds) : new Map();

  // Scoped read-receipt preference check strictly for participants of caller's threads
  const participantIds = Array.from(
    new Set(
      items
        .flatMap((t) => [t.participant_low_id, t.participant_high_id])
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const otherUserIds = Array.from(
    new Set(
      items
        .map((t) =>
          t.participant_low_id === actorUserId ? t.participant_high_id : t.participant_low_id,
        )
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const lastMessageIds = Array.from(
    new Set(items.map((t) => t.last_message_id).filter((id): id is string => Boolean(id))),
  );

  const [readReceiptPrefs, profilesMap, previewsMap, blockedByActorRows] = await Promise.all([
    participantIds.length > 0
      ? deps.loadReadReceiptSettingsForUsers(participantIds)
      : Promise.resolve(new Map<string, boolean>()),
    otherUserIds.length > 0 && deps.loadParticipantProfiles
      ? deps.loadParticipantProfiles(otherUserIds)
      : Promise.resolve(new Map<string, DmParticipantProfile>()),
    lastMessageIds.length > 0 && deps.loadMessagePreviews
      ? deps.loadMessagePreviews(lastMessageIds)
      : Promise.resolve(new Map<string, string>()),
    deps.listBlockedUsers
      ? deps.listBlockedUsers(actorUserId)
      : Promise.resolve([] as DmBlockedUserRow[]),
  ]);
  const actorBlockedSet = new Set(blockedByActorRows.map((b) => b.blocked_id));
  const actorAllowsReceipts = readReceiptPrefs.get(actorUserId) ?? true;

  const threads: DmThreadPublicView[] = items.map((t) => {
    const actorIsLow = t.participant_low_id === actorUserId;
    const otherId = actorIsLow ? t.participant_high_id : t.participant_low_id;
    const actorBlockedPeer = otherId ? actorBlockedSet.has(otherId) : false;
    const publicStatus: DmThreadStatus | "unavailable" =
      t.status === "blocked" && !actorBlockedPeer ? "unavailable" : t.status;
    const selfLastRead = actorIsLow ? (t.low_last_read_at ?? null) : (t.high_last_read_at ?? null);
    const otherRawLastRead = actorIsLow
      ? (t.high_last_read_at ?? null)
      : (t.low_last_read_at ?? null);
    const otherAllowsReceipts = otherId ? (readReceiptPrefs.get(otherId) ?? true) : false;
    const safeInitialTrade = t.initial_trade_id
      ? (safeInitialRefs.get(t.initial_trade_id) ?? null)
      : null;
    const otherProfile = otherId ? (profilesMap.get(otherId) ?? null) : null;

    return {
      id: t.id,
      participant_low_id: t.participant_low_id,
      participant_high_id: t.participant_high_id,
      initiator_id: t.initiator_id,
      recipient_id: t.recipient_id,
      status: publicStatus,
      is_official_channel: Boolean(t.is_official_channel || otherProfile?.is_official),
      ...(actorBlockedPeer ? { actor_blocked_peer: true } : {}),
      accepted_at: t.accepted_at,
      rejected_at: t.rejected_at,
      rejection_cooldown_until: t.rejection_cooldown_until,
      initial_trade_id: safeInitialTrade ? t.initial_trade_id : null,
      initial_trade: safeInitialTrade,
      last_message_id: t.last_message_id,
      last_message_at: t.last_message_at,
      last_message_sender_id: t.last_message_sender_id,
      self_last_read_at: selfLastRead,
      other_participant_last_read_at:
        actorAllowsReceipts && otherAllowsReceipts ? otherRawLastRead : null,
      is_unread: isDmThreadUnread(
        {
          status: t.status,
          last_message_at: t.last_message_at,
          last_message_sender_id: t.last_message_sender_id,
          self_last_read_at: selfLastRead,
        },
        actorUserId,
      ),
      other_participant: otherProfile,
      latest_message_preview: t.last_message_id
        ? (previewsMap.get(t.last_message_id) ?? null)
        : null,
      created_at: t.created_at,
      updated_at: t.updated_at,
    };
  });

  const last = threads[threads.length - 1];
  return {
    ok: true as const,
    threads,
    nextCursor: hasMore && last
      ? { activityAt: last.updated_at, id: last.id }
      : null,
  };
}

export async function dmListMessagesCursorWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmListMessagesInput.parse(rawInput);
  const thread = await deps.loadThreadForParticipant(input.threadId);
  if (
    !thread ||
    (thread.participant_low_id !== actorUserId && thread.participant_high_id !== actorUserId)
  ) {
    return { ok: false as const, reason: friendlyDmError("forbidden") };
  }

  const limit = Math.min(Math.max(input.limit ?? DM_PAGE_SIZE_DEFAULT, 1), DM_PAGE_SIZE_MAX);
  const rows = await deps.listMessagesForThread({
    threadId: thread.id,
    limit: limit + 1,
    cursor: input.cursor,
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const tradeIds = Array.from(
    new Set(items.map((m) => m.referenced_trade_id).filter((id): id is string => Boolean(id))),
  );
  const safeRefs = tradeIds.length > 0 ? await deps.loadSafeTradeRefs(tradeIds) : new Map();

  // Dynamic trade-reference revalidation: null out both reference and ID if unpublished/deleted,
  // while flagging availability cleanly so UI displays "Referenced setup unavailable" without leaking details.
  const messages = items.map((m) => {
    const safeRef = m.referenced_trade_id ? (safeRefs.get(m.referenced_trade_id) ?? null) : null;
    return {
      ...m,
      referenced_trade_id: safeRef ? m.referenced_trade_id : null,
      referenced_trade: safeRef,
      referenced_trade_unavailable: Boolean(m.referenced_trade_id && !safeRef),
    };
  });
  const last = messages[messages.length - 1];
  return {
    ok: true as const,
    threadStatus: thread.status,
    messages,
    nextCursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null,
  };
}

export async function dmGetPrivacySettingsWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const settings = await deps.getOrCreatePrivacySettings(actorUserId);
  return { ok: true as const, settings };
}

export async function dmUpdatePrivacySettingsWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const patch = DmUpdatePrivacyInput.parse(rawInput);
  const settings = await deps.upsertPrivacySettings(actorUserId, patch);
  return { ok: true as const, settings };
}

export async function dmGetUnreadSummaryWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) {
    return {
      ok: false as const,
      reason: gate.reason,
      totalUnread: 0,
      inboxUnread: 0,
      requestsUnread: 0,
      pendingRequestsTotal: 0,
    };
  }
  const rows = await deps.listThreadsForUser({
    userId: actorUserId,
    limit: 100,
  });
  const counts = computeDmUnreadCounts(
    rows.map((t) => {
      const actorIsLow = t.participant_low_id === actorUserId;
      return {
        status: t.status,
        recipient_id: t.recipient_id,
        last_message_at: t.last_message_at,
        last_message_sender_id: t.last_message_sender_id,
        self_last_read_at: actorIsLow ? (t.low_last_read_at ?? null) : (t.high_last_read_at ?? null),
      };
    }),
    actorUserId,
  );
  return { ok: true as const, ...counts };
}

export async function dmGetThreadContextWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmThreadContextInput.parse(rawInput);
  const thread = await deps.loadThreadForParticipant(input.threadId);
  if (
    !thread ||
    (thread.participant_low_id !== actorUserId && thread.participant_high_id !== actorUserId)
  ) {
    return { ok: false as const, reason: friendlyDmError("forbidden") };
  }

  const actorIsLow = thread.participant_low_id === actorUserId;
  const otherId = actorIsLow ? thread.participant_high_id : thread.participant_low_id;
  const selfLastRead = actorIsLow
    ? (thread.low_last_read_at ?? null)
    : (thread.high_last_read_at ?? null);
  const otherRawLastRead = actorIsLow
    ? (thread.high_last_read_at ?? null)
    : (thread.low_last_read_at ?? null);

  const requestedTradeIds = Array.from(
    new Set([thread.initial_trade_id, input.tradeId].filter((id): id is string => Boolean(id))),
  );

  const [profiles, prefs, safeRefs, blockedByActor] = await Promise.all([
    otherId && deps.loadParticipantProfiles
      ? deps.loadParticipantProfiles([otherId])
      : Promise.resolve(new Map<string, DmParticipantProfile>()),
    deps.loadReadReceiptSettingsForUsers(otherId ? [actorUserId, otherId] : [actorUserId]),
    requestedTradeIds.length > 0
      ? deps.loadSafeTradeRefs(requestedTradeIds)
      : Promise.resolve(new Map<string, DmSafeTradeRef>()),
    otherId && deps.hasActorBlockedTarget
      ? deps.hasActorBlockedTarget(actorUserId, otherId)
      : Promise.resolve(false),
  ]);

  const actorAllowsReceipts = prefs.get(actorUserId) ?? true;
  const otherAllowsReceipts = otherId ? (prefs.get(otherId) ?? true) : false;
  const safeInitialTrade = thread.initial_trade_id
    ? (safeRefs.get(thread.initial_trade_id) ?? null)
    : null;
  const attachedTrade = input.tradeId ? (safeRefs.get(input.tradeId) ?? null) : null;
  const otherParticipant = otherId ? (profiles.get(otherId) ?? null) : null;

  return {
    ok: true as const,
    actorBlockedPeer: blockedByActor,
    actorAllowsReadReceipts: actorAllowsReceipts,
    peerAllowsReadReceipts: otherAllowsReceipts,
    attachedTrade,
    attachedTradeUnavailable: Boolean(input.tradeId && !attachedTrade),
    thread: {
      id: thread.id,
      participant_low_id: thread.participant_low_id,
      participant_high_id: thread.participant_high_id,
      initiator_id: thread.initiator_id,
      recipient_id: thread.recipient_id,
      status: thread.status === "blocked" && !blockedByActor ? "unavailable" : thread.status,
      is_official_channel: Boolean(thread.is_official_channel || otherParticipant?.is_official),
      ...(blockedByActor ? { actor_blocked_peer: true } : {}),
      accepted_at: thread.accepted_at,
      rejected_at: thread.rejected_at,
      rejection_cooldown_until: thread.rejection_cooldown_until,
      initial_trade_id: safeInitialTrade ? thread.initial_trade_id : null,
      initial_trade: safeInitialTrade,
      last_message_id: thread.last_message_id,
      last_message_at: thread.last_message_at,
      last_message_sender_id: thread.last_message_sender_id,
      self_last_read_at: selfLastRead,
      other_participant_last_read_at:
        actorAllowsReceipts && otherAllowsReceipts ? otherRawLastRead : null,
      is_unread: isDmThreadUnread(
        {
          status: thread.status,
          last_message_at: thread.last_message_at,
          last_message_sender_id: thread.last_message_sender_id,
          self_last_read_at: selfLastRead,
        },
        actorUserId,
      ),
      other_participant: otherParticipant,
      latest_message_preview: null,
      created_at: thread.created_at,
      updated_at: thread.updated_at,
    } satisfies DmThreadPublicView,
  };
}

export async function dmResolveRecipientThreadWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: DmServerDeps,
) {
  const gate = await ensureDmAccess(actorUserId, authSessionId, deps);
  if (!gate.ok) return gate;

  const input = DmResolveRecipientInput.parse(rawInput);
  if (input.recipientId === actorUserId) {
    return { ok: false as const, reason: friendlyDmError("invalid_recipient") };
  }

  const pair = canonicalDmPair(actorUserId, input.recipientId);
  const [existing, profiles, safeRefs] = await Promise.all([
    deps.loadThreadByPair
      ? deps.loadThreadByPair(pair.lowId, pair.highId)
      : Promise.resolve(null),
    deps.loadParticipantProfiles
      ? deps.loadParticipantProfiles([input.recipientId])
      : Promise.resolve(new Map<string, DmParticipantProfile>()),
    input.tradeId
      ? deps.loadSafeTradeRefs([input.tradeId])
      : Promise.resolve(new Map<string, DmSafeTradeRef>()),
  ]);

  const recipient = profiles.get(input.recipientId) ?? null;
  const attachedTrade = input.tradeId ? (safeRefs.get(input.tradeId) ?? null) : null;
  const attachedTradeUnavailable = Boolean(input.tradeId && !attachedTrade);

  if (existing) {
    const blockedByActor =
      existing.status === "blocked" && deps.hasActorBlockedTarget
        ? await deps.hasActorBlockedTarget(actorUserId, input.recipientId)
        : false;
    return {
      ok: true as const,
      existingThreadId: existing.id,
      canStart:
        existing.status === "accepted" ||
        (existing.status === "rejected" && existing.recipient_id === actorUserId),
      unavailableReason:
        existing.status === "blocked"
          ? blockedByActor
            ? "You blocked this trader. Unblock them to resume messaging."
            : friendlyDmError("messaging_unavailable")
          : null,
      recipient,
      attachedTrade,
      attachedTradeUnavailable,
    };
  }

  if (!recipient) {
    return {
      ok: true as const,
      existingThreadId: null,
      canStart: false,
      unavailableReason: "This trader account is unavailable or deleted.",
      recipient: null,
      attachedTrade,
      attachedTradeUnavailable,
    };
  }

  if (deps.checkCanInitiateContact) {
    const check = await deps.checkCanInitiateContact(actorUserId, input.recipientId);
    if (!check.canStart) {
      return {
        ok: true as const,
        existingThreadId: null,
        canStart: false,
        unavailableReason: friendlyDmError(check.unavailableCode ?? "messaging_unavailable"),
        recipient,
        attachedTrade,
        attachedTradeUnavailable,
      };
    }
  }

  return {
    ok: true as const,
    existingThreadId: null,
    canStart: true,
    unavailableReason: null as string | null,
    recipient,
    attachedTrade,
    attachedTradeUnavailable,
  };
}

export async function isDmFeatureEnabledServer(
  actorUserId?: string | null,
): Promise<{ enabled: boolean }> {
  const envState = isDmActorAllowedByEnv(actorUserId);
  if (!envState.allowed) return { enabled: false };

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;
  const { data } = await admin
    .from("dm_rate_limit_config")
    .select("messaging_enabled,pilot_enabled")
    .eq("id", true)
    .maybeSingle();

  const cfg = (data as { messaging_enabled?: boolean; pilot_enabled?: boolean } | null) ?? null;
  if (!cfg) return { enabled: false };

  if (cfg.messaging_enabled === true && envState.mode === "global") {
    return { enabled: true };
  }

  if (cfg.pilot_enabled === true && actorUserId) {
    const { data: pilotRow } = await admin
      .from("dm_pilot_accounts")
      .select("user_id")
      .eq("user_id", actorUserId)
      .maybeSingle();
    return { enabled: Boolean(pilotRow?.user_id) };
  }

  return { enabled: false };
}

export type AdminDmReportReviewDeps = {
  adminSecurityDeps?: AdminSecurityDeps;
  listReports?: (
    status: "all" | DmReportStatus,
    limit: number,
  ) => Promise<AdminDmReportListItem[]>;
  fetchReportEvidence: (actorUserId: string, reportId: string) => Promise<DmJsonValue>;
  resolveReport: (
    actorUserId: string,
    reportId: string,
    status: "reviewing" | "resolved_action" | "dismissed",
    resolutionNote?: string | null,
  ) => Promise<DmJsonValue>;
};

export async function adminListDmReportsServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    status?: "all" | DmReportStatus;
    limit?: number;
  },
  deps: AdminDmReportReviewDeps,
): Promise<AdminDmReportListItem[]> {
  const parsed = DmAdminListReportsInput.parse({
    stepUpToken: input.stepUpToken,
    status: input.status ?? "all",
    limit: input.limit ?? 50,
  });
  const secDeps = deps.adminSecurityDeps ?? (await defaultAdminSecurityDeps());
  await requireAdminStepUp(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "dm.report.list",
      resourceType: "dm_reports",
    },
    secDeps,
  );
  const rows = deps.listReports ? await deps.listReports(parsed.status, parsed.limit) : [];
  await secDeps
    .recordAudit({
      adminUserId: input.actorUserId,
      action: "dm.report.list",
      resourceType: "dm_reports",
      outcome: "success",
      metadata: { status: parsed.status, limit: parsed.limit, returnedCount: rows.length },
    })
    .catch(() => {});
  return rows;
}

export async function adminGetDmReportEvidenceServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    reportId: string;
  },
  deps: AdminDmReportReviewDeps,
) {
  await requireAdminStepUp(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "dm.report.view",
      resourceType: "dm_reports",
      resourceId: input.reportId,
    },
    deps.adminSecurityDeps,
  );
  return deps.fetchReportEvidence(input.actorUserId, input.reportId);
}

export async function adminResolveDmReportServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    reportId: string;
    status: "reviewing" | "resolved_action" | "dismissed";
    resolutionNote?: string | null;
  },
  deps: AdminDmReportReviewDeps,
) {
  await requireAdminStepUp(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "dm.report.resolve",
      resourceType: "dm_reports",
      resourceId: input.reportId,
    },
    deps.adminSecurityDeps,
  );
  return deps.resolveReport(
    input.actorUserId,
    input.reportId,
    input.status,
    input.resolutionNote ?? null,
  );
}

export async function createSupabaseDmDeps(): Promise<DmServerDeps> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;
  return {
    isFeatureEnabled: (actorUserId) => isDmActorAllowedByEnv(actorUserId).allowed,
    async isPilotPeerAllowed(actorUserId, peerUserId) {
      const envState = isDmActorAllowedByEnv(actorUserId);
      if (envState.mode === "global") return true;
      if (!envState.allowed) return false;
      const allowlist = parseDmPilotUserIds(
        typeof process !== "undefined" ? process.env?.DM_PILOT_USER_IDS : undefined,
      );
      if (!allowlist.has(peerUserId.trim().toLowerCase())) return false;
      const { data: pilotRows } = await admin
        .from("dm_pilot_accounts")
        .select("user_id")
        .in("user_id", [actorUserId, peerUserId]);
      return (pilotRows?.length ?? 0) === 2;
    },
    verifyAccess: (args) => admin.rpc("dm_verify_access", args),
    callStartThreadRpc: (args) => admin.rpc("dm_start_or_request_thread", args),
    callSendMessageRpc: (args) => admin.rpc("dm_send_message", args),
    callRespondRequestRpc: (args) => admin.rpc("dm_respond_to_request", args),
    callMarkThreadReadRpc: (args) => admin.rpc("dm_mark_thread_read", args),
    callBlockUserRpc: (args) => admin.rpc("dm_block_user", args),
    callUnblockUserRpc: (args) => admin.rpc("dm_unblock_user", args),
    callSubmitReportRpc: (args) => admin.rpc("dm_submit_report", args),
    async loadThreadForParticipant(threadId) {
      const { data, error } = await admin
        .from("dm_threads")
        .select(
          "id,participant_low_id,participant_high_id,initiator_id,recipient_id,status,is_official_channel,last_official_campaign_id,accepted_at,rejected_at,rejection_cooldown_until,initial_trade_id,last_message_id,last_message_at,last_message_sender_id,low_last_read_at,high_last_read_at,created_at,updated_at",
        )
        .eq("id", threadId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as DmThreadRecord | null) ?? null;
    },
    async loadThreadByPair(lowId, highId) {
      const { data, error } = await admin
        .from("dm_threads")
        .select(
          "id,participant_low_id,participant_high_id,initiator_id,recipient_id,status,is_official_channel,last_official_campaign_id,accepted_at,rejected_at,rejection_cooldown_until,initial_trade_id,last_message_id,last_message_at,last_message_sender_id,low_last_read_at,high_last_read_at,created_at,updated_at",
        )
        .eq("participant_low_id", lowId)
        .eq("participant_high_id", highId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as DmThreadRecord | null) ?? null;
    },
    async listThreadsForUser({ userId, status, scope, limit, cursor }) {
      let q = admin
        .from("dm_threads")
        .select(
          "id,participant_low_id,participant_high_id,initiator_id,recipient_id,status,is_official_channel,last_official_campaign_id,accepted_at,rejected_at,rejection_cooldown_until,initial_trade_id,last_message_id,last_message_at,last_message_sender_id,low_last_read_at,high_last_read_at,created_at,updated_at",
        )
        .or(`participant_low_id.eq.${userId},participant_high_id.eq.${userId}`)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit);
      if (scope === "requests") {
        q = q.eq("status", "pending").eq("recipient_id", userId);
      } else if (scope === "inbox") {
        q = q.or(`status.neq.pending,recipient_id.neq.${userId}`);
      } else if (status) {
        q = q.eq("status", status);
      }
      if (cursor) {
        q = q.or(
          `updated_at.lt.${cursor.activityAt},and(updated_at.eq.${cursor.activityAt},id.lt.${cursor.id})`,
        );
      }
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return (data ?? []) as DmThreadRecord[];
    },
    async listMessagesForThread({ threadId, limit, cursor }) {
      let q = admin
        .from("dm_messages")
        .select(
          "id,thread_id,sender_id,body,referenced_trade_id,announcement_campaign_id,announcement_category,created_at",
        )
        .eq("thread_id", threadId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit);
      if (cursor) {
        q = q.or(
          `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`,
        );
      }
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return (data ?? []) as DmMessageRecord[];
    },
    async loadSafeTradeRefs(tradeIds) {
      const { data, error } = await admin
        .from("trades")
        .select("id,pair,timeframe,trade_type,status,direction,created_at,shared,unpublished_at")
        .in("id", tradeIds)
        .eq("shared", true)
        .is("unpublished_at", null);
      if (error) throw new Error(error.message);
      const map = new Map<string, DmSafeTradeRef>();
      for (const row of (data ?? []) as Array<Record<string, unknown>>) {
        const safe = toSafeDmTradeRef(row as never);
        if (safe) map.set(safe.id, safe);
      }
      return map;
    },
    async loadReadReceiptSettingsForUsers(userIds) {
      const map = new Map<string, boolean>();
      if (userIds.length === 0) return map;
      const { data, error } = await admin
        .from("dm_privacy_settings")
        .select("user_id,read_receipts_enabled")
        .in("user_id", userIds);
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as Array<{ user_id: string; read_receipts_enabled: boolean }>) {
        map.set(row.user_id, row.read_receipts_enabled);
      }
      for (const id of userIds) {
        if (!map.has(id)) map.set(id, true);
      }
      return map;
    },
    async loadParticipantProfiles(userIds) {
      const map = new Map<string, DmParticipantProfile>();
      if (userIds.length === 0) return map;
      const { data, error } = await admin
        .from("profiles_public")
        .select("id,handle,display_name,avatar_url,is_official")
        .in("id", userIds);
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as DmParticipantProfile[]) {
        if (row.id) map.set(row.id, row);
      }
      return map;
    },
    async loadMessagePreviews(messageIds) {
      const map = new Map<string, string>();
      if (messageIds.length === 0) return map;
      const { data, error } = await admin
        .from("dm_messages")
        .select("id,body")
        .in("id", messageIds);
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as Array<{ id: string; body: string }>) {
        map.set(row.id, extractDmPreviewSnippet(row.body));
      }
      return map;
    },
    async hasActorBlockedTarget(actorId, targetId) {
      const { data, error } = await admin
        .from("dm_blocks")
        .select("blocker_id")
        .eq("blocker_id", actorId)
        .eq("blocked_id", targetId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return Boolean(data);
    },
    async checkCanInitiateContact(actorId, recipientId) {
      const [blocksRes, privacyRes, followRes] = await Promise.all([
        admin
          .from("dm_blocks")
          .select("blocker_id")
          .or(
            `and(blocker_id.eq.${actorId},blocked_id.eq.${recipientId}),and(blocker_id.eq.${recipientId},blocked_id.eq.${actorId})`,
          )
          .limit(1),
        admin
          .from("dm_privacy_settings")
          .select("allow_messages_from")
          .eq("user_id", recipientId)
          .maybeSingle(),
        admin
          .from("follows")
          .select("follower_id,following_id")
          .or(
            `and(follower_id.eq.${actorId},following_id.eq.${recipientId}),and(follower_id.eq.${recipientId},following_id.eq.${actorId})`,
          ),
      ]);
      if (blocksRes.error) throw new Error(blocksRes.error.message);
      if (privacyRes.error) throw new Error(privacyRes.error.message);
      if (followRes.error) throw new Error(followRes.error.message);

      if ((blocksRes.data ?? []).length > 0) {
        return { canStart: false, unavailableCode: "messaging_unavailable" };
      }

      const mode =
        ((privacyRes.data as { allow_messages_from?: DmPrivacyMode } | null)
          ?.allow_messages_from ?? "everyone");
      const follows = (followRes.data ?? []) as Array<{
        follower_id: string;
        following_id: string;
      }>;
      const actorFollowsRecipient = follows.some(
        (f) => f.follower_id === actorId && f.following_id === recipientId,
      );
      const recipientFollowsActor = follows.some(
        (f) => f.follower_id === recipientId && f.following_id === actorId,
      );

      if (mode === "nobody") {
        return { canStart: false, unavailableCode: "recipient_privacy_restricted" };
      }
      if (mode === "following" && !recipientFollowsActor) {
        return { canStart: false, unavailableCode: "recipient_privacy_restricted" };
      }
      if (mode === "followers" && !actorFollowsRecipient) {
        return { canStart: false, unavailableCode: "recipient_privacy_restricted" };
      }
      return { canStart: true, unavailableCode: null };
    },
    async getOrCreatePrivacySettings(userId) {
      const { data: existing, error } = await admin
        .from("dm_privacy_settings")
        .select(
          "user_id,allow_messages_from,read_receipts_enabled,message_notifications_enabled,official_announcements_muted,updated_at",
        )
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (existing) {
        return {
          ...(existing as DmPrivacySettingsRecord),
          message_notifications_enabled:
            (existing as DmPrivacySettingsRecord).message_notifications_enabled ?? true,
          official_announcements_muted:
            (existing as DmPrivacySettingsRecord).official_announcements_muted ?? false,
        };
      }
      return {
        user_id: userId,
        allow_messages_from: "everyone",
        read_receipts_enabled: true,
        message_notifications_enabled: true,
        official_announcements_muted: false,
        updated_at: new Date().toISOString(),
      };
    },
    async upsertPrivacySettings(userId, patch) {
      const { data, error } = await admin
        .from("dm_privacy_settings")
        .upsert(
          {
            user_id: userId,
            ...(patch.allow_messages_from !== undefined
              ? { allow_messages_from: patch.allow_messages_from }
              : {}),
            ...(patch.read_receipts_enabled !== undefined
              ? { read_receipts_enabled: patch.read_receipts_enabled }
              : {}),
            ...(patch.message_notifications_enabled !== undefined
              ? { message_notifications_enabled: patch.message_notifications_enabled }
              : {}),
            ...(patch.official_announcements_muted !== undefined
              ? { official_announcements_muted: patch.official_announcements_muted }
              : {}),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" },
        )
        .select(
          "user_id,allow_messages_from,read_receipts_enabled,message_notifications_enabled,official_announcements_muted,updated_at",
        )
        .single();
      if (error) throw new Error(error.message);
      return {
        ...(data as DmPrivacySettingsRecord),
        message_notifications_enabled:
          (data as DmPrivacySettingsRecord).message_notifications_enabled ?? true,
        official_announcements_muted:
          (data as DmPrivacySettingsRecord).official_announcements_muted ?? false,
      };
    },
    async listBlockedUsers(actorUserId) {
      const { data, error } = await admin
        .from("dm_blocks")
        .select("blocked_id,reason,created_at")
        .eq("blocker_id", actorUserId)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw new Error(error.message);
      return (data ?? []) as DmBlockedUserRow[];
    },
    async notifyNewMessage(input) {
      const { createSupabaseDmPushDispatcher } = await import("@/lib/dm-push.server");
      const notifyFn = await createSupabaseDmPushDispatcher();
      return notifyFn(input);
    },
  };
}

export async function createSupabaseAdminDmReportDeps(): Promise<AdminDmReportReviewDeps> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  async function loadPublicProfilesMap(userIds: string[]) {
    const unique = [...new Set(userIds.filter(Boolean))];
    const map = new Map<string, DmParticipantProfile>();
    if (unique.length === 0) return map;
    const { data, error } = await admin
      .from("profiles_public")
      .select("id,handle,display_name,avatar_url")
      .in("id", unique);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as DmParticipantProfile[]) {
      if (row.id) map.set(row.id, row);
    }
    return map;
  }

  return {
    async listReports(status, limit) {
      let q = admin
        .from("dm_reports")
        .select(
          "id,reporter_id,reported_user_id,thread_id,message_id,category,details,message_excerpt,status,reviewed_by,reviewed_at,resolution_note,created_at",
        )
        .order("created_at", { ascending: false })
        .limit(limit);
      if (status !== "all") {
        q = q.eq("status", status);
      }
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as Array<{
        id: string;
        reporter_id: string;
        reported_user_id: string;
        thread_id: string;
        message_id: string | null;
        category: DmReportCategory;
        details: string | null;
        message_excerpt: string | null;
        status: DmReportStatus;
        reviewed_by: string | null;
        reviewed_at: string | null;
        resolution_note: string | null;
        created_at: string;
      }>;
      if (rows.length === 0) return [];

      const reportedIds = [...new Set(rows.map((r) => r.reported_user_id))];
      const allProfileIds = rows.flatMap((r) => [r.reporter_id, r.reported_user_id]);
      const [profilesMap, creatorRes] = await Promise.all([
        loadPublicProfilesMap(allProfileIds),
        admin
          .from("profiles")
          .select("id,creator_access_granted")
          .in("id", reportedIds),
      ]);
      const creatorMap = new Map<string, boolean>();
      for (const p of (creatorRes.data ?? []) as Array<{
        id: string;
        creator_access_granted?: boolean;
      }>) {
        creatorMap.set(p.id, Boolean(p.creator_access_granted));
      }

      return rows.map((r) => ({
        ...r,
        reporter_profile: profilesMap.get(r.reporter_id) ?? null,
        reported_profile: profilesMap.get(r.reported_user_id) ?? null,
        reported_creator_access: creatorMap.get(r.reported_user_id) ?? false,
      }));
    },
    async fetchReportEvidence(actorId, reportId) {
      const { data: res, error } = await admin.rpc("admin_get_dm_report_evidence", {
        _actor_user_id: actorId,
        _report_id: reportId,
      });
      if (error) throw new Error(error.message);
      const payload = res as {
        report?: { reporter_id?: string; reported_user_id?: string };
        context_messages?: Array<{ sender_id?: string }>;
      } | null;
      if (!payload || !payload.report) return res;
      const ids = [
        payload.report.reporter_id ?? "",
        payload.report.reported_user_id ?? "",
        ...(payload.context_messages ?? []).map((m) => m.sender_id ?? ""),
      ].filter(Boolean);
      const profilesMap = await loadPublicProfilesMap(ids);
      const profilesRecord: Record<string, DmParticipantProfile> = {};
      for (const [k, v] of profilesMap.entries()) {
        profilesRecord[k] = v;
      }
      return {
        ...(payload as unknown as Record<string, DmJsonValue>),
        participant_profiles: profilesRecord as unknown as DmJsonValue,
      };
    },
    async resolveReport(actorId, reportId, status, note) {
      const { data: res, error } = await admin.rpc("admin_resolve_dm_report", {
        _actor_user_id: actorId,
        _report_id: reportId,
        _status: status,
        _resolution_note: note ?? null,
      });
      if (error) throw new Error(error.message);
      return res;
    },
  };
}
