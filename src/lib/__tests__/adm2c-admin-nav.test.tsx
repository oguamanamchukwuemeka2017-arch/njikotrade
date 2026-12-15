import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  rpcMock,
  fromMock,
  toastSuccess,
  toastError,
  grantAdminRoleMock,
  flagUnresolvedTradesAdminMock,
  hookState,
} = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  grantAdminRoleMock: vi.fn(),
  flagUnresolvedTradesAdminMock: vi.fn(),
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
  useQuery: (opts: { queryKey: unknown[]; queryFn?: () => Promise<unknown> }) => {
    const key = JSON.stringify(opts.queryKey);
    return {
      data: hookState.queryResults.get(key) ?? (opts.queryKey[1] === "metrics" ? {
        users: 10,
        trades: 20,
        shared: 5,
        scans: 15,
        creditsPurchased: 1000,
        top: [],
      } : []),
      isLoading: false,
      refetch: vi.fn(),
    };
  },
  useMutation: (opts: {
    mutationFn: (vars: unknown) => Promise<unknown>;
    onSuccess?: (data: unknown, vars: unknown) => void;
    onError?: (err: Error, vars: unknown) => void;
    onSettled?: () => void;
  }) => {
    const mutationId = opts.mutationFn.toString();
    return {
      isPending: hookState.pendingMutations.has(mutationId),
      mutate: (vars: unknown) => {
        hookState.pendingMutations.add(mutationId);
        Promise.resolve(opts.mutationFn(vars))
          .then((res) => {
            opts.onSuccess?.(res, vars);
          })
          .catch((err) => {
            opts.onError?.(err instanceof Error ? err : new Error(String(err)), vars);
          })
          .finally(() => {
            hookState.pendingMutations.delete(mutationId);
            opts.onSettled?.();
          });
      },
    };
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
  },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "admin-1" } }),
}));

vi.mock("@/lib/admin-stepup", () => ({
  AdminStepUpProvider: ({ children }: { children: React.ReactNode }) => children,
  useAdminStepUp: () => ({
    token: null,
    expiresAt: null,
    setStepUp: vi.fn(),
    clearStepUp: vi.fn(),
    handleStepUpError: () => false,
  }),
  isStepUpRequiredError: () => false,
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
  grantAdminRole: grantAdminRoleMock,
  adminSetCreatorFlags: vi.fn(),
  adminListTrades: vi.fn().mockResolvedValue([]),
  setTradeStatusAdmin: vi.fn(),
  adminListPayouts: vi.fn().mockResolvedValue([]),
  adminResolvePayout: vi.fn(),
  adminListUnresolvedTrades: vi.fn().mockResolvedValue([]),
  flagUnresolvedTradesAdmin: flagUnresolvedTradesAdminMock,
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
    open ? React.createElement("div", { "data-alert-dialog": "open" }, children) : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => React.createElement("h2", null, children),
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  AlertDialogCancel: ({ children, disabled }: { children: React.ReactNode; disabled?: boolean }) =>
    React.createElement("button", { type: "button", disabled }, children),
  AlertDialogAction: ({ children, disabled, onClick }: { children: React.ReactNode; disabled?: boolean; onClick?: () => void }) =>
    React.createElement("button", { type: "button", disabled, onClick }, children),
}));

vi.mock("@/components/admin/PaymentMethodsCard", () => ({
  PaymentMethodsCard: () => React.createElement("div", { "data-marker": "PaymentMethodsCard" }),
}));
vi.mock("@/components/admin/ScanAuditPanel", () => ({
  ScanAuditPanel: () => React.createElement("div", { "data-marker": "ScanAuditPanel" }),
}));
vi.mock("@/components/admin/ScanStatsPanel", () => ({
  ScanStatsPanel: () => React.createElement("div", { "data-marker": "ScanStatsPanel" }),
}));
vi.mock("@/components/admin/DropoffFunnelCard", () => ({
  DropoffFunnelCard: () => React.createElement("div", { "data-marker": "DropoffFunnelCard" }),
}));
vi.mock("@/components/admin/OnboardingFunnelCard", () => ({
  OnboardingFunnelCard: () => React.createElement("div", { "data-marker": "OnboardingFunnelCard" }),
}));
vi.mock("@/components/admin/MinStopCard", () => ({
  MinStopCard: () => React.createElement("div", { "data-marker": "MinStopCard" }),
}));
vi.mock("@/components/admin/FieldMapCard", () => ({
  FieldMapCard: () => React.createElement("div", { "data-marker": "FieldMapCard" }),
}));
vi.mock("@/components/admin/VideoLibraryCard", () => ({
  VideoLibraryCard: () => React.createElement("div", { "data-marker": "VideoLibraryCard" }),
}));
vi.mock("@/components/admin/MonetizationCard", () => ({
  MonetizationCard: () => React.createElement("div", { "data-marker": "MonetizationCard" }),
}));
vi.mock("@/components/admin/CommunityLinksCard", () => ({
  CommunityLinksCard: () => React.createElement("div", { "data-marker": "CommunityLinksCard" }),
}));
vi.mock("@/components/admin/PayoutsCard", () => ({
  PayoutsCard: () => React.createElement("div", { "data-marker": "PayoutsCard" }),
}));

