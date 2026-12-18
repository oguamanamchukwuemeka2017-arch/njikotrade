import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { DmThreadView } from "@/components/DmThreadView";
import {
  dmKeys,
  enqueueOptimisticMessage,
  markOptimisticMessageFailed,
  markOptimisticMessageRetrying,
  mergeRealtimeMessageIntoPages,
  resolveOptimisticMessageSent,
  useDmFeatureEnabled,
  useDmMessagesInfinite,
  useDmMutations,
  useDmResolveRecipient,
  useDmThreadContext,
  useDmThreadRealtime,
  type DmMessagesInfiniteCache,
  type DmOptimisticMessage,
  type DmParsedRealtimeMessage,
} from "@/lib/dm-client";
import type { DmReportCategory } from "@/lib/dm";
import type { DmMessageRecord } from "@/lib/dm.server";
import { useSession } from "@/lib/session";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/messages_/$threadId")({
  validateSearch: (search: Record<string, unknown>): { to?: string; trade?: string } => ({
    to:
      typeof search.to === "string" && UUID_RE.test(search.to.trim())
        ? search.to.trim()
        : undefined,
    trade:
      typeof search.trade === "string" && UUID_RE.test(search.trade.trim())
        ? search.trade.trim()
        : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Conversation · NjikoTrade" },
      { name: "description", content: "Private text conversation on NjikoTrade." },
    ],
  }),
  component: MessageThreadPage,
});

