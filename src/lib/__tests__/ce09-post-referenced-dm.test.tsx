import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DmThreadContextInput,
  toSafeDmTradeRef,
  type DmSafeTradeRef,
} from "@/lib/dm";
import {
  buildOrderedConversationTimeline,
  enqueueOptimisticMessage,
  markOptimisticMessageFailed,
  markOptimisticMessageRetrying,
  resolveOptimisticMessageSent,
  type DmOptimisticMessage,
} from "@/lib/dm-client";
import {
  dmGetThreadContextWithDeps,
  dmListMessagesCursorWithDeps,
  dmResolveRecipientThreadWithDeps,
  dmSendMessageWithDeps,
  dmStartOrRequestThreadWithDeps,
  type DmMessageRecord,
  type DmServerDeps,
  type DmThreadRecord,
} from "@/lib/dm.server";
import { buildDmPushPayload } from "@/lib/dm-push.server";
import { orderFeedWithFocusedTrade, type FeedTrade } from "@/lib/feed";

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
    useNavigate: () => vi.fn(),
    Link: ({
      children,
      to,
      search,
      className,
      ...rest
    }: {
      children: React.ReactNode;
      to?: string;
      search?: Record<string, string>;
      className?: string;
      [k: string]: unknown;
    }) => {
      const qs = search && Object.keys(search).length > 0 ? `?${new URLSearchParams(search).toString()}` : "";
      return React.createElement("a", { href: `${to ?? "#"}${qs}`, className, ...rest }, children);
    },
  };
});

import { DmThreadView } from "@/components/DmThreadView";
import { MessageTradeRefCard } from "@/components/MessageTradeRefCard";

