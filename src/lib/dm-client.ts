import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as ReactQuery from "@tanstack/react-query";
import {
  DM_PAGE_SIZE_DEFAULT,
  dmThreadRealtimeChannelName,
  friendlyDmError,
  type DmMessageCursor,
  type DmPrivacyMode,
  type DmReportCategory,
  type DmSafeTradeRef,
  type DmThreadCursor,
} from "@/lib/dm";
import type {
  DmMessageRecord,
  DmPrivacySettingsRecord,
  DmThreadPublicView,
} from "@/lib/dm.server";
import {
  dmBlockUser,
  dmGetFeatureStatus,
  dmGetPrivacySettings,
  dmGetThreadContext,
  dmGetUnreadSummary,
  dmListBlockedUsers,
  dmListMessages,
  dmListThreads,
  dmMarkThreadRead,
  dmResolveRecipientThread,
  dmRespondToRequest,
  dmSendMessage,
  dmStartOrRequestThread,
  dmSubmitReport,
  dmUnblockUser,
  dmUpdatePrivacySettings,
} from "@/lib/dm.functions";
import { useSession } from "@/lib/session";

export const dmKeys = {
  all: ["dm"] as const,
  feature: ["dm", "feature"] as const,
  unread: (userId: string | undefined) => ["dm", userId ?? "anon", "unread"] as const,
  threads: (userId: string | undefined, scope: "inbox" | "requests") =>
    ["dm", userId ?? "anon", "threads", scope] as const,
  threadContext: (userId: string | undefined, threadId: string, tradeId?: string) =>
    ["dm", userId ?? "anon", "threadContext", threadId, ...(tradeId ? [tradeId] : [])] as const,
  messages: (userId: string | undefined, threadId: string) =>
    ["dm", userId ?? "anon", "messages", threadId] as const,
  resolveRecipient: (userId: string | undefined, recipientId: string, tradeId?: string) =>
    ["dm", userId ?? "anon", "resolve", recipientId, tradeId ?? ""] as const,
  privacy: (userId: string | undefined) => ["dm", userId ?? "anon", "privacy"] as const,
  blocked: (userId: string | undefined) => ["dm", userId ?? "anon", "blocked"] as const,
};

export type DmLocalDeliveryState = "pending" | "failed" | "sent";

export type DmOptimisticMessage = {
  id: string;
  clientMsgId: string;
  sender_id: string;
  body: string;
  referenced_trade_id: string | null;
  referenced_trade?: DmSafeTradeRef | null;
  created_at: string;
  deliveryState: DmLocalDeliveryState;
  errorReason?: string | null;
};

/**
 * Adds a pending local message to the outbox while preventing duplicate rows for the same `clientMsgId`.
 */
export function enqueueOptimisticMessage(
  queue: readonly DmOptimisticMessage[],
  next: Omit<DmOptimisticMessage, "deliveryState" | "errorReason">,
): DmOptimisticMessage[] {
  const existingIdx = queue.findIndex((m) => m.clientMsgId === next.clientMsgId);
  const item: DmOptimisticMessage = {
    ...next,
    deliveryState: "pending",
    errorReason: null,
  };
  if (existingIdx >= 0) {
    const copy = [...queue];
    copy[existingIdx] = { ...copy[existingIdx], ...item };
    return copy;
  }
  return [...queue, item];
}

export function markOptimisticMessageFailed(
  queue: readonly DmOptimisticMessage[],
  clientMsgId: string,
  errorReason: string,
): DmOptimisticMessage[] {
  return queue.map((m) =>
    m.clientMsgId === clientMsgId
      ? { ...m, deliveryState: "failed", errorReason }
      : m,
  );
}

export function markOptimisticMessageRetrying(
  queue: readonly DmOptimisticMessage[],
  clientMsgId: string,
): DmOptimisticMessage[] {
  return queue.map((m) =>
    m.clientMsgId === clientMsgId
      ? { ...m, deliveryState: "pending", errorReason: null }
      : m,
  );
}

export function resolveOptimisticMessageSent(
  queue: readonly DmOptimisticMessage[],
  clientMsgId: string,
  serverMessageId?: string,
  createdAt?: string,
): DmOptimisticMessage[] {
  return queue.map((m) =>
    m.clientMsgId === clientMsgId
      ? {
          ...m,
          id: serverMessageId || m.id,
          created_at: createdAt || m.created_at,
          deliveryState: "sent",
          errorReason: null,
        }
      : m,
  );
}

