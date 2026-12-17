import {
  DM_PAGE_SIZE_DEFAULT,
  DM_PAGE_SIZE_MAX,
  DmBlockInput,
  DmListMessagesInput,
  DmListThreadsInput,
  DmMarkReadInput,
  DmRespondRequestInput,
  DmSendMessageInput,
  DmStartThreadInput,
  DmSubmitReportInput,
  DmUpdatePrivacyInput,
  friendlyDmError,
  toSafeDmTradeRef,
  type DmPrivacyMode,
  type DmSafeTradeRef,
  type DmThreadStatus,
} from "@/lib/dm";
import { requireAdminStepUp, type AdminSecurityDeps } from "@/lib/admin-security.server";

export type DmThreadRecord = {
  id: string;
  participant_low_id: string;
  participant_high_id: string;
  initiator_id: string;
  recipient_id: string;
  status: DmThreadStatus;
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
  participant_low_id: string;
  participant_high_id: string;
  initiator_id: string;
  recipient_id: string;
  status: DmThreadStatus;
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
  created_at: string;
  updated_at: string;
};

export type DmMessageRecord = {
  id: string;
  thread_id: string;
  sender_id: string;
  body: string;
  referenced_trade_id: string | null;
  referenced_trade?: DmSafeTradeRef | null;
  created_at: string;
};

export type DmPrivacySettingsRecord = {
  user_id: string;
  allow_messages_from: DmPrivacyMode;
  read_receipts_enabled: boolean;
  updated_at: string;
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
   * Dual-layer server-enforced feature gate defaulting to disabled (false) until explicit CE-07 launch.
   */
  isFeatureEnabled?: () => boolean | Promise<boolean>;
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
  listThreadsForUser: (args: {
    userId: string;
    status?: "accepted" | "pending";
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
  getOrCreatePrivacySettings: (userId: string) => Promise<DmPrivacySettingsRecord>;
  upsertPrivacySettings: (
    userId: string,
    patch: { allow_messages_from?: DmPrivacyMode; read_receipts_enabled?: boolean },
  ) => Promise<DmPrivacySettingsRecord>;
};

async function ensureDmAccess(
  actorUserId: string,
  authSessionId: string | null,
  deps: DmServerDeps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const envEnabled = deps.isFeatureEnabled
    ? await deps.isFeatureEnabled()
    : (typeof process !== "undefined" ? process.env?.DM_ENABLED : undefined) === "true";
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
  const { data, error } = await deps.callStartThreadRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _recipient_id: input.recipientId,
    _body: input.body,
    _trade_id: input.tradeId ?? null,
    _client_msg_id: input.clientMsgId ?? null,
  });
  if (error) return { ok: false as const, reason: friendlyDmError(error.message) };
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
    new Set(items.flatMap((t) => [t.participant_low_id, t.participant_high_id])),
  );
  const readReceiptPrefs =
    participantIds.length > 0
      ? await deps.loadReadReceiptSettingsForUsers(participantIds)
      : new Map<string, boolean>();
  const actorAllowsReceipts = readReceiptPrefs.get(actorUserId) ?? true;

  const threads: DmThreadPublicView[] = items.map((t) => {
    const actorIsLow = t.participant_low_id === actorUserId;
    const otherId = actorIsLow ? t.participant_high_id : t.participant_low_id;
    const selfLastRead = actorIsLow ? (t.low_last_read_at ?? null) : (t.high_last_read_at ?? null);
    const otherRawLastRead = actorIsLow
      ? (t.high_last_read_at ?? null)
      : (t.low_last_read_at ?? null);
    const otherAllowsReceipts = readReceiptPrefs.get(otherId) ?? true;
    const safeInitialTrade = t.initial_trade_id
      ? (safeInitialRefs.get(t.initial_trade_id) ?? null)
      : null;

    return {
      id: t.id,
      participant_low_id: t.participant_low_id,
      participant_high_id: t.participant_high_id,
      initiator_id: t.initiator_id,
      recipient_id: t.recipient_id,
      status: t.status,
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

  // Dynamic trade-reference revalidation: null out both reference and ID if unpublished/deleted
  const messages = items.map((m) => {
    const safeRef = m.referenced_trade_id ? (safeRefs.get(m.referenced_trade_id) ?? null) : null;
    return {
      ...m,
      referenced_trade_id: safeRef ? m.referenced_trade_id : null,
      referenced_trade: safeRef,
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

export type AdminDmReportReviewDeps = {
  adminSecurityDeps?: AdminSecurityDeps;
  fetchReportEvidence: (actorUserId: string, reportId: string) => Promise<DmJsonValue>;
  resolveReport: (
    actorUserId: string,
    reportId: string,
    status: "reviewing" | "resolved_action" | "dismissed",
    resolutionNote?: string | null,
  ) => Promise<DmJsonValue>;
};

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
    isFeatureEnabled: () =>
      (typeof process !== "undefined" ? process.env?.DM_ENABLED : undefined) === "true",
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
          "id,participant_low_id,participant_high_id,initiator_id,recipient_id,status,accepted_at,rejected_at,rejection_cooldown_until,initial_trade_id,last_message_id,last_message_at,last_message_sender_id,low_last_read_at,high_last_read_at,created_at,updated_at",
        )
        .eq("id", threadId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as DmThreadRecord | null) ?? null;
    },
    async listThreadsForUser({ userId, status, limit, cursor }) {
      let q = admin
        .from("dm_threads")
        .select(
          "id,participant_low_id,participant_high_id,initiator_id,recipient_id,status,accepted_at,rejected_at,rejection_cooldown_until,initial_trade_id,last_message_id,last_message_at,last_message_sender_id,low_last_read_at,high_last_read_at,created_at,updated_at",
        )
        .or(`participant_low_id.eq.${userId},participant_high_id.eq.${userId}`)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit);
      if (status) q = q.eq("status", status);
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
        .select("id,thread_id,sender_id,body,referenced_trade_id,created_at")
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
        .select("id,pair,timeframe,trade_type,status,direction,shared,unpublished_at")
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
    async getOrCreatePrivacySettings(userId) {
      const { data: existing, error } = await admin
        .from("dm_privacy_settings")
        .select("user_id,allow_messages_from,read_receipts_enabled,updated_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (existing) return existing as DmPrivacySettingsRecord;
      return {
        user_id: userId,
        allow_messages_from: "followers",
        read_receipts_enabled: true,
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
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" },
        )
        .select("user_id,allow_messages_from,read_receipts_enabled,updated_at")
        .single();
      if (error) throw new Error(error.message);
      return data as DmPrivacySettingsRecord;
    },
  };
}
