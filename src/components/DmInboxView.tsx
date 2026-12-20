import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Check,
  Inbox,
  Loader2,
  MessageSquareOff,
  RefreshCw,
  Search,
  Shield,
  UserCheck,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DmPrivacySettingsCard } from "@/components/DmPrivacySettingsCard";
import { OfficialVerifiedBadge } from "@/components/OfficialVerifiedBadge";
import { filterThreadsBySearch, formatDmTimeLabel } from "@/lib/dm-client";
import type { DmBlockedUserView, DmPrivacySettingsRecord, DmThreadPublicView } from "@/lib/dm.server";
import { DM_PRIVACY_MODE_OPTIONS, type DmPrivacyMode } from "@/lib/dm";
import { avatarFor } from "@/lib/mock";
import { cn } from "@/lib/utils";

export function DmInboxView({
  featureEnabled,
  isFeatureLoading,
  isAuthenticated,
  userId,
  activeTab,
  onTabChange,
  inboxThreads,
  requestThreads,
  inboxUnread,
  requestsUnread,
  pendingRequestsTotal,
  isLoading,
  errorMessage,
  hasMore,
  isFetchingMore,
  respondingThreadId,
  privacySettings,
  isPrivacyLoading,
  isPrivacySaving,
  privacyError,
  blockedUsers,
  isBlockedLoading,
  unblockingUserId,
  onLoadMore,
  onRetry,
  onRespondRequest,
  onChangePrivacyMode,
  onToggleReadReceipts,
  onToggleMessageNotifications,
  onToggleOfficialMuted,
  onUnblockUser,
}: {
  featureEnabled: boolean;
  isFeatureLoading?: boolean;
  isAuthenticated: boolean;
  userId?: string;
  activeTab: "inbox" | "requests";
  onTabChange: (tab: "inbox" | "requests") => void;
  inboxThreads: readonly DmThreadPublicView[];
  requestThreads: readonly DmThreadPublicView[];
  inboxUnread: number;
  requestsUnread: number;
  pendingRequestsTotal: number;
  isLoading: boolean;
  errorMessage?: string | null;
  hasMore: boolean;
  isFetchingMore?: boolean;
  respondingThreadId?: string | null;
  privacySettings?: DmPrivacySettingsRecord | null;
  isPrivacyLoading?: boolean;
  isPrivacySaving?: boolean;
  privacyError?: string | null;
  blockedUsers?: readonly DmBlockedUserView[];
  isBlockedLoading?: boolean;
  unblockingUserId?: string | null;
  onLoadMore: () => void;
  onRetry: () => void;
  onRespondRequest: (threadId: string, decision: "accept" | "reject") => void;
  onChangePrivacyMode: (mode: DmPrivacyMode) => void;
  onToggleReadReceipts: (next: boolean) => void;
  onToggleMessageNotifications?: (next: boolean) => void;
  onToggleOfficialMuted?: (next: boolean) => void;
  onUnblockUser?: (targetUserId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const activePrivacyMode: DmPrivacyMode = privacySettings?.allow_messages_from ?? "everyone";
  const activePrivacyLabel =
    DM_PRIVACY_MODE_OPTIONS.find((opt) => opt.value === activePrivacyMode)?.label ?? "Everyone";

  const visibleThreads = useMemo(() => {
    const source = activeTab === "requests" ? requestThreads : inboxThreads;
    return filterThreadsBySearch(source, search);
  }, [activeTab, inboxThreads, requestThreads, search]);

  if (isFeatureLoading) {
    return (
      <div className="flex h-48 items-center justify-center text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (!featureEnabled) {
    return (
      <div className="mt-4 rounded-2xl border border-border/60 bg-card p-6 text-center">
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <MessageSquareOff className="h-5 w-5" />
        </div>
        <h2 className="text-base font-bold text-foreground">Private messaging is not enabled yet</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Direct trader messaging is currently offline while final release checks are completed.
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
      <div className="mt-4 rounded-2xl border border-border/60 bg-card p-6 text-center">
        <h2 className="text-base font-bold text-foreground">Sign in to view your messages</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Private messages are text-only, free, and accessible only to signed-in participants.
        </p>
        <Link
          to="/auth"
          className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground"
        >
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Message folders"
          className="inline-flex max-w-full flex-wrap rounded-xl border border-border/60 bg-card p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "inbox"}
            onClick={() => onTabChange("inbox")}
            className={cn(
              "flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition",
              activeTab === "inbox"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Inbox className="h-3.5 w-3.5" />
            Inbox
            {inboxUnread > 0 && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[10px] font-black",
                  activeTab === "inbox"
                    ? "bg-background/20 text-primary-foreground"
                    : "bg-primary/15 text-primary",
                )}
              >
                {inboxUnread}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "requests"}
            onClick={() => onTabChange("requests")}
            className={cn(
              "flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition",
              activeTab === "requests"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <UserCheck className="h-3.5 w-3.5" />
            Requests
            {(requestsUnread > 0 || pendingRequestsTotal > 0) && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[10px] font-black",
                  activeTab === "requests"
                    ? "bg-background/20 text-primary-foreground"
                    : "bg-amber-500/20 text-amber-300",
                )}
              >
                {requestsUnread > 0 ? requestsUnread : pendingRequestsTotal}
              </span>
            )}
          </button>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setPrivacyOpen(true)}
          className="min-h-9 gap-1.5 text-xs"
        >
          <Shield className="h-3.5 w-3.5 text-primary" />
          Privacy & safety
        </Button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search conversations by @handle or message..."
          aria-label="Search conversations"
          className="h-10 pl-9 text-sm"
        />
      </div>

      <button
        type="button"
        onClick={() => setPrivacyOpen(true)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/70 px-3 py-2 text-left text-xs transition hover:bg-accent/40"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <Shield className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate">
            Who can message you:{" "}
            <strong className="font-semibold text-foreground">{activePrivacyLabel}</strong>
          </span>
        </span>
        <span className="shrink-0 font-semibold text-primary">Manage</span>
      </button>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-center"
        >
          <div className="text-sm font-semibold text-destructive">Unable to load messages</div>
          <p className="mt-1 text-xs text-muted-foreground">{errorMessage}</p>
          <Button type="button" size="sm" variant="outline" onClick={onRetry} className="mt-3 gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            Try again
          </Button>
        </div>
      ) : isLoading ? (
        <div className="space-y-2.5" aria-label="Loading conversations">
          {[1, 2, 3].map((k) => (
            <div
              key={k}
              className="h-16 animate-pulse rounded-2xl border border-border/50 bg-card/70"
            />
          ))}
        </div>
      ) : visibleThreads.length === 0 ? (
        <div className="rounded-2xl border border-border/60 bg-card p-6 text-center">
          <div className="text-sm font-bold text-foreground">
            {search.trim()
              ? "No matching conversations"
              : activeTab === "requests"
                ? "No pending message requests"
                : "No conversations yet"}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {search.trim()
              ? "Try a different trader handle or clear your search filter."
              : activeTab === "requests"
                ? "Message requests from traders you do not follow arrive here (max 1 message until accepted)."
                : "Tap Message on any trader profile or community trade setup to start a text conversation."}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/60 bg-card">
          {visibleThreads.map((t) => {
            const peer = t.other_participant;
            const isOfficial = Boolean(t.is_official_channel || peer?.is_official);
            const peerLabel = isOfficial
              ? peer?.display_name || "NjikoTrade Official"
              : peer?.handle
                ? `@${peer.handle}`
                : "Unavailable trader";
            const peerSub = isOfficial
              ? `@${peer?.handle || "njikotrade_official"}`
              : peer?.display_name || (peer ? "Trader" : "Account unavailable");
            const avatar = peer?.avatar_url || (isOfficial ? "/icon-192.png" : avatarFor(peer?.handle || t.id));
            const preview =
              t.latest_message_preview ||
              (t.initial_trade ? `Referenced ${t.initial_trade.pair} setup` : "No messages yet");
            const isIncomingPending = t.status === "pending" && t.recipient_id === userId;
            const isOutboundPending = t.status === "pending" && t.initiator_id === userId;
            const isBusy = respondingThreadId === t.id;

            return (
              <div
                key={t.id}
                className={cn(
                  "flex flex-col gap-2 p-3.5 transition hover:bg-accent/30",
                  t.is_unread && "bg-primary/5",
                  isOfficial && "border-l-2 border-l-amber-400 bg-amber-500/[0.04]",
                )}
              >
                <Link
                  to="/messages/$threadId"
                  params={{ threadId: t.id }}
                  className="flex min-w-0 items-start gap-3"
                >
                  <div className="relative shrink-0">
                    <img
                      src={avatar}
                      alt=""
                      className="h-11 w-11 rounded-full border border-border/60 object-cover"
                    />
                    {t.is_unread && (
                      <span
                        aria-label="Unread conversation"
                        className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-card bg-primary"
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-bold text-foreground">
                          {peerLabel}
                        </span>
                        {isOfficial && <OfficialVerifiedBadge showLabel />}
                        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
                          · {peerSub}
                        </span>
                      </div>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {formatDmTimeLabel(t.last_message_at || t.updated_at)}
                      </span>
                    </div>

                    <p
                      className={cn(
                        "mt-0.5 truncate text-xs",
                        t.is_unread ? "font-semibold text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {t.last_message_sender_id === userId && t.latest_message_preview
                        ? `You: ${preview}`
                        : preview}
                    </p>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {isOutboundPending && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          Request pending
                        </span>
                      )}
                      {t.status === "blocked" && t.actor_blocked_peer && (
                        <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] font-semibold text-destructive">
                          Blocked
                        </span>
                      )}
                      {(t.status === "unavailable" ||
                        (t.status === "blocked" && !t.actor_blocked_peer)) && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                          Unavailable
                        </span>
                      )}
                      {t.status === "rejected" && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                          Declined
                        </span>
                      )}
                      {t.initial_trade && (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                          {t.initial_trade.pair}
                        </span>
                      )}
                    </div>
                  </div>
                </Link>

                {isIncomingPending && (
                  <div className="ml-14 flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="hero"
                      disabled={isBusy}
                      onClick={() => onRespondRequest(t.id, "accept")}
                      className="h-8 gap-1 px-3 text-xs"
                    >
                      {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Accept
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => onRespondRequest(t.id, "reject")}
                      className="h-8 gap-1 px-3 text-xs"
                    >
                      <X className="h-3.5 w-3.5" />
                      Decline
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {hasMore && !errorMessage && !isLoading && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isFetchingMore}
            onClick={onLoadMore}
            className="min-h-10 gap-1.5"
          >
            {isFetchingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Load more conversations
          </Button>
        </div>
      )}

      <Dialog open={privacyOpen} onOpenChange={setPrivacyOpen}>
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Messaging Privacy & Safety</DialogTitle>
            <DialogDescription>
              Control who can start conversations with you and whether read receipts are shared.
            </DialogDescription>
          </DialogHeader>
          <DmPrivacySettingsCard
            allowMessagesFrom={privacySettings?.allow_messages_from ?? "everyone"}
            readReceiptsEnabled={privacySettings?.read_receipts_enabled ?? true}
            messageNotificationsEnabled={privacySettings?.message_notifications_enabled ?? true}
            officialAnnouncementsMuted={privacySettings?.official_announcements_muted ?? false}
            blockedUsers={blockedUsers}
            isBlockedLoading={isBlockedLoading}
            unblockingUserId={unblockingUserId}
            isLoading={isPrivacyLoading}
            isSaving={isPrivacySaving}
            errorReason={privacyError}
            onChangeMode={onChangePrivacyMode}
            onToggleReadReceipts={onToggleReadReceipts}
            onToggleMessageNotifications={onToggleMessageNotifications}
            onToggleOfficialMuted={onToggleOfficialMuted}
            onUnblockUser={onUnblockUser}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
