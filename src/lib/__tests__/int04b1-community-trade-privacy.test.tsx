import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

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
vi.mock("@/components/TradeEvidenceViewer", () => ({ TradeEvidenceViewer: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/SettleTradeControls", () => ({ SettleTradeControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { TradeCard } from "@/components/TradeCard";
import { PUBLIC_FEED_TRADE_COLUMNS, type Creator, type FeedTrade } from "@/lib/feed";

const CREATOR: Creator = {
  id: "creator-owner-1",
  handle: "trader_a",
  display_name: "Trader A",
  avatar_url: null,
  followers_count: 10,
  win_rate: 70,
};

const PRIVATE_FIELDS = [
  "scan_audit",
  "detected_position",
  "open_position",
  "prop_firm_notes",
  "risk_assessment",
  "settlement_proof_path",
  "trigger_proof_path",
  "gates",
  "overall_rationale",
  "invalidation_reason",
  "flags",
  "management_action",
  "management_new_sl",
  "management_reasoning",
  "management_invalidation",
  "account_id",
  "position_key",
  "scan_id",
  "scan_duration_ms",
  "outcome_reported_by",
];

describe("INT-04B-1 Community Trade Privacy & Access-Control Protection", () => {
  it("keeps PUBLIC_FEED_TRADE_COLUMNS strictly free of private account/audit/proof-path columns", () => {
    const cols = PUBLIC_FEED_TRADE_COLUMNS.split(",").map((s) => s.trim());
    for (const priv of PRIVATE_FIELDS) {
      expect(cols).not.toContain(priv);
    }
    expect(cols).toContain("has_settlement_proof");
    expect(cols).toContain("is_additional_entry");
    expect(cols).toContain("is_pending_setup");
    expect(cols).toContain("pending_order_kind");
    expect(cols).toContain("has_entry_levels");
    expect(cols).toContain("has_sl_level");
    expect(cols).toContain("has_tp_level");
  });

  it("queries feed_trades_public rather than raw public.trades in public feed & creator profile routes", () => {
    const feedSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/feed.ts"), "utf8");
    const creatorSrc = fs.readFileSync(path.resolve(process.cwd(), "src/routes/u.$handle.tsx"), "utf8");
    expect(feedSrc).toContain('.from("feed_trades_public")');
    expect(feedSrc).not.toContain('.from("trades")');
    expect(creatorSrc).toContain('.from("feed_trades_public")');
    expect(creatorSrc).not.toContain('.from("trades")');
  });

  it("migrations 0042, 0043, and 0044 create feed_trades_public, harden view grants, remove shared SELECT on public.trades, and harden trade_unlocks", () => {
    const sqlProj = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0042_community_trade_privacy_projection.sql"),
      "utf8",
    );
    const sqlViewFix = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0043_community_trade_privacy_view_permissions.sql"),
      "utf8",
    );
    const sqlLock = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0044_community_trade_rls_lockdown.sql"),
      "utf8",
    );
    expect(sqlLock).toContain('DROP POLICY IF EXISTS "trades read shared or own" ON public.trades');
    expect(sqlLock).toContain('DROP POLICY IF EXISTS "trades read if unlocked" ON public.trades');
    expect(sqlLock).toContain('CREATE POLICY "trades read own"');
    expect(sqlLock).toContain("REVOKE ALL ON public.trades FROM PUBLIC, anon");
    expect(sqlLock).toContain("REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.trade_unlocks FROM PUBLIC, anon, authenticated");
    expect(sqlViewFix).toContain("CREATE OR REPLACE VIEW public.feed_trades_public AS");
    expect(sqlViewFix).toContain("REVOKE ALL ON public.feed_trades_public FROM PUBLIC, anon, authenticated");
    expect(sqlViewFix).toContain("GRANT SELECT ON public.feed_trades_public TO anon, authenticated, service_role");
    for (const priv of [
      "detected_position",
      "open_position",
      "prop_firm_notes",
      "risk_assessment",
      "gates",
      "overall_rationale",
      "invalidation_reason",
      "flags",
      "management_action",
      "management_new_sl",
      "management_reasoning",
      "management_invalidation",
      "trigger_proof_path",
    ]) {
      expect(sqlProj).not.toMatch(new RegExp(`\\bt\\.${priv}\\b`));
      expect(sqlViewFix).not.toMatch(new RegExp(`\\bt\\.${priv}\\b`));
    }
  });

  it("renders locked additional-entry card from DB-masked feed_trades_public row without leaking levels, direction, or creator private details", () => {
    const maskedPendingTrade: FeedTrade = {
      id: "trade-add-locked",
      user_id: "creator-owner-1",
      market: "Forex",
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Scalp",
      entry: null,
      sl: null,
      tp: null,
      tp1: null,
      tp2: null,
      tp3: null,
      direction: null,
      pending_order_type: null,
      pending_entry: null,
      pending_sl: null,
      pending_tp: null,
      pending_lot_size: null,
      status: "graded",
      score: 70,
      confidence_pct: 70,
      unlock_cost: 20,
      likes_count: 0,
      comments_count: 0,
      created_at: new Date().toISOString(),
      scanned_at: new Date().toISOString(),
      image_url: null,
      is_additional_entry: true,
      is_pending_setup: true,
      pending_order_kind: "LIMIT",
      has_entry_levels: true,
      has_sl_level: true,
      has_tp_level: true,
      has_settlement_proof: false,
      gates_passed: 4,
      risk_reward_ratio: 6.64,
      source: "ai",
    };

    const html = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: maskedPendingTrade,
        creator: CREATOR,
        isUnlocked: false,
        isShared: true,
      }),
    );

    expect(html).toContain("Pending setup — not live yet");
    expect(html).toContain("Evaluated as additional entry");
    expect(html).toContain("Order price");
    expect(html).toContain("Lot size");
    expect(html).toContain("Unlock full setup");
    expect(html).toContain("20 CR");
    expect(html).not.toContain("BUY LIMIT");
    expect(html).not.toContain("3630");
    expect(html).not.toContain("3617.5");
    expect(html).not.toContain("3713");
    expect(html).not.toContain("25,858");
    expect(html).not.toContain("-43.14");
    expect(html).not.toContain("0.06 lots");
    expect(html).not.toContain("Phase 1");
  });

  it("renders unlocked additional-entry setup cleanly and supports proof viewing via boolean has_settlement_proof", () => {
    const unlockedSettledTrade: FeedTrade = {
      id: "trade-add-unlocked",
      user_id: "creator-owner-1",
      market: "Forex",
      pair: "XAUUSD",
      timeframe: "H1",
      trade_type: "Scalp",
      entry: null,
      sl: null,
      tp: null,
      direction: "long",
      pending_order_type: "BUY LIMIT",
      pending_entry: 3630,
      pending_sl: 3617.5,
      pending_tp: 3713,
      pending_lot_size: null,
      status: "WIN",
      settled_at: new Date().toISOString(),
      settlement_verified: true,
      score: 70,
      confidence_pct: 70,
      unlock_cost: 20,
      likes_count: 1,
      comments_count: 0,
      created_at: new Date().toISOString(),
      scanned_at: new Date().toISOString(),
      image_url: null,
      is_additional_entry: true,
      is_pending_setup: true,
      pending_order_kind: "LIMIT",
      has_entry_levels: true,
      has_sl_level: true,
      has_tp_level: true,
      has_settlement_proof: true,
      gates_passed: 4,
      risk_reward_ratio: 6.64,
      source: "ai",
    };

    const html = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: unlockedSettledTrade,
        creator: CREATOR,
        isUnlocked: true,
        isShared: true,
      }),
    );

    expect(html).toContain("Evaluated as additional entry");
    expect(html).toContain("BUY");
    expect(html).toContain("3630");
    expect(html).toContain("3617.5");
    expect(html).toContain("3713");
    expect(html).toContain("View Trade Evidence");
    expect(html).not.toContain("25,858");
    expect(html).not.toContain("-43.14");
  });
});