function MessageThreadPage() {
  const { threadId } = Route.useParams();
  const { to: recipientIdParam, trade: tradeIdParam } = Route.useSearch();
  const navigate = useNavigate();
  const session = useSession();
  const userId = session?.user.id;

  const isNewCompose = threadId === "new";
  const isValidThreadId = isNewCompose || UUID_RE.test(threadId);
  const { enabled: featureEnabled, isLoading: isFeatureLoading } = useDmFeatureEnabled();

  const contextQ = useDmThreadContext(
    isValidThreadId ? threadId : "",
    featureEnabled,
    !isNewCompose ? tradeIdParam : undefined,
  );
  const messagesQ = useDmMessagesInfinite(isValidThreadId ? threadId : "", featureEnabled);
  const resolveQ = useDmResolveRecipient(
    isNewCompose ? recipientIdParam : undefined,
    isNewCompose ? tradeIdParam : undefined,
    featureEnabled,
  );
  const {
    startThread,
    sendMessage,
    respondRequest,
    markRead,
    blockUser,
    unblockUser,
    submitReport,
  } = useDmMutations();

  const [outbox, setOutbox] = useState<DmOptimisticMessage[]>([]);
  const [tradeDismissedKey, setTradeDismissedKey] = useState<string | null>(null);
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const lastMarkedReadThreadRef = useRef<string | null>(null);
  const activeContextKey = `${userId ?? "anon"}:${threadId}`;
  const activeContextKeyRef = useRef(activeContextKey);
  activeContextKeyRef.current = activeContextKey;
  const activeTradeAttachmentKey = tradeIdParam ? `${activeContextKey}:${tradeIdParam}` : null;
  const tradeRemoved = Boolean(
    activeTradeAttachmentKey && tradeDismissedKey === activeTradeAttachmentKey,
  );

  // Account switching / thread switching isolation: clear local unsent outbox & read markers immediately.
  useEffect(() => {
    setOutbox([]);
    inFlightKeysRef.current.clear();
    lastMarkedReadThreadRef.current = null;
    setTradeDismissedKey(null);
  }, [userId, threadId]);

  // If composing to a recipient who already has a canonical pair thread, jump directly to it.
  useEffect(() => {
    if (!isNewCompose || !resolveQ.data?.ok || !resolveQ.data.existingThreadId) return;
    void navigate({
      to: "/messages/$threadId",
      params: { threadId: resolveQ.data.existingThreadId },
      search: tradeIdParam ? { trade: tradeIdParam } : {},
      replace: true,
    });
  }, [isNewCompose, navigate, resolveQ.data, tradeIdParam]);

  // Mark incoming unread conversation as read when opened.
  const qc = useQueryClient();
  const threadView = contextQ.data?.ok ? contextQ.data.thread : null;
  const actorBlockedPeer = contextQ.data?.ok ? contextQ.data.actorBlockedPeer : false;
  useEffect(() => {
    if (!featureEnabled || !userId || isNewCompose || !threadView?.is_unread) return;
    const key = `${userId}:${threadView.id}:${threadView.last_message_id ?? ""}`;
    if (lastMarkedReadThreadRef.current === key) return;
    lastMarkedReadThreadRef.current = key;
    void markRead.mutateAsync(threadView.id).catch(() => {});
  }, [
    featureEnabled,
    isNewCompose,
    markRead,
    threadView?.id,
    threadView?.is_unread,
    threadView?.last_message_id,
    userId,
  ]);

  const canReceiveRealtime = Boolean(
    featureEnabled &&
      userId &&
      !isNewCompose &&
      isValidThreadId &&
      threadView &&
      threadView.status !== "blocked" &&
      threadView.status !== "unavailable" &&
      threadView.status !== "rejected" &&
      !actorBlockedPeer,
  );

  const handleRealtimeIncoming = useCallback(
    (incoming: DmParsedRealtimeMessage) => {
      const originKey = `${userId ?? ""}:${threadId}`;
      if (activeContextKeyRef.current !== originKey || !userId) return;

      qc.setQueryData<DmMessagesInfiniteCache>(
        dmKeys.messages(userId, threadId),
        (prev) => mergeRealtimeMessageIntoPages(prev, incoming),
      );

      if (incoming.sender_id === userId && incoming.client_msg_id) {
        setOutbox((q) =>
          resolveOptimisticMessageSent(
            q,
            incoming.client_msg_id!,
            incoming.id,
            incoming.created_at,
          ),
        );
      } else if (incoming.sender_id !== userId) {
        lastMarkedReadThreadRef.current = `${userId}:${threadId}:${incoming.id}`;
        void markRead.mutateAsync(threadId).catch(() => {});
      }

      if (incoming.referenced_trade_id) {
        void messagesQ.refetch();
      }
      void qc.invalidateQueries({ queryKey: dmKeys.unread(userId) });
      void qc.invalidateQueries({ queryKey: dmKeys.threadContext(userId, threadId) });
      void qc.invalidateQueries({ queryKey: dmKeys.threads(userId, "inbox") });
      void qc.invalidateQueries({ queryKey: dmKeys.threads(userId, "requests") });
    },
    [markRead, messagesQ, qc, threadId, userId],
  );

  const handleRealtimeReconnectSync = useCallback(() => {
    const originKey = `${userId ?? ""}:${threadId}`;
    if (activeContextKeyRef.current !== originKey || !userId) return;
    void contextQ.refetch();
    void messagesQ.refetch();
    void qc.invalidateQueries({ queryKey: dmKeys.unread(userId) });
    void qc.invalidateQueries({ queryKey: dmKeys.threads(userId, "inbox") });
    void qc.invalidateQueries({ queryKey: dmKeys.threads(userId, "requests") });
  }, [contextQ, messagesQ, qc, threadId, userId]);

  useDmThreadRealtime({
    threadId: isValidThreadId ? threadId : "",
    userId,
    enabled: featureEnabled,
    canReceiveRealtime,
    onIncomingMessage: handleRealtimeIncoming,
    onReconnectSync: handleRealtimeReconnectSync,
  });

  const rawPages = (messagesQ.data?.pages ?? []) as Array<{
    ok: boolean;
    messages?: DmMessageRecord[];
    reason?: string;
  }>;
  const msgFailedPage = rawPages.find((p) => !p.ok);
  const messagesNewestFirst: DmMessageRecord[] = [];
  const seenMsgIds = new Set<string>();
  for (const p of rawPages) {
    for (const m of p.messages ?? []) {
      if (!seenMsgIds.has(m.id)) {
        seenMsgIds.add(m.id);
        messagesNewestFirst.push(m);
      }
    }
  }

  const attachedTrade = tradeRemoved
    ? null
    : isNewCompose
      ? resolveQ.data?.ok
        ? (resolveQ.data.attachedTrade ?? null)
        : null
      : contextQ.data?.ok
        ? (contextQ.data.attachedTrade ?? null)
        : null;

  const attachedTradeUnavailable =
    !tradeRemoved &&
    Boolean(tradeIdParam) &&
    (isNewCompose
      ? Boolean(resolveQ.data?.ok && !resolveQ.data.attachedTrade)
      : Boolean(contextQ.data?.ok && !contextQ.data.attachedTrade));

  const clearAttachedTradeDraft = () => {
    if (activeTradeAttachmentKey) {
      setTradeDismissedKey(activeTradeAttachmentKey);
    }
    if (!isNewCompose && tradeIdParam) {
      void navigate({
        to: "/messages/$threadId",
        params: { threadId },
        search: {},
        replace: true,
      });
    }
  };

  const dispatchExistingSend = async (clientMsgId: string, body: string, tradeRefId: string | null) => {
    if (!userId || inFlightKeysRef.current.has(clientMsgId)) return;
    const originContextKey = activeContextKeyRef.current;
    inFlightKeysRef.current.add(clientMsgId);
    try {
      const res = await sendMessage.mutateAsync({
        threadId,
        body,
        tradeId: tradeRefId ?? undefined,
        clientMsgId,
      });
      if (activeContextKeyRef.current !== originContextKey) return;
      if (!res.ok) {
        setOutbox((q) => markOptimisticMessageFailed(q, clientMsgId, res.reason || "Send failed"));
        toast.error(res.reason || "Message could not be sent");
        return;
      }
      const d = res.data as { message_id?: string; created_at?: string } | null;
      setOutbox((q) => resolveOptimisticMessageSent(q, clientMsgId, d?.message_id, d?.created_at));
    } catch (e) {
      if (activeContextKeyRef.current !== originContextKey) return;
      const reason = e instanceof Error ? e.message : "Network error while sending";
      setOutbox((q) => markOptimisticMessageFailed(q, clientMsgId, reason));
      toast.error(reason);
    } finally {
      inFlightKeysRef.current.delete(clientMsgId);
    }
  };

  const dispatchStartThread = async (clientMsgId: string, body: string, tradeRefId: string | null) => {
    if (!userId || !recipientIdParam || inFlightKeysRef.current.has(clientMsgId)) return;
    const originContextKey = activeContextKeyRef.current;
    inFlightKeysRef.current.add(clientMsgId);
    try {
      const res = await startThread.mutateAsync({
        recipientId: recipientIdParam,
        body,
        tradeId: tradeRefId ?? undefined,
        clientMsgId,
      });
      if (activeContextKeyRef.current !== originContextKey) return;
      if (!res.ok) {
        setOutbox((q) => markOptimisticMessageFailed(q, clientMsgId, res.reason || "Send failed"));
        toast.error(res.reason || "Could not start conversation");
        return;
      }
      const d = res.data as { thread_id?: string; message_id?: string; created_at?: string } | null;
      setOutbox((q) => resolveOptimisticMessageSent(q, clientMsgId, d?.message_id, d?.created_at));
      if (d?.thread_id) {
        void navigate({
          to: "/messages/$threadId",
          params: { threadId: d.thread_id },
          replace: true,
        });
      }
    } catch (e) {
      if (activeContextKeyRef.current !== originContextKey) return;
      const reason = e instanceof Error ? e.message : "Network error while sending";
      setOutbox((q) => markOptimisticMessageFailed(q, clientMsgId, reason));
      toast.error(reason);
    } finally {
      inFlightKeysRef.current.delete(clientMsgId);
    }
  };

  const handleSend = (body: string) => {
    if (!userId) return;
    const clientMsgId = crypto.randomUUID();
    const tradeRefId = attachedTrade?.id ?? null;
    setOutbox((q) =>
      enqueueOptimisticMessage(q, {
        id: `local:${clientMsgId}`,
        clientMsgId,
        sender_id: userId,
        body,
        referenced_trade_id: tradeRefId,
        referenced_trade: attachedTrade ?? null,
        created_at: new Date().toISOString(),
      }),
    );
    if (tradeRefId || attachedTradeUnavailable) {
      clearAttachedTradeDraft();
    }
    if (isNewCompose) {
      void dispatchStartThread(clientMsgId, body, tradeRefId);
    } else {
      void dispatchExistingSend(clientMsgId, body, tradeRefId);
    }
  };

  const handleRetryMessage = (clientMsgId: string) => {
    const target = outbox.find((m) => m.clientMsgId === clientMsgId);
    if (!target || target.deliveryState !== "failed") return;
    setOutbox((q) => markOptimisticMessageRetrying(q, clientMsgId));
    if (isNewCompose) {
      void dispatchStartThread(clientMsgId, target.body, target.referenced_trade_id);
    } else {
      void dispatchExistingSend(clientMsgId, target.body, target.referenced_trade_id);
    }
  };

  const handleRespondRequest = async (decision: "accept" | "reject") => {
    if (isNewCompose) return;
    try {
      const res = await respondRequest.mutateAsync({ threadId, decision });
      if (!res.ok) toast.error(res.reason || "Action failed");
      else toast.success(decision === "accept" ? "Request accepted" : "Request declined");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed");
    }
  };

  const peerId = isNewCompose
    ? recipientIdParam
    : threadView
      ? threadView.participant_low_id === userId
        ? threadView.participant_high_id
        : threadView.participant_low_id
      : undefined;

  const handleBlock = async () => {
    if (!peerId) return;
    const res = await blockUser.mutateAsync({ targetUserId: peerId });
    if (!res.ok) toast.error(res.reason || "Could not block user");
    else toast.success("Trader blocked");
  };

  const handleUnblock = async () => {
    if (!peerId) return;
    const res = await unblockUser.mutateAsync(peerId);
    if (!res.ok) toast.error(res.reason || "Could not unblock user");
    else toast.success("Trader unblocked");
  };

  const handleReport = async (payload: { category: DmReportCategory; details?: string }) => {
    if (isNewCompose) return;
    const res = await submitReport.mutateAsync({
      threadId,
      messageId: messagesNewestFirst[0]?.id,
      category: payload.category,
      details: payload.details,
    });
    if (!res.ok) toast.error(res.reason || "Could not submit report");
    else toast.success("Report submitted for safety review");
  };

  const combinedError = !isValidThreadId
    ? "Conversation not found."
    : isNewCompose
      ? !recipientIdParam
        ? "Select a trader to message."
        : resolveQ.error instanceof Error
          ? resolveQ.error.message
          : resolveQ.data && !resolveQ.data.ok
            ? resolveQ.data.reason
            : null
      : (contextQ.error instanceof Error ? contextQ.error.message : null) ||
        (messagesQ.error instanceof Error ? messagesQ.error.message : null) ||
        (contextQ.data && !contextQ.data.ok ? contextQ.data.reason : null) ||
        (msgFailedPage && !msgFailedPage.ok ? msgFailedPage.reason : null);

  return (
    <DmThreadView
      featureEnabled={featureEnabled}
      isFeatureLoading={isFeatureLoading}
      isAuthenticated={Boolean(userId)}
      userId={userId}
      isNewCompose={isNewCompose}
      recipientProfile={isNewCompose && resolveQ.data?.ok ? resolveQ.data.recipient : null}
      thread={threadView}
      actorBlockedPeer={contextQ.data?.ok ? contextQ.data.actorBlockedPeer : false}
      actorAllowsReadReceipts={contextQ.data?.ok ? contextQ.data.actorAllowsReadReceipts : true}
      peerAllowsReadReceipts={contextQ.data?.ok ? contextQ.data.peerAllowsReadReceipts : true}
      composeCanStart={isNewCompose && resolveQ.data?.ok ? resolveQ.data.canStart : false}
      composeUnavailableReason={
        isNewCompose && resolveQ.data?.ok ? resolveQ.data.unavailableReason : null
      }
      attachedTrade={attachedTrade}
      attachedTradeUnavailable={attachedTradeUnavailable}
      messagesNewestFirst={messagesNewestFirst}
      outbox={outbox}
      hasMoreOlder={Boolean(messagesQ.hasNextPage)}
      isLoading={isNewCompose ? resolveQ.isLoading : contextQ.isLoading || messagesQ.isLoading}
      isLoadingOlder={messagesQ.isFetchingNextPage}
      errorMessage={combinedError}
      isSending={sendMessage.isPending || startThread.isPending}
      isRespondingRequest={respondRequest.isPending}
      isBlocking={blockUser.isPending || unblockUser.isPending}
      isReporting={submitReport.isPending}
      onClearAttachedTrade={clearAttachedTradeDraft}
      onLoadOlder={() => void messagesQ.fetchNextPage()}
      onSend={handleSend}
      onRetryMessage={handleRetryMessage}
      onRespondRequest={(decision) => void handleRespondRequest(decision)}
      onBlockPeer={() => void handleBlock()}
      onUnblockPeer={() => void handleUnblock()}
      onSubmitReport={(p) => void handleReport(p)}
      onRetryLoad={() => {
        if (isNewCompose) void resolveQ.refetch();
        else {
          void contextQ.refetch();
          void messagesQ.refetch();
        }
      }}
    />
  );
}