/**
 * Merges server cursor pages (newest-first on wire) + local pending/failed outbox into oldest-first chat order
 * without duplicating any confirmed message IDs.
 */
export function buildOrderedConversationTimeline(
  serverMessagesNewestFirst: readonly DmMessageRecord[],
  outbox: readonly DmOptimisticMessage[],
): Array<
  DmMessageRecord & {
    clientMsgId?: string;
    deliveryState: DmLocalDeliveryState;
    errorReason?: string | null;
  }
> {
  const outboxById = new Map(outbox.map((o) => [o.id, o]));
  const serverIds = new Set(serverMessagesNewestFirst.map((m) => m.id));
  const orderedServer = [...serverMessagesNewestFirst].reverse().map((m) => {
    const matchedOutbox = outboxById.get(m.id);
    const referencedTrade = m.referenced_trade ?? matchedOutbox?.referenced_trade ?? null;
    return {
      ...m,
      referenced_trade: referencedTrade,
      referenced_trade_unavailable: referencedTrade ? false : Boolean(m.referenced_trade_unavailable),
      deliveryState: "sent" as const,
      errorReason: null,
    };
  });
  const remainingLocal = outbox
    .filter((o) => o.deliveryState !== "sent" && !serverIds.has(o.id))
    .map((o) => ({
      id: o.id,
      thread_id: "",
      sender_id: o.sender_id,
      body: o.body,
      referenced_trade_id: o.referenced_trade_id,
      referenced_trade: o.referenced_trade ?? null,
      referenced_trade_unavailable: false,
      created_at: o.created_at,
      clientMsgId: o.clientMsgId,
      deliveryState: o.deliveryState,
      errorReason: o.errorReason ?? null,
    }));
  return [...orderedServer, ...remainingLocal];
}

export type DmParsedRealtimeMessage = DmMessageRecord & {
  client_msg_id?: string | null;
};

const REALTIME_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validates and normalizes a `dm_messages` Postgres Changes `INSERT` payload for a single open thread.
 */
export function parseRealtimeDmMessage(
  rawRow: unknown,
  expectedThreadId: string,
): DmParsedRealtimeMessage | null {
  if (!rawRow || typeof rawRow !== "object") return null;
  const r = rawRow as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const threadId = typeof r.thread_id === "string" ? r.thread_id.trim() : "";
  const senderId = typeof r.sender_id === "string" ? r.sender_id.trim() : "";
  const body = typeof r.body === "string" ? r.body : "";
  const createdAt = typeof r.created_at === "string" ? r.created_at.trim() : "";
  if (
    !REALTIME_UUID_RE.test(id) ||
    !REALTIME_UUID_RE.test(threadId) ||
    threadId !== expectedThreadId ||
    !REALTIME_UUID_RE.test(senderId) ||
    !body.trim() ||
    !createdAt
  ) {
    return null;
  }

  const refTradeId =
    typeof r.referenced_trade_id === "string" && REALTIME_UUID_RE.test(r.referenced_trade_id.trim())
      ? r.referenced_trade_id.trim()
      : null;
  const clientMsgId =
    typeof r.client_msg_id === "string" && REALTIME_UUID_RE.test(r.client_msg_id.trim())
      ? r.client_msg_id.trim()
      : null;

  return {
    id,
    thread_id: threadId,
    sender_id: senderId,
    body,
    referenced_trade_id: refTradeId,
    referenced_trade: null,
    created_at: createdAt,
    client_msg_id: clientMsgId,
  };
}

export type DmMessagesInfinitePage = {
  ok: boolean;
  messages?: DmMessageRecord[];
  nextCursor?: DmMessageCursor | null;
  reason?: string;
};

export type DmMessagesInfiniteCache = {
  pages: DmMessagesInfinitePage[];
  pageParams: Array<DmMessageCursor | undefined>;
};

/**
 * Inserts a newly arrived Realtime message into the React Query infinite cache (newest-first on page 0)
 * while preserving pagination cursors and preventing duplicate rows across pages or retries.
 */