describe("CE-09: Community Post-Referenced Private Messaging", () => {
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const threadId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const tradeAId = "55555555-5555-4555-8555-555555555551";
  const tradeBId = "55555555-5555-4555-8555-555555555552";
  const deletedTradeId = "55555555-5555-4555-8555-555555555559";

  const tradeA: DmSafeTradeRef = {
    id: tradeAId,
    pair: "XAUUSD",
    timeframe: "H1",
    trade_type: "Single",
    status: "OPEN",
    direction: "BUY LIMIT",
    created_at: "2026-12-17T10:00:00Z",
  };
  const tradeB: DmSafeTradeRef = {
    id: tradeBId,
    pair: "EURUSD",
    timeframe: "H4",
    trade_type: "Swing",
    status: "WIN",
    direction: "SELL",
    created_at: "2026-12-18T08:30:00Z",
  };

  function makeDeps(overrides?: Partial<DmServerDeps>): DmServerDeps {
    return {
      isFeatureEnabled: () => true,
      verifyAccess: async () => ({ error: null }),
      callStartThreadRpc: vi.fn(async (args) => ({
        data: {
          thread_id: threadId,
          thread_status: "pending",
          message_id: "99999999-9999-4999-8999-999999999991",
          created_at: "2026-12-18T12:00:00Z",
          deduplicated: false,
          echo_trade_id: args._trade_id,
        },
        error: null,
      })),
      callSendMessageRpc: vi.fn(async (args) => ({
        data: {
          thread_id: args._thread_id,
          thread_status: "accepted",
          message_id: "99999999-9999-4999-8999-999999999992",
          created_at: "2026-12-18T12:05:00Z",
          deduplicated: false,
          echo_trade_id: args._trade_id,
        },
        error: null,
      })),
      callRespondRequestRpc: async () => ({ data: {}, error: null }),
      callMarkThreadReadRpc: async () => ({ data: {}, error: null }),
      callBlockUserRpc: async () => ({ data: {}, error: null }),
      callUnblockUserRpc: async () => ({ data: {}, error: null }),
      callSubmitReportRpc: async () => ({ data: {}, error: null }),
      loadThreadForParticipant: async () => null,
      loadThreadByPair: async () => null,
      listThreadsForUser: async () => [],
      listMessagesForThread: async () => [],
      loadSafeTradeRefs: async (ids) => {
        const m = new Map<string, DmSafeTradeRef>();
        if (ids.includes(tradeAId)) m.set(tradeAId, tradeA);
        if (ids.includes(tradeBId)) m.set(tradeBId, tradeB);
        return m;
      },
      loadReadReceiptSettingsForUsers: async () => new Map([[userA, true], [userB, true]]),
      loadParticipantProfiles: async () =>
        new Map([[userB, { id: userB, handle: "goldhawk", display_name: "Gold Hawk", avatar_url: null }]]),
      checkCanInitiateContact: async () => ({ canStart: true, unavailableCode: null }),
      getOrCreatePrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "everyone",
        read_receipts_enabled: true,
        updated_at: "2026-12-18T00:00:00Z",
      }),
      upsertPrivacySettings: async (uid) => ({
        user_id: uid,
        allow_messages_from: "everyone",
        read_receipts_enabled: true,
        updated_at: "2026-12-18T00:00:00Z",
      }),
      ...overrides,
    };
  }

  it("attaches trade reference for both new conversations and existing conversations while leaving profile-initiated chats unattached", async () => {
    const newDeps = makeDeps();
    const resNew = await dmResolveRecipientThreadWithDeps(
      userA,
      "sess-a",
      { recipientId: userB, tradeId: tradeAId },
      newDeps,
    );
    expect(resNew.ok).toBe(true);
    if (resNew.ok) {
      expect(resNew.existingThreadId).toBeNull();
      expect(resNew.attachedTrade).toEqual(tradeA);
      expect(resNew.attachedTradeUnavailable).toBe(false);
    }

    const startRes = await dmStartOrRequestThreadWithDeps(
      userA,
      "sess-a",
      { recipientId: userB, body: "Asking about your XAUUSD limit", tradeId: tradeAId },
      newDeps,
    );
    expect(startRes.ok).toBe(true);
    expect(newDeps.callStartThreadRpc).toHaveBeenCalledWith(
      expect.objectContaining({ _trade_id: tradeAId }),
    );

    const existingThread: DmThreadRecord = {
      id: threadId,
      participant_low_id: userA,
      participant_high_id: userB,
      initiator_id: userA,
      recipient_id: userB,
      status: "accepted",
      accepted_at: "2026-12-18T12:00:00Z",
      rejected_at: null,
      rejection_cooldown_until: null,
      initial_trade_id: tradeAId,
      last_message_id: null,
      last_message_at: null,
      last_message_sender_id: null,
      low_last_read_at: null,
      high_last_read_at: null,
      created_at: "2026-12-18T12:00:00Z",
      updated_at: "2026-12-18T12:00:00Z",
    };

    const existingDeps = makeDeps({
      loadThreadByPair: async () => existingThread,
      loadThreadForParticipant: async () => existingThread,
    });

    // Resolving existing thread from Trade B returns existingThreadId AND Trade B
    const resExisting = await dmResolveRecipientThreadWithDeps(
      userA,
      "sess-a",
      { recipientId: userB, tradeId: tradeBId },
      existingDeps,
    );
    expect(resExisting.ok).toBe(true);
    if (resExisting.ok) {
      expect(resExisting.existingThreadId).toBe(threadId);
      expect(resExisting.attachedTrade).toEqual(tradeB);
    }

    // Opening existing conversation with ?trade=tradeB attaches Trade B without overwriting thread.initial_trade
    expect(DmThreadContextInput.parse({ threadId, tradeId: tradeBId })).toEqual({
      threadId,
      tradeId: tradeBId,
    });
    const ctxWithTradeB = await dmGetThreadContextWithDeps(
      userA,
      "sess-a",
      { threadId, tradeId: tradeBId },
      existingDeps,
    );
    expect(ctxWithTradeB.ok).toBe(true);
    if (ctxWithTradeB.ok) {
      expect(ctxWithTradeB.thread.initial_trade).toEqual(tradeA);
      expect(ctxWithTradeB.attachedTrade).toEqual(tradeB);
      expect(ctxWithTradeB.attachedTradeUnavailable).toBe(false);
    }

    // Profile-initiated conversation (no tradeId) leaves attachedTrade null
    const ctxProfile = await dmGetThreadContextWithDeps(userA, "sess-a", { threadId }, existingDeps);
    expect(ctxProfile.ok).toBe(true);
    if (ctxProfile.ok) {
      expect(ctxProfile.attachedTrade).toBeNull();
      expect(ctxProfile.attachedTradeUnavailable).toBe(false);
    }

    // Sending inside existing conversation persists Trade B on that individual message
    const sendB = await dmSendMessageWithDeps(
      userA,
      "sess-a",
      { threadId, body: "What about EURUSD H4?", tradeId: tradeBId },
      existingDeps,
    );
    expect(sendB.ok).toBe(true);
    expect(existingDeps.callSendMessageRpc).toHaveBeenCalledWith(
      expect.objectContaining({ _thread_id: threadId, _trade_id: tradeBId }),
    );
  });

  it("supports multiple distinct trade references in one thread, flags deleted/unpublished references safely, and renders both sender/recipient cards with View original setup", async () => {
    const existingThread: DmThreadRecord = {
      id: threadId,
      participant_low_id: userA,
      participant_high_id: userB,
      initiator_id: userA,
      recipient_id: userB,
      status: "accepted",
      accepted_at: "2026-12-18T12:00:00Z",
      rejected_at: null,
      rejection_cooldown_until: null,
      initial_trade_id: tradeAId,
      last_message_id: null,
      last_message_at: null,
      last_message_sender_id: null,
      low_last_read_at: null,
      high_last_read_at: null,
      created_at: "2026-12-18T12:00:00Z",
      updated_at: "2026-12-18T12:00:00Z",
    };

    const deps = makeDeps({
      loadThreadForParticipant: async () => existingThread,
      listMessagesForThread: async () => [
        {
          id: "m3",
          thread_id: threadId,
          sender_id: userB,
          body: "Old deleted post question",
          referenced_trade_id: deletedTradeId,
          created_at: "2026-12-18T12:10:00Z",
        },
        {
          id: "m2",
          thread_id: threadId,
          sender_id: userB,
          body: "Comparing EURUSD swing",
          referenced_trade_id: tradeBId,
          created_at: "2026-12-18T12:05:00Z",
        },
        {
          id: "m1",
          thread_id: threadId,
          sender_id: userA,
          body: "First XAUUSD setup",
          referenced_trade_id: tradeAId,
          created_at: "2026-12-18T12:00:00Z",
        },
      ],
    });

    const msgList = await dmListMessagesCursorWithDeps(userA, "sess-a", { threadId }, deps);
    expect(msgList.ok).toBe(true);
    if (!msgList.ok) throw new Error("Expected ok");

    expect(msgList.messages[0].referenced_trade).toBeNull();
    expect(msgList.messages[0].referenced_trade_id).toBeNull();
    expect(msgList.messages[0].referenced_trade_unavailable).toBe(true);
    expect(msgList.messages[1].referenced_trade).toEqual(tradeB);
    expect(msgList.messages[2].referenced_trade).toEqual(tradeA);

    const threadHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled={true}
        isAuthenticated={true}
        userId={userA}
        isNewCompose={false}
        thread={{
          ...existingThread,
          initial_trade: tradeA,
          other_participant: { id: userB, handle: "goldhawk", display_name: "Gold Hawk", avatar_url: null },
          is_unread: false,
          self_last_read_at: null,
          other_participant_last_read_at: null,
          latest_message_preview: null,
        }}
        attachedTrade={tradeB}
        attachedTradeUnavailable={false}
        onClearAttachedTrade={vi.fn()}
        messagesNewestFirst={msgList.messages as DmMessageRecord[]}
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

    // Renders both Trade A (sender bubble) and Trade B (recipient bubble + composer preview), plus unavailable state
    expect(threadHtml).toContain("XAUUSD");
    expect(threadHtml).toContain("BUY LIMIT");
    expect(threadHtml).toContain("EURUSD");
    expect(threadHtml).toContain("Swing");
    expect(threadHtml).toContain("View original setup");
    expect(threadHtml).toContain(`/?trade=${tradeAId}`);
    expect(threadHtml).toContain(`/?trade=${tradeBId}`);
    expect(threadHtml).toContain("Remove referenced trade");
    expect(threadHtml).toContain("Referenced setup unavailable");
    expect(threadHtml).toContain("h-[100dvh]");
    expect(threadHtml).toContain("overflow-x-hidden");
  });

  it("never exposes locked premium prices/screenshots, preserves reference across failed retries, and keeps push payloads generic", () => {
    // Locked trade projection excludes entry/sl/tp/notes/screenshots
    const projected = toSafeDmTradeRef({
      id: tradeAId,
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Single",
      status: "OPEN",
      direction: "BUY",
      created_at: "2026-12-18T10:00:00Z",
      shared: true,
      unpublished_at: null,
      ...({ entry: 2650, sl: 2640, tp: 2680, image_url: "secret/path.png" } as Record<string, unknown>),
    } as Parameters<typeof toSafeDmTradeRef>[0]);
    expect(projected).toEqual({
      id: tradeAId,
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Single",
      status: "OPEN",
      direction: "BUY",
      created_at: "2026-12-18T10:00:00Z",
    });
    expect(JSON.stringify(projected)).not.toContain("2650");
    expect(JSON.stringify(projected)).not.toContain("secret/path.png");

    // Failed retry preserves referenced_trade_id & card
    let q: DmOptimisticMessage[] = [];
    q = enqueueOptimisticMessage(q, {
      id: "local:c1",
      clientMsgId: "c1",
      sender_id: userA,
      body: "Retry me with trade ref",
      referenced_trade_id: tradeBId,
      referenced_trade: tradeB,
      created_at: "2026-12-18T12:15:00Z",
    });
    q = markOptimisticMessageFailed(q, "c1", "network_timeout");
    expect(q[0].referenced_trade_id).toBe(tradeBId);
    q = markOptimisticMessageRetrying(q, "c1");
    expect(q[0].referenced_trade_id).toBe(tradeBId);
    expect(q[0].referenced_trade).toEqual(tradeB);
    const tl = buildOrderedConversationTimeline([], q);
    expect(tl[0].referenced_trade_id).toBe(tradeBId);
    expect(tl[0].referenced_trade).toEqual(tradeB);
    q = resolveOptimisticMessageSent(q, "c1", "srv-1", "2026-12-18T12:15:05Z");
    expect(q[0].deliveryState).toBe("sent");

    // Generic push notification payload omits trade pair/content
    const pushPayload = buildDmPushPayload(threadId);
    expect(JSON.stringify(pushPayload)).not.toContain("XAUUSD");
    expect(JSON.stringify(pushPayload)).not.toContain(tradeAId);
    expect(pushPayload.url).toBe(`/messages/${threadId}`);

    // Exact-post deep link places focused trade first on Feed
    const ordered = orderFeedWithFocusedTrade(
      [{ id: "other-1" } as FeedTrade, { id: tradeBId } as FeedTrade],
      { id: tradeBId } as FeedTrade,
      tradeBId,
    );
    expect(ordered[0].id).toBe(tradeBId);

    // Ensure routes wire Trade B for existing conversations and u.$handle passes isShared on trade posts
    const routeSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/messages_.$threadId.tsx"),
      "utf8",
    );
    expect(routeSrc).toContain("useDmThreadContext(");
    expect(routeSrc).toContain("!isNewCompose ? tradeIdParam : undefined");
    expect(routeSrc).toContain("const tradeRefId = attachedTrade?.id ?? null");
    expect(routeSrc).toContain("clearAttachedTradeDraft()");

    const profileRouteSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/u.$handle.tsx"),
      "utf8",
    );
    expect(profileRouteSrc).toContain("isShared");

    const refCardHtml = renderToStaticMarkup(<MessageTradeRefCard trade={tradeA} />);
    expect(refCardHtml).toContain("View original setup");
    expect(refCardHtml).toContain("Dec 17, 2026");
  });
});
