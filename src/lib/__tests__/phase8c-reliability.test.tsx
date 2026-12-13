import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const { currentSession } = vi.hoisted(() => ({
  currentSession: { value: { user: { id: "11111111-1111-4111-8111-111111111111" } } as { user: { id: string } } | null },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => React.createElement("a", null, children),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: (opts: { mutationFn: (vars: unknown) => Promise<unknown> }) => ({
    mutate: (vars: unknown) => opts.mutationFn(vars),
    mutateAsync: opts.mutationFn,
    isPending: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), refetchQueries: vi.fn() }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn() },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => currentSession.value,
  useMyProfile: () => ({
    data: { account_size: 10000, risk_per_trade_pct: 1, account_currency: "USD", timezone: "Africa/Lagos" },
  }),
}));

vi.mock("@/lib/follow", () => ({
  useFollowMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/social", () => ({
  useLikeMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/ads", () => ({
  useAdNetworks: () => ({ data: [] }),
  usePostAdUnlockStatus: () => ({ data: { used: 0, limit: 3, remaining: 3 } }),
  useClaimPostAdUnlock: () => ({ mutateAsync: vi.fn(), isPending: false }),
  playRewardedAd: vi.fn(),
}));

vi.mock("@/lib/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/feed")>();
  return {
    ...actual,
    useMyLikes: () => ({ data: new Set<string>() }),
  };
});

vi.mock("@/components/CreatorLink", () => ({
  CreatorLink: ({ children }: { children: React.ReactNode }) => React.createElement("span", null, children),
}));
vi.mock("@/components/CommentsSheet", () => ({ CommentsSheet: () => null }));
vi.mock("@/components/ShareSheet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ShareSheet")>();
  return {
    ...actual,
    ShareSheet: () => null,
  };
});
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { TradeCard } from "@/components/TradeCard";
import { PushConflictNoticeCard } from "@/components/PushPrompt";
import { shareTextFor } from "@/components/ShareSheet";
import { ReminderActionControl } from "@/components/ScanTimingCards";
import { watermarkCaption } from "@/lib/watermark";
import type { Creator, FeedTrade } from "@/lib/feed";
import { resolveDisplayScore, sanitizeSafetyUserMessage } from "@/lib/result-display";
import {
  classifyDevicePushHealth,
  describeTestPushOutcome,
  inspectRootRegistration,
  isRootSwScopeConflict,
  PUSH_UNAVAILABLE_CONFLICT_MESSAGE,
} from "@/lib/push-health";
import {
  ensurePushWorkerRegistration,
  inspectDevicePushState,
  performPushSubscribeOrReconnect,
  registerPushWorker,
  type ServiceWorkerContainerLike,
} from "@/lib/push";
import { dispatchPushSubscriptions } from "@/lib/push.server";
import { getPushSubscriptionHealthWithDeps } from "@/lib/push.functions";
import { resolveScanReminderState } from "@/lib/scan-reminder-client";
import { collectFreshReminderNotifications } from "@/lib/notifications";
import { claimChimeKey, resetChimeKeysForTests } from "@/lib/alert-sound";

const CREATOR: Creator = {
  id: "11111111-1111-4111-8111-111111111111",
  handle: "joshfx",
  display_name: "Josh FX",
  avatar_url: null,
  followers_count: 50,
  win_rate: 72,
};

function makeTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: "aaaa1111-1111-4111-8111-111111111111",
    user_id: "22222222-2222-4222-8222-222222222222",
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    entry: null,
    sl: null,
    tp: null,
    pending_order_type: "SELL LIMIT",
    pending_entry: 3738,
    pending_sl: 3755,
    pending_tp: 3695.5,
    status: "graded",
    score: 4,
    confidence_pct: 72,
    gates_passed: 4,
    unlock_cost: 50,
    likes_count: 1,
    comments_count: 0,
    trade_type: "Scalp",
    created_at: new Date().toISOString(),
    scanned_at: new Date().toISOString(),
    direction: "short",
    risk_reward_ratio: 2.5,
    ...overrides,
  };
}