export function mergeRealtimeMessageIntoPages(
  existing: DmMessagesInfiniteCache | undefined,
  incoming: DmMessageRecord,
): DmMessagesInfiniteCache {
  if (!existing || !Array.isArray(existing.pages) || existing.pages.length === 0) {
    return {
      pages: [{ ok: true, messages: [incoming], nextCursor: null }],
      pageParams: [undefined],
    };
  }

  for (const page of existing.pages) {
    if (page.ok && page.messages?.some((m) => m.id === incoming.id)) {
      return existing;
    }
  }

  const firstPage = existing.pages[0];
  if (!firstPage || !firstPage.ok) {
    return existing;
  }

  const nextMessages = [incoming, ...(firstPage.messages ?? [])].sort((a, b) => {
    const tDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    if (tDiff !== 0) return tDiff;
    return b.id.localeCompare(a.id);
  });

  const nextPages = [...existing.pages];
  nextPages[0] = {
    ...firstPage,
    messages: nextMessages,
  };

  return {
    ...existing,
    pages: nextPages,
  };
}

export type DmRealtimeChannelLike = {
  on: (
    type: "postgres_changes",
    filter: { event: "INSERT"; schema: string; table: string; filter: string },
    callback: (payload: { new?: unknown }) => void,
  ) => DmRealtimeChannelLike;
  subscribe: (callback?: (status: string, err?: unknown) => void) => DmRealtimeChannelLike;
};

export type DmRealtimeClientLike = {
  channel: (name: string) => DmRealtimeChannelLike;
  removeChannel: (channel: DmRealtimeChannelLike) => unknown;
};

export type DmRealtimeConnectionState =
  | "idle"
  | "subscribing"
  | "subscribed"
  | "reconnecting";

/**
 * Attaches an authorized, thread-scoped `dm_messages` Postgres Changes listener for one open
 * conversation and returns a synchronous teardown function that guarantees channel removal.
 */
export function attachDmThreadRealtimeSubscription(opts: {
  threadId: string;
  userId: string | undefined;
  enabled: boolean;
  canReceiveRealtime: boolean;
  onIncomingMessage: (msg: DmParsedRealtimeMessage) => void;
  onReconnectSync: () => void;
  onStateChange?: (state: DmRealtimeConnectionState) => void;
  clientOverride?: DmRealtimeClientLike | null;
}): () => void {
  const {
    threadId,
    userId,
    enabled,
    canReceiveRealtime,
    onIncomingMessage,
    onReconnectSync,
    onStateChange,
    clientOverride,
  } = opts;

  if (
    !enabled ||
    !userId ||
    !canReceiveRealtime ||
    !threadId ||
    threadId === "new" ||
    !REALTIME_UUID_RE.test(threadId)
  ) {
    onStateChange?.("idle");
    return () => {};
  }

  let disposed = false;
  let needsCatchupOnSubscribe = false;
  let activeChannel: DmRealtimeChannelLike | null = null;
  let activeClient: DmRealtimeClientLike | null = null;
  onStateChange?.("subscribing");

  const attach = (client: DmRealtimeClientLike) => {
    if (disposed) return;
    activeClient = client;
    const channelName = dmThreadRealtimeChannelName(threadId);
    const ch = client
      .channel(channelName)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "dm_messages",
          filter: `thread_id=eq.${threadId}`,
        },
        (payload) => {
          if (disposed) return;
          const parsed = parseRealtimeDmMessage(payload?.new, threadId);
          if (!parsed) return;
          onIncomingMessage(parsed);
        },
      )
      .subscribe((status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          onStateChange?.("subscribed");
          if (needsCatchupOnSubscribe) {
            needsCatchupOnSubscribe = false;
            onReconnectSync();
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          needsCatchupOnSubscribe = true;
          onStateChange?.("reconnecting");
        }
      });
    activeChannel = ch;
  };

  if (clientOverride) {
    attach(clientOverride);
  } else {
    void import("@/integrations/supabase/client").then(({ supabase }) => {
      attach(supabase as unknown as DmRealtimeClientLike);
    });
  }

  const handleResumeSync = () => {
    if (disposed) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    onReconnectSync();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("online", handleResumeSync);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleResumeSync);
    }
  }

  return () => {
    disposed = true;
    onStateChange?.("idle");
    if (typeof window !== "undefined") {
      window.removeEventListener("online", handleResumeSync);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleResumeSync);
      }
    }
    if (activeChannel && activeClient) {
      try {
        void activeClient.removeChannel(activeChannel);
      } catch {
        // Best-effort channel cleanup on unmount/account switch
      }
    }
  };
}

/**
 * Thread-scoped Supabase Realtime subscription hook active ONLY while an eligible conversation
 * (`/messages/$threadId`) is open. Handles deduplication, reconnect catch-up, and strict teardown on
 * navigation, blocking, feature-gate disable, sign-out, or account switching.
 */
