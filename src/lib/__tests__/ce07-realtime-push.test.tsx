import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}));

import {
  attachDmThreadRealtimeSubscription,
  buildOrderedConversationTimeline,
  enqueueOptimisticMessage,
  mergeRealtimeMessageIntoPages,
  parseRealtimeDmMessage,
  resolveOptimisticMessageSent,
  type DmMessagesInfiniteCache,
  type DmRealtimeChannelLike,
  type DmRealtimeClientLike,
  type DmRealtimeConnectionState,
} from "@/lib/dm-client";
import {
  DM_PUSH_BODY,
  DM_PUSH_TITLE,
  buildDmPushPayload,
  dispatchDmPushNotificationWithDeps,
} from "@/lib/dm-push.server";
import {
  dmSendMessageWithDeps,
  dmStartOrRequestThreadWithDeps,
  dmUpdatePrivacySettingsWithDeps,
  type DmServerDeps,
} from "@/lib/dm.server";
import { buildFcmV1Message, redactPrivatePushPayload } from "@/lib/native-push.server";
import { extractNativeNotificationDestination } from "@/lib/native-push";
import { parseNotificationDestination } from "@/lib/notification-links";
import { DmPrivacySettingsCard } from "@/components/DmPrivacySettingsCard";

const THREAD_A = "11111111-1111-4111-8111-111111111111";
const THREAD_B = "22222222-2222-4222-8222-222222222222";
const USER_ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MSG_1 = "33333333-3333-4333-8333-333333333333";
const MSG_2 = "44444444-4444-4444-8444-444444444444";
const CLIENT_MSG_1 = "55555555-5555-4555-8555-555555555555";
const TRADE_1 = "66666666-6666-4666-8666-666666666666";

function createFakeRealtimeClient() {
  const handlers: {
    insertCb?: (payload: { new?: unknown }) => void;
    statusCb?: (status: string) => void;
  } = {};
  const filters: Array<Record<string, unknown>> = [];
  const channelNames: string[] = [];
  const removeChannel = vi.fn();

  const client: DmRealtimeClientLike = {
    channel: vi.fn((name: string) => {
      channelNames.push(name);
      const ch: DmRealtimeChannelLike = {
        on: vi.fn((_type, filter, cb) => {
          filters.push(filter);
          handlers.insertCb = cb;
          return ch;
        }),
        subscribe: vi.fn((cb) => {
          handlers.statusCb = cb;
          cb?.("SUBSCRIBED");
          return ch;
        }),
      };
      return ch;
    }),
    removeChannel,
  };

  return { client, handlers, filters, channelNames, removeChannel };
}

