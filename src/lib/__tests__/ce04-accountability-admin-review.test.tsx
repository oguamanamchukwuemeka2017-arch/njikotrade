import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: React.ReactNode }) =>
    open ? React.createElement("div", { "data-testid": "dialog" }, children) : null,
  DialogContent: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "dialog-content" }, children),
  DialogHeader: ({ children }: { children?: React.ReactNode }) => React.createElement("div", null, children),
  DialogTitle: ({ children }: { children?: React.ReactNode }) => React.createElement("h3", null, children),
  DialogDescription: ({ children }: { children?: React.ReactNode }) => React.createElement("p", null, children),
}));
import {
  ACCOUNTABILITY_BADGE_DISCLAIMER,
  computeTraderAccountability,
  resolveAccountabilityBadge,
  type AccountabilityTradeInput,
} from "@/lib/trader-accountability";
import { getTraderAccountabilityBatchWithDeps } from "@/lib/trader-accountability.server";
import { AccountabilityBadgePill } from "@/components/AccountabilityBadgePill";
import { AccountabilityStatsCard } from "@/components/AccountabilityStatsCard";
import { TradeEvidenceViewer } from "@/components/TradeEvidenceViewer";
import {
  adminGetTradeEvidenceUrlServer,
  adminListTradesServer,
  setTradeStatusAdminServer,
  type AdminSecurityDeps,
} from "@/lib/admin-security.server";

const NOW_MS = Date.parse("2026-12-16T20:00:00Z");
const HOURS = 3_600_000;
const DAYS = 24 * HOURS;

function isoAgo(msAgo: number): string {
  return new Date(NOW_MS - msAgo).toISOString();
}

function makeSetup(
  idx: number,
  overrides: Partial<AccountabilityTradeInput> = {},
): AccountabilityTradeInput {
  return {
    id: `trade-${idx}`,
    user_id: "creator-1",
    pair: `PAIR${idx}`,
    timeframe: "15m",
    direction: "BUY",
    trade_bias: "BUY",
    trade_type: "Scalp",
    shared: true,
    unpublished_at: null,
    entry: 100 + idx,
    sl: 95 + idx,
    tp: 110 + idx,
    status: "WIN",
    execution_state: "IN_TRADE",
    user_outcome: "WIN",
    outcome_provenance: "user_reported",
    verification_method: "user_reported",
    settled_at: isoAgo(1 * HOURS),
    settlement_verified: false,
    settlement_note: null,
    created_at: isoAgo(48 * HOURS + idx * 600_000),
    ...overrides,
  };
}

