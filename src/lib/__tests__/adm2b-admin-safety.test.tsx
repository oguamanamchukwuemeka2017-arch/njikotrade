import fs from "node:fs";
import path from "node:path";
import React from "react";
import { PGlite } from "@electric-sql/pglite";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  rpcMock,
  fromMock,
  toastSuccess,
  toastError,
  adjustUserCreditsMock,
  adminResetFreeScansMock,
  grantAdminRoleMock,
  setTradeStatusAdminMock,
  hookState,
} = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  adjustUserCreditsMock: vi.fn(),
  adminResetFreeScansMock: vi.fn(),
  grantAdminRoleMock: vi.fn(),
  setTradeStatusAdminMock: vi.fn(),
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
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: (opts: { queryKey: unknown[] }) => {
    const key = JSON.stringify(opts.queryKey);
    return {
      data: hookState.queryResults.get(key) ?? [],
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
  adjustUserCredits: adjustUserCreditsMock,
  adminResetFreeScans: adminResetFreeScansMock,
  grantAdminRole: grantAdminRoleMock,
  adminSetCreatorFlags: vi.fn(),
  adminListTrades: vi.fn().mockResolvedValue([]),
  setTradeStatusAdmin: setTradeStatusAdminMock,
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

vi.mock("@/components/admin/PaymentMethodsCard", () => ({ PaymentMethodsCard: () => null }));
vi.mock("@/components/admin/ScanAuditPanel", () => ({ ScanAuditPanel: () => null }));
vi.mock("@/components/admin/ScanStatsPanel", () => ({ ScanStatsPanel: () => null }));
vi.mock("@/components/admin/DropoffFunnelCard", () => ({ DropoffFunnelCard: () => null }));
vi.mock("@/components/admin/FieldMapCard", () => ({ FieldMapCard: () => null }));
vi.mock("@/components/admin/VideoLibraryCard", () => ({ VideoLibraryCard: () => null }));
vi.mock("@/components/admin/MonetizationCard", () => ({ MonetizationCard: () => null }));
vi.mock("@/components/admin/CommunityLinksCard", () => ({ CommunityLinksCard: () => null }));
vi.mock("@/components/admin/PayoutsCard", () => ({ PayoutsCard: () => null }));

import { TradesTab, UsersTab } from "@/routes/admin";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";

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

function renderUsersTab() {
  resetHookCursors();
  return UsersTab();
}

function renderTradesTab() {
  resetHookCursors();
  return TradesTab();
}

function getConfirmDialogProps(tree: React.ReactNode) {
  const dialogs = findElements(tree, (el) => el.type === AdminActionConfirmDialog);
  expect(dialogs.length).toBeGreaterThan(0);
  return dialogs[0].props as {
    open: boolean;
    title: string;
    targetLabel?: string;
    actionDescription: string;
    confirmLabel?: string;
    destructive?: boolean;
    pending?: boolean;
    onConfirm: () => void;
    onOpenChange: (open: boolean) => void;
  };
}

describe("ADM-2B — Immediate Admin Safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllHarness();
    hookState.queryResults.set(JSON.stringify(["admin", "users", "", null]), [
      {
        id: "user-123",
        handle: "trader_alice",
        display_name: "Alice",
        credits: 250,
        cash_ngn: 0,
        signup_bonus_claimed: true,
        referral_count: 2,
        referral_credits_earned: 20,
        purchased_credits: 100,
        unresolved_trades: 0,
        creator_access_granted: false,
        payout_approved: false,
      },
    ]);
    hookState.queryResults.set(JSON.stringify(["admin", "trades", "All", null]), [
      {
        id: "trade-789",
        user_id: "user-123",
        market: "FX",
        pair: "XAUUSD",
        timeframe: "H1",
        trade_type: "Scalp",
        status: "PENDING",
        score: 72,
        created_at: "2026-12-13T10:00:00Z",
        shared: true,
        settled_at: null,
      },
    ]);
  });

  it("removes Clear all test trades button and admin_delete_trades_before_today invocation from client code", () => {
    const adminSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/admin.tsx"),
      "utf8",
    );
    expect(adminSource).not.toContain("Clear all test trades");
    expect(adminSource).not.toContain("admin_delete_trades_before_today");

    const tree = renderTradesTab();
    const text = JSON.stringify(tree);
    expect(text).not.toContain("Clear all test trades");
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("requires confirmation for +100 CR, -100 CR, Reset 3 Free Scans, and Make admin; cancel performs no mutation", async () => {
    adjustUserCreditsMock.mockResolvedValue(null);
    adminResetFreeScansMock.mockResolvedValue(null);
    grantAdminRoleMock.mockResolvedValue(null);

    const cases: Array<{
      buttonText: string;
      expectedFn: ReturnType<typeof vi.fn>;
      expectedArgs: Record<string, unknown>;
      expectedTitle: string;
    }> = [
      {
        buttonText: "+ 100 CR",
        expectedFn: adjustUserCreditsMock,
        expectedArgs: {
          data: {
            stepUpToken: undefined,
            userId: "user-123",
            delta: 100,
            description: "Admin credit grant",
          },
        },
        expectedTitle: "Add 100 credits?",
      },
      {
        buttonText: "− 100 CR",
        expectedFn: adjustUserCreditsMock,
        expectedArgs: {
          data: {
            stepUpToken: undefined,
            userId: "user-123",
            delta: -100,
            description: "Admin credit deduct",
          },
        },
        expectedTitle: "Remove 100 credits?",
      },
      {
        buttonText: "Reset 3 Free Scans",
        expectedFn: adminResetFreeScansMock,
        expectedArgs: {
          data: {
            stepUpToken: undefined,
            userId: "user-123",
            count: 3,
          },
        },
        expectedTitle: "Reset three free scans?",
      },
      {
        buttonText: "Make admin",
        expectedFn: grantAdminRoleMock,
        expectedArgs: {
          data: {
            stepUpToken: undefined,
            userId: "user-123",
          },
        },
        expectedTitle: "Grant admin role?",
      },
    ];

    for (const c of cases) {
      resetAllHarness();
      c.expectedFn.mockClear();

      let tree = renderUsersTab();
      const buttons = findElements(tree, (el) => el.props?.onClick && String(el.props.children) === c.buttonText);
      expect(buttons).toHaveLength(1);

      // Clicking action button opens confirmation dialog without firing mutation yet.
      buttons[0].props.onClick();
      expect(c.expectedFn).not.toHaveBeenCalled();

      tree = renderUsersTab();
      let dialog = getConfirmDialogProps(tree);
      expect(dialog.open).toBe(true);
      expect(dialog.title).toBe(c.expectedTitle);
      expect(dialog.targetLabel).toContain("@trader_alice");
      expect(dialog.targetLabel).toContain("user-123");

      // Cancelling performs no mutation and closes dialog.
      dialog.onOpenChange(false);
      expect(c.expectedFn).not.toHaveBeenCalled();
      tree = renderUsersTab();
      dialog = getConfirmDialogProps(tree);
      expect(dialog.open).toBe(false);

      // Re-open and confirm invokes the exact server function once.
      const reopenButtons = findElements(tree, (el) => el.props?.onClick && String(el.props.children) === c.buttonText);
      reopenButtons[0].props.onClick();
      tree = renderUsersTab();
      dialog = getConfirmDialogProps(tree);
      expect(dialog.open).toBe(true);

      dialog.onConfirm();
      await Promise.resolve();
      await Promise.resolve();

      expect(c.expectedFn).toHaveBeenCalledTimes(1);
      expect(c.expectedFn).toHaveBeenCalledWith(c.expectedArgs);
    }
  });

  it("prevents duplicate submissions on rapid confirm clicks while user action is in flight", async () => {
    let resolveGrant!: (val: null) => void;
    grantAdminRoleMock.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveGrant = resolve;
        }),
    );

    let tree = renderUsersTab();
    const makeAdminBtn = findElements(tree, (el) => el.props?.onClick && String(el.props.children) === "Make admin")[0];
    makeAdminBtn.props.onClick();

    tree = renderUsersTab();
    const dialog = getConfirmDialogProps(tree);
    expect(dialog.open).toBe(true);

    // Rapid duplicate confirm clicks before settlement should invoke server fn only once.
    dialog.onConfirm();
    dialog.onConfirm();

    // Also attempt closing via backdrop/Cancel while in flight — must remain locked & buttons disabled.
    dialog.onOpenChange(false);
    tree = renderUsersTab();
    const dialogWhilePending = getConfirmDialogProps(tree);
    expect(dialogWhilePending.open).toBe(true);
    expect(dialogWhilePending.pending).toBe(true);
    const disabledBtns = findElements(
      tree,
      (el) =>
        el.props?.disabled === true &&
        ["+ 100 CR", "− 100 CR", "Reset 3 Free Scans", "Make admin"].includes(String(el.props.children)),
    );
    expect(disabledBtns).toHaveLength(4);

    resolveGrant(null);
    await new Promise((r) => setTimeout(r, 0));

    expect(grantAdminRoleMock).toHaveBeenCalledTimes(1);
    expect(grantAdminRoleMock).toHaveBeenCalledWith({
      data: {
        stepUpToken: undefined,
        userId: "user-123",
      },
    });

    tree = renderUsersTab();
    expect(getConfirmDialogProps(tree).open).toBe(false);
  });

  it("requires confirmation for trade status overrides (WIN/LOSS/VOID/PENDING), cancels cleanly, and guards duplicate confirm clicks", async () => {
    let resolveTradeMut!: (val: null) => void;
    setTradeStatusAdminMock.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveTradeMut = resolve;
        }),
    );

    const statusButtons: Array<{ title: string; status: "WIN" | "LOSS" | "VOID" | "PENDING" }> = [
      { title: "Win", status: "WIN" },
      { title: "Loss", status: "LOSS" },
      { title: "Void", status: "VOID" },
      { title: "Pending", status: "PENDING" },
    ];

    for (const s of statusButtons) {
      resetAllHarness();
      setTradeStatusAdminMock.mockClear();

      let tree = renderTradesTab();
      const btn = findElements(tree, (el) => el.type === "button" && el.props?.title === s.title)[0];
      btn.props.onClick();
      expect(setTradeStatusAdminMock).not.toHaveBeenCalled();

      tree = renderTradesTab();
      let dialog = getConfirmDialogProps(tree);
      expect(dialog.open).toBe(true);
      expect(dialog.title).toBe(`Set trade status to ${s.status}?`);
      expect(dialog.targetLabel).toContain("XAUUSD H1");
      expect(dialog.targetLabel).toContain("trade-789");

      // Cancel must invoke zero server calls.
      dialog.onOpenChange(false);
      expect(setTradeStatusAdminMock).not.toHaveBeenCalled();
      tree = renderTradesTab();
      expect(getConfirmDialogProps(tree).open).toBe(false);

      // Re-open, double-confirm while in-flight -> single setTradeStatusAdmin call.
      const btnAgain = findElements(tree, (el) => el.type === "button" && el.props?.title === s.title)[0];
      btnAgain.props.onClick();
      tree = renderTradesTab();
      dialog = getConfirmDialogProps(tree);
      dialog.onConfirm();
      dialog.onConfirm();

      resolveTradeMut(null);
      await new Promise((r) => setTimeout(r, 0));

      expect(setTradeStatusAdminMock).toHaveBeenCalledTimes(1);
      expect(setTradeStatusAdminMock).toHaveBeenCalledWith({
        data: {
          stepUpToken: undefined,
          tradeId: "trade-789",
          status: s.status,
        },
      });
    }
  });

  it("renders AdminActionConfirmDialog disclosure note and disables actions while pending", () => {
    const html = renderToStaticMarkup(
      React.createElement(AdminActionConfirmDialog, {
        open: true,
        onOpenChange: vi.fn(),
        title: "Confirm test",
        targetLabel: "@alice",
        actionDescription: "Adds credits",
        confirmLabel: "Proceed",
        pending: true,
        onConfirm: vi.fn(),
      }),
    );
    expect(html).toContain("@alice");
    expect(html).toContain("UI confirmation prevents accidental clicks; final authorization is enforced by the server RPC.");
    expect(html).toContain("disabled");
  });

  it("migration 0024 revokes client execute access on admin_delete_trades_before_today without touching trade data", async () => {
    const db = new PGlite();
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE TABLE public.trades (id text PRIMARY KEY, pair text NOT NULL, created_at timestamptz NOT NULL);
      INSERT INTO public.trades (id, pair, created_at)
      VALUES ('t-old-real-trade', 'XAUUSD', now() - interval '3 days');

      CREATE OR REPLACE FUNCTION public.admin_delete_trades_before_today()
      RETURNS integer
      LANGUAGE plpgsql
      SECURITY DEFINER
      AS $$
      DECLARE _count integer;
      BEGIN
        DELETE FROM public.trades WHERE created_at < date_trunc('day', now());
        GET DIAGNOSTICS _count = ROW_COUNT;
        RETURN COALESCE(_count, 0);
      END;
      $$;

      REVOKE ALL ON FUNCTION public.admin_delete_trades_before_today() FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.admin_delete_trades_before_today() TO authenticated;
    `);

    const sql0024 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0024_revoke_unsafe_admin_trade_delete.sql"),
      "utf8",
    );
    await db.exec(sql0024);

    const privRes = await db.query<{
      anon_exec: boolean;
      auth_exec: boolean;
      trade_count: string;
    }>(`
      SELECT
        has_function_privilege('anon', 'public.admin_delete_trades_before_today()', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'public.admin_delete_trades_before_today()', 'EXECUTE') AS auth_exec,
        (SELECT count(*)::text FROM public.trades) AS trade_count;
    `);

    expect(privRes.rows[0].anon_exec).toBe(false);
    expect(privRes.rows[0].auth_exec).toBe(false);
    expect(privRes.rows[0].trade_count).toBe("1");

    await db.close();
  }, 30_000);
});
