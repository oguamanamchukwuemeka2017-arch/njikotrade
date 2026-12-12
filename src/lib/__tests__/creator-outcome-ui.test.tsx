import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { currentSession, reportTradeOutcomeMock } = vi.hoisted(() => ({
  currentSession: { value: { user: { id: "creator-1" } } as { user: { id: string } } | null },
  reportTradeOutcomeMock: vi.fn(),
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

vi.mock("@/lib/settlement.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/settlement.functions")>();
  return {
    ...actual,
    reportTradeOutcome: reportTradeOutcomeMock,
  };
});

vi.mock("@/lib/session", () => ({
  useSession: () => currentSession.value,
  useMyProfile: () => ({
    data: { account_size: 10000, risk_per_trade_pct: 1, account_currency: "USD" },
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
vi.mock("@/components/ShareSheet", () => ({ ShareSheet: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { TradeCard } from "@/components/TradeCard";
import { resolveTradeOutcomeDisplay } from "@/lib/trade-outcomes";
import type { Creator, FeedTrade } from "@/lib/feed";

const CREATOR: Creator = {
  id: "creator-1",
  handle: "traderone",
  display_name: "Trader One",
  avatar_url: null,
  followers_count: 15,
  win_rate: 75,
};

function makeTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "creator-1",
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    entry: 2650,
    sl: 2640,
    tp: 2670,
    status: "graded",
    score: 80,
    unlock_cost: 50,
    likes_count: 2,
    comments_count: 4,
    trade_type: "Swing",
    created_at: "2026-12-12T10:00:00.000Z",
    scanned_at: "2026-12-12T10:00:00.000Z",
    image_url: null,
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

describe("Phase 7C outcome display resolution", () => {
  it("maps OPEN, IN_TRADE, final User-reported outcomes, and Verified outcomes cleanly", () => {
    expect(resolveTradeOutcomeDisplay(makeTrade({ execution_state: "OPEN" }))).toMatchObject({
      badgeKey: "STILL_OPEN",
      badgeLabel: "STILL OPEN",
      isFinal: false,
      isUserReported: false,
      isVerified: false,
    });

    expect(resolveTradeOutcomeDisplay(makeTrade({ execution_state: "IN_TRADE" }))).toMatchObject({
      badgeKey: "IN_TRADE",
      badgeLabel: "RUNNING",
      isFinal: false,
      isUserReported: false,
      isVerified: false,
    });

    for (const [outcome, label] of [
      ["WIN", "WIN"],
      ["LOSS", "LOSS"],
      ["BE", "BREAK-EVEN"],
      ["VOID", "VOID"],
    ] as const) {
      expect(
        resolveTradeOutcomeDisplay(
          makeTrade({
            status: outcome,
            user_outcome: outcome,
            outcome_provenance: "user_reported",
            verification_method: "user_reported",
            settled_at: "2026-12-12T11:00:00.000Z",
            settlement_verified: false,
          }),
        ),
      ).toMatchObject({
        badgeKey: outcome,
        badgeLabel: label,
        isFinal: true,
        isUserReported: true,
        isVerified: false,
      });
    }

    expect(
      resolveTradeOutcomeDisplay(
        makeTrade({
          status: "WIN",
          settlement_verified: true,
          settled_at: "2026-12-12T11:00:00.000Z",
          verification_method: "screenshot",
        }),
      ),
    ).toMatchObject({
      badgeKey: "WIN",
      badgeLabel: "WIN",
      isFinal: true,
      isUserReported: false,
      isVerified: true,
    });
  });
});

describe("Phase 7C creator outcome reporting UI & spectator restrictions", () => {
  beforeEach(() => {
    currentSession.value = { user: { id: "creator-1" } };
    reportTradeOutcomeMock.mockReset();
  });

  it("shows all creator outcome choices on creator's own unsettled post and locks backwards OPEN when RUNNING", () => {
    const openHtml = renderToStaticMarkup(
      React.createElement(TradeCard, { trade: makeTrade({ execution_state: "OPEN" }), creator: CREATOR, isUnlocked: true }),
    );
    expect(openHtml).toContain("STILL OPEN");
    expect(openHtml).toContain("Update trade outcome");
    expect(openHtml).toContain("STILL RUNNING");
    expect(openHtml).toContain("I&#x27;M ALREADY ON THE TRADE");
    expect(openHtml).toContain("WIN");
    expect(openHtml).toContain("LOSS");
    expect(openHtml).toContain("BREAK-EVEN");
    expect(openHtml).toContain("VOID / CANCELLED");
    expect(openHtml).not.toContain("Upload profit screenshot");

    const runningHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeTrade({ execution_state: "IN_TRADE" }),
        creator: CREATOR,
        isUnlocked: true,
      }),
    );
    expect(runningHtml).toContain("RUNNING");
    expect(runningHtml).toContain("Status: Running (entered)");
    expect(runningHtml).toMatch(/disabled=""[^>]*>.*STILL RUNNING/);
  });

  it("hides outcome controls once a final user-reported outcome exists and renders User-reported (never Verified)", () => {
    const winHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeTrade({
          status: "WIN",
          user_outcome: "WIN",
          outcome_provenance: "user_reported",
          verification_method: "user_reported",
          settled_at: "2026-12-12T11:00:00.000Z",
          settlement_verified: false,
          settlement_note: "Closed at TP1",
        }),
        creator: CREATOR,
        isUnlocked: true,
      }),
    );
    expect(winHtml).toContain("WIN");
    expect(winHtml).toContain("User-reported");
    expect(winHtml).toContain("Creator note:");
    expect(winHtml).toContain("Closed at TP1");
    expect(winHtml).not.toContain("Verified");
    expect(winHtml).not.toContain("Update trade outcome");
    expect(winHtml).not.toContain("I&#x27;M ALREADY ON THE TRADE");
  });

  it("never renders outcome reporting controls for spectators or signed-out viewers while preserving badges and social actions", () => {
    currentSession.value = { user: { id: "spectator-9" } };
    const spectatorHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeTrade({ execution_state: "IN_TRADE" }),
        creator: CREATOR,
        isUnlocked: false,
      }),
    );
    expect(spectatorHtml).toContain("RUNNING");
    expect(spectatorHtml).toContain("Comments");
    expect(spectatorHtml).toContain("Like");
    expect(spectatorHtml).not.toContain("Update trade outcome");
    expect(spectatorHtml).not.toContain("I&#x27;M ALREADY ON THE TRADE");
    expect(spectatorHtml).not.toContain("VOID / CANCELLED");

    currentSession.value = null;
    const anonHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeTrade({
          status: "BE",
          user_outcome: "BE",
          outcome_provenance: "user_reported",
          settled_at: "2026-12-12T11:00:00.000Z",
          settlement_verified: false,
        }),
        creator: CREATOR,
        isUnlocked: false,
      }),
    );
    expect(anonHtml).toContain("BREAK-EVEN");
    expect(anonHtml).toContain("User-reported");
    expect(anonHtml).not.toContain("Verified");
    expect(anonHtml).not.toContain("Update trade outcome");
  });

  it("keeps multiple scans for the same pair by the same creator completely independent per trade ID", () => {
    const scan1 = makeTrade({
      id: "aaaa1111-1111-4111-8111-111111111111",
      pair: "XAUUSD",
      execution_state: "IN_TRADE",
    });
    const scan2 = makeTrade({
      id: "aaaa2222-2222-4222-8222-222222222222",
      pair: "XAUUSD",
      status: "WIN",
      user_outcome: "WIN",
      outcome_provenance: "user_reported",
      verification_method: "user_reported",
      settled_at: "2026-12-12T11:10:00.000Z",
      settlement_verified: false,
    });

    const html1 = renderToStaticMarkup(
      React.createElement(TradeCard, { trade: scan1, creator: CREATOR, isUnlocked: true }),
    );
    const html2 = renderToStaticMarkup(
      React.createElement(TradeCard, { trade: scan2, creator: CREATOR, isUnlocked: true }),
    );

    expect(html1).toContain("RUNNING");
    expect(html1).toContain("Update trade outcome");
    expect(html1).not.toContain(">User-reported<");

    expect(html2).toContain("WIN");
    expect(html2).toContain(">User-reported<");
    expect(html2).not.toContain("Update trade outcome");
  });
});
