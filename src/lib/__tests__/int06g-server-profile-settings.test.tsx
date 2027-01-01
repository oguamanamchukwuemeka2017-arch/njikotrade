import { describe, expect, it, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const hoistedState = vi.hoisted(() => ({
  getProfileMock: vi.fn(),
  updateProfileMock: vi.fn(),
  directClientError: new Error(
    'Unable to resolve host "kzjyvqadpmjkobjdddbk.supabase.co": No address associated with hostname',
  ),
  directFromCalls: 0,
  directRpcCalls: 0,
  profileData: {
    id: "user-int06g",
    handle: "int06g_tester",
    account_type: "prop_firm",
    account_size: 100000,
    current_balance: 100000,
    account_currency: "USD",
    risk_per_trade_pct: 0.25,
    risk_profile: "Balanced",
    lot_sizing_mode: "automatic",
    timezone: "WAT",
    account_hedging_mode: "hedging",
    account_leverage: null,
  } as Record<string, any>,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => (options: any) => ({ options }),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      React.createElement("a", { href: to }, children),
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => ({
      invalidateQueries: vi.fn(),
      setQueryData: vi.fn(),
      removeQueries: vi.fn(),
    }),
    useQuery: (opts: any) => {
      if (Array.isArray(opts?.queryKey) && opts.queryKey[0] === "profile") {
        return { data: hoistedState.profileData, isLoading: false };
      }
      return { data: undefined, isLoading: false };
    },
  };
});

vi.mock("@/lib/profile.functions", () => ({
  getMyTradingProfile: (...args: any[]) => hoistedState.getProfileMock(...args),
  updateMyTradingProfile: (...args: any[]) => hoistedState.updateProfileMock(...args),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { user: { id: "user-int06g" }, access_token: "a.b.c" } },
      })),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
      signOut: vi.fn(),
    },
    from: vi.fn(() => {
      hoistedState.directFromCalls += 1;
      return {
        update: () => ({
          eq: async () => ({ error: hoistedState.directClientError }),
        }),
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
      };
    }),
    rpc: vi.fn(async () => {
      hoistedState.directRpcCalls += 1;
      return { data: null, error: hoistedState.directClientError };
    }),
  },
}));

vi.mock("@/integrations/supabase/nativeStorage", () => ({
  isNativeApp: () => false,
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "user-int06g" }, access_token: "a.b.c" }),
  useAuth: () => ({ session: { user: { id: "user-int06g" }, access_token: "a.b.c" }, loading: false }),
  useMyProfile: () => ({ data: hoistedState.profileData, isLoading: false }),
}));

vi.mock("@/components/AppShell", () => ({
  AppShell: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement("main", { "data-title": title }, children),
}));

vi.mock("@/components/AccountDeletionCard", () => ({
  AccountDeletionCard: () => React.createElement("div", null, "AccountDeletionCard"),
}));

vi.mock("@/components/CommunityLinks", () => ({
  CommunitySection: () => React.createElement("div", null, "CommunitySection"),
}));

vi.mock("@/components/ShareReferralButton", () => ({
  ShareReferralButton: () => React.createElement("button", null, "Share"),
}));

vi.mock("@/lib/meta-pixel", () => ({
  useMarketingConsent: () => ({
    consent: "denied",
    setConsent: vi.fn(),
    domainAuthorized: true,
  }),
}));

vi.mock("@/lib/native-push", () => ({
  deactivateCurrentNativePushDevice: vi.fn(async () => {}),
  enableNativePushFromSettings: vi.fn(),
  getNativePushReadiness: () => ({ isNativePlatform: false, supported: false }),
  syncNativePushPreferences: vi.fn(),
}));

vi.mock("@/lib/push", () => ({
  pushEnvironment: () => ({ supported: false, iosNeedsInstall: false }),
  usePushNotifications: () => ({
    supported: false,
    permission: "default",
    subscribed: false,
    status: "unsupported",
    reconnectNeeded: false,
    swScopeConflict: false,
    busy: false,
    enable: vi.fn(),
    reconnect: vi.fn(),
    disable: vi.fn(),
    refreshHealth: vi.fn(),
  }),
}));

