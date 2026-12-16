import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseNotificationDestination, type ParsedNotificationDestination } from "@/lib/notification-links";
import { orderFeedWithFocusedTrade, type Creator, type FeedTrade } from "@/lib/feed";
import {
  notificationMatchesTrade,
  selectUnreadNotificationIdsForTrade,
  markTradeNotificationsReadForUser,
  type AppNotification,
} from "@/lib/notifications";
import {
  classifyUnreportedSetup,
  fetchUnreportedSetupsPage,
  isUnreportedActionableSetup,
  matchesUnreportedFilter,
  type UnreportedSetupsPageResult,
} from "@/lib/unreported-setups";

const {
  currentSession,
  mockUnreportedQuery,
  mockTradeReadClient,
  registerDeviceMock,
  deactivateDeviceMock,
  mockFeedState,
  mockFocusedTradeState,
  markTradeReadMock,
} = vi.hoisted(() => ({
  currentSession: { value: { user: { id: "user-1" } } as { user: { id: string } } | null },
  mockUnreportedQuery: {
    data: undefined as UnreportedSetupsPageResult | undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
  },
  mockTradeReadClient: {
    updates: [] as Array<{ table: string; patch: Record<string, unknown>; eqs: Array<[string, unknown]>; ors: string[] }>,
  },
  registerDeviceMock: vi.fn(async () => ({ ok: true })),
  deactivateDeviceMock: vi.fn(async () => ({ ok: true })),
  mockFeedState: {
    trades: [] as FeedTrade[],
    creators: new Map<string, Creator>(),
    unlockedIds: new Set<string>(),
    isLoading: false,
    isError: false,
  },
  mockFocusedTradeState: {
    data: undefined as { trade: FeedTrade | null; creator: Creator | null } | undefined,
    isLoading: false,
    isError: false,
  },
  markTradeReadMock: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => (opts: any) => ({
      ...opts,
      useSearch: () => ({ trade: (globalThis as any).__ce02SearchTrade }),
    }),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: (opts: { queryKey?: unknown[] }) => {
      const key0 = Array.isArray(opts.queryKey) ? opts.queryKey[0] : "";
      const key1 = Array.isArray(opts.queryKey) ? opts.queryKey[1] : "";
      if (key0 === "profile" && key1 === "unreportedSetups") {
        return {
          ...mockUnreportedQuery,
          refetch: vi.fn(),
        };
      }
      return { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() };
    },
    useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
    useQueryClient: () => ({ invalidateQueries: vi.fn(), refetchQueries: vi.fn(), setQueryData: vi.fn() }),
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
    },
  },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => currentSession.value,
  useMyProfile: () => ({
    data: {
      id: "user-1",
      account_size: 10000,
      risk_per_trade_pct: 1,
      account_currency: "USD",
      timezone: "Africa/Lagos",
    },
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
    useFeed: () => ({
      ...mockFeedState,
      refetch: vi.fn(),
    }),
    useFeedTradeById: () => ({
      ...mockFocusedTradeState,
      refetch: vi.fn(),
    }),
    useTopTraders: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
    useFollowing: () => ({ data: new Set<string>() }),
    useCreatorSearch: () => ({ data: [], isLoading: false }),
    useMyLikes: () => ({ data: new Set<string>() }),
  };
});
vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual,
    useNotifications: () => ({ data: [], isLoading: false }),
    useMarkNotificationsRead: () => ({ mutate: vi.fn() }),
    useMarkTradeNotificationsRead: () => ({ mutate: markTradeReadMock }),
  };
});
vi.mock("@/components/AppShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/AppShell")>();
  return {
    ...actual,
    AppShell: ({ children }: { children: React.ReactNode }) =>
      React.createElement("div", { "data-shell": "1" }, children),
  };
});
vi.mock("@/components/CreatorLink", () => ({
  CreatorLink: ({ children }: { children: React.ReactNode }) => React.createElement("span", null, children),
}));
vi.mock("@/components/CommentsSheet", () => ({ CommentsSheet: () => null }));
vi.mock("@/components/ShareSheet", () => ({ ShareSheet: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import {
  deactivateCurrentNativePushDevice,
  extractNativeNotificationDestination,
  initializeNativePushListeners,
  type NativePushPluginLike,
} from "@/lib/native-push";
import { UnreportedSetupsSection } from "@/components/UnreportedSetupsSection";
import { FocusedTradeStatusBanner } from "@/components/FocusedTradeStatusBanner";

const CREATOR: Creator = {
  id: "user-1",
  handle: "traderone",
  display_name: "Trader One",
  avatar_url: null,
  followers_count: 15,
  win_rate: 75,
};

function makeTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "user-1",
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    entry: 2650,
    sl: 2640,
    tp: 2670,
    status: "graded",
    score: 82,
    unlock_cost: 50,
    likes_count: 1,
    comments_count: 2,
    trade_type: "Swing",
    created_at: "2026-12-10T10:00:00.000Z",
    scanned_at: "2026-12-10T10:00:00.000Z",
    direction: "long",
    settled_at: null,
    settlement_verified: false,
    execution_state: "OPEN",
    user_outcome: null,
    outcome_provenance: null,
    verification_method: null,
    settlement_note: null,
    unresolved: false,
    ...overrides,
  };
}

function makeMockNativePlugin() {
  const listeners = new Map<string, Array<(ev: any) => void>>();
  const plugin: NativePushPluginLike = {
    checkPermissions: vi.fn(async () => ({ receive: "granted" as const })),
    requestPermissions: vi.fn(async () => ({ receive: "granted" as const })),
    register: vi.fn(async () => {
      queueMicrotask(() => {
        for (const cb of listeners.get("registration") ?? []) {
          cb({ value: "fcm-token-1234567890" });
        }
      });
    }),
    addListener: vi.fn(async (eventName, cb) => {
      const list = listeners.get(eventName) ?? [];
      list.push(cb);
      listeners.set(eventName, list);
      return {
        remove: async () => {
          const cur = listeners.get(eventName) ?? [];
          listeners.set(
            eventName,
            cur.filter((fn) => fn !== cb),
          );
        },
      };
    }),
  };
  return {
    plugin,
    emit: (eventName: string, ev: any) => {
      for (const cb of listeners.get(eventName) ?? []) {
        cb(ev);
      }
    },
  };
}

describe("CE-02 Section 1: Android exact-post FCM navigation & cold-start safety", () => {
  beforeEach(async () => {
    registerDeviceMock.mockClear();
    deactivateDeviceMock.mockClear();
    await deactivateCurrentNativePushDevice({
      isNativePlatform: () => false,
      deactivateDevice: deactivateDeviceMock as any,
    });
  });

  it("extractNativeNotificationDestination preserves pathname, search, and hash and rejects external URLs", () => {
    const tradeId = "22222222-2222-4222-8222-222222222222";
    expect(
      extractNativeNotificationDestination({
        notification: {
          data: {
            url: `/?trade=${tradeId}#trade-${tradeId}`,
          },
        },
      }),
    ).toEqual({
      to: "/",
      search: { trade: tradeId },
      hash: `trade-${tradeId}`,
      href: `/?trade=${tradeId}#trade-${tradeId}`,
    });

    expect(
      extractNativeNotificationDestination({
        notification: {
          data: {
            tradeId,
          },
        },
      }),
    ).toEqual({
      to: "/",
      search: { trade: tradeId },
      hash: `trade-${tradeId}`,
      href: `/?trade=${tradeId}#trade-${tradeId}`,
    });

    expect(
      extractNativeNotificationDestination({
        notification: {
          data: { url: "https://evil.example/?trade=" + tradeId },
        },
      }),
    ).toEqual({ to: "/", href: "/" });
  });

  it("forwards complete parsed destination on Android notification tap and buffers cold-start tap until onNavigate is ready", async () => {
    const tradeId = "33333333-3333-4333-8333-333333333333";
    const { plugin, emit } = makeMockNativePlugin();

    // First initialize (e.g. cold start before UI mounts callback): tap arrives before onNavigate is registered
    const first = await initializeNativePushListeners(
      { userId: "user-1", requestIfPrompt: false },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        loadPlugin: async () => plugin,
        getDeviceId: () => "dev-1",
        getSessionId: () => "sess-1",
        registerDevice: registerDeviceMock as any,
        deactivateDevice: deactivateDeviceMock as any,
      },
    );
    expect(first.active).toBe(true);

    emit("pushNotificationActionPerformed", {
      notification: { data: { url: `/?trade=${tradeId}#trade-${tradeId}` } },
    });

    const routed: ParsedNotificationDestination[] = [];
    const second = await initializeNativePushListeners(
      {
        userId: "user-1",
        requestIfPrompt: true,
        onNavigate: (dest) => routed.push(dest),
      },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        loadPlugin: async () => plugin,
        getDeviceId: () => "dev-1",
        getSessionId: () => "sess-1",
        registerDevice: registerDeviceMock as any,
        deactivateDevice: deactivateDeviceMock as any,
      },
    );
    expect(second.active).toBe(true);
    expect(routed).toEqual([
      {
        to: "/",
        search: { trade: tradeId },
        hash: `trade-${tradeId}`,
        href: `/?trade=${tradeId}#trade-${tradeId}`,
      },
    ]);

    // Subsequent background/foreground notification tap routes cleanly with search & hash intact
    const trade2 = "44444444-4444-4444-8444-444444444444";
    emit("pushNotificationActionPerformed", {
      notification: { data: { url: `/?trade=${trade2}#trade-${trade2}` } },
    });
    expect(routed).toHaveLength(2);
    expect(routed[1]).toEqual(parseNotificationDestination(`/?trade=${trade2}#trade-${trade2}`));
  });

  it("never leaks queued cold-start navigation across account switching or sign-out", async () => {
    const tradeId = "55555555-5555-4555-8555-555555555555";
    const { plugin, emit } = makeMockNativePlugin();

    await initializeNativePushListeners(
      { userId: "user-a", requestIfPrompt: false },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        loadPlugin: async () => plugin,
        getDeviceId: () => "dev-1",
        getSessionId: () => "sess-a",
        registerDevice: registerDeviceMock as any,
        deactivateDevice: deactivateDeviceMock as any,
      },
    );

    emit("pushNotificationActionPerformed", {
      notification: { data: { url: `/?trade=${tradeId}#trade-${tradeId}` } },
    });

    const userBRouted: ParsedNotificationDestination[] = [];
    await initializeNativePushListeners(
      {
        userId: "user-b",
        requestIfPrompt: false,
        onNavigate: (dest) => userBRouted.push(dest),
      },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        loadPlugin: async () => plugin,
        getDeviceId: () => "dev-1",
        getSessionId: () => "sess-b",
        registerDevice: registerDeviceMock as any,
        deactivateDevice: deactivateDeviceMock as any,
      },
    );
    expect(userBRouted).toHaveLength(0);
  });

  it("preserves Web Push & iPhone PWA same-origin path + query + hash navigation in push-sw.js", () => {
    const sw = readFileSync(resolve(process.cwd(), "public/push-sw.js"), "utf8");
    expect(sw).toContain('rawTarget.startsWith("/") && !rawTarget.startsWith("//")');
    expect(sw).toContain("new URL(safePath, self.location.origin).href");
    expect(sw).toContain("client.navigate(target)");
  });
});