describe("Phase 8C: Score consistency & gate separation", () => {
  it("uses valid confidence_pct across TradeCard, ShareSheet, and watermark even when historical score was saved as 4", () => {
    const trade = makeTrade({ score: 4, confidence_pct: 72, gates_passed: 4 });

    expect(resolveDisplayScore(trade)).toBe(72);
    expect(resolveDisplayScore({ score: 4, confidence_pct: "" })).toBe(4);

    const cardHtml = renderToStaticMarkup(
      React.createElement(TradeCard, { trade, creator: CREATOR, isUnlocked: true }),
    );
    expect(cardHtml).toContain(">72<");
    expect(cardHtml).toContain("NjikoAI grade 72/100");
    expect(cardHtml).not.toContain("NjikoAI grade 4/100");
    expect(trade.gates_passed).toBe(4);
    expect(shareTextFor(trade, "@joshfx")).toContain("AI-graded 72/100");
    expect(watermarkCaption(trade, "joshfx")).toContain("AI grade 72/100");
  });
});

describe("Phase 8C: Safety message rendering", () => {
  it("sanitizes raw technical safety markers cleanly across direct strings and reminder controls", () => {
    expect(sanitizeSafetyUserMessage("Safety check: prices missing/invalid: entry=null, SL=null, TP2=null")).toBe(
      "Entry, stop loss, and target levels were incomplete, so no active order was issued. Wait for a confirmed setup.",
    );
    expect(sanitizeSafetyUserMessage("prices missing/invalid: entry=null, SL=null, TP2=null")).toBe(
      "Entry, stop loss, and target levels were incomplete, so no active order was issued. Wait for a confirmed setup.",
    );
    expect(sanitizeSafetyUserMessage("stop distance=2.7 from 3632.5, SL=3629.8; minimum=8 points")).toContain(
      "8-point minimum",
    );
    expect(sanitizeSafetyUserMessage("R:R=0.78 (reward=27, risk=34.5, worst fill=3649.5, SL=3615, TP2=3676.5); minimum=1.2")).toContain(
      "1:1.2 minimum",
    );
    expect(sanitizeSafetyUserMessage("Wait for clean liquidity sweep above 3740 before entering.")).toBe(
      "Wait for clean liquidity sweep above 3740 before entering.",
    );

    const control = resolveScanReminderState({
      serverRow: null,
      parsedReminder: null,
      invalidationBlocked: true,
      invalidationReason: "Safety check: prices missing/invalid: entry=null, SL=null, TP2=null",
    });
    const html = renderToStaticMarkup(
      React.createElement(ReminderActionControl, {
        control,
        kindLabel: "Check Back",
        showControls: true,
      }),
    );
    expect(html).not.toContain("entry=null");
    expect(html).not.toContain("TP2=null");
    expect(html).toContain("Entry, stop loss, and target levels were incomplete");
  });
});