export function useDmThreadRealtime(opts: {
  threadId: string;
  userId: string | undefined;
  enabled: boolean;
  canReceiveRealtime: boolean;
  onIncomingMessage: (msg: DmParsedRealtimeMessage) => void;
  onReconnectSync: () => void;
  clientOverride?: DmRealtimeClientLike | null;
}) {
  const {
    threadId,
    userId,
    enabled,
    canReceiveRealtime,
    onIncomingMessage,
    onReconnectSync,
    clientOverride,
  } = opts;
  const onIncomingRef = useRef(onIncomingMessage);
  onIncomingRef.current = onIncomingMessage;
  const onReconnectRef = useRef(onReconnectSync);
  onReconnectRef.current = onReconnectSync;
  const [connectionState, setConnectionState] =
    useState<DmRealtimeConnectionState>("idle");

  useEffect(() => {
    return attachDmThreadRealtimeSubscription({
      threadId,
      userId,
      enabled,
      canReceiveRealtime,
      onIncomingMessage: (m) => onIncomingRef.current(m),
      onReconnectSync: () => onReconnectRef.current(),
      onStateChange: setConnectionState,
      clientOverride,
    });
  }, [enabled, userId, threadId, canReceiveRealtime, clientOverride]);

  return { connectionState };
}

export function filterThreadsBySearch(
  threads: readonly DmThreadPublicView[],
  query: string,
): DmThreadPublicView[] {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  if (!q) return [...threads];
  return threads.filter((t) => {
    const handle = t.other_participant?.handle?.toLowerCase() ?? "";
    const name = t.other_participant?.display_name?.toLowerCase() ?? "";
    const preview = t.latest_message_preview?.toLowerCase() ?? "";
    return handle.includes(q) || name.includes(q) || preview.includes(q);
  });
}

export function formatDmTimeLabel(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(1, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return "now";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatDmMessageTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export const DM_FEATURE_CACHE_TTL_MS = 30_000;
const DM_DISABLED_FRIENDLY = friendlyDmError("messaging_disabled");

let cachedDmFeature: { userId: string | null; enabled: boolean; checkedAt: number } | null = null;
let inflightDmFeature: { userId: string | null; promise: Promise<boolean> } | null = null;
const featureListeners = new Set<(enabled: boolean, userId: string | null) => void>();

export function setDmFeatureDisabledFromServer(): void {
  cachedDmFeature = { userId: cachedDmFeature?.userId ?? null, enabled: false, checkedAt: Date.now() };
  for (const fn of featureListeners) fn(false, cachedDmFeature.userId);
}

export function resetDmFeatureCacheForTest(): void {
  cachedDmFeature = null;
  inflightDmFeature = null;
}

export function refreshDmFeatureStatus(
  force = false,
  userId: string | null = cachedDmFeature?.userId ?? null,
): Promise<boolean> {
  if (
    !force &&
    cachedDmFeature &&
    cachedDmFeature.userId === userId &&
    Date.now() - cachedDmFeature.checkedAt < DM_FEATURE_CACHE_TTL_MS
  ) {
    return Promise.resolve(cachedDmFeature.enabled);
  }
  if (!inflightDmFeature || inflightDmFeature.userId !== userId) {
    const reqUserId = userId;
    const promise = dmGetFeatureStatus()
      .then((res) => {
        const enabled = Boolean(res?.enabled);
        cachedDmFeature = { userId: reqUserId, enabled, checkedAt: Date.now() };
        for (const fn of featureListeners) fn(enabled, reqUserId);
        return enabled;
      })
      .catch(() => {
        cachedDmFeature = { userId: reqUserId, enabled: false, checkedAt: Date.now() };
        for (const fn of featureListeners) fn(false, reqUserId);
        return false;
      })
      .finally(() => {
        if (inflightDmFeature?.userId === reqUserId) inflightDmFeature = null;
      });
    inflightDmFeature = { userId: reqUserId, promise };
  }
  return inflightDmFeature.promise;
}

function syncDisabledIfReasonMatches(res: { ok?: boolean; reason?: string } | null | undefined) {
  if (res && res.ok === false && res.reason === DM_DISABLED_FRIENDLY) {
    setDmFeatureDisabledFromServer();
  }
}

export function useDmFeatureEnabled() {
  const session = useSession();
  const userId = session?.user?.id ?? null;
  const [enabled, setEnabled] = useState<boolean>(() =>
    cachedDmFeature && cachedDmFeature.userId === userId ? cachedDmFeature.enabled : false,
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () => !cachedDmFeature || cachedDmFeature.userId !== userId,
  );

  useEffect(() => {
    let active = true;
    const onUpdate = (next: boolean, targetUserId: string | null) => {
      if (active && targetUserId === userId) {
        setEnabled(next);
        setIsLoading(false);
      }
    };
    featureListeners.add(onUpdate);
    setEnabled(cachedDmFeature && cachedDmFeature.userId === userId ? cachedDmFeature.enabled : false);
    setIsLoading(!cachedDmFeature || cachedDmFeature.userId !== userId);
    void refreshDmFeatureStatus(false, userId).then((next) => {
      if (active) {
        setEnabled(next);
        setIsLoading(false);
      }
    });

    const onWake = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshDmFeatureStatus(false, userId);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onWake);
      document.addEventListener("visibilitychange", onWake);
    }

    return () => {
      active = false;
      featureListeners.delete(onUpdate);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onWake);
        document.removeEventListener("visibilitychange", onWake);
      }
    };
  }, [userId]);

  return {
    enabled,
    isLoading,
  };
}