vi.mock("@/lib/marketing-preferences.functions", () => ({
  getMyMarketingPreferences: vi.fn(async () => null),
  updateMyMarketingPreferences: vi.fn(),
}));

vi.mock("@/lib/admin-security.functions", () => ({
  changeAdminPin: vi.fn(),
  getAdminStepUpStatus: vi.fn(async () => ({ hasPin: false })),
  revokeAdminStepUp: vi.fn(async () => {}),
}));

vi.mock("@/lib/dm-client", () => ({
  useDmBlockedUsers: () => ({ data: null, isLoading: false }),
  useDmFeatureEnabled: () => ({ enabled: false }),
  useDmMutations: () => ({ updatePrivacy: {}, unblockUser: {} }),
  useDmPrivacySettings: () => ({ data: null, isLoading: false }),
}));

import {
  EDITABLE_TRADING_PROFILE_KEYS,
  buildAllowedTradingProfilePatch,
  formatTradingProfileSaveError,
} from "@/lib/profile-schemas";
import {
  fetchMyTradingProfileServer,
  updateMyTradingProfileServer,
} from "@/lib/profile.server";
import { buildScanProfileContext } from "@/lib/scan-profile-context";
import { computeLotSize } from "@/lib/lot-size";
import { TradingProfileSection } from "@/routes/settings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { formatAccountMoney } from "@/lib/currency-support";

