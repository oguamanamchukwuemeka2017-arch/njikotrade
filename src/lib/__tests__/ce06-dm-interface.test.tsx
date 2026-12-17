import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DM_MAX_MESSAGE_LENGTH,
  DM_SCAM_WARNING,
  DM_SECURITY_DISCLOSURE,
  computeDmUnreadCounts,
  extractDmPreviewSnippet,
  isDmThreadUnread,
} from "@/lib/dm";
import {
  buildOrderedConversationTimeline,
  dmKeys,
  enqueueOptimisticMessage,
  filterThreadsBySearch,
  markOptimisticMessageFailed,
  markOptimisticMessageRetrying,
  refreshDmFeatureStatus,
  resetDmFeatureCacheForTest,
  resolveOptimisticMessageSent,
  setDmFeatureDisabledFromServer,
  type DmOptimisticMessage,
} from "@/lib/dm-client";
import { shouldClearDmCacheOnSessionChange } from "@/lib/session";
import {
  dmGetThreadContextWithDeps,
  dmGetUnreadSummaryWithDeps,
  dmResolveRecipientThreadWithDeps,
  isDmFeatureEnabledServer,
  type DmMessageRecord,
  type DmServerDeps,
  type DmThreadPublicView,
} from "@/lib/dm.server";

const mockUiState = vi.hoisted(() => ({
  dmFeatureEnabled: false,
  dmUnreadTotal: 0,
  userId: "11111111-1111-4111-8111-111111111111" as string | undefined,
  pathname: "/",
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    from: vi.fn(),
    rpc: vi.fn(),
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
      select({ location: { pathname: mockUiState.pathname } }),
    useNavigate: () => vi.fn(),
    Link: ({
      children,
      to,
      className,
      ...rest
    }: {
      children: React.ReactNode;
      to?: string;
      className?: string;
      [k: string]: unknown;
    }) => React.createElement("a", { href: to ?? "#", className, ...rest }, children),
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: vi.fn(), removeQueries: vi.fn(), setQueryData: vi.fn() }),
    useQuery: () => ({ data: null, isLoading: false }),
    useInfiniteQuery: () => ({ data: undefined, isLoading: false, hasNextPage: false }),
    useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  };
});

vi.mock("@/lib/dm-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dm-client")>();
  return {
    ...actual,
    useDmFeatureEnabled: () => ({ enabled: mockUiState.dmFeatureEnabled, isLoading: false }),
    useDmUnreadSummary: () => ({
      data: mockUiState.dmFeatureEnabled
        ? { ok: true, totalUnread: mockUiState.dmUnreadTotal, inboxUnread: mockUiState.dmUnreadTotal, requestsUnread: 0, pendingRequestsTotal: 0 }
        : undefined,
    }),
  };
});

vi.mock("@/lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session")>();
  return {
    ...actual,
    useSession: () => (mockUiState.userId ? { user: { id: mockUiState.userId } } : null),
    useMyProfile: () => ({ data: mockUiState.userId ? { id: mockUiState.userId, handle: "owner", credits: 10 } : null }),
  };
});