describe("Phase 8C: Device push recovery, preservation, preferences, and SW scope detection", () => {
  it("distinguishes 404/410 expired endpoints from auth/config/payload failures and preserves valid subscriptions", async () => {
    const pruned: string[][] = [];
    const summary = await dispatchPushSubscriptions(
      [
        { id: "sub-expired-410", endpoint: "https://push.example/gone", p256dh: "k1", auth: "a1" },
        { id: "sub-auth-401", endpoint: "https://push.example/vapid-err", p256dh: "k2", auth: "a2" },
        { id: "sub-payload-413", endpoint: "https://push.example/big", p256dh: "k3", auth: "a3" },
        { id: "sub-valid", endpoint: "https://push.example/ok", p256dh: "k4", auth: "a4" },
      ],
      { title: "Test", body: "Body" },
      async (row) => {
        if (row.id === "sub-expired-410") return { ok: false, status: 410 };
        if (row.id === "sub-auth-401") return { ok: false, status: 401 };
        if (row.id === "sub-payload-413") return { ok: false, status: 413 };
        return { ok: true, status: 201 };
      },
      async (ids) => {
        pruned.push(ids);
      },
    );

    expect(summary).toEqual({
      sent: 1,
      failed: 3,
      permanentFailed: 3,
      transientFailed: 0,
      authFailed: 1,
      payloadRejected: 1,
      gonePruned: 1,
    });
    // ONLY 410 was pruned; 401 and 413 stayed intact on other devices.
    expect(pruned).toEqual([["sub-expired-410"]]);

    expect(
      describeTestPushOutcome({ sent: 0, failed: 1, gonePruned: 1, authFailed: 0 }).suggestReconnect,
    ).toBe(true);
    expect(
      describeTestPushOutcome({ sent: 0, failed: 1, gonePruned: 0, authFailed: 1 }).suggestReconnect,
    ).toBe(false);
    expect(
      describeTestPushOutcome({ sent: 0, failed: 0, configError: "push_not_configured" }).suggestReconnect,
    ).toBe(false);
  });

  it("classifies per-device reconnection needs while respecting denied permissions, preferences, and SW scope conflicts", async () => {
    // Expired/missing subscription on a granted device -> reconnect needed.
    expect(
      classifyDevicePushHealth({
        supported: true,
        permission: "granted",
        localSubscribed: true,
        serverRegistered: false,
        pushConfigured: true,
        autoScanRemindersEnabled: true,
        swScopeConflict: false,
      }),
    ).toEqual({ status: "reconnect_needed", reconnectNeeded: true });

    // Monetag /sw.js overriding root scope while permission is granted -> non-displacing conflict state (no reconnect loop).
    expect(isRootSwScopeConflict("https://njikotrade.com/sw.js")).toBe(true);
    expect(isRootSwScopeConflict("https://njikotrade.com/push-sw.js")).toBe(false);
    expect(
      classifyDevicePushHealth({
        supported: true,
        permission: "granted",
        localSubscribed: false,
        serverRegistered: false,
        pushConfigured: true,
        autoScanRemindersEnabled: true,
        swScopeConflict: true,
      }),
    ).toEqual({ status: "sw_conflict", reconnectNeeded: false });

    const conflictCardHtml = renderToStaticMarkup(
      React.createElement(PushConflictNoticeCard, { onDismiss: () => undefined }),
    );
    expect(conflictCardHtml).toContain("Lock-screen push alerts unavailable");
    expect(conflictCardHtml).toContain(PUSH_UNAVAILABLE_CONFLICT_MESSAGE);
    expect(conflictCardHtml).not.toContain("Reconnect notifications");
    expect(conflictCardHtml.toLowerCase()).not.toContain("service worker");
    expect(conflictCardHtml.toLowerCase()).not.toContain("monetag");

    expect(
      describeTestPushOutcome({
        sent: 0,
        failed: 0,
        swScopeConflict: true,
      }),
    ).toEqual({
      ok: false,
      message: PUSH_UNAVAILABLE_CONFLICT_MESSAGE,
      suggestReconnect: false,
    });

    // Permission denied -> never recommend re-prompting.
    expect(
      classifyDevicePushHealth({
        supported: true,
        permission: "denied",
        localSubscribed: false,
        serverRegistered: false,
        pushConfigured: true,
        autoScanRemindersEnabled: true,
      }),
    ).toEqual({ status: "permission_denied", reconnectNeeded: false });

    // User disabled scan reminders -> disabled_by_preference even if permission was granted.
    expect(
      classifyDevicePushHealth({
        supported: true,
        permission: "granted",
        localSubscribed: false,
        serverRegistered: false,
        pushConfigured: true,
        autoScanRemindersEnabled: false,
      }),
    ).toEqual({ status: "disabled_by_preference", reconnectNeeded: false });

    // Server health lookup checks only current user's matching endpoint without deleting other devices.
    const health = await getPushSubscriptionHealthWithDeps(
      "11111111-1111-4111-8111-111111111111",
      { endpoint: "https://push.example/device-b-expired" },
      {
        isConfigured: () => true,
        loadUserSubscriptions: async () => [
          { id: "other-device-id", endpoint: "https://push.example/device-a-active" },
        ],
      },
    );
    expect(health).toEqual({
      pushConfigured: true,
      currentDeviceActive: false,
      totalUserDevices: 1,
    });
  });
});

describe("Phase 8C: Foreground chime deduplication and empty-inbox transition", () => {
  it("deduplicates between ActiveWatches and AppShell and plays on the first live reminder after an empty initial snapshot", () => {
    resetChimeKeysForTests();
    const seen = new Set<string>();

    // Empty initial snapshot settles snapshot readiness (`isInitial=true`, 0 rows).
    expect(collectFreshReminderNotifications([], seen, true, claimChimeKey)).toEqual([]);

    // First real delivered reminder arrives afterwards (`isInitial=false`) and chimes once.
    const notif = {
      id: "notif-1",
      type: "check_back",
      title: "XAUUSD check back",
      body: "Reassess chart",
      url: "/scan",
      read_at: null,
      created_at: new Date().toISOString(),
      scan_alert_id: "alert-1",
    };
    const first = collectFreshReminderNotifications([notif], seen, false, claimChimeKey, {
      autoScanReminders: true,
    });
    expect(first).toHaveLength(1);

    // Subsequent ActiveWatches claim for the same alert ID is deduplicated cleanly.
    expect(claimChimeKey("watch:alert-1")).toBe(false);

    // Preference opt-out blocks foreground reminder notifications.
    const notif2 = { ...notif, id: "notif-2", scan_alert_id: "alert-2" };
    expect(
      collectFreshReminderNotifications([notif2], seen, false, claimChimeKey, {
        autoScanReminders: false,
      }),
    ).toEqual([]);
  });
});

