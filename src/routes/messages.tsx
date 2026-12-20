import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { DmInboxView } from "@/components/DmInboxView";
import {
  useDmBlockedUsers,
  useDmFeatureEnabled,
  useDmMutations,
  useDmPrivacySettings,
  useDmThreadsInfinite,
  useDmUnreadSummary,
} from "@/lib/dm-client";
import type { DmThreadPublicView } from "@/lib/dm.server";
import type { DmPrivacyMode } from "@/lib/dm";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/messages")({
  head: () => ({
    meta: [
      { title: "Messages · NjikoTrade" },
      { name: "description", content: "Private text-only messages and requests on NjikoTrade." },
    ],
  }),
  component: MessagesPage,
});

function MessagesPage() {
  const session = useSession();
  const userId = session?.user.id;
  const { enabled: featureEnabled, isLoading: isFeatureLoading } = useDmFeatureEnabled();
  const [activeTab, setActiveTab] = useState<"inbox" | "requests">("inbox");
  const [respondingThreadId, setRespondingThreadId] = useState<string | null>(null);

  const unreadQ = useDmUnreadSummary(featureEnabled);
  const inboxQ = useDmThreadsInfinite("inbox", featureEnabled);
  const requestsQ = useDmThreadsInfinite("requests", featureEnabled);
  const privacyQ = useDmPrivacySettings(featureEnabled);
  const blockedQ = useDmBlockedUsers(featureEnabled);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const { respondRequest, updatePrivacy, unblockUser } = useDmMutations();

  const extractThreads = (
    pages: Array<{ ok: boolean; threads?: DmThreadPublicView[]; reason?: string }> | undefined,
  ): { threads: DmThreadPublicView[]; errorReason: string | null } => {
    if (!pages || pages.length === 0) return { threads: [], errorReason: null };
    const failed = pages.find((p) => !p.ok);
    if (failed && !failed.ok) {
      return { threads: [], errorReason: failed.reason ?? "Could not load conversations." };
    }
    const seen = new Set<string>();
    const list: DmThreadPublicView[] = [];
    for (const p of pages) {
      for (const t of p.threads ?? []) {
        if (!seen.has(t.id)) {
          seen.add(t.id);
          list.push(t);
        }
      }
    }
    return { threads: list, errorReason: null };
  };

  const inboxParsed = extractThreads(inboxQ.data?.pages as never);
  const requestsParsed = extractThreads(requestsQ.data?.pages as never);
  const activeQuery = activeTab === "requests" ? requestsQ : inboxQ;
  const activeError =
    (activeQuery.error instanceof Error ? activeQuery.error.message : null) ||
    (activeTab === "requests" ? requestsParsed.errorReason : inboxParsed.errorReason);

  const unreadData = unreadQ.data?.ok ? unreadQ.data : null;
  const privacySettings = privacyQ.data?.ok ? privacyQ.data.settings : null;
  const privacyError =
    (privacyQ.error instanceof Error ? privacyQ.error.message : null) ||
    (privacyQ.data && !privacyQ.data.ok ? privacyQ.data.reason : null);

  const handleRespondRequest = async (threadId: string, decision: "accept" | "reject") => {
    setRespondingThreadId(threadId);
    try {
      const res = await respondRequest.mutateAsync({ threadId, decision });
      if (!res.ok) {
        toast.error(res.reason || "Could not update request");
      } else {
        toast.success(decision === "accept" ? "Message request accepted" : "Message request declined");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update request");
    } finally {
      setRespondingThreadId(null);
    }
  };

  const handleChangePrivacy = async (mode: DmPrivacyMode) => {
    try {
      const res = await updatePrivacy.mutateAsync({ allow_messages_from: mode });
      if (!res.ok) toast.error(res.reason || "Could not save privacy setting");
      else toast.success("Messaging privacy updated");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save privacy setting");
    }
  };

  const handleToggleReceipts = async (next: boolean) => {
    try {
      const res = await updatePrivacy.mutateAsync({ read_receipts_enabled: next });
      if (!res.ok) toast.error(res.reason || "Could not update read receipts");
      else toast.success(next ? "Read receipts enabled" : "Read receipts disabled");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update read receipts");
    }
  };

  const handleToggleMessageNotifications = async (next: boolean) => {
    try {
      const res = await updatePrivacy.mutateAsync({ message_notifications_enabled: next });
      if (!res.ok) toast.error(res.reason || "Could not update message notifications");
      else {
        toast.success(
          next ? "Private message alerts enabled" : "Private message alerts paused",
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update message notifications");
    }
  };

  const handleToggleOfficialMuted = async (next: boolean) => {
    try {
      const res = await updatePrivacy.mutateAsync({ official_announcements_muted: next });
      if (!res.ok) toast.error(res.reason || "Could not update official announcement setting");
      else {
        toast.success(
          next
            ? "Promotional updates from NjikoTrade Official muted"
            : "Promotional updates from NjikoTrade Official enabled",
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update official announcement setting");
    }
  };

  const handleUnblockUser = async (targetUserId: string) => {
    setUnblockingId(targetUserId);
    try {
      const res = await unblockUser.mutateAsync(targetUserId);
      if (!res.ok) toast.error(res.reason || "Could not unblock user");
      else toast.success("Account unblocked");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not unblock user");
    } finally {
      setUnblockingId(null);
    }
  };

  return (
    <AppShell wide title="Messages" subtitle="Free text-only conversations and requests">
      <DmInboxView
        featureEnabled={featureEnabled}
        isFeatureLoading={isFeatureLoading}
        isAuthenticated={Boolean(userId)}
        userId={userId}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        inboxThreads={inboxParsed.threads}
        requestThreads={requestsParsed.threads}
        inboxUnread={unreadData?.inboxUnread ?? 0}
        requestsUnread={unreadData?.requestsUnread ?? 0}
        pendingRequestsTotal={unreadData?.pendingRequestsTotal ?? requestsParsed.threads.length}
        isLoading={activeQuery.isLoading}
        errorMessage={activeError}
        hasMore={Boolean(activeQuery.hasNextPage)}
        isFetchingMore={activeQuery.isFetchingNextPage}
        respondingThreadId={respondingThreadId}
        privacySettings={privacySettings}
        isPrivacyLoading={privacyQ.isLoading}
        isPrivacySaving={updatePrivacy.isPending}
        privacyError={privacyError}
        blockedUsers={blockedQ.data?.ok ? blockedQ.data.blocked : []}
        isBlockedLoading={blockedQ.isLoading}
        unblockingUserId={unblockingId}
        onLoadMore={() => void activeQuery.fetchNextPage()}
        onRetry={() => void activeQuery.refetch()}
        onRespondRequest={(id, decision) => void handleRespondRequest(id, decision)}
        onChangePrivacyMode={(m) => void handleChangePrivacy(m)}
        onToggleReadReceipts={(v) => void handleToggleReceipts(v)}
        onToggleMessageNotifications={(v) => void handleToggleMessageNotifications(v)}
        onToggleOfficialMuted={(v) => void handleToggleOfficialMuted(v)}
        onUnblockUser={(id) => void handleUnblockUser(id)}
      />
    </AppShell>
  );
}
