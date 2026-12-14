import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  rpcMock,
  fromMock,
  toastSuccess,
  toastError,
  hookState,
} = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  hookState: {
    states: [] as unknown[],
    refs: [] as { current: unknown }[],
    cursor: 0,
    refCursor: 0,
    queryResults: new Map<string, unknown>(),
    pendingMutations: new Set<string>(),
  },
}));

function resetHookCursors() {
  hookState.cursor = 0;
  hookState.refCursor = 0;
}

function resetAllHarness() {
  hookState.states = [];
  hookState.refs = [];
  hookState.cursor = 0;
  hookState.refCursor = 0;
  hookState.pendingMutations.clear();
}

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (init: unknown) => {
      const idx = hookState.cursor++;
      if (!(idx in hookState.states)) {
        hookState.states[idx] = typeof init === "function" ? (init as () => unknown)() : init;
      }
      const setState = (next: unknown) => {
        hookState.states[idx] =
          typeof next === "function" ? (next as (prev: unknown) => unknown)(hookState.states[idx]) : next;
      };
      return [hookState.states[idx], setState];
    },
    useRef: (init: unknown) => {
      const idx = hookState.refCursor++;
      if (!(idx in hookState.refs)) {
        hookState.refs[idx] = { current: init };
      }
      return hookState.refs[idx];
    },
    useEffect: () => {},
  };
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => () => ({}),
    Link: ({ children, to, className }: { children: React.ReactNode; to: string; className?: string }) =>
      React.createElement("a", { href: to, className }, children),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: (opts: { queryKey: unknown[] }) => {
    const key = JSON.stringify(opts.queryKey);
    return {
      data: hookState.queryResults.has(key) ? hookState.queryResults.get(key) : [],
      isLoading: false,
      refetch: vi.fn(),
    };
  },
  useMutation: () => ({
    isPending: false,
    mutate: vi.fn(),
  }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "admin-1" } }),
}));

vi.mock("@/lib/expiry", () => ({
  expiresAt: () => Date.now() + 60_000,
}));

vi.mock("@/lib/admin-credentials.functions", () => ({
  getGeminiConfigSummary: vi.fn(), saveGeminiKeyConfig: vi.fn(), testSavedGeminiKey: vi.fn(),
  getPaymentProviderSummary: vi.fn(), savePaymentProviderConfig: vi.fn(),
}));

vi.mock("@/lib/admin-security.functions", () => ({
  getAdminStepUpStatus: vi.fn().mockResolvedValue({ hasPin: true, lockedUntil: null }),
  issueAdminStepUp: vi.fn(),
  revokeAdminStepUp: vi.fn(),
  changeAdminPin: vi.fn(),
  listAdminAuditLogs: vi.fn().mockResolvedValue([]),
  listAiPrompts: vi.fn().mockResolvedValue([]),
  getAiPromptForEdit: vi.fn(),
  saveAiPromptVersion: vi.fn(),
  activateAiPromptVersion: vi.fn(),
  adminListUsers: vi.fn().mockResolvedValue([]),
  adjustUserCredits: vi.fn(),
  adminResetFreeScans: vi.fn(),
  grantAdminRole: vi.fn(),
  adminSetCreatorFlags: vi.fn(),
  adminListTrades: vi.fn().mockResolvedValue([]),
  setTradeStatusAdmin: vi.fn(),
  adminListPayouts: vi.fn().mockResolvedValue([]),
  adminResolvePayout: vi.fn(),
  adminListUnresolvedTrades: vi.fn().mockResolvedValue([]),
  flagUnresolvedTradesAdmin: vi.fn(),
  savePaymentMethodFlags: vi.fn(),
  saveCreatorRevenueShare: vi.fn(),
  saveCommunityLinks: vi.fn(),
  getScanFieldMapAdmin: vi.fn().mockResolvedValue({}),
  saveScanFieldMapAdmin: vi.fn(),
  saveMinStopSettingsAdmin: vi.fn(),
  saveMonetizationSettingsAdmin: vi.fn(),
  saveAdNetworkAdmin: vi.fn(),
  saveSocialLinkAdmin: vi.fn(),
  saveTutorialLinkAdmin: vi.fn(),
  deleteTutorialLinkAdmin: vi.fn(),
  reorderTutorialLinkAdmin: vi.fn(),
}));