describe("CE-04 Section 1: Trader Accountability Statistics", () => {
  it("computes metrics while excluding non-actionable scans, private scans, and not-yet-due setups without penalizing running trades", () => {
    const trades: AccountabilityTradeInput[] = [
      // 1-2: Reported executed outcomes (1 verified WIN, 1 user-reported LOSS)
      makeSetup(1, {
        status: "WIN",
        user_outcome: null,
        outcome_provenance: "admin_reviewed",
        verification_method: "admin_review",
        settlement_verified: true,
      }),
      makeSetup(2, {
        status: "LOSS",
        user_outcome: "LOSS",
        outcome_provenance: "user_reported",
        settlement_verified: false,
      }),
      // 3: Skipped setup ("Didn't take") — counts as reported terminal, not executed/loss
      makeSetup(3, {
        status: "VOID",
        user_outcome: "VOID",
        execution_state: "OPEN",
        settlement_note: "Didn't take the trade",
      }),
      // 4: Due unreported setup (> 2h for Scalp) — enters unreported denominator, never classified as loss
      makeSetup(4, {
        status: "OPEN",
        user_outcome: null,
        execution_state: "OPEN",
        settled_at: null,
        created_at: isoAgo(6 * HOURS),
      }),
      // 5: Active user-reported running trade (IN_TRADE within 14d Scalp window) — tracked separately, NOT penalized
      makeSetup(5, {
        status: "OPEN",
        user_outcome: null,
        execution_state: "IN_TRADE",
        settled_at: null,
        created_at: isoAgo(12 * HOURS),
      }),
      // 6: Not yet due open Scalp setup (30m old < 2h) — excluded from denominator
      makeSetup(6, {
        status: "OPEN",
        user_outcome: null,
        execution_state: "OPEN",
        settled_at: null,
        created_at: isoAgo(30 * 60_000),
      }),
      // 7: Non-actionable WAIT/CONDITIONAL scan — excluded even if user marked VOID
      makeSetup(7, {
        trade_bias: "CONDITIONAL",
        entry: null,
        sl: null,
        tp: null,
        status: "VOID",
        user_outcome: "VOID",
      }),
      // 8: Purely private scan (never shared) — excluded from community accountability
      makeSetup(8, {
        shared: false,
        unpublished_at: null,
      }),
    ];

    const summary = computeTraderAccountability(trades, NOW_MS);
    expect(summary.generatedSetupsCount).toBe(6); // setups 1..6 (excludes CONDITIONAL #7 and private #8)
    expect(summary.reportedTerminalCount).toBe(3); // #1 WIN, #2 LOSS, #3 skipped
    expect(summary.unreportedEligibleCount).toBe(1); // #4 overdue OPEN
    expect(summary.eligibleSetupsCount).toBe(4); // 3 reported + 1 unreported
    expect(summary.runningTradesCount).toBe(1); // #5 active IN_TRADE
    expect(summary.notYetDueCount).toBe(1); // #6 30m old
    expect(summary.nonActionableExcludedCount).toBe(1); // #7 CONDITIONAL
    expect(summary.executedTradesCount).toBe(2); // #1 and #2
    expect(summary.skippedSetupsCount).toBe(1); // #3 Didn't take
    expect(summary.verifiedOutcomesCount).toBe(1); // #1
    expect(summary.userReportedOutcomesCount).toBe(1); // #2
    expect(summary.reportingPct).toBe(75);
  });
});