describe("CE-02 Sections 1 & 3: Feed deep-link fallback, >50 post pinning, and scoped notification read state", () => {
  beforeEach(() => {
    currentSession.value = { user: { id: "user-1" } };
    mockFeedState.trades = [];
    mockFeedState.creators = new Map();
    mockFeedState.isLoading = false;
    mockFeedState.isError = false;
    mockFocusedTradeState.data = undefined;
    mockFocusedTradeState.isLoading = false;
    mockFocusedTradeState.isError = false;
    mockTradeReadClient.updates = [];
    markTradeReadMock.mockReset();
    (globalThis as any).__ce02SearchTrade = undefined;
  });

  it("orderFeedWithFocusedTrade brings older focused setups outside the top 50 to index 0 cleanly", () => {
    const newer = Array.from({ length: 50 }, (_, idx) =>
      makeTrade({
        id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
        created_at: new Date(Date.UTC(2026, 11, 15, 12, 0 - idx)).toISOString(),
      }),
    );
    const olderTarget = makeTrade({
      id: "99999999-9999-4999-8999-999999999999",
      pair: "EURUSD",
      created_at: "2026-10-01T09:00:00.000Z",
    });

    const ordered = orderFeedWithFocusedTrade(newer, olderTarget, olderTarget.id);
    expect(ordered).toHaveLength(51);
    expect(ordered[0].id).toBe(olderTarget.id);
    expect(ordered[0].pair).toBe("EURUSD");
  });

  it("renders a graceful unavailable banner on Feed when referenced setup is deleted, private, or unpublished", () => {
    const missingId = "77777777-7777-4777-8777-777777777777";
    const html = renderToStaticMarkup(
      React.createElement(FocusedTradeStatusBanner, {
        targetTradeId: missingId,
        hasTargetInFeed: false,
        focusedLoading: false,
        focusedError: false,
        focusedResolvedTrade: null,
        focusedUnavailable: true,
        hasSession: true,
        onRetry: vi.fn(),
        onClear: vi.fn(),
      }),
    );
    expect(html).toContain("Referenced setup unavailable");
    expect(html).toContain("unpublished, or marked private");
    expect(html).toContain("View my unreported setups");
  });

  it("updates only unread notifications targeting the opened trade and preserves unrelated unread rows", async () => {
    const targetTrade = "66666666-6666-4666-8666-666666666666";
    const otherTrade = "88888888-8888-4888-8888-888888888888";
    const notifications: AppNotification[] = [
      {
        id: "n-1",
        type: "community_outcome_reminder",
        trade_id: targetTrade,
        title: "XAUUSD reminder",
        body: "Tap to update",
        url: `/?trade=${targetTrade}#trade-${targetTrade}`,
        read_at: null,
        created_at: "2026-12-16T10:00:00.000Z",
      },
      {
        id: "n-2",
        type: "like",
        trade_id: null,
        title: "URL matched",
        body: "Liked",
        url: `/?trade=${targetTrade}#trade-${targetTrade}`,
        read_at: null,
        created_at: "2026-12-16T10:01:00.000Z",
      },
      {
        id: "n-3",
        type: "community_outcome_reminder",
        trade_id: otherTrade,
        title: "Other unread trade",
        body: "Keep unread",
        url: `/?trade=${otherTrade}#trade-${otherTrade}`,
        read_at: null,
        created_at: "2026-12-16T10:02:00.000Z",
      },
      {
        id: "n-4",
        type: "subscription_expiring",
        trade_id: null,
        title: "Pro expiring",
        body: "Keep unread",
        url: "/wallet",
        read_at: null,
        created_at: "2026-12-16T10:03:00.000Z",
      },
    ];

    expect(notificationMatchesTrade(notifications[0], targetTrade)).toBe(true);
    expect(notificationMatchesTrade(notifications[1], targetTrade)).toBe(true);
    expect(notificationMatchesTrade(notifications[2], targetTrade)).toBe(false);
    expect(notificationMatchesTrade(notifications[3], targetTrade)).toBe(false);
    expect(selectUnreadNotificationIdsForTrade(notifications, targetTrade)).toEqual(["n-1", "n-2"]);

    const fakeClient = {
      from: (table: string) => {
        const entry = { table, patch: {}, eqs: [] as Array<[string, unknown]>, ors: [] as string[] };
        const builder: any = {
          update: (patch: Record<string, unknown>) => {
            entry.patch = patch;
            return builder;
          },
          eq: (col: string, val: unknown) => {
            entry.eqs.push([col, val]);
            return builder;
          },
          is: (col: string, val: unknown) => {
            entry.eqs.push([`${col}:is`, val]);
            return builder;
          },
          or: (expr: string) => {
            entry.ors.push(expr);
            return builder;
          },
          select: async () => {
            mockTradeReadClient.updates.push(entry);
            return { data: [{ id: "n-1" }, { id: "n-2" }], error: null };
          },
        };
        return builder;
      },
    };

    const res = await markTradeNotificationsReadForUser({
      userId: "user-1",
      tradeId: targetTrade,
      client: fakeClient as any,
      nowIso: "2026-12-16T12:00:00.000Z",
    });
    expect(res.updated).toBe(2);
    expect(mockTradeReadClient.updates[0].eqs).toContainEqual(["user_id", "user-1"]);
    expect(mockTradeReadClient.updates[0].eqs).toContainEqual(["read_at:is", null]);
    expect(mockTradeReadClient.updates[0].ors[0]).toContain(`trade_id.eq.${targetTrade}`);
    expect(mockTradeReadClient.updates[0].ors[0]).toContain(`/?trade=${targetTrade}%`);
  });
});

