import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as ReactQuery from "@tanstack/react-query";
import {
  DM_PAGE_SIZE_DEFAULT,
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
  threadContext: (userId: string | undefined, threadId: string) =>
    ["dm", userId ?? "anon", "threadContext", threadId] as const,
  messages: (userId: string | undefined, threadId: string) =>
    ["dm", userId ?? "anon", "messages", threadId] as const,
  resolveRecipient: (userId: string | undefined, recipientId: string, tradeId?: string) =>
    ["dm", userId ?? "anon", "resolve", recipientId, tradeId ?? ""] as const,
  privacy: (userId: string | undefined) => ["dm", userId ?? "anon", "privacy"] as const,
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
  const serverIds = new Set(serverMessagesNewestFirst.map((m) => m.id));
  const orderedServer = [...serverMessagesNewestFirst].reverse().map((m) => ({
    ...m,
    deliveryState: "sent" as const,
    errorReason: null,
  }));
  const remainingLocal = outbox
    .filter((o) => o.deliveryState !== "sent" && !serverIds.has(o.id))
    .map((o) => ({
      id: o.id,
      thread_id: "",
      sender_id: o.sender_id,
      body: o.body,
      referenced_trade_id: o.referenced_trade_id,
      referenced_trade: o.referenced_trade ?? null,
      created_at: o.created_at,
      clientMsgId: o.clientMsgId,
      deliveryState: o.deliveryState,
      errorReason: o.errorReason ?? null,
    }));
  return [...orderedServer, ...remainingLocal];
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

let cachedDmFeature: { enabled: boolean; checkedAt: number } | null = null;
let inflightDmFeature: Promise<boolean> | null = null;
const featureListeners = new Set<(enabled: boolean) => void>();

export function setDmFeatureDisabledFromServer(): void {
  cachedDmFeature = { enabled: false, checkedAt: Date.now() };
  for (const fn of featureListeners) fn(false);
}

export function resetDmFeatureCacheForTest(): void {
  cachedDmFeature = null;
  inflightDmFeature = null;
}

export function refreshDmFeatureStatus(force = false): Promise<boolean> {
  if (!force && cachedDmFeature && Date.now() - cachedDmFeature.checkedAt < DM_FEATURE_CACHE_TTL_MS) {
    return Promise.resolve(cachedDmFeature.enabled);
  }
  if (!inflightDmFeature) {
    inflightDmFeature = dmGetFeatureStatus()
      .then((res) => {
        const enabled = Boolean(res?.enabled);
        cachedDmFeature = { enabled, checkedAt: Date.now() };
        for (const fn of featureListeners) fn(enabled);
        return enabled;
      })
      .catch(() => {
        cachedDmFeature = { enabled: false, checkedAt: Date.now() };
        for (const fn of featureListeners) fn(false);
        return false;
      })
      .finally(() => {
        inflightDmFeature = null;
      });
  }
  return inflightDmFeature;
}

function syncDisabledIfReasonMatches(res: { ok?: boolean; reason?: string } | null | undefined) {
  if (res && res.ok === false && res.reason === DM_DISABLED_FRIENDLY) {
    setDmFeatureDisabledFromServer();
  }
}

export function useDmFeatureEnabled() {
  const [enabled, setEnabled] = useState<boolean>(() => cachedDmFeature?.enabled ?? false);
  const [isLoading, setIsLoading] = useState<boolean>(() => cachedDmFeature == null);

  useEffect(() => {
    let active = true;
    const onUpdate = (next: boolean) => {
      if (active) {
        setEnabled(next);
        setIsLoading(false);
      }
    };
    featureListeners.add(onUpdate);
    void refreshDmFeatureStatus(false).then((next) => {
      if (active) {
        setEnabled(next);
        setIsLoading(false);
      }
    });

    const onWake = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshDmFeatureStatus(false);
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
  }, []);

  return {
    enabled,
    isLoading,
  };
}

export function useDmUnreadSummary(featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  const queryFnHook = typeof ReactQuery.useQuery === "function" ? ReactQuery.useQuery : null;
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

export function useDmThreadContext(threadId: string, featureEnabled: boolean) {
  const session = useSession();
  const userId = session?.user.id;
  return ReactQuery.useQuery({
    queryKey: dmKeys.threadContext(userId, threadId),
    enabled: Boolean(userId && featureEnabled && threadId && threadId !== "new"),
    staleTime: 15_000,
    queryFn: async () => dmGetThreadContext({ data: { threadId } }),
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
