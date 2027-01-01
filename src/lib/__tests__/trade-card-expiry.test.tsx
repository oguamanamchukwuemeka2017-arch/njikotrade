import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => React.createElement("a", null, children),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn() },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "viewer-user-id" } }),
  useMyProfile: () => ({ data: { account_size: 10000, risk_per_trade_pct: 1, account_currency: "USD" } }),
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
vi.mock("@/components/ShareSheet", () => ({ ShareSheet: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/SettleTradeControls", () => ({ SettleTradeControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { TradeCard } from "@/components/TradeCard";
import { formatReminderLocalTime, resolveAuthoritativeSetupExpiry } from "@/lib/dynamic-scan-reminders";
import { isFeedExpired, type Creator, type FeedTrade } from "@/lib/feed";

const CREATOR: Creator = {
  id: "creator-1",
  handle: "joshdehustler2017",
  display_name: "chukwuemeka",
  avatar_url: null,
  followers_count: 127,
  win_rate: 80.7,
};

function makeTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: "trade-1",
    user_id: "creator-1",
    pair: "XAUUSD",
    market: "Forex",
    timeframe: "H1",
    trade_type: "Swing",
    direction: "short",
    score: 82,
    entry: 4243.93,
    sl: 4253.8,
    tp: 4227.5,
    status: "WIN",
    gates_passed: 4,
    risk_reward_ratio: 1.66,
    unlock_cost: 30,
    likes_count: 3,
    comments_count: 1,
    created_at: "2026-08-07T00:29:21.133Z",
    scanned_at: "2026-08-07T00:29:21.133Z",
    entry_window_minutes: null,
    settled_at: "2026-08-07T04:00:00.000Z",
    settlement_verified: true,
    unresolved: false,
    pending_order_type: null,
    pending_entry: null,
    pending_sl: null,
    pending_tp: null,
    pending_lot_size: null,
    management_next_check: null,
    triggered_at: null,
    trigger_verified: false,
    source: "ai",
    manual_note: null,
    ...overrides,
  };
}

function renderCard(trade: FeedTrade, { isUnlocked = false }: { isUnlocked?: boolean } = {}) {
  return renderToStaticMarkup(
    React.createElement(TradeCard, {
      trade,
      creator: CREATOR,
      isUnlocked,
    }),
  );
}

describe("TradeCard and isFeedExpired timeframe expiry preservation", () => {
  test("settled verified WIN with missing entry shows historical expiry warning instead of cancel-order banner", () => {
    const trade = makeTrade({
      entry: null,
      sl: null,
      tp: null,
      pending_order_type: "SELL LIMIT",
      pending_entry: 4494.5,
      pending_sl: 4498.2,
      pending_tp: 4483.5,
      status: "WIN",
      settlement_verified: true,
      outcome_provenance: "screenshot_verified",
      verification_method: "screenshot",
      settled_at: "2026-08-23T18:10:01.275Z",
      created_at: "2026-08-20T07:14:56.751Z",
      scanned_at: "2026-08-20T07:14:56.751Z",
    });

    // Missing entry/sl/tp columns stay non-actionable for isFeedExpired just as before.
    expect(isFeedExpired(trade, new Date("2026-12-09T17:00:00Z").getTime())).toBe(false);

    const html = renderCard(trade, { isUnlocked: false });
    expect(html).toContain("Verified");
    expect(html).toContain("WIN");
    expect(html).toContain("SELL");
    expect(html).toContain("Order price");
    expect(html).toContain("4494.5");
    expect(html).toContain("Entry window closed — do not enter");
    expect(html).toContain("free to view");
    expect(html).toContain("Historical setup — free to view");
    expect(html).toContain(" · entry window closed");
    expect(html).toContain("opacity-70");
    expect(html).not.toContain("EXPIRED - cancel this order");
    expect(html).not.toContain("Pending setup — not live yet");
    expect(html).not.toContain("Entry open");
  });

  test("settled verified WIN with expired entry window keeps verified WIN alongside expiry warning", () => {
    const trade = makeTrade({
      entry: 4243.93,
      sl: 4253.8,
      tp: 4227.5,
      status: "WIN",
      settlement_verified: true,
      outcome_provenance: "screenshot_verified",
      verification_method: "screenshot",
      settled_at: "2026-08-07T04:00:00.000Z",
      created_at: "2026-08-07T00:29:21.133Z",
      scanned_at: "2026-08-07T00:29:21.133Z",
    });

    // Timeframe-based expiry still applies regardless of settled_at.
    expect(isFeedExpired(trade, new Date("2026-12-09T17:00:00Z").getTime())).toBe(true);
    // And an actionable settled trade inside its timeframe window is not expired yet.
    expect(isFeedExpired(trade, new Date("2026-08-07T01:00:00.000Z").getTime())).toBe(false);

    const lockedHtml = renderCard(trade, { isUnlocked: false });
    expect(lockedHtml).toContain("Verified");
    expect(lockedHtml).toContain("WIN");
    expect(lockedHtml).toContain("Entry window closed — do not enter");
    expect(lockedHtml).toContain("Unlock expired setup");
    expect(lockedHtml).toContain("opacity-70");
    expect(lockedHtml).not.toContain("EXPIRED - cancel this order");

    const unlockedHtml = renderCard(trade, { isUnlocked: true });
    expect(unlockedHtml).toContain("Verified");
    expect(unlockedHtml).toContain("WIN");
    expect(unlockedHtml).toContain("4243.93");
    expect(unlockedHtml).toContain("Entry window closed — do not enter");
    expect(unlockedHtml).toContain(" · entry window closed");
    expect(unlockedHtml).toContain("opacity-70");
  });

  test("unsettled pending order that has genuinely expired still shows cancel-order banner", () => {
    const trade = makeTrade({
      entry: null,
      sl: null,
      tp: null,
      pending_order_type: "BUY LIMIT",
      pending_entry: 4400,
      pending_sl: 4390,
      pending_tp: 4420,
      status: "PENDING",
      settled_at: null,
      settlement_verified: false,
      created_at: "2026-08-20T07:14:56.751Z",
      scanned_at: "2026-08-20T07:14:56.751Z",
    });

    const html = renderCard(trade, { isUnlocked: false });
    expect(html).toContain("Pending setup — not live yet");
    expect(html).toContain("EXPIRED - cancel this order on your platform and scan again");
    expect(html).toContain("Expired setup — free to view");
    expect(html).toContain("opacity-70");
  });

  test("unsettled actionable trade with an expired entry window still shows entry-window closed warning", () => {
    const trade = makeTrade({
      entry: 4243.93,
      sl: 4253.8,
      tp: 4227.5,
      status: "graded",
      settled_at: null,
      settlement_verified: false,
      created_at: "2026-08-07T00:29:21.133Z",
      scanned_at: "2026-08-07T00:29:21.133Z",
    });

    expect(isFeedExpired(trade, new Date("2026-12-09T17:00:00Z").getTime())).toBe(true);

    const lockedHtml = renderCard(trade, { isUnlocked: false });
    expect(lockedHtml).toContain("Entry window closed — do not enter");
    expect(lockedHtml).toContain("Unlock expired setup");
    expect(lockedHtml).toContain("opacity-70");

    const unlockedHtml = renderCard(trade, { isUnlocked: true });
    expect(unlockedHtml).toContain("Entry window closed — do not enter");
    expect(unlockedHtml).toContain(" · entry window closed");
    expect(unlockedHtml).toContain("opacity-70");
  });

  test("unsettled pending SELL LIMIT renders Option 3A deterministic expiry clock matching resolveAuthoritativeSetupExpiry", () => {
    const recentScan = new Date(Date.now() - 5 * 60_000).toISOString();
    const trade = makeTrade({
      entry: null,
      sl: null,
      tp: null,
      timeframe: "H1",
      trade_type: "Scalp",
      direction: "short",
      pending_order_type: "SELL LIMIT",
      pending_entry: 3731,
      pending_sl: 3745,
      pending_tp: 3697,
      status: "graded",
      settled_at: null,
      settlement_verified: false,
      created_at: recentScan,
      scanned_at: recentScan,
    });
    const authoritative = resolveAuthoritativeSetupExpiry({
      isBinary: false,
      scannedAt: recentScan,
      timeframe: "H1",
      orderType: "SELL LIMIT",
      userTimeZone: "Africa/Lagos",
    })!;
    const expectedClock = formatReminderLocalTime(authoritative.remindAt, "Africa/Lagos")!;
    const html = renderCard(trade, { isUnlocked: true });
    expect(html).toContain("Order valid");
    expect(html).toContain("pending window");
    expect(html).toContain(`until ${expectedClock}`);
  });
});