async function setupPgliteProfilesDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY,
      handle text UNIQUE NOT NULL,
      credits integer NOT NULL DEFAULT 0,
      purchased_credits integer NOT NULL DEFAULT 0,
      subscription_credits integer NOT NULL DEFAULT 0,
      subscription_plan text,
      is_official boolean NOT NULL DEFAULT false,
      account_type text NOT NULL DEFAULT 'personal',
      instrument_type text NOT NULL DEFAULT 'Forex',
      auto_post_enabled boolean NOT NULL DEFAULT true,
      prop_firm_stage text DEFAULT 'Phase 1',
      prop_firm_name text,
      profit_target_value numeric,
      profit_target_unit text NOT NULL DEFAULT 'percent',
      max_daily_drawdown_pct numeric,
      max_overall_drawdown_pct numeric,
      phase_time_limit_days integer,
      no_time_limit boolean NOT NULL DEFAULT false,
      min_trading_days integer,
      consistency_rule_cap_pct numeric,
      account_size numeric,
      current_balance numeric,
      lot_sizing_mode text NOT NULL DEFAULT 'manual',
      account_currency text NOT NULL DEFAULT 'USD'
        CHECK (account_currency IN ('USD', 'EUR', 'GBP', 'NGN', 'ZAR', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY')),
      account_hedging_mode text NOT NULL DEFAULT 'hedging'
        CHECK (account_hedging_mode IN ('hedging', 'netting')),
      account_leverage integer
        CHECK (account_leverage IS NULL OR (account_leverage >= 1 AND account_leverage <= 2000)),
      risk_per_trade_pct numeric,
      risk_profile text NOT NULL DEFAULT 'Balanced'
        CHECK (risk_profile IN ('Safe', 'Balanced', 'Aggressive', 'Custom')),
      timezone text DEFAULT 'WAT'
    );

    CREATE OR REPLACE FUNCTION public.validate_risk_per_trade_pct()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.risk_per_trade_pct IS NOT NULL AND (NEW.risk_per_trade_pct < 0.1 OR NEW.risk_per_trade_pct > 10) THEN
        RAISE EXCEPTION 'risk_per_trade_pct_out_of_range';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER trg_profiles_validate_risk_per_trade_pct
      BEFORE INSERT OR UPDATE OF risk_per_trade_pct ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.validate_risk_per_trade_pct();

    INSERT INTO public.profiles (
      id, handle, credits, subscription_credits, account_type, account_size, current_balance,
      account_currency, risk_per_trade_pct, risk_profile, lot_sizing_mode, timezone
    ) VALUES
      (
        '11111111-1111-4111-8111-111111111111',
        'owner_synthetic',
        351,
        0,
        'prop_firm',
        100000,
        100000,
        'USD',
        0.25,
        'Balanced',
        'automatic',
        'WAT'
      ),
      (
        '22222222-2222-4222-8222-222222222222',
        'other_user_synthetic',
        50,
        100,
        'personal',
        5000,
        5000,
        'USD',
        1.0,
        'Balanced',
        'manual',
        'GMT'
      );
  `);
  return db;
}

function makeRlsScopedPgliteClient(db: PGlite, callerId: string) {
  return {
    rpc: async (fn: string) => {
      if (fn !== "get_my_profile") {
        return { data: null, error: new Error(`Unexpected rpc: ${fn}`) };
      }
      const res = await db.query<Record<string, any>>(
        `SELECT * FROM public.profiles WHERE id = $1`,
        [callerId],
      );
      return { data: res.rows, error: null };
    },
    from: (table: string) => {
      if (table !== "profiles") throw new Error(`Unexpected table: ${table}`);
      return {
        update: (patch: Record<string, any>) => ({
          eq: async (col: string, eqId: string) => {
            // Enforces RLS policy `(id = auth.uid())` so callerId can only update own row.
            if (col !== "id" || eqId !== callerId) {
              return { error: new Error("new row violates row-level security policy for table profiles") };
            }
            const keys = Object.keys(patch);
            const setSql = keys.map((k, idx) => `"${k}" = $${idx + 2}`).join(", ");
            try {
              await db.query(`UPDATE public.profiles SET ${setSql} WHERE id = $1`, [
                callerId,
                ...keys.map((k) => patch[k]),
              ]);
              return { error: null };
            } catch (err: any) {
              return { error: err };
            }
          },
        }),
      };
    },
  } as any;
}

describe("INT-06G: Server-side trading profile reads & saves (Android DNS resilience)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoistedState.directFromCalls = 0;
    hoistedState.directRpcCalls = 0;
  });

  it("1. Strictly allowlists editable trading fields and rejects credits, subscriptions, roles, and foreign IDs", () => {
    const valid = buildAllowedTradingProfilePatch({
      account_size: 1_000_000,
      current_balance: 1_000_000,
      account_currency: "NGN",
      risk_per_trade_pct: 1,
      risk_profile: "Balanced",
      lot_sizing_mode: "automatic",
      timezone: "WAT",
    });
    expect(valid).toEqual({
      account_size: 1_000_000,
      current_balance: 1_000_000,
      account_currency: "NGN",
      risk_per_trade_pct: 1,
      risk_profile: "Balanced",
      lot_sizing_mode: "automatic",
      timezone: "WAT",
    });

    for (const forbidden of [
      { id: "22222222-2222-4222-8222-222222222222", risk_per_trade_pct: 1 },
      { credits: 99999, risk_per_trade_pct: 1 },
      { purchased_credits: 5000, risk_per_trade_pct: 1 },
      { subscription_credits: 500, risk_per_trade_pct: 1 },
      { subscription_plan: "pro_monthly", risk_per_trade_pct: 1 },
      { role: "admin", risk_per_trade_pct: 1 },
      { is_official: true, risk_per_trade_pct: 1 },
    ]) {
      expect(() => buildAllowedTradingProfilePatch(forbidden)).toThrow();
    }

    expect(EDITABLE_TRADING_PROFILE_KEYS).not.toContain("credits");
    expect(EDITABLE_TRADING_PROFILE_KEYS).not.toContain("subscription_plan");
    expect(EDITABLE_TRADING_PROFILE_KEYS).not.toContain("is_official");
  });

  it("2. Saves & retrieves NGN 1,000,000 @ 1% (Balanced/Custom, Automatic, WAT) via RLS server handler, preserves credits, and yields NGN 10,000 requested cash risk on subsequent scans", { timeout: 20_000 }, async () => {
    const db = await setupPgliteProfilesDb();
    const ownerId = "11111111-1111-4111-8111-111111111111";
    const ownerClient = makeRlsScopedPgliteClient(db, ownerId);

    const before = await fetchMyTradingProfileServer({ supabase: ownerClient, userId: ownerId });
    expect(before?.account_currency).toBe("USD");
    expect(Number(before?.risk_per_trade_pct)).toBe(0.25);

    const saved = await updateMyTradingProfileServer({
      supabase: ownerClient,
      userId: ownerId,
      input: {
        account_type: "prop_firm",
        account_size: 1_000_000,
        current_balance: 1_000_000,
        account_currency: "NGN",
        risk_per_trade_pct: 1,
        risk_profile: "Balanced",
        lot_sizing_mode: "automatic",
        timezone: "WAT",
      },
    });

    expect(saved.id).toBe(ownerId);
    expect(Number(saved.credits)).toBe(351); // Protected balance untouched
    expect(Number(saved.account_size)).toBe(1_000_000);
    expect(Number(saved.current_balance)).toBe(1_000_000);
    expect(saved.account_currency).toBe("NGN");
    expect(Number(saved.risk_per_trade_pct)).toBe(1);
    expect(saved.risk_profile).toBe("Balanced");
    expect(saved.lot_sizing_mode).toBe("automatic");
    expect(saved.timezone).toBe("WAT");

    // Re-read from Postgres to prove persistence (not stale USD 0.25%)
    const retrieved = await fetchMyTradingProfileServer({ supabase: ownerClient, userId: ownerId });
    expect(retrieved?.account_currency).toBe("NGN");
    expect(Number(retrieved?.risk_per_trade_pct)).toBe(1);

    // Verify subsequent AI scan context uses saved values & yields NGN 10,000 requested cash risk
    const scanCtx = buildScanProfileContext({
      profile: retrieved,
      consecutiveLossesToday: 0,
      closedLosses: 0,
      currentDrawdownPct: 0,
      throttleActive: false,
      dailyRealizedLoss: 0,
    });
    expect(scanCtx.account_currency).toBe("NGN");
    expect(scanCtx.risk_per_trade_pct).toBe(1);

    const lotCheck = computeLotSize({
      pair: "BTCUSD",
      market: "Crypto",
      balance: Number(retrieved!.current_balance),
      riskPct: Number(retrieved!.risk_per_trade_pct),
      riskProfile: "Balanced",
      accountCurrency: retrieved!.account_currency as string,
      entry: 95_000,
      stopLoss: 94_500, // 500pt * 1550 NGN = NGN 775,000/lot -> 0.01 = NGN 7,750 <= NGN 10,000
      isSell: false,
      fxQuote: {
        from: "USD",
        to: "NGN",
        rate: 1550,
        provider: "fawazahmed0-cdn",
        rateTimestampIso: "2027-01-01T13:00:00.000Z",
        fresh: true,
      },
    });
    expect(lotCheck.effectiveCashRisk).toBe(10_000);
    expect(formatAccountMoney(lotCheck.effectiveCashRisk!, "NGN")).toBe("₦10,000.00");
    expect(lotCheck.lot).toBe(0.01);
    expect(lotCheck.actualPlannedCashRisk).toBe(7750);

    // Switch risk_profile to Custom & re-verify NGN 10,000
    const customSaved = await updateMyTradingProfileServer({
      supabase: ownerClient,
      userId: ownerId,
      input: { risk_profile: "Custom" },
    });
    expect(customSaved.risk_profile).toBe("Custom");
    const customLot = computeLotSize({
      pair: "BTCUSD",
      market: "Crypto",
      balance: 1_000_000,
      riskPct: 1,
      riskProfile: "Custom",
      accountCurrency: "NGN",
      entry: 95_000,
      stopLoss: 94_500,
      isSell: false,
      fxQuote: {
        from: "USD",
        to: "NGN",
        rate: 1550,
        provider: "fawazahmed0-cdn",
        rateTimestampIso: "2027-01-01T13:00:00.000Z",
        fresh: true,
      },
    });
    expect(customLot.effectiveCashRisk).toBe(10_000);
  });

  it("3. Leaves previous settings intact on validation/DB trigger/RLS failures & prevents cross-user modifications", { timeout: 20_000 }, async () => {
    const db = await setupPgliteProfilesDb();
    const ownerId = "11111111-1111-4111-8111-111111111111";
    const otherId = "22222222-2222-4222-8222-222222222222";
    const ownerClient = makeRlsScopedPgliteClient(db, ownerId);

    // Out-of-range risk rejected before & inside DB
    await expect(
      updateMyTradingProfileServer({
        supabase: ownerClient,
        userId: ownerId,
        input: { risk_per_trade_pct: 25 },
      }),
    ).rejects.toThrow();

    // Missing auth rejected
    await expect(
      updateMyTradingProfileServer({
        supabase: ownerClient,
        userId: "",
        input: { account_currency: "NGN" },
      }),
    ).rejects.toThrow(/Unauthorized/i);

    // Cross-user update fails RLS
    const spoofEqClient = {
      rpc: ownerClient.rpc,
      from: () => ({
        update: (patch: Record<string, any>) => ({
          eq: async () =>
            ownerClient.from("profiles").update(patch).eq("id", otherId),
        }),
      }),
    } as any;
    await expect(
      updateMyTradingProfileServer({
        supabase: spoofEqClient,
        userId: ownerId,
        input: { account_currency: "NGN" },
      }),
    ).rejects.toThrow(/row-level security/i);

    // Verify owner's previous settings remained unchanged (USD, 0.25%)
    const preserved = await fetchMyTradingProfileServer({ supabase: ownerClient, userId: ownerId });
    expect(preserved?.account_currency).toBe("USD");
    expect(Number(preserved?.risk_per_trade_pct)).toBe(0.25);

    // Verify other user untouched
    const otherClient = makeRlsScopedPgliteClient(db, otherId);
    const otherRow = await fetchMyTradingProfileServer({ supabase: otherClient, userId: otherId });
    expect(otherRow?.account_currency).toBe("USD");
    expect(Number(otherRow?.current_balance)).toBe(5000);
  });

  it("4. Maps expired sessions & network/DNS failures clearly without using direct client supabase.from/rpc", async () => {
    expect(formatTradingProfileSaveError(new Error("Unauthorized: Invalid token"))).toContain(
      "sign-in session expired",
    );
    expect(
      formatTradingProfileSaveError(
        new Error('Unable to resolve host "kzjyvqadpmjkobjdddbk.supabase.co": No address associated with hostname'),
      ),
    ).toContain("previous settings remain active");
    expect(formatTradingProfileSaveError(new Error("Failed to fetch"))).toContain(
      "previous settings remain active",
    );

    // Confirm TradingProfileSection renders cleanly & zero direct client supabase.from/rpc calls occurred during SSR render
    const qc = new QueryClient();
    const html = renderToStaticMarkup(
      React.createElement(QueryClientProvider, { client: qc }, React.createElement(TradingProfileSection)),
    );
    expect(html).toContain("Trading profile");
    expect(html).toContain("NGN");
    expect(html).toContain("Balanced");
    expect(html).toContain("Custom");
    expect(html).not.toContain("Saved ✓");
    expect(hoistedState.directFromCalls).toBe(0);
    expect(hoistedState.directRpcCalls).toBe(0);
  });

  it("5. Confirms Android Capacitor config loads live production assets from https://njikotrade.com without Play Store rebuild", () => {
    const rootDir = path.resolve(process.cwd());
    const rootCap = JSON.parse(fs.readFileSync(path.join(rootDir, "capacitor.config.json"), "utf8"));
    const androidCap = JSON.parse(
      fs.readFileSync(
        path.join(rootDir, "android", "app", "src", "main", "assets", "capacitor.config.json"),
        "utf8",
      ),
    );
    expect(rootCap.server?.url).toBe("https://njikotrade.com");
    expect(androidCap.server?.url).toBe("https://njikotrade.com");
    expect(rootCap.plugins?.CapacitorHttp?.enabled).toBe(true);
    expect(androidCap.plugins?.CapacitorHttp?.enabled).toBe(true);
  });
});
