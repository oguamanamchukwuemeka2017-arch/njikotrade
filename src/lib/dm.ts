import { z } from "zod";

export const DM_MAX_MESSAGE_LENGTH = 1000;
export const DM_PAGE_SIZE_DEFAULT = 25;
export const DM_PAGE_SIZE_MAX = 50;

export const DM_PRIVACY_MODES = ["everyone", "followers", "following", "nobody"] as const;
export type DmPrivacyMode = (typeof DM_PRIVACY_MODES)[number];

export const DM_THREAD_STATUSES = ["pending", "accepted", "rejected", "blocked"] as const;
export type DmThreadStatus = (typeof DM_THREAD_STATUSES)[number];
export type DmThreadPublicStatus = DmThreadStatus | "unavailable";

export const DM_REPORT_CATEGORIES = [
  "spam",
  "scam_fraud",
  "harassment",
  "impersonation",
  "other",
] as const;
export type DmReportCategory = (typeof DM_REPORT_CATEGORIES)[number];

export const DM_SECURITY_DISCLOSURE =
  "Direct messages are protected in transit (TLS) and restricted to conversation participants via database row-level security and server-side access checks. Messages are not end-to-end encrypted; abuse reports can be reviewed by authorized administrators with audit logging.";

export const DM_SCAM_WARNING =
  "Safety notice: Never send funds, crypto, wallet keys, or off-platform payments to traders you meet here. NjikoTrade will never DM you asking for money or login credentials.";

export const DM_PRIVACY_MODE_OPTIONS: ReadonlyArray<{
  value: DmPrivacyMode;
  label: string;
  description: string;
}> = [
  {
    value: "everyone",
    label: "Everyone",
    description: "Any non-blocked trader can send you a message request.",
  },
  {
    value: "followers",
    label: "My followers",
    description: "Only traders who follow your account can initiate contact.",
  },
  {
    value: "following",
    label: "People I follow",
    description: "Only accounts you follow can message you.",
  },
  {
    value: "nobody",
    label: "Nobody",
    description: "Pause all new incoming message requests.",
  },
];

export type DmParticipantProfile = {
  id: string;
  handle: string;
  display_name: string | null;
  avatar_url: string | null;
  is_official?: boolean;
};

export const OFFICIAL_NJIKOTRADE_USER_ID = "00000000-0000-4000-8000-000000000001";
export const OFFICIAL_NJIKOTRADE_HANDLE = "njikotrade_official";
export const OFFICIAL_NJIKOTRADE_DISPLAY_NAME = "NjikoTrade Official";