describe("CE-04 Section 2: Accountability Badge Thresholds & Anti-Manipulation", () => {
  it("enforces exact sample sizes and reporting percentages across all 4 badge tiers", () => {
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 4, reportingPct: 100, executedTradesCount: 4 }),
    ).toBeNull();
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 5, reportingPct: 59.9, executedTradesCount: 3 }),
    ).toBeNull();
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 5, reportingPct: 60, executedTradesCount: 3 })?.tier,
    ).toBe("active_reporter");
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 10, reportingPct: 80, executedTradesCount: 8 })?.tier,
    ).toBe("accountable_trader");
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 20, reportingPct: 90, executedTradesCount: 18 })?.tier,
    ).toBe("consistent_reporter");
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 50, reportingPct: 94.9, executedTradesCount: 47 })?.tier,
    ).toBe("consistent_reporter");
    expect(
      resolveAccountabilityBadge({ eligibleSetupsCount: 50, reportingPct: 95, executedTradesCount: 48 })?.tier,
    ).toBe("elite_accountability");
  });

  it("blocks manipulation via unpublishing, duplicate bursts, stale IN_TRADE parking, and 100% Didn't-take spam", () => {
    // Unpublishing an overdue setup cannot hide it from unreportedEligibleCount
    const unpublishedOverdue = computeTraderAccountability(
      [
        ...Array.from({ length: 5 }, (_, i) => makeSetup(i + 1)),
        ...Array.from({ length: 5 }, (_, i) =>
          makeSetup(10 + i, {
            shared: false,
            unpublished_at: isoAgo(24 * HOURS),
            status: "OPEN",
            user_outcome: null,
            execution_state: "OPEN",
            settled_at: null,
          }),
        ),
      ],
      NOW_MS,
    );
    expect(unpublishedOverdue.eligibleSetupsCount).toBe(10);
    expect(unpublishedOverdue.unreportedEligibleCount).toBe(5);
    expect(unpublishedOverdue.reportingPct).toBe(50);
    expect(unpublishedOverdue.badge).toBeNull();

    // Rapid-fire duplicate setup burst (identical pair/timeframe/levels within 5 mins) is collapsed
    const burstBase = isoAgo(10 * HOURS);
    const burst = Array.from({ length: 6 }, (_, i) =>
      makeSetup(100 + i, {
        pair: "XAUUSD",
        entry: 2650,
        sl: 2640,
        tp: 2670,
        created_at: new Date(Date.parse(burstBase) + i * 30_000).toISOString(),
      }),
    );
    const burstSummary = computeTraderAccountability(burst, NOW_MS);
    expect(burstSummary.generatedSetupsCount).toBe(1);
    expect(burstSummary.duplicateSpamExcludedCount).toBe(5);
    expect(burstSummary.badge).toBeNull();

    // Unreported OPEN setup with the same fingerprint within 5 mins is NEVER excluded/hidden
    const unreportedBurst = computeTraderAccountability(
      [
        makeSetup(150, {
          pair: "XAUUSD",
          entry: 2650,
          sl: 2640,
          tp: 2670,
          created_at: burstBase,
        }),
        makeSetup(151, {
          pair: "XAUUSD",
          entry: 2650,
          sl: 2640,
          tp: 2670,
          status: "OPEN",
          user_outcome: null,
          execution_state: "OPEN",
          settled_at: null,
          created_at: new Date(Date.parse(burstBase) + 60_000).toISOString(),
        }),
      ],
      NOW_MS,
    );
    expect(unreportedBurst.reportedTerminalCount).toBe(1);
    expect(unreportedBurst.unreportedEligibleCount).toBe(1);
    expect(unreportedBurst.reportingPct).toBe(50);

    // Stale IN_TRADE parked past 14d (Scalp maxTradeAgeMs) counts as overdue unreported (not a loss)
    const staleInTrade = computeTraderAccountability(
      [
        ...Array.from({ length: 5 }, (_, i) => makeSetup(200 + i)),
        ...Array.from({ length: 5 }, (_, i) =>
          makeSetup(210 + i, {
            status: "OPEN",
            user_outcome: null,
            execution_state: "IN_TRADE",
            settled_at: null,
            created_at: isoAgo(16 * DAYS + i * HOURS),
          }),
        ),
      ],
      NOW_MS,
    );
    expect(staleInTrade.runningTradesCount).toBe(0);
    expect(staleInTrade.staleRunningCount).toBe(5);
    expect(staleInTrade.unreportedEligibleCount).toBe(5);
    expect(staleInTrade.reportingPct).toBe(50);
    const staleHtml = renderToStaticMarkup(
      React.createElement(AccountabilityStatsCard, { summary: staleInTrade }),
    );
    expect(staleHtml).toContain("past the review window (14d/30d)");
    expect(staleHtml).toContain("not classified as a loss or closed");

    // 100% artificial "Didn't take" setups with 0 executed trades earns no badge
    const allSkipped = computeTraderAccountability(
      Array.from({ length: 10 }, (_, i) =>
        makeSetup(300 + i, {
          status: "VOID",
          user_outcome: "VOID",
          execution_state: "OPEN",
          settlement_note: "Didn't take the trade",
        }),
      ),
      NOW_MS,
    );
    expect(allSkipped.skippedSetupsCount).toBe(10);
    expect(allSkipped.executedTradesCount).toBe(0);
    expect(allSkipped.badge).toBeNull();
  });

  it("renders accountability badges and stats card with explicit non-skill disclaimer", () => {
    const summary = computeTraderAccountability(
      Array.from({ length: 10 }, (_, i) => makeSetup(i + 1)),
      NOW_MS,
    );
    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(AccountabilityBadgePill, { badge: summary.badge, reportingPct: summary.reportingPct, compact: true }),
        React.createElement(AccountabilityStatsCard, { summary }),
      ),
    );
    expect(html).toContain("Accountable");
    expect(html).toContain("Accountable Trader");
    expect(html).toContain(ACCOUNTABILITY_BADGE_DISCLAIMER);
    expect(html).toContain("Missing or running setups are never classified as losses");
  });
});

