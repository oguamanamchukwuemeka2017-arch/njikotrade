import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => () => ({}),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQuery: () => ({ data: undefined, isLoading: false }),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn(),
  };
});

vi.mock("@/lib/topup-sheet", () => ({
  openTopUpSheet: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "u-test" } }),
  useMyProfile: () => ({ data: null }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } },
}));

vi.mock("@/lib/scan.functions", () => ({
  analyzeChart: vi.fn(),
  detectChartMeta: vi.fn(),
  shareTradeToFeed: vi.fn(),
  enqueueScan: vi.fn(),
  runScanJob: vi.fn(),
  getScanJob: vi.fn(),
  getPriorCallForPair: vi.fn(),
  recordPriorOutcome: vi.fn(),
}));

vi.mock("@/lib/free-scan", () => ({
  useFreeScanStatus: () => ({ active: false, remaining: 0, used: 0, total: 3, ineligible: false }),
  useScanEntitlement: () => ({ hasPaidEntitlement: true }),
}));

vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));
vi.mock("@/components/FreeScanTrial", () => ({
  FreeScanProgressBanner: () => null,
  FreeTrialPill: () => null,
}));
vi.mock("@/components/FreeScanResultSection", () => ({
  FreeScanResultSection: () => null,
}));
vi.mock("@/components/SubscriptionPaywallSheet", () => ({
  SubscriptionPaywallSheet: () => null,
}));
vi.mock("@/components/WhatsAppChannelCard", () => ({
  WhatsAppChannelCard: () => null,
}));
vi.mock("@/components/NotifyMeAlert", () => ({
  NotifyMeAlert: () => null,
}));
vi.mock("@/components/ScanTimingCards", () => ({
  BinaryClockCard: () => null,
  CheckBackCard: () => null,
  OtcFeedBanner: () => null,
  PendingValidUntilCard: () => null,
}));
vi.mock("@/components/DynamicScanFields", () => ({
  DynamicScanFields: () => null,
}));

import { ScanResultView } from "@/routes/scan";

describe("ScanResultView risk cards", () => {
  it("renders nested string execution.risk_to_reward and hides Risk assessment when missing", () => {
    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "t-1",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: false,
        data: {
          score: 76,
          confidence_pct: 76,
          trade_bias: "PENDING ORDER",
          pending_order_type: "BUY LIMIT",
          pending_entry: 3340,
          pending_stop_loss: 3330,
          pending_take_profit: 3362,
          execution: { risk_to_reward: "1:2.2" },
        } as any,
      }),
    );

    expect(html).toContain("Risk : Reward");
    expect(html).toContain("1:2.20");
    expect(html).not.toContain("Risk assessment");
    expect(html).not.toContain("Not provided by analysis");
  });

  it("hides Risk assessment when null, empty, or whitespace-only while preserving Risk : Reward", () => {
    for (const emptyAssessment of [null, "", "   \t\n  "]) {
      const html = renderToStaticMarkup(
        React.createElement(ScanResultView, {
          tradeId: "t-empty",
          pair: "EURUSD",
          timeframe: "H1",
          isPropFirm: false,
          data: {
            score: 78,
            confidence_pct: 78,
            trade_bias: "BUY",
            entry: 1.085,
            stop_loss: 1.08,
            take_profit: 1.0955,
            risk_reward_ratio: 2.1,
            risk_assessment: emptyAssessment,
          } as any,
        }),
      );
      expect(html).toContain("Risk : Reward");
      expect(html).toContain("1:2.10");
      expect(html).not.toContain("Risk assessment");
      expect(html).not.toContain("Not provided by analysis");
    }
  });

  it("preserves valid risk_reward_ratio when risk_to_reward is null and renders assessment verbatim", () => {
    const assessment = "Moderate — defined invalidation below H1 swing low.";
    const html = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "t-2",
        pair: "EURUSD",
        timeframe: "H1",
        isPropFirm: false,
        data: {
          score: 80,
          confidence_pct: 80,
          trade_bias: "BUY",
          entry: 1.085,
          stop_loss: 1.08,
          take_profit: 1.0955,
          risk_to_reward: null,
          risk_reward_ratio: 2.1,
          risk_assessment: assessment,
        } as any,
      }),
    );

    expect(html).toContain("1:2.10");
    expect(html).toContain("Risk assessment");
    expect(html).toContain(assessment);
    expect(html).not.toContain("Not provided by analysis");
  });

  it("derives pending R:R when execution omits it and shows dash on WAIT/CONDITIONAL", () => {
    const pendingHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "t-3",
        pair: "GBPUSD",
        timeframe: "M15",
        isPropFirm: false,
        data: {
          score: 72,
          trade_bias: "PENDING ORDER",
          pending_order_type: "SELL LIMIT",
          pending_entry: 1.27,
          pending_stop_loss: 1.275,
          pending_take_profit: 1.2575,
        } as any,
      }),
    );
    expect(pendingHtml).toContain("1:2.50");
    expect(pendingHtml).not.toContain("Risk assessment");
    expect(pendingHtml).not.toContain("Not provided by analysis");

    const waitHtml = renderToStaticMarkup(
      React.createElement(ScanResultView, {
        tradeId: "t-4",
        pair: "XAUUSD",
        timeframe: "H1",
        isPropFirm: false,
        data: {
          score: 40,
          trade_bias: "WAIT",
          execution: { risk_to_reward: 2.5 },
          pending_order: {
            order_type: "BUY LIMIT",
            trigger_price: 3340,
            stop_loss: 3330,
            take_profit: 3365,
          },
        } as any,
      }),
    );
    expect(waitHtml).toContain("Risk : Reward");
    expect(waitHtml).toContain(">—<");
    expect(waitHtml).not.toContain("1:2.50");
    expect(waitHtml).not.toContain("Risk assessment");
    expect(waitHtml).not.toContain("Not provided by analysis");
  });
});