export function useDmUnreadSummary(featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  const qc = useQueryClient();
  const queryFnHook = typeof ReactQuery.useQuery === "function" ? ReactQuery.useQuery : null;

  useEffect(() => {
    if (!featureEnabled || !userId || typeof window === "undefined") return;
    const onResume = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void qc.invalidateQueries({ queryKey: dmKeys.unread(userId) });
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [featureEnabled, userId, qc]);

  return queryFnHook
    ? queryFnHook({
        queryKey: dmKeys.unread(userId),
        enabled: Boolean(userId && featureEnabled),
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        retry: 0,
        queryFn: async () => dmGetUnreadSummary({ data: {} }),
      })
    : { data: undefined, isLoading: false };
}

export function useDmThreadsInfinite(scope: "inbox" | "requests", featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useInfiniteQuery({
    queryKey: dmKeys.threads(userId, scope),
    enabled: Boolean(userId && featureEnabled),
    staleTime: 20_000,
    initialPageParam: undefined as DmThreadCursor | undefined,
    queryFn: async ({ pageParam }) =>
      dmListThreads({
        data: {
          scope,
          limit: DM_PAGE_SIZE_DEFAULT,
          cursor: pageParam,
        },
      }),
    getNextPageParam: (lastPage) =>
      lastPage && lastPage.ok ? (lastPage.nextCursor ?? undefined) : undefined,
  });
}

export function useDmMessagesInfinite(threadId: string, featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useInfiniteQuery({
    queryKey: dmKeys.messages(userId, threadId),
    enabled: Boolean(userId && featureEnabled && threadId && threadId !== "new"),
    staleTime: 15_000,
    initialPageParam: undefined as DmMessageCursor | undefined,
    queryFn: async ({ pageParam }) =>
      dmListMessages({
        data: {
          threadId,
          limit: DM_PAGE_SIZE_DEFAULT,
          cursor: pageParam,
        },
      }),
    getNextPageParam: (lastPage) =>
      lastPage && lastPage.ok ? (lastPage.nextCursor ?? undefined) : undefined,
  });
}

export function useDmThreadContext(threadId: string, featureEnabled: boolean, tradeId?: string) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useQuery({
    queryKey: dmKeys.threadContext(userId, threadId, tradeId),
    enabled: Boolean(userId && featureEnabled && threadId && threadId !== "new"),
    staleTime: 15_000,
    placeholderData: (prev) => prev,
    queryFn: async () => dmGetThreadContext({ data: { threadId, ...(tradeId ? { tradeId } : {}) } }),
  });
}

export function useDmResolveRecipient(
  recipientId: string | undefined,
  tradeId: string | undefined,
  featureEnabled: boolean,
) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useQuery({
    queryKey: dmKeys.resolveRecipient(userId, recipientId ?? "", tradeId),
    enabled: Boolean(userId && featureEnabled && recipientId),
    staleTime: 10_000,
    queryFn: async () =>
      dmResolveRecipientThread({
        data: { recipientId: recipientId!, tradeId },
      }),
  });
}