describe("Phase 8C: Non-displacing root service worker guard", () => {
  function makeMockSubscription(endpoint: string) {
    const unsubscribe = vi.fn(async () => true);
    const keyBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    return {
      endpoint,
      unsubscribe,
      getKey: (name: "p256dh" | "auth") => (name ? keyBytes : null),
      toJSON: () => ({
        endpoint,
        keys: { p256dh: "AQIDBA", auth: "AQIDBA" },
      }),
    } as unknown as PushSubscription & { unsubscribe: ReturnType<typeof vi.fn> };
  }

  function makeMockRegistration(opts: {
    activeUrl?: string | null;
    waitingUrl?: string | null;
    installingUrl?: string | null;
    existingSub?: PushSubscription | null;
    subscribedSub?: PushSubscription;
  }) {
    const unregister = vi.fn(async () => true);
    const getSubscription = vi.fn(async () => opts.existingSub ?? null);
    const subscribe = vi.fn(async () => opts.subscribedSub ?? makeMockSubscription("https://push.example/new"));
    return {
      active: opts.activeUrl ? { scriptURL: opts.activeUrl } : null,
      waiting: opts.waitingUrl ? { scriptURL: opts.waitingUrl } : null,
      installing: opts.installingUrl ? { scriptURL: opts.installingUrl } : null,
      unregister,
      pushManager: {
        getSubscription,
        subscribe,
      },
    };
  }

  it("preserves existing Monetag and unknown foreign root registrations across active, waiting, and installing states without registering or unregistering", async () => {
    const foreignCases = [
      { label: "Monetag active", reg: makeMockRegistration({ activeUrl: "https://njikotrade.com/sw.js" }) },
      { label: "Unknown foreign active", reg: makeMockRegistration({ activeUrl: "https://njikotrade.com/third-party-sw.js" }) },
      { label: "Foreign waiting", reg: makeMockRegistration({ activeUrl: "https://njikotrade.com/push-sw.js", waitingUrl: "https://njikotrade.com/sw.js" }) },
      { label: "Foreign installing", reg: makeMockRegistration({ installingUrl: "https://njikotrade.com/custom-worker.js" }) },
    ];

    for (const testCase of foreignCases) {
      const register = vi.fn();
      const swContainer: ServiceWorkerContainerLike = {
        getRegistration: vi.fn(async () => testCase.reg),
        register: register as unknown as ServiceWorkerContainerLike["register"],
        ready: Promise.resolve(testCase.reg),
      };

      expect(inspectRootRegistration(testCase.reg).status).toBe("conflict");
      expect(await registerPushWorker(swContainer)).toBeNull();
      const ensured = await ensurePushWorkerRegistration(swContainer);
      expect(ensured).toMatchObject({ status: "conflict", conflict: true, registration: null });
      expect(register).not.toHaveBeenCalled();
      expect(testCase.reg.unregister).not.toHaveBeenCalled();

      // Reconnecting with a conflicting registration throws a non-technical availability message without registering or re-prompting.
      const requestPermission = vi.fn(async () => "granted" as const);
      await expect(
        performPushSubscribeOrReconnect({
          forceFreshEndpoint: true,
          swContainer,
          getPermission: () => "granted",
          requestPermission,
        }),
      ).rejects.toThrow(PUSH_UNAVAILABLE_CONFLICT_MESSAGE);
      expect(register).not.toHaveBeenCalled();
      expect(requestPermission).not.toHaveBeenCalled();
      expect(testCase.reg.unregister).not.toHaveBeenCalled();
    }
  });

  it("reuses existing NjikoTrade registration and registers once when none exists, preventing repeated registration attempts", async () => {
    const pushReg = makeMockRegistration({ activeUrl: "https://njikotrade.com/push-sw.js" });
    const registerReuse = vi.fn();
    const containerWithExisting: ServiceWorkerContainerLike = {
      getRegistration: vi.fn(async () => pushReg),
      register: registerReuse as unknown as ServiceWorkerContainerLike["register"],
      ready: Promise.resolve(pushReg),
    };

    const firstReuse = await ensurePushWorkerRegistration(containerWithExisting);
    const secondReuse = await ensurePushWorkerRegistration(containerWithExisting);
    expect(firstReuse).toMatchObject({ status: "ready", conflict: false, reused: true, registered: false, registration: pushReg });
    expect(secondReuse).toMatchObject({ status: "ready", conflict: false, reused: true, registered: false, registration: pushReg });
    expect(registerReuse).not.toHaveBeenCalled();

    // When no registration exists yet, registers once, then reuses on repeat inspection.
    let currentReg: ReturnType<typeof makeMockRegistration> | undefined;
    const registerOnce = vi.fn(async () => {
      currentReg = makeMockRegistration({ activeUrl: "https://njikotrade.com/push-sw.js" });
      return currentReg;
    });
    const containerFresh: ServiceWorkerContainerLike = {
      getRegistration: vi.fn(async () => currentReg),
      register: registerOnce as unknown as ServiceWorkerContainerLike["register"],
      ready: Promise.resolve(makeMockRegistration({ activeUrl: "https://njikotrade.com/push-sw.js" })),
    };

    const snap1 = await inspectDevicePushState({
      swContainer: containerFresh,
      enabled: false,
    });
    const snap2 = await inspectDevicePushState({
      swContainer: containerFresh,
      enabled: false,
    });
    expect(snap1).toMatchObject({ swScopeConflict: false, registeredNewWorker: true, reusedRegistration: false });
    expect(snap2).toMatchObject({ swScopeConflict: false, registeredNewWorker: false, reusedRegistration: true });
    expect(registerOnce).toHaveBeenCalledTimes(1);
    expect(registerOnce).toHaveBeenCalledWith("/push-sw.js", { scope: "/" });
  });

  it("recovers an expired subscription cleanly when no conflicting worker exists while keeping in-app fallback on conflicts", async () => {
    const staleSub = makeMockSubscription("https://push.example/stale-sub");
    const freshSub = makeMockSubscription("https://push.example/fresh-sub");
    const pushReg = makeMockRegistration({
      activeUrl: "https://njikotrade.com/push-sw.js",
      existingSub: staleSub,
      subscribedSub: freshSub,
    });
    const register = vi.fn();
    const saveSubscription = vi.fn(
      async (_args: {
        data: { endpoint: string; p256dh: string; auth: string; userAgent?: string };
      }) => ({ ok: true }),
    );
    const swContainer: ServiceWorkerContainerLike = {
      getRegistration: vi.fn(async () => pushReg),
      register: register as unknown as ServiceWorkerContainerLike["register"],
      ready: Promise.resolve(pushReg),
    };

    // Expired/missing server registration (forceFreshEndpoint=true) replaces only this stale sub cleanly.
    const res = await performPushSubscribeOrReconnect({
      forceFreshEndpoint: true,
      swContainer,
      getPermission: () => "granted",
      getPublicKey: async () => ({ publicKey: "AQIDBA" }),
      saveSubscription,
      userAgent: "TestBrowser/1.0",
    });

    expect(res).toEqual({
      permission: "granted",
      subscribed: true,
      serverRegistered: true,
      swScopeConflict: false,
      pushConfigured: true,
    });
    expect(register).not.toHaveBeenCalled();
    expect(staleSub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushReg.pushManager.subscribe).toHaveBeenCalledTimes(1);
    expect(saveSubscription).toHaveBeenCalledTimes(1);
    expect(saveSubscription.mock.calls[0]?.[0]).toMatchObject({
      data: { endpoint: "https://push.example/fresh-sub" },
    });

    // When conflict blocks push on inspectDevicePushState, getHealth uses endpoint=null without deleting other devices.
    const monetagReg = makeMockRegistration({ activeUrl: "https://njikotrade.com/sw.js" });
    const getHealth = vi.fn(async (_args: { data: { endpoint: string | null } }) => ({
      pushConfigured: true,
      currentDeviceActive: false,
      totalUserDevices: 2,
    }));
    const conflictContainer: ServiceWorkerContainerLike = {
      getRegistration: vi.fn(async () => monetagReg),
      register: vi.fn() as unknown as ServiceWorkerContainerLike["register"],
      ready: Promise.resolve(monetagReg),
    };
    const conflictSnap = await inspectDevicePushState({
      swContainer: conflictContainer,
      enabled: true,
      getHealth,
    });
    expect(conflictSnap).toMatchObject({
      swScopeConflict: true,
      localSubscribed: false,
      totalUserDevices: 2,
      registeredNewWorker: false,
    });
    expect(getHealth).toHaveBeenCalledWith({ data: { endpoint: null } });
  });
});