vi.mock("@/components/ActiveWatches", () => ({
  ActiveWatches: () => null,
  useActiveWatches: () => ({ data: [] }),
  useWatchDueChime: () => {},
}));
vi.mock("@/components/PushPrompt", () => ({ PushPrompt: () => null }));
vi.mock("@/components/OnboardingTour", () => ({ OnboardingTour: () => null }));
vi.mock("@/components/FreeTrialBanner", () => ({
  FreeTrialPill: () => null,
  FreeTrialBanner: () => null,
}));
vi.mock("@/lib/notifications", () => ({
  collectFreshReminderNotifications: () => [],
  isSubscriptionNotificationType: () => false,
  useNotifications: () => ({ data: [], isLoading: false }),
  useMarkNotificationsRead: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/bonus", () => ({ useSignupBonusClaim: () => {} }));
vi.mock("@/lib/referral", () => ({ useReferralAttach: () => {} }));
vi.mock("@/lib/tutorials", () => ({ useUnreadVideoCount: () => 0 }));
vi.mock("@/lib/offline-shell", () => ({
  registerSafeOfflineShellWorker: async () => ({ registered: false, reason: "test" }),
  useOnlineStatus: () => true,
}));
vi.mock("@/lib/native-push", () => ({ shouldSuppressWebPushForNative: () => false }));

import { AppShell, BOTTOM_TABS } from "@/components/AppShell";
import { DmInboxView } from "@/components/DmInboxView";
import { DmThreadView } from "@/components/DmThreadView";
import { DmPrivacySettingsCard } from "@/components/DmPrivacySettingsCard";
import { MessageTradeRefCard } from "@/components/MessageTradeRefCard";
import { TradeCard } from "@/components/TradeCard";

describe("CE-06: Private Text Messaging & Inbox Interface", () => {
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const userC = "33333333-3333-4333-8333-333333333333";
  const thread1Id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const threadReqId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
  const sharedTradeId = "55555555-5555-4555-8555-555555555555";

  const sampleThreads: DmThreadPublicView[] = [
    {
      id: thread1Id,
      participant_low_id: userA,
      participant_high_id: userB,
      initiator_id: userA,
      recipient_id: userB,
      status: "accepted",
      accepted_at: "2026-12-17T01:00:00Z",
      rejected_at: null,
      rejection_cooldown_until: null,
      initial_trade_id: sharedTradeId,
      initial_trade: {
        id: sharedTradeId,
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Single",
        status: "OPEN",
        direction: "BUY",
      },
      last_message_id: "m1",
      last_message_at: "2026-12-17T02:00:00Z",
      last_message_sender_id: userB,
      self_last_read_at: "2026-12-17T01:30:00Z",
      other_participant_last_read_at: "2026-12-17T02:00:00Z",
      is_unread: true,
      other_participant: {
        id: userB,
        handle: "goldhawk",
        display_name: "Gold Hawk",
        avatar_url: null,
      },
      latest_message_preview: "Clean H1 displacement on Gold",
      created_at: "2026-12-17T01:00:00Z",
      updated_at: "2026-12-17T02:00:00Z",
    },
    {
      id: threadReqId,
      participant_low_id: userA,
      participant_high_id: userC,
      initiator_id: userC,
      recipient_id: userA,
      status: "pending",
      accepted_at: null,
      rejected_at: null,
      rejection_cooldown_until: null,
      initial_trade_id: null,
      initial_trade: null,
      last_message_id: "m2",
      last_message_at: "2026-12-17T02:10:00Z",
      last_message_sender_id: userC,
      self_last_read_at: null,
      other_participant_last_read_at: null,
      is_unread: true,
      other_participant: {
        id: userC,
        handle: "fxsniper",
        display_name: "FX Sniper",
        avatar_url: null,
      },
      latest_message_preview: "Hi, saw your EURUSD setup",
      created_at: "2026-12-17T02:10:00Z",
      updated_at: "2026-12-17T02:10:00Z",
    },
  ];

  beforeEach(() => {
    mockUiState.dmFeatureEnabled = false;
    mockUiState.dmUnreadTotal = 0;
    mockUiState.userId = userA;
    mockUiState.pathname = "/";
  });

  it("keeps production messaging disabled by default across server feature gate, AppShell navigation, TradeCard, and routes", async () => {
    expect(await isDmFeatureEnabledServer()).toEqual({ enabled: false });

    const shellDisabledHtml = renderToStaticMarkup(
      <AppShell>
        <div>Body</div>
      </AppShell>,
    );
    expect(shellDisabledHtml).not.toContain('href="/messages"');
    expect(BOTTOM_TABS.map((t) => t.label)).toEqual([
      "Feed",
      "Scan",
      "Ranks",
      "Wallet",
      "Videos",
      "Profile",
    ]);
    for (const label of ["Feed", "Scan", "Ranks", "Wallet", "Videos", "Profile"]) {
      expect(shellDisabledHtml).toContain(label);
    }

    const inboxClosedHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled={false}
        isAuthenticated={true}
        userId={userA}
        activeTab="inbox"
        onTabChange={vi.fn()}
        inboxThreads={[]}
        requestThreads={[]}
        inboxUnread={0}
        requestsUnread={0}
        pendingRequestsTotal={0}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        onRespondRequest={vi.fn()}
        onChangePrivacyMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
      />,
    );
    expect(inboxClosedHtml).toContain("Private messaging is not enabled yet");

    const threadClosedHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={false}
        isAuthenticated={true}
        userId={userA}
        isNewCompose={false}
        messagesNewestFirst={[]}
        outbox={[]}
        hasMoreOlder={false}
        isLoading={false}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        onRetryMessage={vi.fn()}
        onRespondRequest={vi.fn()}
        onBlockPeer={vi.fn()}
        onUnblockPeer={vi.fn()}
        onSubmitReport={vi.fn()}
        onRetryLoad={vi.fn()}
      />,
    );
    expect(threadClosedHtml).toContain("Private messaging is not enabled yet");
  });

  it("renders AppShell unread icon when locally enabled and hides Message button on own TradeCard posts", () => {
    mockUiState.dmFeatureEnabled = true;
    mockUiState.dmUnreadTotal = 3;

    const shellEnabledHtml = renderToStaticMarkup(
      <AppShell>
        <div>Body</div>
      </AppShell>,
    );
    expect(shellEnabledHtml).toContain('href="/messages"');
    expect(shellEnabledHtml).toContain("Messages (3 unread)");

    const ownPostHtml = renderToStaticMarkup(
      <TradeCard
        trade={{
          id: sharedTradeId,
          user_id: userA,
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          entry: 2650,
          sl: 2640,
          tp: 2680,
          status: "OPEN",
          score: 80,
          unlock_cost: 0,
          likes_count: 1,
          comments_count: 0,
          trade_type: "Single",
          created_at: new Date().toISOString(),
        }}
        creator={{
          id: userA,
          handle: "owner",
          display_name: "Owner",
          avatar_url: null,
          followers_count: 5,
          win_rate: 70,
        }}
        isUnlocked={true}
        isShared={true}
      />,
    );
    expect(ownPostHtml).not.toContain('aria-label="Message trader"');

    const peerPostHtml = renderToStaticMarkup(
      <TradeCard
        trade={{
          id: sharedTradeId,
          user_id: userB,
          market: "Commodities",
          pair: "XAUUSD",
          timeframe: "H1",
          entry: 2650,
          sl: 2640,
          tp: 2680,
          status: "OPEN",
          score: 80,
          unlock_cost: 0,
          likes_count: 1,
          comments_count: 0,
          trade_type: "Single",
          created_at: new Date().toISOString(),
        }}
        creator={{
          id: userB,
          handle: "goldhawk",
          display_name: "Gold Hawk",
          avatar_url: null,
          followers_count: 12,
          win_rate: 75,
        }}
        isUnlocked={false}
        isShared={true}
      />,
    );
    expect(peerPostHtml).toContain('aria-label="Message trader"');
  });

  it("renders Inbox, Requests, search filtering, unread counts, pagination, and empty/error states", () => {
    const counts = computeDmUnreadCounts(sampleThreads, userA);
    expect(counts).toEqual({
      totalUnread: 2,
      inboxUnread: 1,
      requestsUnread: 1,
      pendingRequestsTotal: 1,
    });
    expect(isDmThreadUnread(sampleThreads[0], userA)).toBe(true);
    expect(isDmThreadUnread({ ...sampleThreads[0], self_last_read_at: "2026-12-17T02:05:00Z" }, userA)).toBe(false);
    expect(filterThreadsBySearch(sampleThreads, "@gold")).toHaveLength(1);
    expect(filterThreadsBySearch(sampleThreads, "EURUSD")).toHaveLength(1);
    expect(extractDmPreviewSnippet("hello\n   world")).toBe("hello world");

    const inboxHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        activeTab="inbox"
        onTabChange={vi.fn()}
        inboxThreads={[sampleThreads[0]]}
        requestThreads={[sampleThreads[1]]}
        inboxUnread={1}
        requestsUnread={1}
        pendingRequestsTotal={1}
        isLoading={false}
        hasMore={true}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        onRespondRequest={vi.fn()}
        onChangePrivacyMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
      />,
    );
    expect(inboxHtml).toContain("@goldhawk");
    expect(inboxHtml).toContain("Clean H1 displacement on Gold");
    expect(inboxHtml).toContain("Unread conversation");
    expect(inboxHtml).toContain("Load more conversations");

    const requestsHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        activeTab="requests"
        onTabChange={vi.fn()}
        inboxThreads={[sampleThreads[0]]}
        requestThreads={[sampleThreads[1]]}
        inboxUnread={1}
        requestsUnread={1}
        pendingRequestsTotal={1}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        onRespondRequest={vi.fn()}
        onChangePrivacyMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
      />,
    );
    expect(requestsHtml).toContain("@fxsniper");
    expect(requestsHtml).toContain("Accept");
    expect(requestsHtml).toContain("Decline");

    const errHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        activeTab="inbox"
        onTabChange={vi.fn()}
        inboxThreads={[]}
        requestThreads={[]}
        inboxUnread={0}
        requestsUnread={0}
        pendingRequestsTotal={0}
        isLoading={false}
        errorMessage="Network timeout"
        hasMore={false}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        onRespondRequest={vi.fn()}
        onChangePrivacyMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
      />,
    );
    expect(errHtml).toContain("Unable to load messages");
    expect(errHtml).toContain("Try again");
  });

  it("renders plain-text messages without HTML execution, enforces retry idempotency, pagination, read receipt privacy, and unavailable states", () => {
    // Client-side optimistic outbox deduplication & retry with same clientMsgId
    let q: DmOptimisticMessage[] = [];
    q = enqueueOptimisticMessage(q, {
      id: "local:c1",
      clientMsgId: "c1",
      sender_id: userA,
      body: "First try",
      referenced_trade_id: null,
      created_at: "2026-12-17T02:01:00Z",
    });
    // Duplicate submission with same clientMsgId must NOT append a 2nd row
    q = enqueueOptimisticMessage(q, {
      id: "local:c1",
      clientMsgId: "c1",
      sender_id: userA,
      body: "First try",
      referenced_trade_id: null,
      created_at: "2026-12-17T02:01:00Z",
    });
    expect(q).toHaveLength(1);
    q = markOptimisticMessageFailed(q, "c1", "Timeout");
    expect(q[0].deliveryState).toBe("failed");
    q = markOptimisticMessageRetrying(q, "c1");
    expect(q[0].clientMsgId).toBe("c1");
    expect(q[0].deliveryState).toBe("pending");
    q = resolveOptimisticMessageSent(q, "c1", "srv-1", "2026-12-17T02:01:01Z");
    expect(q[0].deliveryState).toBe("sent");

    const xssPayload = `<script>alert("xss")</script><img src=x onerror="steal()" />`;
    const serverMsgs: DmMessageRecord[] = [
      {
        id: "srv-sent",
        thread_id: thread1Id,
        sender_id: userA,
        body: "Read receipt test",
        referenced_trade_id: sharedTradeId,
        referenced_trade: sampleThreads[0].initial_trade,
        created_at: "2026-12-17T01:55:00Z",
      },
      {
        id: "srv-xss",
        thread_id: thread1Id,
        sender_id: userB,
        body: xssPayload,
        referenced_trade_id: null,
        referenced_trade: null,
        created_at: "2026-12-17T01:50:00Z",
      },
    ];
    const failedOutbox: DmOptimisticMessage[] = [
      {
        id: "local:retry-id",
        clientMsgId: "retry-id",
        sender_id: userA,
        body: "Pending retry",
        referenced_trade_id: null,
        created_at: "2026-12-17T02:02:00Z",
        deliveryState: "failed",
        errorReason: "Network down",
      },
    ];

    const timeline = buildOrderedConversationTimeline(serverMsgs, failedOutbox);
    expect(timeline.map((m) => m.id)).toEqual(["srv-xss", "srv-sent", "local:retry-id"]);

    const threadHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        isNewCompose={false}
        thread={sampleThreads[0]}
        actorBlockedPeer={false}
        actorAllowsReadReceipts={true}
        peerAllowsReadReceipts={true}
        messagesNewestFirst={serverMsgs}
        outbox={failedOutbox}
        hasMoreOlder={true}
        isLoading={false}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        onRetryMessage={vi.fn()}
        onRespondRequest={vi.fn()}
        onBlockPeer={vi.fn()}
        onUnblockPeer={vi.fn()}
        onSubmitReport={vi.fn()}
        onRetryLoad={vi.fn()}
      />,
    );
    expect(threadHtml).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(threadHtml).not.toContain("<script>alert");
    expect(threadHtml).toContain("Seen");
    expect(threadHtml).toContain("Failed");
    expect(threadHtml).toContain("Retry");
    expect(threadHtml).toContain("Load older messages");
    expect(threadHtml).toContain(`/${DM_MAX_MESSAGE_LENGTH}`);
    expect(threadHtml).toContain('enterKeyHint="send"');
    expect(threadHtml).toContain("No AI credits used");

    // When either participant disables read receipts, "Seen" disappears
    const noReceiptHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        isNewCompose={false}
        thread={{ ...sampleThreads[0], other_participant_last_read_at: null }}
        actorAllowsReadReceipts={false}
        peerAllowsReadReceipts={true}
        messagesNewestFirst={serverMsgs}
        outbox={[]}
        hasMoreOlder={false}
        isLoading={false}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        onRetryMessage={vi.fn()}
        onRespondRequest={vi.fn()}
        onBlockPeer={vi.fn()}
        onUnblockPeer={vi.fn()}
        onSubmitReport={vi.fn()}
        onRetryLoad={vi.fn()}
      />,
    );
    expect(noReceiptHtml).not.toContain(">Seen<");

    // Blocked conversation state hides sender reason when peer blocked actor, shows Unblock when actor blocked
    const blockedByPeerHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        isNewCompose={false}
        thread={{ ...sampleThreads[0], status: "blocked" }}
        actorBlockedPeer={false}
        messagesNewestFirst={[]}
        outbox={[]}
        hasMoreOlder={false}
        isLoading={false}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        onRetryMessage={vi.fn()}
        onRespondRequest={vi.fn()}
        onBlockPeer={vi.fn()}
        onUnblockPeer={vi.fn()}
        onSubmitReport={vi.fn()}
        onRetryLoad={vi.fn()}
      />,
    );
    expect(blockedByPeerHtml).toContain("Messaging is unavailable with this trader.");
    expect(blockedByPeerHtml).not.toContain("You blocked this trader");

    const unpublishedTradeHtml = renderToStaticMarkup(
      <MessageTradeRefCard trade={null} unavailable={true} />,
    );
    expect(unpublishedTradeHtml).toContain("Referenced community setup is unavailable or unpublished.");
  });

  it("renders privacy settings without false E2EE claims, isolates DM query cache on account switching, and keeps privacy reasons generic", async () => {
    const privacyHtml = renderToStaticMarkup(
      <DmPrivacySettingsCard
        allowMessagesFrom="followers"
        readReceiptsEnabled={true}
        onChangeMode={vi.fn()}
        onToggleReadReceipts={vi.fn()}
      />,
    );
    expect(privacyHtml).toContain("Everyone");
    expect(privacyHtml).toContain("My followers");
    expect(privacyHtml).toContain("People I follow");
    expect(privacyHtml).toContain("Nobody");
    expect(privacyHtml).toContain("Read receipts");
    expect(privacyHtml).toContain(DM_SCAM_WARNING);
    expect(privacyHtml).toContain(DM_SECURITY_DISCLOSURE);
    expect(privacyHtml).toContain("not end-to-end encrypted");

    // Account switching cache isolation helpers
    expect(shouldClearDmCacheOnSessionChange(userA, userB)).toBe(true);
    expect(shouldClearDmCacheOnSessionChange(userA, null)).toBe(true);
    expect(shouldClearDmCacheOnSessionChange(userA, userA)).toBe(false);
    expect(dmKeys.threads(userA, "inbox")).not.toEqual(dmKeys.threads(userB, "inbox"));

    // Privacy check does NOT reveal recipient's specific allow_messages_from mode
    const fakeDeps: DmServerDeps = {
      isFeatureEnabled: () => true,
      verifyAccess: async () => ({ error: null }),
      callStartThreadRpc: async () => ({ data: {}, error: null }),
      callSendMessageRpc: async () => ({ data: {}, error: null }),
      callRespondRequestRpc: async () => ({ data: {}, error: null }),
      callMarkThreadReadRpc: async () => ({ data: {}, error: null }),
      callBlockUserRpc: async () => ({ data: {}, error: null }),
      callUnblockUserRpc: async () => ({ data: {}, error: null }),
      callSubmitReportRpc: async () => ({ data: {}, error: null }),
      loadThreadForParticipant: async () => null,
      loadThreadByPair: async () => null,
      listThreadsForUser: async () => [],
      listMessagesForThread: async () => [],
      loadSafeTradeRefs: async () => new Map(),
      loadReadReceiptSettingsForUsers: async () => new Map(),
      loadParticipantProfiles: async () =>
        new Map([[userB, { id: userB, handle: "goldhawk", display_name: "Gold Hawk", avatar_url: null }]]),
      checkCanInitiateContact: async () => ({
        canStart: false,
        unavailableCode: "recipient_privacy_restricted",
      }),
      getOrCreatePrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "followers",
        read_receipts_enabled: true,
        updated_at: "2026-12-17T00:00:00Z",
      }),
      upsertPrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "followers",
        read_receipts_enabled: true,
        updated_at: "2026-12-17T00:00:00Z",
      }),
    };

    const resolved = await dmResolveRecipientThreadWithDeps(
      userA,
      "sess-a",
      { recipientId: userB },
      fakeDeps,
    );
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.canStart).toBe(false);
      expect(resolved.unavailableReason).toBe(
        "This trader is not accepting messages under their privacy settings.",
      );
      expect(resolved.unavailableReason).not.toContain("nobody");
      expect(resolved.unavailableReason).not.toContain("following");
    }

    const summary = await dmGetUnreadSummaryWithDeps(userA, "sess-a", fakeDeps);
    expect(summary.ok).toBe(true);
  });

  it("fails closed across all CE-06 server endpoints when disabled and refreshes cached feature status on enable/disable", async () => {
    const disabledDeps: DmServerDeps = {
      isFeatureEnabled: () => false,
      verifyAccess: async () => ({ error: null }),
      callStartThreadRpc: async () => ({ data: {}, error: null }),
      callSendMessageRpc: async () => ({ data: {}, error: null }),
      callRespondRequestRpc: async () => ({ data: {}, error: null }),
      callMarkThreadReadRpc: async () => ({ data: {}, error: null }),
      callBlockUserRpc: async () => ({ data: {}, error: null }),
      callUnblockUserRpc: async () => ({ data: {}, error: null }),
      callSubmitReportRpc: async () => ({ data: {}, error: null }),
      loadThreadForParticipant: async () => null,
      listThreadsForUser: async () => [],
      listMessagesForThread: async () => [],
      loadSafeTradeRefs: async () => new Map(),
      loadReadReceiptSettingsForUsers: async () => new Map(),
      getOrCreatePrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "followers",
        read_receipts_enabled: true,
        updated_at: "2026-12-17T00:00:00Z",
      }),
      upsertPrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "followers",
        read_receipts_enabled: true,
        updated_at: "2026-12-17T00:00:00Z",
      }),
    };

    expect(await dmGetUnreadSummaryWithDeps(userA, "sess-a", disabledDeps)).toMatchObject({
      ok: false,
      totalUnread: 0,
    });
    expect(await dmGetThreadContextWithDeps(userA, "sess-a", { threadId: thread1Id }, disabledDeps)).toEqual({
      ok: false,
      reason: "Private messaging is not enabled yet.",
    });
    expect(await dmResolveRecipientThreadWithDeps(userA, "sess-a", { recipientId: userB }, disabledDeps)).toEqual({
      ok: false,
      reason: "Private messaging is not enabled yet.",
    });

    // Feature status cache refreshes dynamically via server check without rebuild
    resetDmFeatureCacheForTest();
    expect(await refreshDmFeatureStatus(true)).toBe(false);
    setDmFeatureDisabledFromServer();
    expect(await refreshDmFeatureStatus(false)).toBe(false);
  });
});
