import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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
  buildDmPushPayload,
  dispatchDmPushNotificationWithDeps,
  dispatchDueDmPushNotificationsWithDeps,
  DM_PUSH_TTL_SECONDS,
} from "@/lib/dm-push.server";
import {
  dmGetThreadContextWithDeps,
  dmListThreadsCursorWithDeps,
  dmResolveRecipientThreadWithDeps,
  type DmServerDeps,
  type DmThreadRecord,
} from "@/lib/dm.server";
import { buildFcmV1Message, dispatchFcmDevices, type NativePushDeviceRow } from "@/lib/native-push.server";
import { applyEndpointRetryFilter, dispatchPushSubscriptions } from "@/lib/push.server";
import { handlePushDispatchRequest } from "@/lib/push-dispatch.server";
import { DmInboxView } from "@/components/DmInboxView";
import { DmThreadView } from "@/components/DmThreadView";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: any) => (
    <a href={typeof to === "string" ? to : "#"} {...rest}>
      {children}
    </a>
  ),
}));

const THREAD_1 = "11111111-1111-4111-8111-111111111111";
const MSG_1 = "33333333-3333-4333-8333-333333333333";
const MSG_2 = "44444444-4444-4444-8444-444444444444";
const USER_ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("CE-09 Background Notification Reliability & Blocking Privacy", () => {
  it("builds Android FCM v1 DM payloads without FCM_PLUGIN_ACTIVITY, sound:'default', or forced PUBLIC visibility", () => {
    const payload = buildDmPushPayload(THREAD_1, MSG_1);
    expect(payload.ttlSeconds).toBe(DM_PUSH_TTL_SECONDS);
    expect(payload.tag).toBe(`dm-${THREAD_1}-${MSG_1}`);
    expect(payload.urgency).toBe("high");

    const fcm = buildFcmV1Message({
      token: "fcm_token_test_1",
      payload,
    }) as {
      message: {
        notification: { title: string; body: string };
        data: { url: string; tag: string; channelId: string };
        android: {
          priority: string;
          ttl: string;
          notification: {
            channel_id: string;
            sound?: string;
            click_action?: string;
            visibility?: string;
            default_sound: boolean;
            default_vibrate_timings: boolean;
            notification_priority: string;
            tag: string;
          };
        };
        apns: { headers: Record<string, string> };
      };
    };

    expect(fcm.message.notification.title).toBe("NjikoTrade");
    expect(fcm.message.notification.body).toBe(
      "You have a new private message. Open NjikoTrade to view.",
    );
    expect(fcm.message.data).toEqual({
      url: `/messages/${THREAD_1}`,
      tag: `dm-${THREAD_1}-${MSG_1}`,
      channelId: "njikotrade_alerts_v2",
    });
    expect(fcm.message.android.priority).toBe("HIGH");
    expect(fcm.message.android.ttl).toBe("86400s");
    expect(fcm.message.android.notification).toEqual({
      channel_id: "njikotrade_alerts_v2",
      default_sound: true,
      default_vibrate_timings: true,
      notification_priority: "PRIORITY_HIGH",
      tag: `dm-${THREAD_1}-${MSG_1}`,
    });
    expect(fcm.message.android.notification.sound).toBeUndefined();
    expect(fcm.message.android.notification.click_action).toBeUndefined();
    expect(fcm.message.android.notification.visibility).toBeUndefined();
    expect(fcm.message.apns.headers).toEqual({
      "apns-push-type": "alert",
      "apns-priority": "10",
    });

    const payload2 = buildDmPushPayload(THREAD_1, MSG_2);
    expect(payload2.tag).toBe(`dm-${THREAD_1}-${MSG_2}`);
    expect(payload2.tag).not.toBe(payload.tag);

    // Explicit TTL override on an unrelated marketing/reminder notification must NOT trigger DM priority or APNs alert headers
    const marketingWithTtl = buildFcmV1Message({
      token: "fcm_token_test_1",
      payload: {
        title: "Product Update",
        body: "Weekly summary available.",
        tag: "campaign-weekly-1",
        url: "/profile",
        ttlSeconds: 7_200,
      },
    }) as {
      message: {
        android: { priority: string; ttl: string; notification: { notification_priority?: string } };
        apns: { headers?: Record<string, string> };
      };
    };
    expect(marketingWithTtl.message.android.priority).toBe("NORMAL");
    expect(marketingWithTtl.message.android.ttl).toBe("7200s");
    expect(marketingWithTtl.message.android.notification.notification_priority).toBeUndefined();
    expect(marketingWithTtl.message.apns.headers).toBeUndefined();

    // Unrelated trade reminder preserves policy without forced 24h TTL or DM notification_priority
    const reminder = buildFcmV1Message({
      token: "fcm_token_test_1",
      payload: {
        title: "Check Back XAUUSD",
        body: "Setup timer hit.",
        tag: "scan-alert-1",
        url: "/scan",
      },
    }) as {
      message: {
        android: { priority: string; ttl?: string; notification: { notification_priority?: string } };
        apns: { headers?: Record<string, string> };
      };
    };
    expect(reminder.message.android.priority).toBe("HIGH");
    expect(reminder.message.android.ttl).toBeUndefined();
    expect(reminder.message.android.notification.notification_priority).toBeUndefined();
    expect(reminder.message.apns.headers).toBeUndefined();
  });

  it("hardens push-sw.js with icon pre-caching, fallback showNotification inside waitUntil, and iOS navigation fallback", () => {
    const swPath = path.resolve(process.cwd(), "public/push-sw.js");
    const swCode = fs.readFileSync(swPath, "utf8");

    const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
    const clientFocused: string[] = [];
    const clientMessages: unknown[] = [];
    const openedWindows: string[] = [];
    const waitUntilPromises: Array<Promise<unknown>> = [];
    const listeners = new Map<string, (ev: any) => void>();

    let firstShowShouldFail = true;
    const fakeSelf: Record<string, unknown> = {
      location: { origin: "https://njikotrade.com" },
      skipWaiting: vi.fn().mockResolvedValue(undefined),
      caches: {
        open: vi.fn().mockResolvedValue({
          add: vi.fn().mockResolvedValue(undefined),
        }),
      },
      clients: {
        claim: vi.fn().mockResolvedValue(undefined),
        matchAll: vi.fn().mockResolvedValue([
          {
            focus: vi.fn(async () => {
              clientFocused.push("focused");
            }),
            navigate: vi.fn(async () => {
              throw new Error("frozen_ios_tab");
            }),
            postMessage: vi.fn((msg: unknown) => {
              clientMessages.push(msg);
            }),
          },
        ]),
        openWindow: vi.fn(async (url: string) => {
          openedWindows.push(url);
        }),
      },
      registration: {
        showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
          if (firstShowShouldFail) {
            firstShowShouldFail = false;
            throw new Error("ios_icon_timeout");
          }
          shown.push({ title, options });
        }),
      },
      addEventListener: (name: string, cb: (ev: any) => void) => {
        listeners.set(name, cb);
      },
    };
    fakeSelf.self = fakeSelf;

    vm.runInNewContext(swCode, {
      ...fakeSelf,
      caches: fakeSelf.caches,
      URL,
    });

    const pushHandler = listeners.get("push");
    expect(pushHandler).toBeTypeOf("function");

    pushHandler!({
      data: {
        json: () => ({
          title: "NjikoTrade",
          body: "You have a new private message. Open NjikoTrade to view.",
          url: `/messages/${THREAD_1}`,
          tag: `dm-${THREAD_1}-${MSG_1}`,
        }),
      },
      waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p),
    });

    const clickHandler = listeners.get("notificationclick");
    expect(clickHandler).toBeTypeOf("function");
    clickHandler!({
      notification: {
        close: vi.fn(),
        data: { url: `/messages/${THREAD_1}` },
      },
      waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p),
    });

    return Promise.all(waitUntilPromises).then(() => {
      expect(shown).toHaveLength(1);
      expect(shown[0].title).toBe("NjikoTrade");
      expect(shown[0].options.body).toBe(
        "You have a new private message. Open NjikoTrade to view.",
      );
      expect(shown[0].options.data).toEqual({ url: `/messages/${THREAD_1}` });
      expect(clientFocused).toEqual(["focused"]);
      expect(clientMessages).toEqual([{ type: "NJIKO_NAVIGATE", url: `/messages/${THREAD_1}` }]);
      expect(openedWindows).toEqual([]);
    });
  });

  it("finalizes partial multi-device delivery and transient failures accurately without hiding failed endpoints", async () => {
    const finalizeSpy = vi.fn().mockResolvedValue({ ok: true });
    const partialRes = await dispatchDmPushNotificationWithDeps(
      { threadId: THREAD_1, messageId: MSG_1, senderId: USER_ALICE },
      {
        claimPushSlot: vi.fn().mockResolvedValue({
          should_notify: true,
          claim_id: "claim-1",
          recipient_id: USER_BOB,
          thread_id: THREAD_1,
          message_id: MSG_1,
        }),
        finalizePushDispatch: finalizeSpy,
        sendPushToUser: vi.fn().mockResolvedValue({
          sent: 1,
          failed: 1,
          permanentFailed: 0,
          transientFailed: 1,
          authFailed: 0,
          gonePruned: 0,
          lastError: "fcm_http_503",
        }),
      },
    );

    expect(partialRes.dispatched).toBe(true);
    expect(partialRes.providerAccepted).toBe(true);
    expect(partialRes.partialFailure).toBe(true);
    expect(finalizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        _recipient_id: USER_BOB,
        _thread_id: THREAD_1,
        _claim_id: "claim-1",
        _accepted_count: 1,
        _transient_failed_count: 1,
        _permanent_failed_count: 0,
        _last_error: "fcm_http_503",
        _cooldown_seconds: 60,
      }),
    );

    // Retry targets ONLY failed/unresolved endpoint IDs and excludes already-accepted endpoints
    const devA = "dev-1111";
    const devB = "dev-2222";
    const filteredRetry = applyEndpointRetryFilter(
      [{ id: devA }, { id: devB }],
      [devB],
      [devA],
    );
    expect(filteredRetry.map((d) => d.id)).toEqual([devB]);

    const retrySendPush = vi.fn().mockResolvedValue({
      sent: 1,
      failed: 0,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: 0,
      gonePruned: 0,
      acceptedWebIds: [devB],
    });
    const retryRun = await dispatchDueDmPushNotificationsWithDeps({
      claimDueDispatches: vi.fn().mockResolvedValue({
        claims: [
          {
            claim_id: "claim-retry-only",
            recipient_id: USER_BOB,
            thread_id: THREAD_1,
            message_id: MSG_1,
            sender_id: USER_ALICE,
            is_retry: true,
            retry_count: 1,
            target_native_device_ids: [],
            target_web_sub_ids: [devB],
            exclude_native_device_ids: [devA],
            exclude_web_sub_ids: [],
          },
        ],
        cancelled: 0,
        expired: 0,
        abandonedRecovered: 0,
      }),
      finalizePushDispatch: vi.fn().mockResolvedValue({ ok: true }),
      sendPushToUser: retrySendPush,
    });
    expect(retryRun.providerAccepted).toBe(1);
    expect(retrySendPush).toHaveBeenCalledWith(
      USER_BOB,
      buildDmPushPayload(THREAD_1, MSG_1),
      {
        targetNativeDeviceIds: [],
        targetWebSubIds: [devB],
        excludeNativeDeviceIds: [devA],
        excludeWebSubIds: [],
      },
    );
  });

  it("processes deferred due dispatches on cron while isolating trade reminders and skipping self recipients", async () => {
    const dueFinalize = vi.fn().mockResolvedValue({ ok: true });
    const sendPush = vi.fn().mockResolvedValue({
      sent: 1,
      failed: 0,
      permanentFailed: 0,
      transientFailed: 0,
      authFailed: 0,
      gonePruned: 0,
    });

    const summary = await dispatchDueDmPushNotificationsWithDeps({
      claimDueDispatches: vi.fn().mockResolvedValue({
        claims: [
          {
            claim_id: "claim-due-1",
            recipient_id: USER_BOB,
            thread_id: THREAD_1,
            message_id: MSG_2,
            sender_id: USER_ALICE,
            recovered_from_abandoned: true,
          },
          {
            claim_id: "claim-self-ignore",
            recipient_id: USER_ALICE,
            thread_id: THREAD_1,
            message_id: MSG_1,
            sender_id: USER_ALICE,
          },
        ],
        cancelled: 1,
        expired: 2,
        abandonedRecovered: 1,
      }),
      finalizePushDispatch: dueFinalize,
      sendPushToUser: sendPush,
    });

    expect(summary).toEqual({
      claimed: 2,
      providerAccepted: 1,
      partialFailures: 0,
      transientFailed: 0,
      permanentFailed: 0,
      cancelled: 1,
      expired: 2,
      abandonedRecovered: 1,
    });
    expect(sendPush).toHaveBeenCalledTimes(1);
    expect(sendPush).toHaveBeenCalledWith(USER_BOB, buildDmPushPayload(THREAD_1, MSG_2));

    const resp = await handlePushDispatchRequest(
      new Request("https://njikotrade.com/api/public/push/dispatch?scope=reminders", {
        method: "POST",
        headers: { "x-dispatch-secret": "test-secret" },
      }),
      {
        expectedSecret: () => "test-secret",
        dispatchDueScanAlerts: vi.fn().mockResolvedValue({
          claimed: 1,
          delivered: 1,
          sentRows: 1,
          cancelledRows: 0,
          failedRows: 0,
        }),
        dispatchDueCommunityOutcomeReminders: vi.fn().mockResolvedValue({
          claimed: 0,
          delivered: 0,
          sentRows: 0,
          cancelledRows: 0,
          failedRows: 0,
        }),
        dispatchDueDmPushes: vi.fn().mockRejectedValue(new Error("dm_cron_isolated_failure")),
      },
    );
    expect(resp.status).toBe(200);
    const json = (await resp.json()) as { alerts: { delivered: number } };
    expect(json.alerts.delivered).toBe(1);
  });

  it("records Web Push failure telemetry without deleting transient failures and prunes only 404/410", async () => {
    const pruned: string[] = [];
    let telemetryResult: { succeededIds: string[]; failures: Array<{ id: string; errorCode: string }> } | null = null;

    const summary = await dispatchPushSubscriptions(
      [
        { id: "sub-ok", endpoint: "https://web.push.apple.com/ok", p256dh: "k", auth: "a" },
        { id: "sub-503", endpoint: "https://web.push.apple.com/busy", p256dh: "k", auth: "a" },
        { id: "sub-410", endpoint: "https://web.push.apple.com/gone", p256dh: "k", auth: "a" },
      ],
      { title: "NjikoTrade", body: "Msg", url: `/messages/${THREAD_1}`, isPrivateMessage: true },
      async (row) => {
        if (row.id === "sub-ok") return { ok: true, status: 201 };
        if (row.id === "sub-503") return { ok: false, status: 503 };
        return { ok: false, status: 410 };
      },
      async (ids) => {
        pruned.push(...ids);
      },
      async (t) => {
        telemetryResult = t;
      },
    );

    expect(summary.sent).toBe(1);
    expect(summary.transientFailed).toBe(1);
    expect(summary.gonePruned).toBe(1);
    expect(pruned).toEqual(["sub-410"]);
    expect(telemetryResult).toEqual({
      succeededIds: ["sub-ok"],
      failures: [{ id: "sub-503", errorCode: "web_push_http_503" }],
    });
  });

  it("returns neutral unavailable status/copy to the blocked party while letting the blocker see and manage their block", async () => {
    const blockedThread: DmThreadRecord = {
      id: THREAD_1,
      participant_low_id: USER_ALICE,
      participant_high_id: USER_BOB,
      initiator_id: USER_BOB,
      recipient_id: USER_ALICE,
      status: "blocked",
      accepted_at: "2026-12-18T10:00:00Z",
      rejected_at: null,
      rejection_cooldown_until: null,
      initial_trade_id: null,
      last_message_id: MSG_1,
      last_message_at: "2026-12-18T10:05:00Z",
      last_message_sender_id: USER_BOB,
      low_last_read_at: null,
      high_last_read_at: null,
      created_at: "2026-12-18T10:00:00Z",
      updated_at: "2026-12-18T10:05:00Z",
    };

    const makeDeps = (blockerId: string): DmServerDeps => ({
      isFeatureEnabled: () => true,
      verifyAccess: async () => ({ error: null }),
      callStartThreadRpc: async () => ({ data: {}, error: null }),
      callSendMessageRpc: async () => ({ data: {}, error: null }),
      callRespondRequestRpc: async () => ({ data: {}, error: null }),
      callMarkThreadReadRpc: async () => ({ data: {}, error: null }),
      callBlockUserRpc: async () => ({ data: {}, error: null }),
      callUnblockUserRpc: async () => ({ data: {}, error: null }),
      callSubmitReportRpc: async () => ({ data: {}, error: null }),
      listThreadsForUser: async () => [blockedThread],
      loadThreadForParticipant: async () => blockedThread,
      loadThreadByPair: async () => blockedThread,
      listMessagesForThread: async () => [],
      loadReadReceiptSettingsForUsers: async () => new Map(),
      loadSafeTradeRefs: async () => new Map(),
      hasActorBlockedTarget: async (actorId) => actorId === blockerId,
      listBlockedUsers: async (actorId) =>
        actorId === blockerId
          ? [{ blocked_id: USER_BOB, reason: null, created_at: "2026-12-18T10:06:00Z" }]
          : [],
      getOrCreatePrivacySettings: async (actorId) => ({
        user_id: actorId,
        allow_messages_from: "followers",
        read_receipts_enabled: true,
        message_notifications_enabled: true,
        updated_at: "2026-12-18T10:00:00Z",
      }),
      upsertPrivacySettings: async (actorId, patch) => ({
        user_id: actorId,
        allow_messages_from: patch.allow_messages_from ?? "followers",
        read_receipts_enabled: patch.read_receipts_enabled ?? true,
        message_notifications_enabled: patch.message_notifications_enabled ?? true,
        updated_at: "2026-12-18T10:00:00Z",
      }),
      loadParticipantProfiles: async () =>
        new Map([
          [USER_ALICE, { id: USER_ALICE, handle: "alice", display_name: "Alice", avatar_url: null }],
          [USER_BOB, { id: USER_BOB, handle: "bob", display_name: "Bob", avatar_url: null }],
        ]),
    });

    // Alice blocked Bob -> Alice sees 'blocked' + Unblock control
    const aliceDeps = makeDeps(USER_ALICE);
    const aliceInbox = await dmListThreadsCursorWithDeps(USER_ALICE, "sess-a", {}, aliceDeps);
    expect(aliceInbox.ok && aliceInbox.threads[0].status).toBe("blocked");
    expect(aliceInbox.ok && aliceInbox.threads[0].actor_blocked_peer).toBe(true);
    const aliceCtx = await dmGetThreadContextWithDeps(USER_ALICE, "sess-a", { threadId: THREAD_1 }, aliceDeps);
    expect(aliceCtx.ok && aliceCtx.thread.status).toBe("blocked");

    // Bob was blocked by Alice -> Bob receives neutral 'unavailable' status and generic copy
    const bobInbox = await dmListThreadsCursorWithDeps(USER_BOB, "sess-b", {}, aliceDeps);
    expect(bobInbox.ok && bobInbox.threads[0].status).toBe("unavailable");
    expect(bobInbox.ok && bobInbox.threads[0].actor_blocked_peer).toBeUndefined();
    const bobCtx = await dmGetThreadContextWithDeps(USER_BOB, "sess-b", { threadId: THREAD_1 }, aliceDeps);
    expect(bobCtx.ok && bobCtx.thread.status).toBe("unavailable");
    const bobResolve = await dmResolveRecipientThreadWithDeps(
      USER_BOB,
      "sess-b",
      { recipientId: USER_ALICE },
      aliceDeps,
    );
    expect(bobResolve.ok && bobResolve.canStart).toBe(false);
    expect(bobResolve.ok && bobResolve.unavailableReason).toBe("You cannot message this trader.");

    const bobInboxHtml = renderToStaticMarkup(
      <DmInboxView
        featureEnabled
        isAuthenticated
        userId={USER_BOB}
        activeTab="inbox"
        onTabChange={() => {}}
        inboxThreads={bobInbox.ok ? bobInbox.threads : []}
        requestThreads={[]}
        inboxUnread={0}
        requestsUnread={0}
        pendingRequestsTotal={0}
        isLoading={false}
        hasMore={false}
        onLoadMore={() => {}}
        onRetry={() => {}}
        onRespondRequest={() => {}}
        onChangePrivacyMode={() => {}}
        onToggleReadReceipts={() => {}}
      />,
    );
    expect(bobInboxHtml).toContain("Unavailable");
    expect(bobInboxHtml).not.toContain(">Blocked<");

    const bobThreadHtml = renderToStaticMarkup(
      <DmThreadView
        featureEnabled
        isAuthenticated
        userId={USER_BOB}
        isNewCompose={false}
        thread={bobCtx.ok ? bobCtx.thread : null}
        actorBlockedPeer={false}
        actorAllowsReadReceipts
        peerAllowsReadReceipts
        messagesNewestFirst={[]}
        outbox={[]}
        isLoading={false}
        hasMoreOlder={false}
        onLoadOlder={() => {}}
        onRetryLoad={() => {}}
        onSend={() => {}}
        onRetryMessage={() => {}}
        onRespondRequest={() => {}}
        onBlockPeer={() => {}}
        onUnblockPeer={() => {}}
        onSubmitReport={() => {}}
      />,
    );
    expect(bobThreadHtml).toContain("Messaging is unavailable with this trader.");
    expect(bobThreadHtml).not.toContain("You blocked");
    expect(bobThreadHtml).not.toContain("Unblock");
  });

  it("tracks FCM lastError cleanly alongside existing error deactivation", async () => {
    const dev: NativePushDeviceRow = {
      id: "dev-1",
      user_id: USER_BOB,
      platform: "android",
      device_id: "device-1",
      fcm_token: "token-1234567890",
      notifications_enabled: true,
      marketing_push_enabled: true,
      is_active: true,
    };

    const res = await dispatchFcmDevices(
      [dev],
      buildDmPushPayload(THREAD_1, MSG_1),
      {
        serviceAccount: {
          project_id: "proj-1",
          client_email: "fcm@proj-1.iam.gserviceaccount.com",
          private_key: "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----",
        },
        getAccessTokenFn: async () => "oauth-token",
        fetchFn: async () => new Response("Service Unavailable", { status: 503 }),
        markDeviceResultFn: async () => {},
      },
    );

    expect(res.sent).toBe(0);
    expect(res.transientFailed).toBe(1);
    expect(res.lastError).toBe("fcm_http_503");
  });
});