describe("CE-07 Realtime Messaging & Push Notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Realtime parsing, deduplication & optimistic reconciliation", () => {
    it("parses valid thread-scoped INSERT rows and rejects mismatched/malformed payloads", () => {
      const valid = parseRealtimeDmMessage(
        {
          id: MSG_1,
          thread_id: THREAD_A,
          sender_id: USER_BOB,
          body: "Wait for NY open before entering.",
          referenced_trade_id: TRADE_1,
          client_msg_id: CLIENT_MSG_1,
          created_at: "2026-12-17T05:10:00Z",
        },
        THREAD_A,
      );
      expect(valid).toMatchObject({
        id: MSG_1,
        thread_id: THREAD_A,
        sender_id: USER_BOB,
        body: "Wait for NY open before entering.",
        referenced_trade_id: TRADE_1,
        referenced_trade: null,
        client_msg_id: CLIENT_MSG_1,
      });

      expect(
        parseRealtimeDmMessage(
          {
            id: MSG_1,
            thread_id: THREAD_B,
            sender_id: USER_BOB,
            body: "Wrong thread",
            created_at: "2026-12-17T05:10:00Z",
          },
          THREAD_A,
        ),
      ).toBeNull();

      expect(
        parseRealtimeDmMessage(
          {
            id: "not-a-uuid",
            thread_id: THREAD_A,
            sender_id: USER_BOB,
            body: "hello",
            created_at: "2026-12-17T05:10:00Z",
          },
          THREAD_A,
        ),
      ).toBeNull();
      expect(
        parseRealtimeDmMessage(
          {
            id: MSG_1,
            thread_id: THREAD_A,
            sender_id: USER_BOB,
            body: "   ",
            created_at: "2026-12-17T05:10:00Z",
          },
          THREAD_A,
        ),
      ).toBeNull();
    });

    it("deduplicates Realtime inserts across pages and reconciles optimistic outbox without duplicates", () => {
      const existing: DmMessagesInfiniteCache = {
        pages: [
          {
            ok: true,
            messages: [
              {
                id: MSG_1,
                thread_id: THREAD_A,
                sender_id: USER_BOB,
                body: "First message",
                referenced_trade_id: null,
                created_at: "2026-12-17T05:00:00Z",
              },
            ],
            nextCursor: null,
          },
        ],
        pageParams: [undefined],
      };

      const deduped = mergeRealtimeMessageIntoPages(existing, {
        id: MSG_1,
        thread_id: THREAD_A,
        sender_id: USER_BOB,
        body: "First message",
        referenced_trade_id: null,
        created_at: "2026-12-17T05:00:00Z",
      });
      expect(deduped).toBe(existing);

      let outbox = enqueueOptimisticMessage([], {
        id: `pending:${CLIENT_MSG_1}`,
        clientMsgId: CLIENT_MSG_1,
        sender_id: USER_ALICE,
        body: "Confirmed entry!",
        referenced_trade_id: null,
        created_at: "2026-12-17T05:01:00Z",
      });

      const withSecond = mergeRealtimeMessageIntoPages(existing, {
        id: MSG_2,
        thread_id: THREAD_A,
        sender_id: USER_ALICE,
        body: "Confirmed entry!",
        referenced_trade_id: null,
        created_at: "2026-12-17T05:01:01Z",
      });
      outbox = resolveOptimisticMessageSent(outbox, CLIENT_MSG_1, MSG_2, "2026-12-17T05:01:01Z");

      const timeline = buildOrderedConversationTimeline(withSecond.pages[0].messages!, outbox);
      expect(timeline).toHaveLength(2);
      expect(timeline.map((m) => m.id)).toEqual([MSG_1, MSG_2]);
    });
  });

  describe("Thread-scoped Realtime lifecycle, reconnect catch-up & teardown", () => {
    it("does not subscribe when gate is disabled, unauthenticated, compose mode, or blocked", () => {
      const fake = createFakeRealtimeClient();
      const states: DmRealtimeConnectionState[] = [];

      for (const scenario of [
        { threadId: THREAD_A, userId: USER_ALICE, enabled: false, canReceiveRealtime: true },
        { threadId: "new", userId: USER_ALICE, enabled: true, canReceiveRealtime: true },
        { threadId: THREAD_A, userId: USER_ALICE, enabled: true, canReceiveRealtime: false },
        { threadId: THREAD_A, userId: undefined, enabled: true, canReceiveRealtime: true },
      ]) {
        const stop = attachDmThreadRealtimeSubscription({
          ...scenario,
          onIncomingMessage: vi.fn(),
          onReconnectSync: vi.fn(),
          onStateChange: (s) => states.push(s),
          clientOverride: fake.client,
        });
        stop();
      }

      expect(fake.client.channel).not.toHaveBeenCalled();
      expect(states.every((s) => s === "idle")).toBe(true);
    });

    it("subscribes to exact thread topic, triggers catch-up on reconnect, and tears down cleanly", () => {
      const fake = createFakeRealtimeClient();
      const onIncoming = vi.fn();
      const onReconnect = vi.fn();
      const states: DmRealtimeConnectionState[] = [];

      const stopA = attachDmThreadRealtimeSubscription({
        threadId: THREAD_A,
        userId: USER_ALICE,
        enabled: true,
        canReceiveRealtime: true,
        onIncomingMessage: onIncoming,
        onReconnectSync: onReconnect,
        onStateChange: (s) => states.push(s),
        clientOverride: fake.client,
      });

      expect(fake.channelNames).toEqual([`dm-thread:${THREAD_A}`]);
      expect(fake.filters).toEqual([
        {
          event: "INSERT",
          schema: "public",
          table: "dm_messages",
          filter: `thread_id=eq.${THREAD_A}`,
        },
      ]);
      expect(states.at(-1)).toBe("subscribed");

      fake.handlers.insertCb?.({
        new: {
          id: MSG_1,
          thread_id: THREAD_A,
          sender_id: USER_BOB,
          body: "London high swept",
          created_at: "2026-12-17T05:12:00Z",
        },
      });
      fake.handlers.insertCb?.({
        new: {
          id: MSG_2,
          thread_id: THREAD_B,
          sender_id: USER_BOB,
          body: "Other thread leak attempt",
          created_at: "2026-12-17T05:12:01Z",
        },
      });
      expect(onIncoming).toHaveBeenCalledTimes(1);

      fake.handlers.statusCb?.("CHANNEL_ERROR");
      expect(states.at(-1)).toBe("reconnecting");
      fake.handlers.statusCb?.("SUBSCRIBED");
      expect(states.at(-1)).toBe("subscribed");
      expect(onReconnect).toHaveBeenCalledTimes(1);

      stopA();
      expect(fake.removeChannel).toHaveBeenCalledTimes(1);
      expect(states.at(-1)).toBe("idle");
      fake.handlers.insertCb?.({
        new: {
          id: MSG_2,
          thread_id: THREAD_A,
          sender_id: USER_BOB,
          body: "Late post-unmount event",
          created_at: "2026-12-17T05:12:02Z",
        },
      });
      expect(onIncoming).toHaveBeenCalledTimes(1);
    });
  });

  describe("Private message push notification coordination & generic privacy copy", () => {
    it("produces strictly generic lock-screen payloads with zero message text or trade data", () => {
      const payload = buildDmPushPayload(THREAD_A);
      expect(payload).toEqual({
        title: DM_PUSH_TITLE,
        body: DM_PUSH_BODY,
        url: `/messages/${THREAD_A}`,
        tag: `dm-${THREAD_A}`,
        isPrivateMessage: true,
        ttlSeconds: 86_400,
        urgency: "high",
      });

      const redacted = redactPrivatePushPayload({
        title: "Sensitive handle",
        body: "Secret entry 2645 SL 2639 XAUUSD",
        url: `/messages/${THREAD_A}`,
        tag: `dm-${THREAD_A}`,
        isPrivateMessage: true,
      });
      expect(redacted.title).toBe("NjikoTrade");
      expect(redacted.body).toBe("You have a new private message. Open NjikoTrade to view.");
      expect(redacted.body).not.toContain("2645");
      expect(redacted.body).not.toContain("XAUUSD");

      const fcm = buildFcmV1Message({ token: "fcm-token-123", payload });
      const msg = fcm.message as Record<string, unknown>;
      expect(msg.notification).toEqual({
        title: "NjikoTrade",
        body: "You have a new private message. Open NjikoTrade to view.",
      });
      expect(msg.data).toEqual({
        url: `/messages/${THREAD_A}`,
        tag: `dm-${THREAD_A}`,
        channelId: "njikotrade_alerts_v2",
      });
    });

    it("notifies only eligible recipients, suppresses duplicates/cooldown/opt-out/self, and isolates push failures", async () => {
      const sendPushToUser = vi.fn().mockResolvedValue({
        sent: 1,
        failed: 0,
        permanentFailed: 0,
        transientFailed: 0,
        authFailed: 0,
        gonePruned: 0,
      });

      const okRes = await dispatchDmPushNotificationWithDeps(
        { threadId: THREAD_A, messageId: MSG_1, senderId: USER_ALICE },
        {
          claimPushSlot: vi.fn().mockResolvedValue({
            should_notify: true,
            recipient_id: USER_BOB,
            thread_id: THREAD_A,
            message_id: MSG_1,
          }),
          sendPushToUser,
        },
      );
      expect(okRes.dispatched).toBe(true);
      expect(okRes.recipientId).toBe(USER_BOB);
      expect(sendPushToUser).toHaveBeenCalledWith(USER_BOB, buildDmPushPayload(THREAD_A, MSG_1));

      const claimSpy = vi.fn();
      const dupRes = await dispatchDmPushNotificationWithDeps(
        { threadId: THREAD_A, messageId: MSG_1, senderId: USER_ALICE, deduplicated: true },
        { claimPushSlot: claimSpy, sendPushToUser },
      );
      expect(dupRes).toEqual({ dispatched: false, skippedReason: "deduplicated" });
      expect(claimSpy).not.toHaveBeenCalled();

      for (const reason of ["notifications_disabled", "blocked", "cooldown_active"]) {
        const res = await dispatchDmPushNotificationWithDeps(
          { threadId: THREAD_A, messageId: MSG_2, senderId: USER_ALICE },
          {
            claimPushSlot: vi.fn().mockResolvedValue({ should_notify: false, reason }),
            sendPushToUser,
          },
        );
        expect(res.dispatched).toBe(false);
        expect(res.skippedReason).toBe(reason);
      }

      const selfRes = await dispatchDmPushNotificationWithDeps(
        { threadId: THREAD_A, messageId: MSG_2, senderId: USER_ALICE },
        {
          claimPushSlot: vi.fn().mockResolvedValue({
            should_notify: true,
            recipient_id: USER_ALICE,
          }),
          sendPushToUser,
        },
      );
      expect(selfRes).toEqual({ dispatched: false, skippedReason: "self_recipient" });

      const failRes = await dispatchDmPushNotificationWithDeps(
        { threadId: THREAD_A, messageId: MSG_2, senderId: USER_ALICE },
        {
          claimPushSlot: vi.fn().mockResolvedValue({
            should_notify: true,
            recipient_id: USER_BOB,
            thread_id: THREAD_A,
          }),
          sendPushToUser: vi.fn().mockRejectedValue(new Error("push_not_configured")),
        },
      );
      expect(failRes.dispatched).toBe(false);
      expect(failRes.error).toBe("push_not_configured");
    });

    it("persists messages even when post-commit push fails and updates notification preference", async () => {
      const notifySpy = vi.fn().mockRejectedValue(new Error("fcm_down"));
      const upsertSpy = vi.fn(async (_uid, patch) => ({
        user_id: USER_ALICE,
        allow_messages_from: patch.allow_messages_from ?? "followers",
        read_receipts_enabled: patch.read_receipts_enabled ?? true,
        message_notifications_enabled: patch.message_notifications_enabled ?? true,
        updated_at: "2026-12-17T05:15:00Z",
      }));

      const deps = {
        isFeatureEnabled: () => true,
        verifyAccess: vi.fn().mockResolvedValue({ error: null }),
        callStartThreadRpc: vi.fn().mockResolvedValue({
          data: { thread_id: THREAD_A, message_id: MSG_1, deduplicated: false },
          error: null,
        }),
        callSendMessageRpc: vi.fn().mockResolvedValue({
          data: { thread_id: THREAD_A, message_id: MSG_2, deduplicated: false },
          error: null,
        }),
        callRespondRequestRpc: vi.fn(),
        callMarkReadRpc: vi.fn(),
        callBlockUserRpc: vi.fn(),
        callUnblockUserRpc: vi.fn(),
        callSubmitReportRpc: vi.fn(),
        getUnreadSummary: vi.fn(),
        listThreadsCursor: vi.fn(),
        listMessagesCursor: vi.fn(),
        getThreadContext: vi.fn(),
        resolveRecipientThread: vi.fn(),
        getOrCreatePrivacySettings: vi.fn(),
        upsertPrivacySettings: upsertSpy,
        notifyNewMessage: notifySpy,
      } as unknown as DmServerDeps;

      const startOut = await dmStartOrRequestThreadWithDeps(
        USER_ALICE,
        "sess-1",
        { recipientId: USER_BOB, body: "Hello!", clientMsgId: CLIENT_MSG_1 },
        deps,
      );
      expect(startOut.ok).toBe(true);
      expect(notifySpy).toHaveBeenCalledTimes(1);

      const sendOut = await dmSendMessageWithDeps(
        USER_ALICE,
        "sess-1",
        { threadId: THREAD_A, body: "Follow up", clientMsgId: CLIENT_MSG_1 },
        deps,
      );
      expect(sendOut.ok).toBe(true);
      expect(notifySpy).toHaveBeenCalledTimes(2);

      const prefOut = await dmUpdatePrivacySettingsWithDeps(
        USER_ALICE,
        "sess-1",
        { message_notifications_enabled: false },
        deps,
      );
      expect(prefOut.ok).toBe(true);
      if (prefOut.ok) {
        expect(prefOut.settings.message_notifications_enabled).toBe(false);
      }
      expect(upsertSpy).toHaveBeenCalledWith(USER_ALICE, {
        message_notifications_enabled: false,
      });
    });
  });

  describe("Deep linking & notification preference UI", () => {
    it("validates /messages/$threadId links safely and rejects malformed or external URLs", () => {
      expect(parseNotificationDestination(`/messages/${THREAD_A}`)).toEqual({
        to: `/messages/${THREAD_A}`,
        href: `/messages/${THREAD_A}`,
      });
      expect(parseNotificationDestination("/messages")).toEqual({
        to: "/messages",
        href: "/messages",
      });
      expect(parseNotificationDestination("/messages/not-a-valid-uuid")).toEqual({
        to: "/messages",
        href: "/messages",
      });
      expect(parseNotificationDestination(`/messages/${THREAD_A}/extra`)).toEqual({
        to: "/messages",
        href: "/messages",
      });
      expect(parseNotificationDestination("https://evil.example/messages/123")).toEqual({
        to: "/",
        href: "/",
      });
      expect(parseNotificationDestination("//evil.example/messages")).toEqual({
        to: "/",
        href: "/",
      });

      const tapped = extractNativeNotificationDestination({
        notification: { data: { url: `/messages/${THREAD_A}` } },
      });
      expect(tapped).toEqual({
        to: `/messages/${THREAD_A}`,
        href: `/messages/${THREAD_A}`,
      });
    });

    it("renders the dedicated private message push notification preference toggle cleanly", () => {
      const html = renderToStaticMarkup(
        <DmPrivacySettingsCard
          allowMessagesFrom="followers"
          readReceiptsEnabled={true}
          messageNotificationsEnabled={true}
          onChangeMode={vi.fn()}
          onToggleReadReceipts={vi.fn()}
          onToggleMessageNotifications={vi.fn()}
        />,
      );

      expect(html).toContain("Private message push alerts");
      expect(html).toContain("Toggle private message push notifications");
      expect(html).toContain("Alerts never show message text or private trade details");
    });
  });
});