describe("CE-04 Section 3 & 4: Batched Aggregation & Admin Proof Review Security", () => {
  const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const SESSION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const TRADE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const CREATOR_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  function makeAdminDeps(overrides: Partial<AdminSecurityDeps> = {}): {
    deps: AdminSecurityDeps;
    auditLogs: Array<{ action: string; resourceId?: string | null; metadata?: unknown }>;
    setStatusCalls: Array<{ tradeId: string; status: string }>;
  } {
    const auditLogs: Array<{ action: string; resourceId?: string | null; metadata?: unknown }> = [];
    const setStatusCalls: Array<{ tradeId: string; status: string }> = [];
    const deps: AdminSecurityDeps = {
      atomicSuccessAudit: true,
      hasAdminRole: async (uid) => uid === ADMIN_ID,
      recordAudit: async (entry) => {
        auditLogs.push({
          action: entry.action,
          resourceId: entry.resourceId,
          metadata: entry.metadata,
        });
        return "audit-1";
      },
      hasAdminPin: async () => true,
      getAdminPinLockout: async () => null,
      issueStepUp: async () => ({ ok: true }),
      verifyStepUp: async ({ userId, token, authSessionId }) =>
        userId === ADMIN_ID && token === "valid-stepup" && authSessionId === SESSION_ID
          ? { ok: true, stepup_id: "step-1", expires_at: new Date(NOW_MS + 600_000).toISOString() }
          : { ok: false, error: "invalid_stepup_token" },
      revokeStepUp: async () => 0,
      setAdminPin: async () => ({ ok: true, revoked_sessions: 0 }),
      listAuditLogs: async () => [],
      listAiPromptsMeta: async () => [],
      getAiPromptById: async () => null,
      insertAiPrompt: async () => ({
        id: "p1",
        version_label: "v1",
        char_count: 10,
        active: true,
        updated_at: NOW_MS.toString(),
        created_at: NOW_MS.toString(),
        kind: "core",
      }),
      updateAiPrompt: async () => null,
      activateAiPrompt: async () => {},
      listUsers: async () => [],
      adjustCredits: async () => 0,
      resetFreeScans: async () => 0,
      grantAdminRole: async () => {},
      setCreatorFlags: async () => {},
      listTrades: async () => [],
      setTradeStatus: async ({ tradeId, status }) => {
        setStatusCalls.push({ tradeId, status });
      },
      getTradeEvidenceUrl: async () => ({
        ok: true,
        url: "https://storage.example/signed-proof",
        expiresIn: 600,
      }),
      listPayouts: async () => [],
      resolvePayout: async () => {},
      listUnresolvedTrades: async () => [],
      flagUnresolvedTrades: async () => 0,
      updatePlatformSettings: async () => {},
      ...overrides,
    };
    return { deps, auditLogs, setStatusCalls };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("paginates batched accountability queries without N+1 per-card queries", async () => {
    const pages: number[] = [];
    const page1 = Array.from({ length: 1000 }, (_, i) =>
      makeSetup(i + 1, { user_id: CREATOR_ID }),
    );
    const page2 = [makeSetup(1001, { user_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" })];

    const res = await getTraderAccountabilityBatchWithDeps(
      [CREATOR_ID, CREATOR_ID, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
      {
        nowMs: () => NOW_MS,
        fetchPublishedTradesPage: async (_ids, from) => {
          pages.push(from);
          return from === 0 ? page1 : page2;
        },
      },
    );

    expect(pages).toEqual([0, 1000]);
    expect(res[CREATOR_ID].eligibleSetupsCount).toBe(1000);
    expect(res[CREATOR_ID].badge?.tier).toBe("elite_accountability");
    expect(res["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"].eligibleSetupsCount).toBe(1);
    expect(res["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"].badge).toBeNull();
  });

  it("enforces admin step-up + audits proof inspection without auto-verifying outcomes or leaking paths, and allows BE moderation", async () => {
    const { deps, auditLogs, setStatusCalls } = makeAdminDeps({
      listTrades: async () => [
        {
          id: TRADE_ID,
          user_id: CREATOR_ID,
          market: "Forex",
          pair: "XAUUSD",
          timeframe: "H1",
          trade_type: "Single",
          status: "WIN",
          score: 85,
          created_at: isoAgo(3 * HOURS),
          shared: true,
          settled_at: isoAgo(1 * HOURS),
          execution_state: "IN_TRADE",
          user_outcome: "WIN",
          outcome_target: "TP1",
          outcome_platform: "MT5",
          outcome_provenance: "user_reported",
          settlement_verified: false,
          verification_method: "user_reported",
          has_proof: true,
        },
      ],
    });

    // Non-admin / missing step-up rejected for proof access
    await expect(
      adminGetTradeEvidenceUrlServer(
        {
          actorUserId: CREATOR_ID,
          authSessionId: SESSION_ID,
          stepUpToken: "valid-stepup",
          tradeId: TRADE_ID,
        },
        deps,
      ),
    ).rejects.toThrow("Forbidden");

    // Step-up verified admin can inspect signed URL without altering settlement_verified
    const viewRes = await adminGetTradeEvidenceUrlServer(
      {
        actorUserId: ADMIN_ID,
        authSessionId: SESSION_ID,
        stepUpToken: "valid-stepup",
        tradeId: TRADE_ID,
      },
      deps,
    );
    expect(viewRes).toEqual({
      ok: true,
      url: "https://storage.example/signed-proof",
      expiresIn: 600,
    });
    expect(setStatusCalls).toHaveLength(0);
    expect(auditLogs.some((a) => a.action === "trade.evidence.view" && a.resourceId === TRADE_ID)).toBe(true);

    // Admin listTrades returns has_proof without exposing raw path
    const rows = await adminListTradesServer(
      {
        actorUserId: ADMIN_ID,
        authSessionId: SESSION_ID,
        stepUpToken: "valid-stepup",
        filter: "All",
        limit: 50,
        offset: 0,
      },
      deps,
    );
    expect(rows[0].has_proof).toBe(true);
    expect(rows[0]).not.toHaveProperty("settlement_proof_path");

    // BREAK-EVEN moderation flows cleanly through step-up audited action
    await setTradeStatusAdminServer(
      {
        actorUserId: ADMIN_ID,
        authSessionId: SESSION_ID,
        stepUpToken: "valid-stepup",
        tradeId: TRADE_ID,
        status: "BE",
      },
      deps,
    );
    expect(setStatusCalls).toEqual([{ tradeId: TRADE_ID, status: "BE" }]);

    // Reused TradeEvidenceViewer renders custom fetchEvidenceUrl and explicit unverified notice
    const viewerHtml = renderToStaticMarkup(
      React.createElement(TradeEvidenceViewer, {
        tradeId: TRADE_ID,
        pair: "XAUUSD",
        timeframe: "H1",
        badgeLabel: "WIN — TP1",
        platform: "MT5",
        isVerified: false,
        fetchEvidenceUrl: async () => viewRes,
        open: true,
        onOpenChange: () => {},
      }),
    );
    expect(viewerHtml).toContain("not automatically verified");
    expect(viewerHtml).toContain("MetaTrader 5");

    // TradesTab renders BE button, View proof button, Didn't take distinction, and never exposes settlement_proof_path
    const adminSource = readFileSync(
      path.resolve(process.cwd(), "src/routes/admin.tsx"),
      "utf8",
    );
    expect(adminSource).toContain('nextStatus: "BE"');
    expect(adminSource).toContain("Didn't take trade (Void)");
    expect(adminSource).toContain("VOID (Cancelled/Closed)");
    expect(adminSource).toContain("View proof");
    expect(adminSource).toContain("Creator-reported (Unverified)");
    expect(adminSource).not.toContain("settlement_proof_path");
  });
});