export function extractDmPreviewSnippet(body: string | null | undefined, maxLen = 96): string {
  const cleaned = String(body ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function isDmThreadUnread(
  thread: {
    status: DmThreadPublicStatus;
    last_message_at: string | null;
    last_message_sender_id: string | null;
    self_last_read_at: string | null;
  },
  actorUserId: string | null | undefined,
): boolean {
  if (!actorUserId) return false;
  if (thread.status !== "accepted" && thread.status !== "pending") return false;
  if (!thread.last_message_at) return false;
  if (thread.last_message_sender_id === actorUserId) return false;
  if (!thread.self_last_read_at) return true;
  return new Date(thread.last_message_at).getTime() > new Date(thread.self_last_read_at).getTime();
}

export function computeDmUnreadCounts(
  threads: ReadonlyArray<{
    status: DmThreadPublicStatus;
    recipient_id: string | null;
    last_message_at: string | null;
    last_message_sender_id: string | null;
    self_last_read_at: string | null;
  }>,
  actorUserId: string | null | undefined,
): {
  totalUnread: number;
  inboxUnread: number;
  requestsUnread: number;
  pendingRequestsTotal: number;
} {
  if (!actorUserId) {
    return { totalUnread: 0, inboxUnread: 0, requestsUnread: 0, pendingRequestsTotal: 0 };
  }
  let inboxUnread = 0;
  let requestsUnread = 0;
  let pendingRequestsTotal = 0;
  for (const t of threads) {
    const isIncomingRequest = t.status === "pending" && t.recipient_id === actorUserId;
    if (isIncomingRequest) pendingRequestsTotal += 1;
    if (!isDmThreadUnread(t, actorUserId)) continue;
    if (isIncomingRequest) requestsUnread += 1;
    else inboxUnread += 1;
  }
  return {
    totalUnread: inboxUnread + requestsUnread,
    inboxUnread,
    requestsUnread,
    pendingRequestsTotal,
  };
}

/**
 * Computes canonical participant ordering matching Postgres `LEAST(a, b)` / `GREATEST(a, b)`.
 */
export function canonicalDmPair(userA: string, userB: string): {
  lowId: string;
  highId: string;
} {
  const a = userA.trim().toLowerCase();
  const b = userB.trim().toLowerCase();
  if (!a || !b || a === b) {
    throw new Error("Participants must be two distinct users.");
  }
  return a < b ? { lowId: a, highId: b } : { lowId: b, highId: a };
}

/**
 * Thread-scoped Realtime channel name prepared for CE-07 so clients subscribe ONLY
 * to an open thread (never global all-messages subscriptions).
 */
export function dmThreadRealtimeChannelName(threadId: string): string {
  return `dm-thread:${threadId.trim()}`;
}

export type DmMessageCursor = {
  createdAt: string;
  id: string;
};

export type DmThreadCursor = {
  activityAt: string;
  id: string;
};

export type DmSafeTradeRef = {
  id: string;
  pair: string;
  timeframe: string;
  trade_type: string;
  status: string;
  direction: string | null;
  created_at?: string | null;
};

/**
 * Projects an optional linked trade post onto strictly non-locked public metadata so
 * private or credit-gated entry/SL/TP levels cannot leak through DM references.
 */
export function toSafeDmTradeRef(row: {
  id: string;
  pair: string;
  timeframe: string;
  trade_type: string;
  status: string;
  direction?: string | null;
  created_at?: string | null;
  shared?: boolean | null;
  unpublished_at?: string | null;
} | null | undefined): DmSafeTradeRef | null {
  if (!row || !row.shared || row.unpublished_at != null) return null;
  return {
    id: row.id,
    pair: row.pair,
    timeframe: row.timeframe,
    trade_type: row.trade_type,
    status: row.status,
    direction: row.direction ?? null,
    ...(row.created_at ? { created_at: row.created_at } : {}),
  };
}

export const DmStartThreadInput = z.object({
  recipientId: z.string().uuid(),
  body: z
    .string()
    .transform((s) => s)
    .refine((s) => s.trim().length >= 1 && s.length <= DM_MAX_MESSAGE_LENGTH, {
      message: `Message must be between 1 and ${DM_MAX_MESSAGE_LENGTH} characters.`,
    }),
  tradeId: z.string().uuid().optional(),
  clientMsgId: z.string().uuid().optional(),
});

export const DmSendMessageInput = z.object({
  threadId: z.string().uuid(),
  body: z
    .string()
    .refine((s) => s.trim().length >= 1 && s.length <= DM_MAX_MESSAGE_LENGTH, {
      message: `Message must be between 1 and ${DM_MAX_MESSAGE_LENGTH} characters.`,
    }),
  tradeId: z.string().uuid().optional(),
  clientMsgId: z.string().uuid().optional(),
});

export const DmListMessagesInput = z.object({
  threadId: z.string().uuid(),
  limit: z.number().int().min(1).max(DM_PAGE_SIZE_MAX).optional(),
  cursor: z
    .object({
      createdAt: z.string().min(10).max(64),
      id: z.string().uuid(),
    })
    .optional(),
});

export const DmListThreadsInput = z.object({
  status: z.enum(["accepted", "pending"]).optional(),
  scope: z.enum(["inbox", "requests"]).optional(),
  limit: z.number().int().min(1).max(DM_PAGE_SIZE_MAX).optional(),
  cursor: z
    .object({
      activityAt: z.string().min(10).max(64),
      id: z.string().uuid(),
    })
    .optional(),
});

export const DmThreadContextInput = z.object({
  threadId: z.string().uuid(),
  tradeId: z.string().uuid().optional(),
});

export const DmResolveRecipientInput = z.object({
  recipientId: z.string().uuid(),
  tradeId: z.string().uuid().optional(),
});

export const DmRespondRequestInput = z.object({
  threadId: z.string().uuid(),
  decision: z.enum(["accept", "reject"]),
});

export const DmMarkReadInput = z.object({
  threadId: z.string().uuid(),
});

export const DmBlockInput = z.object({
  targetUserId: z.string().uuid(),
  reason: z.string().max(300).optional(),
});

export const DmSubmitReportInput = z.object({
  threadId: z.string().uuid(),
  messageId: z.string().uuid().optional(),
  category: z.enum(DM_REPORT_CATEGORIES),
  details: z.string().max(1000).optional(),
});

export const DM_REPORT_STATUSES = [
  "pending",
  "reviewing",
  "resolved_action",
  "dismissed",
] as const;

export type DmReportStatus = (typeof DM_REPORT_STATUSES)[number];

export const DmAdminListReportsInput = z.object({
  stepUpToken: z.string().max(256).optional(),
  status: z.enum(["all", ...DM_REPORT_STATUSES]).default("all"),
  limit: z.number().int().min(1).max(100).default(50),
});

export const DmUpdatePrivacyInput = z.object({
  allow_messages_from: z.enum(DM_PRIVACY_MODES).optional(),
  read_receipts_enabled: z.boolean().optional(),
  message_notifications_enabled: z.boolean().optional(),
  official_announcements_muted: z.boolean().optional(),
});

const DM_ERROR_MAP: Record<string, string> = {
  not_authenticated: "Sign in to access private messaging.",
  session_revoked: "Your session has expired or been signed out. Please sign in again.",
  messaging_disabled: "Private messaging is not enabled yet.",
  invalid_recipient: "Select a valid trader to message.",
  recipient_not_found: "Trader account not found.",
  invalid_message_length: `Messages must be between 1 and ${DM_MAX_MESSAGE_LENGTH} characters.`,
  messaging_unavailable: "You cannot message this trader.",
  recipient_privacy_restricted:
    "Message requests for this account are restricted by the trader's privacy settings.",
  request_rejected_cooldown: "This message request was declined. You cannot send another request yet.",
  request_pending_limit: "Wait for this trader to accept your message request before sending more messages.",
  rate_limit_new_threads: "Too many new conversation requests. Please wait before starting another.",
  rate_limit_messages: "Message limit reached. Please wait a moment before sending again.",
  invalid_trade_reference: "Only published community setups can be referenced in messages.",
  thread_not_found: "Conversation not found.",
  forbidden: "You do not have access to this conversation.",
  invalid_request_state: "This message request has already been handled.",
  invalid_message_reference: "Referenced message does not belong to this conversation.",
  rate_limit_reports: "Daily report limit reached.",
  invalid_report_category: "Invalid report category.",
};

export function friendlyDmError(raw: string): string {
  for (const [code, msg] of Object.entries(DM_ERROR_MAP)) {
    if (raw.includes(code)) return msg;
  }
  return raw;
}