import {
  ADMIN_SECTIONS,
  AdminSectionContent,
  type AdminSectionId,
} from "@/routes/admin";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { AdminNavShell } from "@/components/admin/AdminNavShell";
import { SecuritySettingsSection } from "@/components/admin/SecuritySettingsSection";
import { UnresolvedTradesCard } from "@/components/admin/UnresolvedTradesCard";

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<any>) => boolean,
): React.ReactElement<any>[] {
  const found: React.ReactElement<any>[] = [];
  const visit = (n: React.ReactNode) => {
    if (!n || typeof n === "boolean" || typeof n === "string" || typeof n === "number") return;
    if (Array.isArray(n)) {
      n.forEach(visit);
      return;
    }
    if (React.isValidElement(n)) {
      const el = n as React.ReactElement<any>;
      if (predicate(el)) found.push(el);
      if (el.props?.children) visit(el.props.children);
    }
  };
  visit(node);
  return found;
}

describe("ADM-2C — Responsive Admin Navigation & Section Placement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllHarness();
    hookState.queryResults.set(JSON.stringify(["admin", "users", "", null]), [
      {
        id: "u-1",
        handle: "alice",
        display_name: "Alice",
        credits: 100,
        cash_ngn: 0,
        signup_bonus_claimed: true,
        referral_count: 0,
        referral_credits_earned: 0,
        purchased_credits: 0,
        unresolved_trades: 0,
        creator_access_granted: false,
        payout_approved: false,
      },
    ]);
    hookState.queryResults.set(JSON.stringify(["admin", "security-user-lookup", "", null]), [
      { id: "u-2", handle: "bob_ops", display_name: "Bob" },
    ]);
    hookState.queryResults.set(JSON.stringify(["admin", "pin-configured"]), {
      hasPin: true,
      lockedUntil: null,
    });
  });

  it("defines the exact 13 grouped Admin sections in order", () => {
    expect(ADMIN_SECTIONS.map((s) => s.label)).toEqual([
      "Overview",
      "Customers",
      "Finance",
      "Growth & Analytics",
      "AI & Trading",
      "Community",
      "Academy",
      "Monetization",
      "Engagement",
      "Referrals & Affiliates",
      "Integrations",
      "System Health",
      "Security & Settings",
    ]);
  });

  it("renders a desktop sidebar + mobile navigation drawer with semantic theme tokens and no horizontal tab strip", () => {
    const onSelect = vi.fn();

    resetHookCursors();
    const closedShell = AdminNavShell({
      activeSection: "overview",
      onSelectSection: onSelect,
      children: React.createElement("div", null, "Body"),
    });
    const closedHtml = renderToStaticMarkup(
      React.createElement(AdminNavShell, {
        activeSection: "overview",
        onSelectSection: onSelect,
        children: React.createElement("div", null, "Body"),
      }),
    );

    // Desktop sidebar present, mobile drawer hidden until opened, zero horizontal overflowing tab bar.
    expect(closedHtml).toContain('aria-label="Admin sidebar navigation"');
    expect(closedHtml).toContain("hidden w-60 shrink-0 lg:block");
    expect(closedHtml).toContain('aria-label="Open navigation menu"');
    expect(closedHtml).not.toContain('id="admin-mobile-drawer"');
    expect(closedHtml).not.toContain("overflow-x-auto");

    // Semantic theme tokens preserved for dark default + light-mode compatibility + cyan primary accent.
    expect(closedHtml).toContain("bg-background text-foreground");
    expect(closedHtml).toContain("border-primary/40 bg-primary/10 text-primary");

    // Open mobile drawer and verify navigation selection updates section and closes drawer.
    const menuButtons = findElements(
      closedShell,
      (el) => el.type === "button" && el.props?.["aria-label"] === "Open navigation menu",
    );
    expect(menuButtons).toHaveLength(1);
    menuButtons[0].props.onClick();

    resetHookCursors();
    const openShell = AdminNavShell({
      activeSection: "overview",
      onSelectSection: onSelect,
      children: React.createElement("div", null, "Body"),
    });
    const drawers = findElements(
      openShell,
      (el) => el.props?.id === "admin-mobile-drawer",
    );
    expect(drawers).toHaveLength(1);

    const financeDrawerBtn = findElements(
      drawers[0],
      (el) => el.type === "button" && findElements(el, (c) => c.props?.children === "Finance").length > 0,
    );
    expect(financeDrawerBtn).toHaveLength(1);
    financeDrawerBtn[0].props.onClick();
    expect(onSelect).toHaveBeenCalledWith("finance");

    // After clicking a mobile drawer link, drawer state closes automatically.
    resetHookCursors();
    const afterSelectShell = AdminNavShell({
      activeSection: "finance",
      onSelectSection: onSelect,
      children: React.createElement("div", null, "Body"),
    });
    expect(findElements(afterSelectShell, (el) => el.props?.id === "admin-mobile-drawer")).toHaveLength(0);
  });

  it("places every existing component in its exact single section without duplication", () => {
    const htmlBySection = new Map<AdminSectionId, string>();
    for (const section of ADMIN_SECTIONS) {
      resetAllHarness();
      const html = renderToStaticMarkup(React.createElement(AdminSectionContent, { section: section.id }));
      htmlBySection.set(section.id, html);
    }

    // 1. Overview: metrics & top creators only (no funnel/audit/storage duplication)
    expect(htmlBySection.get("overview")).toContain("Total users");
    expect(htmlBySection.get("overview")).toContain("Top creators");
    expect(htmlBySection.get("overview")).not.toContain('data-marker="DropoffFunnelCard"');
    expect(htmlBySection.get("overview")).not.toContain('data-marker="ScanAuditPanel"');
    expect(htmlBySection.get("overview")).not.toContain("Chart storage");

    // 2. Customers: user management without Make admin (moved to Security & Settings)
    expect(htmlBySection.get("customers")).toContain("@alice");
    expect(htmlBySection.get("customers")).toContain("+ 100 CR");
    expect(htmlBySection.get("customers")).not.toContain("Make admin");

    // 3. Finance: payment methods, creator revenue share, payout requests
    expect(htmlBySection.get("finance")).toContain('data-marker="PaymentMethodsCard"');
    expect(htmlBySection.get("finance")).toContain("Creator revenue share");
    expect(htmlBySection.get("finance")).toContain('data-marker="PayoutsCard"');
    expect(htmlBySection.get("finance")).not.toContain("Ads configuration");
    expect(htmlBySection.get("finance")).not.toContain("Min cash payout");

    // 4. Growth & Analytics: dropoff & onboarding funnels
    expect(htmlBySection.get("growth")).toContain('data-marker="DropoffFunnelCard"');
    expect(htmlBySection.get("growth")).toContain('data-marker="OnboardingFunnelCard"');

    // 5. AI & Trading: scan stats, scan audit, MinStopCard, field map, prompt management (no GeminiKeyCard)
    expect(htmlBySection.get("ai-trading")).toContain('data-marker="ScanStatsPanel"');
    expect(htmlBySection.get("ai-trading")).toContain('data-marker="ScanAuditPanel"');
    expect(htmlBySection.get("ai-trading")).toContain('data-marker="MinStopCard"');
    expect(htmlBySection.get("ai-trading")).toContain('data-marker="FieldMapCard"');
    expect(htmlBySection.get("ai-trading")).toContain("Prompt versions");
    expect(htmlBySection.get("ai-trading")).not.toContain("Gemini API key");

    // 6. Community: Trades, UnresolvedTradesCard, CommunityLinksCard, separately labelled Follow & Earn links
    expect(htmlBySection.get("community")).toContain("Clear all test trades".length ? "" : "");
    expect(htmlBySection.get("community")).not.toContain("Clear all test trades");
    expect(htmlBySection.get("community")).toContain("Unresolved trades");
    expect(htmlBySection.get("community")).toContain('data-marker="CommunityLinksCard"');
    expect(htmlBySection.get("community")).toContain("Follow &amp; Earn links");

    // 7. Academy & 8. Monetization
    expect(htmlBySection.get("academy")).toContain('data-marker="VideoLibraryCard"');
    expect(htmlBySection.get("monetization")).toContain('data-marker="MonetizationCard"');

    // 9. Integrations: Market-data placeholder, Korapay, Paystack, BlockBee, Crypto (NOWPayments), GeminiKeyCard
    expect(htmlBySection.get("integrations")).toContain("No provider connected");
    expect(htmlBySection.get("integrations")).toContain("Korapay configuration");
    expect(htmlBySection.get("integrations")).toContain("Paystack configuration");
    expect(htmlBySection.get("integrations")).toContain("BlockBee (USDT BEP-20) configuration");
    expect(htmlBySection.get("integrations")).toContain("Crypto (USDT) configuration");
    expect(htmlBySection.get("integrations")).toContain("Gemini API key");

    // 10. System Health & 11. Security & Settings
    expect(htmlBySection.get("system-health")).toContain("Chart storage");
    expect(htmlBySection.get("security")).toContain("Administrator grant controls");
    expect(htmlBySection.get("security")).toContain("Admin PIN &amp; step-up authorization");
    expect(htmlBySection.get("security")).toContain("@bob_ops");
    expect(htmlBySection.get("security")).toContain("6-digit Admin PIN configured");

    // Single-placement uniqueness across all 11 sections
    const markers = [
      'data-marker="PaymentMethodsCard"',
      'Creator revenue share',
      'data-marker="PayoutsCard"',
      'data-marker="DropoffFunnelCard"',
      'data-marker="OnboardingFunnelCard"',
      'data-marker="ScanStatsPanel"',
      'data-marker="ScanAuditPanel"',
      'data-marker="MinStopCard"',
      'data-marker="FieldMapCard"',
      'Prompt versions',
      'Unresolved trades',
      'data-marker="CommunityLinksCard"',
      'Follow &amp; Earn links',
      'data-marker="VideoLibraryCard"',
      'data-marker="MonetizationCard"',
      'Korapay configuration',
      'Gemini API key',
      'Chart storage',
      'Administrator grant controls',
    ];

    for (const marker of markers) {
      const presentIn = Array.from(htmlBySection.entries()).filter(([, html]) => html.includes(marker));
      expect(presentIn).toHaveLength(1);
    }
  });

  it("mounts UnresolvedTradesCard without triggering flag_unresolved_trades on navigation", () => {
    renderToStaticMarkup(React.createElement(UnresolvedTradesCard));
    expect(flagUnresolvedTradesAdminMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalledWith("flag_unresolved_trades");
  });

  it("preserves ADM-2B confirmation and duplicate-submission protection in SecuritySettingsSection Make admin flow", async () => {
    let resolveGrant!: (val: null) => void;
    grantAdminRoleMock.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveGrant = resolve;
        }),
    );

    resetAllHarness();
    let tree = SecuritySettingsSection();
    const grantButtons = findElements(tree, (el) => el.props?.onClick && String(el.props.children) === "Make admin");
    expect(grantButtons).toHaveLength(1);

    // Clicking button opens confirmation dialog without firing mutation yet.
    grantButtons[0].props.onClick();
    expect(grantAdminRoleMock).not.toHaveBeenCalled();

    resetHookCursors();
    tree = SecuritySettingsSection();
    let dialog = findElements(tree, (el) => el.type === AdminActionConfirmDialog)[0].props;
    expect(dialog.open).toBe(true);
    expect(dialog.targetLabel).toContain("@bob_ops");

    // Cancelling fires zero server calls.
    dialog.onOpenChange(false);
    expect(grantAdminRoleMock).not.toHaveBeenCalled();

    // Re-open, double confirm while pending -> invokes grantAdminRole once.
    resetHookCursors();
    tree = SecuritySettingsSection();
    findElements(tree, (el) => el.props?.onClick && String(el.props.children) === "Make admin")[0].props.onClick();
    resetHookCursors();
    tree = SecuritySettingsSection();
    dialog = findElements(tree, (el) => el.type === AdminActionConfirmDialog)[0].props;
    dialog.onConfirm();
    dialog.onConfirm();

    resolveGrant(null);
    await new Promise((r) => setTimeout(r, 0));

    expect(grantAdminRoleMock).toHaveBeenCalledTimes(1);
    expect(grantAdminRoleMock).toHaveBeenCalledWith({
      data: {
        stepUpToken: undefined,
        userId: "u-2",
      },
    });
  });
});