vi.mock("@/lib/ai-config.functions", () => ({
  testGeminiKey: vi.fn(),
  geminiKeyStatus: vi.fn(),
  refreshGeminiKey: vi.fn(),
  GEMINI_KEY_ERROR: "Invalid key",
}));

vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open?: boolean; children: React.ReactNode }) =>
    open ? React.createElement("div", null, children) : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => React.createElement("h2", null, children),
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
  AlertDialogAction: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
}));

import {
  AdminSectionContent,
  TradesTab,
  filterAdminTrades,
  type AdminModerationTradeRow,
} from "@/routes/admin";
import { DropoffFunnelCard } from "@/components/admin/DropoffFunnelCard";
import { OnboardingFunnelCard } from "@/components/admin/OnboardingFunnelCard";
import { SecuritySettingsSection } from "@/components/admin/SecuritySettingsSection";

const sampleTrades: AdminModerationTradeRow[] = [
  {
    id: "t-pending",
    user_id: "u1",
    market: "FX",
    pair: "EURUSD",
    timeframe: "H1",
    trade_type: "Scalp",
    status: "PENDING",
    score: 70,
    created_at: "2026-12-13T10:00:00Z",
    shared: true,
    settled_at: null,
    execution_state: "OPEN",
    user_outcome: null,
    outcome_target: null,
    outcome_provenance: null,
    settlement_verified: false,
    verification_method: null,
  },
  {
    id: "t-running",
    user_id: "u1",
    market: "FX",
    pair: "XAUUSD",
    timeframe: "H1",
    trade_type: "Scalp",
    status: "PENDING",
    score: 75,
    created_at: "2026-12-13T11:00:00Z",
    shared: true,
    settled_at: null,
    execution_state: "IN_TRADE",
    user_outcome: null,
    outcome_target: null,
    outcome_provenance: null,
    settlement_verified: false,
    verification_method: null,
  },
  {
    id: "t-user-win",
    user_id: "u1",
    market: "FX",
    pair: "GBPUSD",
    timeframe: "M15",
    trade_type: "Scalp",
    status: "WIN",
    score: 80,
    created_at: "2026-12-13T09:00:00Z",
    shared: true,
    settled_at: "2026-12-13T12:00:00Z",
    execution_state: "IN_TRADE",
    user_outcome: "WIN",
    outcome_target: "TP2",
    outcome_provenance: "user_reported",
    settlement_verified: false,
    verification_method: "user_reported",
  },
  {
    id: "t-verified-win",
    user_id: "u2",
    market: "CRYPTO",
    pair: "BTCUSD",
    timeframe: "H4",
    trade_type: "Swing",
    status: "WIN",
    score: 85,
    created_at: "2026-12-13T08:00:00Z",
    shared: true,
    settled_at: "2026-12-13T11:30:00Z",
    execution_state: "IN_TRADE",
    user_outcome: "WIN",
    outcome_target: "TP1",
    outcome_provenance: "admin_reviewed",
    settlement_verified: true,
    verification_method: "admin_review",
  },
  {
    id: "t-user-be",
    user_id: "u3",
    market: "FX",
    pair: "USDJPY",
    timeframe: "H1",
    trade_type: "Scalp",
    status: "BE",
    score: 68,
    created_at: "2026-12-13T07:00:00Z",
    shared: true,
    settled_at: "2026-12-13T10:30:00Z",
    execution_state: "IN_TRADE",
    user_outcome: "BE",
    outcome_target: null,
    outcome_provenance: "user_reported",
    settlement_verified: false,
    verification_method: "user_reported",
  },
  {
    id: "t-loss",
    user_id: "u4",
    market: "FX",
    pair: "AUDUSD",
    timeframe: "H1",
    trade_type: "Scalp",
    status: "LOSS",
    score: 64,
    created_at: "2026-12-13T06:00:00Z",
    shared: true,
    settled_at: "2026-12-13T09:30:00Z",
    execution_state: "IN_TRADE",
    user_outcome: "LOSS",
    outcome_target: null,
    outcome_provenance: "user_reported",
    settlement_verified: false,
    verification_method: "user_reported",
  },
  {
    id: "t-void",
    user_id: "u5",
    market: "FX",
    pair: "NZDUSD",
    timeframe: "M30",
    trade_type: "Scalp",
    status: "VOID",
    score: 60,
    created_at: "2026-12-13T05:00:00Z",
    shared: true,
    settled_at: "2026-12-13T08:00:00Z",
    execution_state: "OPEN",
    user_outcome: "VOID",
    outcome_target: null,
    outcome_provenance: "user_reported",
    settlement_verified: false,
    verification_method: "user_reported",
  },
];