export function useDmPrivacySettings(featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useQuery({
    queryKey: dmKeys.privacy(userId),
    enabled: Boolean(userId && featureEnabled),
    staleTime: 30_000,
    queryFn: async () =>
      dmGetPrivacySettings({ data: {} }) as Promise<
        { ok: true; settings: DmPrivacySettingsRecord } | { ok: false; reason: string }
      >,
  });
}

export function useDmBlockedUsers(featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useQuery({
    queryKey: dmKeys.blocked(userId),
    enabled: Boolean(userId && featureEnabled),
    staleTime: 20_000,
    queryFn: async () => dmListBlockedUsers({ data: {} }),
  });
}

export function useDmMutations() {
  const qc = useQueryClient();
  const session = useSession();
  const userId = session?.user.id;
  const activeUserIdRef = useRef(userId);
  activeUserIdRef.current = userId;

  const invalidateUserDm = (originUserId: string | undefined, threadId?: string) => {
    if (!originUserId || activeUserIdRef.current !== originUserId) return;
    void qc.invalidateQueries({ queryKey: ["dm", originUserId] });
    if (threadId) {
      void qc.invalidateQueries({ queryKey: dmKeys.messages(originUserId, threadId) });
      void qc.invalidateQueries({ queryKey: dmKeys.threadContext(originUserId, threadId) });
    }
  };

  const startThread = useMutation({
    mutationFn: async (input: {
      recipientId: string;
      body: string;
      tradeId?: string;
      clientMsgId: string;
    }) => {
      const res = await dmStartOrRequestThread({ data: input });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: () => invalidateUserDm(userId),
  });

  const sendMessage = useMutation({
    mutationFn: async (input: {
      threadId: string;
      body: string;
      tradeId?: string;
      clientMsgId: string;
    }) => {
      const res = await dmSendMessage({ data: input });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: (_res, vars) => invalidateUserDm(userId, vars.threadId),
  });

  const respondRequest = useMutation({
    mutationFn: async (input: { threadId: string; decision: "accept" | "reject" }) => {
      const res = await dmRespondToRequest({ data: input });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: (_res, vars) => invalidateUserDm(userId, vars.threadId),
  });

  const markRead = useMutation({
    mutationFn: async (threadId: string) => {
      const res = await dmMarkThreadRead({ data: { threadId } });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: (_res, threadId) => {
      const originUserId = userId;
      if (!originUserId || activeUserIdRef.current !== originUserId) return;
      void qc.invalidateQueries({ queryKey: dmKeys.unread(originUserId) });
      void qc.invalidateQueries({ queryKey: dmKeys.threads(originUserId, "inbox") });
      void qc.invalidateQueries({ queryKey: dmKeys.threads(originUserId, "requests") });
      void qc.invalidateQueries({ queryKey: dmKeys.threadContext(originUserId, threadId) });
    },
  });

  const blockUser = useMutation({
    mutationFn: async (input: { targetUserId: string; reason?: string }) => {
      const res = await dmBlockUser({ data: input });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: () => invalidateUserDm(userId),
  });

  const unblockUser = useMutation({
    mutationFn: async (targetUserId: string) => {
      const res = await dmUnblockUser({ data: { targetUserId } });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: () => invalidateUserDm(userId),
  });

  const submitReport = useMutation({
    mutationFn: async (input: {
      threadId: string;
      messageId?: string;
      category: DmReportCategory;
      details?: string;
    }) => {
      const res = await dmSubmitReport({ data: input });
      syncDisabledIfReasonMatches(res);
      return res;
    },
  });

  const updatePrivacy = useMutation({
    mutationFn: async (patch: {
      allow_messages_from?: DmPrivacyMode;
      read_receipts_enabled?: boolean;
      message_notifications_enabled?: boolean;
      official_announcements_muted?: boolean;
    }) => {
      const res = await dmUpdatePrivacySettings({ data: patch });
      syncDisabledIfReasonMatches(res);
      return res;
    },
    onSuccess: () => {
      const originUserId = userId;
      if (!originUserId || activeUserIdRef.current !== originUserId) return;
      void qc.invalidateQueries({ queryKey: dmKeys.privacy(originUserId) });
      void qc.invalidateQueries({ queryKey: ["dm", originUserId, "threadContext"] });
      void qc.invalidateQueries({ queryKey: ["dm", originUserId, "threads"] });
    },
  });

  return {
    startThread,
    sendMessage,
    respondRequest,
    markRead,
    blockUser,
    unblockUser,
    submitReport,
    updatePrivacy,
  };
}