describe("CE-02 Section 2: My Unreported Setups classification, filtering, pagination & non-punitive UI", () => {
  beforeEach(() => {
    currentSession.value = { user: { id: "user-1" } };
    mockUnreportedQuery.data = undefined;
    mockUnreportedQuery.isLoading = false;
    mockUnreportedQuery.isError = false;
  });

  it("distinguishes generated setups from confirmed Still Running trades and excludes WAIT/CONDITIONAL/final trades", () => {
    const generatedOpen = makeTrade({
      id: "a1111111-1111-4111-8111-111111111111",
      execution_state: "OPEN",
      pending_order_type: "BUY LIMIT",
      entry: null,
      pending_entry: 2645,
      pending_sl: 2635,
      pending_tp: 2670,
    });
    const stillRunning = makeTrade({
      id: "a2222222-2222-4222-8222-222222222222",
      pair: "BTCUSD",
      market: "Crypto",
      direction: "short",
      execution_state: "IN_TRADE",
    });
    const waitSetup = { ...makeTrade(), trade_bias: "WAIT" };
    const settledLoss = makeTrade({ status: "LOSS", user_outcome: "LOSS", settled_at: "2026-12-15T00:00:00Z" });

    expect(isUnreportedActionableSetup(generatedOpen)).toBe(true);
    expect(isUnreportedActionableSetup(stillRunning)).toBe(true);
    expect(isUnreportedActionableSetup(waitSetup)).toBe(false);
    expect(isUnreportedActionableSetup(settledLoss)).toBe(false);

    expect(matchesUnreportedFilter(generatedOpen, "awaiting")).toBe(true);
    expect(matchesUnreportedFilter(generatedOpen, "running")).toBe(false);
    expect(matchesUnreportedFilter(stillRunning, "running")).toBe(true);
    expect(matchesUnreportedFilter(stillRunning, "awaiting")).toBe(false);

    expect(classifyUnreportedSetup(generatedOpen)).toMatchObject({
      isConfirmedExecuted: false,
      classificationLabel: "Generated pending setup · awaiting entry",
      instrumentLabel: "XAUUSD (Forex)",
      directionLabel: "BUY",
      orderTypeLabel: "BUY LIMIT",
    });
    expect(classifyUnreportedSetup(stillRunning)).toMatchObject({
      isConfirmedExecuted: true,
      classificationLabel: "User-reported live trade · Still Running",
      instrumentLabel: "BTCUSD (Crypto)",
      directionLabel: "SELL",
      orderTypeLabel: "Market (Swing)",
    });
  });

  it("fetchUnreportedSetupsPage issues indexed paginated range queries and computes filter counts", async () => {
    const calls: Array<{ selectOpts: any; range: [number, number] | null; eqs: Array<[string, unknown]>; ors: string[] }> = [];
    const fakeClient = {
      from: () => {
        const call = { selectOpts: null as any, range: null as [number, number] | null, eqs: [] as Array<[string, unknown]>, ors: [] as string[] };
        const builder: any = {
          select: (_cols: string, opts?: any) => {
            call.selectOpts = opts ?? null;
            if (opts?.head) {
              // Deferred resolution on head count query
            }
            return builder;
          },
          eq: (c: string, v: unknown) => {
            call.eqs.push([c, v]);
            return builder;
          },
          is: (c: string, v: unknown) => {
            call.eqs.push([`${c}:is`, v]);
            return builder;
          },
          not: (c: string, op: string, v: unknown) => {
            call.eqs.push([`${c}:not:${op}`, v]);
            return builder;
          },
          or: (expr: string) => {
            call.ors.push(expr);
            return builder;
          },
          order: () => builder,
          range: async (from: number, to: number) => {
            call.range = [from, to];
            calls.push(call);
            return { data: [makeTrade()], count: 14, error: null };
          },
          then: (resolve: (v: any) => void) => {
            calls.push(call);
            const isRunningHead = call.eqs.some(([k, v]) => k === "execution_state" && v === "IN_TRADE");
            return resolve({ data: null, count: isRunningHead ? 3 : 14, error: null });
          },
        };
        return builder;
      },
    };

    const res = await fetchUnreportedSetupsPage({
      userId: "user-1",
      filter: "all",
      page: 1,
      pageSize: 10,
      client: fakeClient as any,
    });

    expect(res.totalFiltered).toBe(14);
    expect(res.allCount).toBe(14);
    expect(res.runningCount).toBe(3);
    expect(res.awaitingCount).toBe(11);
    expect(res.totalPages).toBe(2);
    expect(res.page).toBe(1);
    expect(calls[0].range).toEqual([10, 19]);
  });

  it("renders My Unreported Setups with distinction labels, instrument/direction/order type/date, SettleTradeControls, and pagination", () => {
    const setupOpen = makeTrade({
      id: "b1111111-1111-4111-8111-111111111111",
      pair: "EURUSD",
      market: "Forex",
      direction: "long",
      pending_order_type: "BUY LIMIT",
      entry: null,
      pending_entry: 1.08,
      pending_sl: 1.075,
      pending_tp: 1.095,
      execution_state: "OPEN",
    });
    const tradeRunning = makeTrade({
      id: "b2222222-2222-4222-8222-222222222222",
      pair: "XAUUSD",
      market: "Forex",
      direction: "short",
      execution_state: "IN_TRADE",
    });

    mockUnreportedQuery.data = {
      items: [setupOpen, tradeRunning],
      totalFiltered: 12,
      allCount: 12,
      awaitingCount: 9,
      runningCount: 3,
      page: 0,
      pageSize: 10,
      totalPages: 2,
    };

    const html = renderToStaticMarkup(React.createElement(UnreportedSetupsSection, { creator: CREATOR }));
    expect(html).toContain("My Unreported Setups");
    expect(html).toContain("Unfilled or unreported setups are never classified as losses");
    expect(html).toContain("All unreported");
    expect(html).toContain("Awaiting outcome");
    expect(html).toContain("Still Running");
    expect(html).toContain("Generated pending setup · awaiting entry");
    expect(html).toContain("User-reported live trade · Still Running");
    expect(html).toContain("EURUSD (Forex)");
    expect(html).toContain("BUY LIMIT");
    expect(html).toContain("Market (Swing)");
    expect(html).toContain("Update trade outcome");
    expect(html).toContain("Page 1 of 2");
  });
});