describe("ADM-2D/E — Final Admin Corrections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllHarness();
    hookState.queryResults.set(JSON.stringify(["admin", "trades", "All", null]), sampleTrades);
    hookState.queryResults.set(JSON.stringify(["admin", "metrics"]), {
      users: 42,
      trades: 120,
      shared: 80,
      scans: 150,
      creditsPurchased: 15_000,
      top: [
        { id: "c1", handle: "normal_trader", avatar_url: null, roi: 42.5, followers_count: 10 },
        { id: "c2", handle: "legacy_outlier", avatar_url: null, roi: 3840.0, followers_count: 3 },
      ],
    });
    hookState.queryResults.set(JSON.stringify(["admin", "storage-usage"]), {
      total_objects: 10,
      total_bytes: 20480,
      shared_objects: 6,
      shared_bytes: 12288,
      temp_objects: 4,
      temp_bytes: 8192,
    });
    hookState.queryResults.set(JSON.stringify(["payment-flags"]), {
      usd_enabled: false,
      usdt_enabled: true,
    });
    hookState.queryResults.set(JSON.stringify(["payment_provider_config", "blockbee", null]), {
      hasSecretLive: true, secretLiveMasked: "bb_liv�1234",
    });
    hookState.queryResults.set(JSON.stringify(["gemini-key-status", null]), { source: "env" });
    hookState.queryResults.set(JSON.stringify(["ai_provider_config", "gemini", null]), { customConfigured: false, customMasked: null });
    hookState.queryResults.set(JSON.stringify(["payment_provider_config", "korapay", null]), { live: true });
    hookState.queryResults.set(JSON.stringify(["payment_provider_config", "paystack", null]), null);
    hookState.queryResults.set(JSON.stringify(["payment_provider_config", "crypto", null]), { live: false });
    hookState.queryResults.set(JSON.stringify(["admin", "acquisition-funnel", "all"]), {
      period: "all",
      since: null,
      total_registered_users: 100,
      new_registrations: 100,
      onboarding_free_scans_granted_users: 80,
      legacy_ad_scans_granted_users: 20,
      first_scan_completed: 60,
      current_three_free_completed: 15,
      current_three_free_completed_timestamped_in_period: 3,
      legacy_ad_three_completed: 5,
      users_three_plus_ai_scans: 30,
      pricing_visitors: 12,
      checkout_initiations: 6,
      checkout_users: 5,
      unique_paying_customers: 4,
      first_time_paying_customers: 3,
      returning_paying_customers: 1,
      ever_converted_customers: 4,
      qualifying_payments: 5,
      subscription_purchases: 3,
      initial_subscriptions: 2,
      repeat_subscription_purchases: 1,
      confirmed_auto_renewals: null,
      confirmed_auto_renewals_status: "unavailable_historically",
      topup_purchases: 2,
      wallet_deposit_users: 1,
      wallet_deposit_count: 1,
      attributed_users: 0,
      attributed_new_registrations: 0,
      utm_breakdown: [],
    });
  });

  it("supports all 7 TradesTab lifecycle filters and displays provenance without exposing settlement_proof_path", () => {
    const adminSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/admin.tsx"),
      "utf8",
    );
    expect(adminSource).not.toContain("settlement_proof_path");

    expect(filterAdminTrades(sampleTrades, "All").map((t) => t.id)).toHaveLength(7);
    expect(filterAdminTrades(sampleTrades, "OPEN").map((t) => t.id)).toEqual(["t-running"]);
    expect(filterAdminTrades(sampleTrades, "PENDING").map((t) => t.id)).toEqual(["t-pending"]);
    expect(filterAdminTrades(sampleTrades, "WIN").map((t) => t.id)).toEqual(["t-user-win", "t-verified-win"]);
    expect(filterAdminTrades(sampleTrades, "LOSS").map((t) => t.id)).toEqual(["t-loss"]);
    expect(filterAdminTrades(sampleTrades, "BE").map((t) => t.id)).toEqual(["t-user-be"]);
    expect(filterAdminTrades(sampleTrades, "VOID").map((t) => t.id)).toEqual(["t-void"]);

    resetHookCursors();
    const html = renderToStaticMarkup(React.createElement(TradesTab));
    for (const label of ["All", "OPEN", "PENDING", "WIN", "LOSS", "BE", "VOID"]) {
      expect(html).toContain(`>${label}</button>`);
    }

    expect(html).toContain("Execution: OPEN");
    expect(html).toContain("Execution: IN_TRADE");
    expect(html).toContain("Reported: WIN");
    expect(html).toContain("WIN — TP2");
    expect(html).toContain("Target: TP2");
    expect(html).toContain("Provenance: user_reported");
    expect(html).toContain("Creator-reported");
    expect(html).toContain("Provenance: admin_reviewed");
    expect(html).toContain("Verified");
  });

  it("renders accurate integration statuses dynamically from existing configuration without inventing probes", () => {
    resetHookCursors();
    const integrationsHtml = renderToStaticMarkup(
      React.createElement(AdminSectionContent, { section: "integrations" }),
    );
    expect(integrationsHtml).toContain("Active · previously verified");
    expect(integrationsHtml).toContain("Configured · live settlement unverified");
    expect(integrationsHtml).toContain("Disabled under current configuration");
    expect(integrationsHtml).toContain("USD Paystack checkout is currently disabled in platform payment settings.");
    expect(integrationsHtml).toContain("Legacy integration");
    expect(integrationsHtml).toContain("Not connected");
    expect(integrationsHtml).toContain("Configured provider · default env");
    expect(integrationsHtml).toContain("Live API reachability is not auto-polled");

    // Flipping Paystack usd_enabled=true & clearing BlockBee key reflects live config dynamically
    hookState.queryResults.set(JSON.stringify(["payment-flags"]), {
      usd_enabled: true,
      usdt_enabled: true,
    });
    hookState.queryResults.set(JSON.stringify(["payment_provider_config", "blockbee", null]), {
      hasSecretLive: false,
    });
    resetAllHarness();
    const updatedHtml = renderToStaticMarkup(
      React.createElement(AdminSectionContent, { section: "integrations" }),
    );
    expect(updatedHtml).toContain("Enabled in settings");
    expect(updatedHtml).toContain("Unconfigured in admin · live settlement unverified");
  });

  it("corrects StorageUsageCard, Overview/Funnel Phase 9C disclaimers, anomalous ROI flag, and Admin PIN disclosure", () => {
    resetHookCursors();
    const overviewHtml = renderToStaticMarkup(
      React.createElement(AdminSectionContent, { section: "overview" }),
    );
    expect(overviewHtml).toContain("Legacy top-up credits (CR)");
    expect(overviewHtml).toContain("Incomplete legacy metric (excludes subscriptions until Phase 9C)");
    expect(overviewHtml).toContain("Anomalous historical ROI values require investigation");
    expect(overviewHtml).toContain("Anomalous ROI · review");
    expect(overviewHtml).toContain("3840.0%");

    resetAllHarness();
    const storageHtml = renderToStaticMarkup(
      React.createElement(AdminSectionContent, { section: "system-health" }),
    );
    expect(storageHtml).toContain("Automated scheduled cleanup sweeps (5-minute and 24-hour cron sweeps) are not currently active");
    expect(storageHtml).not.toContain("deleted automatically 5 minutes after the result");

    resetAllHarness();
    const dropoffHtml = renderToStaticMarkup(React.createElement(DropoffFunnelCard));
    expect(dropoffHtml).toContain("Acquisition &amp; conversion funnel");
    expect(dropoffHtml).toContain("Wallet deposits (held USD balance");
    expect(dropoffHtml).toContain("Historical note:");

    resetAllHarness();
    const onboardingHtml = renderToStaticMarkup(React.createElement(OnboardingFunnelCard));
    expect(onboardingHtml).toContain("Onboarding &amp; AI scan cohorts (Authoritative)");
    expect(onboardingHtml).toContain("Meta Pixel readiness mapping");

    resetAllHarness();
    hookState.queryResults.set(JSON.stringify(["admin", "pin-configured"]), {
      hasPin: true,
      lockedUntil: null,
    });
    const securityHtml = renderToStaticMarkup(React.createElement(SecuritySettingsSection));
    expect(securityHtml).toContain("6-digit Admin PIN configured");
    expect(securityHtml).toContain("server-enforced expiring step-up authorization");
    expect(securityHtml).toContain("admin_stepup_sessions");
    expect(securityHtml).not.toContain("not server-enforced step-up authentication");
  });
});
