import { useState, type KeyboardEvent } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  Check,
  CheckCheck,
  Flag,
  Loader2,
  Lock,
  MessageSquareOff,
  RotateCcw,
  Send,
  ShieldAlert,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MessageTradeRefCard } from "@/components/MessageTradeRefCard";
import { OfficialVerifiedBadge } from "@/components/OfficialVerifiedBadge";
import { DmBlockConfirmDialog, DmReportAbuseDialog } from "@/components/DmSafetyDialogs";
import {
  DM_MAX_MESSAGE_LENGTH,
  DM_SCAM_WARNING,
  type DmParticipantProfile,
  type DmReportCategory,
  type DmSafeTradeRef,
} from "@/lib/dm";
import {
  buildOrderedConversationTimeline,
  formatDmMessageTimestamp,
  type DmOptimisticMessage,
} from "@/lib/dm-client";
import type { DmMessageRecord, DmThreadPublicView } from "@/lib/dm.server";
import { avatarFor } from "@/lib/mock";
import { cn } from "@/lib/utils";

export function DmThreadView({
  featureEnabled,
  isFeatureLoading,
  isAuthenticated,
  userId,
  isNewCompose,
  recipientProfile,
  thread,
  actorBlockedPeer,
  actorAllowsReadReceipts,
  peerAllowsReadReceipts,
  composeCanStart,
  composeUnavailableReason,
  attachedTrade,
  attachedTradeUnavailable,
  messagesNewestFirst,
  outbox,
  hasMoreOlder,
  isLoading,
  isLoadingOlder,
  errorMessage,
  isSending,
  isRespondingRequest,
  isBlocking,
  isReporting,
  onClearAttachedTrade,
  onLoadOlder,
  onSend,
  onRetryMessage,
  onRespondRequest,
  onBlockPeer,
  onUnblockPeer,
  onSubmitReport,
  onRetryLoad,
}: {
  featureEnabled: boolean;
  isFeatureLoading?: boolean;
  isAuthenticated: boolean;
  userId?: string;
  isNewCompose: boolean;
  recipientProfile?: DmParticipantProfile | null;
  thread?: DmThreadPublicView | null;
  actorBlockedPeer?: boolean;
  actorAllowsReadReceipts?: boolean;
  peerAllowsReadReceipts?: boolean;
  composeCanStart?: boolean;
  composeUnavailableReason?: string | null;
  attachedTrade?: DmSafeTradeRef | null;
  attachedTradeUnavailable?: boolean;
  messagesNewestFirst: readonly DmMessageRecord[];
  outbox: readonly DmOptimisticMessage[];
  hasMoreOlder: boolean;
  isLoading: boolean;
  isLoadingOlder?: boolean;
  errorMessage?: string | null;
  isSending?: boolean;
  isRespondingRequest?: boolean;
  isBlocking?: boolean;
  isReporting?: boolean;
  onClearAttachedTrade?: () => void;
  onLoadOlder: () => void;
  onSend: (body: string) => void;
  onRetryMessage: (clientMsgId: string) => void;
  onRespondRequest: (decision: "accept" | "reject") => void;
  onBlockPeer: () => void;
  onUnblockPeer: () => void;
  onSubmitReport: (payload: { category: DmReportCategory; details?: string }) => void;
  onRetryLoad: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const peer = isNewCompose ? (recipientProfile ?? null) : (thread?.other_participant ?? null);
  const isOfficialChannel = Boolean(thread?.is_official_channel || peer?.is_official);
  const peerHandle = peer?.handle ?? null;
  const peerAvatar = peer?.avatar_url || (isOfficialChannel ? "/icon-192.png" : avatarFor(peerHandle || thread?.id || "trader"));

  const timeline = buildOrderedConversationTimeline(messagesNewestFirst, outbox);
  const lastSentByActor = [...timeline]
    .reverse()
    .find((m) => m.sender_id === userId && m.deliveryState === "sent");

  const isIncomingPending = Boolean(
    thread && thread.status === "pending" && thread.recipient_id === userId,
  );
  const isOutboundPending = Boolean(
    thread && thread.status === "pending" && thread.initiator_id === userId,
  );
  const outboundSentCount = timeline.filter((m) => m.sender_id === userId).length;
  const pendingLimitReached = isOutboundPending && outboundSentCount >= 1;

  let unavailableBanner: string | null = null;
  let isPrivacyRestrictedCompose = false;
  if (isNewCompose) {
    if (!composeCanStart) {
      unavailableBanner =
        composeUnavailableReason || "Message requests are limited by this trader's privacy settings.";
      isPrivacyRestrictedCompose = Boolean(
        composeUnavailableReason && /privacy settings/i.test(composeUnavailableReason),
      );
    }
  } else if (thread) {
    if (thread.status === "blocked" || thread.status === "unavailable") {
      unavailableBanner = actorBlockedPeer
        ? "You blocked this trader. Unblock them to resume messaging."
        : "Messaging is unavailable with this trader.";
    } else if (thread.status === "rejected" && thread.initiator_id === userId) {
      unavailableBanner = "This message request was declined. You cannot send another request yet.";
    } else if (!peer) {
      unavailableBanner = "This trader account is unavailable or deleted.";
    } else if (pendingLimitReached) {
      unavailableBanner =
        "Message request sent. You can send additional messages once they accept your request.";
    }
  }

  const canSend =
    featureEnabled &&
    isAuthenticated &&
    !isLoading &&
    !errorMessage &&
    !isSending &&
    (isNewCompose ? Boolean(composeCanStart && peer) : Boolean(thread && peer)) &&
    thread?.status !== "blocked" &&
    thread?.status !== "unavailable" &&
    !(thread?.status === "rejected" && thread?.initiator_id === userId) &&
    !pendingLimitReached;

  const trimmedLen = draft.trim().length;
  const overLimit = draft.length > DM_MAX_MESSAGE_LENGTH;
  const sendDisabled = !canSend || trimmedLen < 1 || overLimit;

  const handleSubmit = () => {
    if (sendDisabled) return;
    const text = draft;
    setDraft("");
    onSend(text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      handleSubmit();
    }
  };

  if (isFeatureLoading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (!featureEnabled) {
    return (
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col items-center justify-center bg-background px-4 text-center">
        <MessageSquareOff className="mb-3 h-7 w-7 text-muted-foreground" />
        <h1 className="text-base font-bold">Private messaging is not enabled yet</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          Direct messages will appear here once public messaging is activated.
        </p>
        <Link
          to="/"
          className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground"
        >
          Back to feed
        </Link>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col items-center justify-center bg-background px-4 text-center">
        <h1 className="text-base font-bold">Sign in to read messages</h1>
        <Link
          to="/auth"
          className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground"
        >
          Sign in
        </Link>
      </div>
    );
  }

  const readReceiptsBothOn =
    Boolean(actorAllowsReadReceipts ?? true) && Boolean(peerAllowsReadReceipts ?? true);

  return (
    <div className="h-[100dvh] overflow-hidden bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-md flex-col overflow-hidden md:max-w-2xl">
        {/* Sticky Conversation Header */}
        <header className="shrink-0 z-30 flex items-center gap-2 border-b border-border/60 bg-background/90 px-3 py-2.5 backdrop-blur">
          <Link
            to="/messages"
            aria-label="Back to messages"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-border/60 bg-card text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>

          <img
            src={peer?.avatar_url || peerAvatar}
            alt=""
            className="h-9 w-9 shrink-0 rounded-full border border-border/60 object-cover"
          />

          <div className="min-w-0 flex-1">
            {peerHandle ? (
              <Link
                to="/u/$handle"
                params={{ handle: peerHandle }}
                className="flex items-center gap-1.5 truncate text-sm font-bold hover:text-primary"
              >
                <span className="truncate">
                  {isOfficialChannel ? peer?.display_name || "NjikoTrade Official" : `@${peerHandle}`}
                </span>
                {isOfficialChannel && <OfficialVerifiedBadge showLabel />}
              </Link>
            ) : (
              <div className="truncate text-sm font-bold text-muted-foreground">
                Unavailable trader
              </div>
            )}
            <div className="truncate text-[11px] text-muted-foreground">
              {isOfficialChannel
                ? `@${peerHandle || "njikotrade_official"} · Official NjikoTrade Channel (replies go to Support)`
                : "Text-only chat · TLS protected (not end-to-end encrypted)"}
            </div>
          </div>

          {!isNewCompose && thread && peer && (
            <div className="flex items-center gap-1.5">
              {actorBlockedPeer ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isBlocking}
                  onClick={onUnblockPeer}
                  className="h-9 px-2.5 text-xs"
                >
                  Unblock
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Block user"
                  onClick={() => setBlockOpen(true)}
                  className="h-9 w-9 p-0 text-muted-foreground hover:text-destructive"
                >
                  <Ban className="h-4 w-4" />
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="Report conversation"
                onClick={() => setReportOpen(true)}
                className="h-9 w-9 p-0 text-muted-foreground hover:text-amber-300"
              >
                <Flag className="h-4 w-4" />
              </Button>
            </div>
          )}
        </header>

        {/* Safety & Status Banners */}
        <div className="shrink-0 space-y-2 border-b border-border/50 bg-card/40 px-3 py-2">
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-200">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span className="min-w-0 flex-1 break-words">{DM_SCAM_WARNING}</span>
          </div>

          {isIncomingPending && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/35 bg-primary/10 px-3 py-2">
              <div className="text-xs">
                <span className="font-bold text-foreground">Message request</span>
                <span className="text-muted-foreground"> — Accept to reply and open chat.</span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="hero"
                  disabled={isRespondingRequest}
                  onClick={() => onRespondRequest("accept")}
                  className="h-8 gap-1 text-xs"
                >
                  {isRespondingRequest ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  Accept
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isRespondingRequest}
                  onClick={() => onRespondRequest("reject")}
                  className="h-8 gap-1 text-xs"
                >
                  <X className="h-3.5 w-3.5" />
                  Decline
                </Button>
              </div>
            </div>
          )}

          {timeline.length === 0 && thread?.initial_trade && (
            <MessageTradeRefCard trade={thread.initial_trade} compact />
          )}

          {unavailableBanner && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                {unavailableBanner}
              </span>
              {actorBlockedPeer && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isBlocking}
                  onClick={onUnblockPeer}
                  className="h-7 shrink-0 text-[11px]"
                >
                  Unblock
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Message Timeline */}
        <main className="min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-3 py-4">
          {errorMessage ? (
            <div
              role="alert"
              className="rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-center"
            >
              <div className="text-sm font-semibold text-destructive">
                Unable to load conversation
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{errorMessage}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onRetryLoad}
                className="mt-3 gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry
              </Button>
            </div>
          ) : isLoading ? (
            <div className="flex h-40 items-center justify-center text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            <>
              {hasMoreOlder && (
                <div className="flex justify-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isLoadingOlder}
                    onClick={onLoadOlder}
                    className="h-8 gap-1.5 text-xs"
                  >
                    {isLoadingOlder && <Loader2 className="h-3 w-3 animate-spin" />}
                    Load older messages
                  </Button>
                </div>
              )}

              {timeline.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  {isNewCompose
                    ? "Send a short plain-text note to start the conversation."
                    : "No messages in this conversation yet."}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {timeline.map((msg) => {
                    const mine = msg.sender_id === userId;
                    const isReadByPeer =
                      mine &&
                      msg.id === lastSentByActor?.id &&
                      readReceiptsBothOn &&
                      Boolean(thread?.other_participant_last_read_at) &&
                      new Date(thread!.other_participant_last_read_at!).getTime() >=
                        new Date(msg.created_at).getTime();

                    return (
                      <div
                        key={msg.clientMsgId || msg.id}
                        className={cn("flex flex-col", mine ? "items-end" : "items-start")}
                      >
                        <div
                          className={cn(
                            "max-w-[85%] rounded-2xl px-3.5 py-2.5 shadow-sm sm:max-w-[75%]",
                            mine
                              ? "rounded-br-sm bg-primary text-primary-foreground"
                              : "rounded-bl-sm border border-border/60 bg-card text-foreground",
                            msg.deliveryState === "failed" && "border border-destructive bg-destructive/15 text-foreground",
                            msg.deliveryState === "pending" && "opacity-75",
                          )}
                        >
                          {msg.announcement_category && (
                            <div className="mb-1 flex items-center gap-1">
                              <span
                                className={cn(
                                  "rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
                                  msg.announcement_category === "service"
                                    ? "bg-sky-500/20 text-sky-200"
                                    : "bg-amber-500/20 text-amber-200",
                                )}
                              >
                                {msg.announcement_category === "service"
                                  ? "Service Notice"
                                  : "Promotional Update"}
                              </span>
                            </div>
                          )}
                          {(msg.referenced_trade || msg.referenced_trade_unavailable) && (
                            <MessageTradeRefCard
                              trade={msg.referenced_trade}
                              unavailable={Boolean(msg.referenced_trade_unavailable && !msg.referenced_trade)}
                              compact
                              className="mb-2 bg-background/90 text-foreground"
                            />
                          )}
                          {/* Plain-text rendering only — never interpret user text as HTML */}
                          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-relaxed">
                            {msg.body}
                          </p>
                        </div>

                        <div className="mt-1 flex items-center gap-1.5 px-1 text-[10px] text-muted-foreground">
                          <span>{formatDmMessageTimestamp(msg.created_at)}</span>
                          {mine && msg.deliveryState === "pending" && <span>· Sending…</span>}
                          {mine && msg.deliveryState === "failed" && (
                            <span className="inline-flex items-center gap-1 font-semibold text-destructive">
                              <AlertCircle className="h-3 w-3" />
                              Failed
                              {msg.clientMsgId && (
                                <button
                                  type="button"
                                  onClick={() => onRetryMessage(msg.clientMsgId!)}
                                  className="underline hover:text-foreground"
                                >
                                  Retry
                                </button>
                              )}
                            </span>
                          )}
                          {mine && msg.deliveryState === "sent" && isReadByPeer && (
                            <span className="inline-flex items-center gap-0.5 text-primary">
                              <CheckCheck className="h-3 w-3" />
                              Seen
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </main>

        {/* Sticky Mobile-Friendly Composer */}
        <footer className="shrink-0 z-20 border-t border-border/60 bg-background/95 px-3 pb-[calc(env(safe-area-inset-bottom)+0.65rem)] pt-2.5 backdrop-blur">
          {(attachedTrade || attachedTradeUnavailable) && (
            <MessageTradeRefCard
              trade={attachedTrade}
              unavailable={Boolean(attachedTradeUnavailable && !attachedTrade)}
              compact
              onRemove={onClearAttachedTrade}
              className="mb-2"
            />
          )}

          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!canSend}
                enterKeyHint="send"
                rows={1}
                placeholder={
                  canSend
                    ? "Write a plain-text message..."
                    : isPrivacyRestrictedCompose
                      ? "Restricted by this trader's privacy settings"
                      : "Messaging is currently unavailable in this conversation"
                }
                aria-label="Message input"
                className="min-h-11 max-h-32 resize-none py-2.5 text-sm"
              />
            </div>
            <Button
              type="button"
              variant="hero"
              disabled={sendDisabled}
              onClick={handleSubmit}
              aria-label="Send message"
              className="h-11 w-11 shrink-0 p-0"
            >
              {isSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </div>

          <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
            <span>Free text-only messaging · No AI credits used</span>
            <span className={cn(overLimit && "font-bold text-destructive")}>
              {draft.length}/{DM_MAX_MESSAGE_LENGTH}
            </span>
          </div>
        </footer>
      </div>

      {peerHandle && (
        <>
          <DmBlockConfirmDialog
            open={blockOpen}
            onOpenChange={setBlockOpen}
            peerHandle={peerHandle}
            isPending={isBlocking}
            onConfirm={() => {
              onBlockPeer();
              setBlockOpen(false);
            }}
          />
          <DmReportAbuseDialog
            open={reportOpen}
            onOpenChange={setReportOpen}
            peerHandle={peerHandle}
            isPending={isReporting}
            onSubmit={(payload) => {
              onSubmitReport(payload);
              setReportOpen(false);
            }}
          />
        </>
      )}
    </div>
  );
}
