import fs from "node:fs";
import path from "node:path";
import React from "react";
import { PGlite } from "@electric-sql/pglite";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpcMock, authSessionMock, hookState } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  authSessionMock: { uid: "u-test-1" as string | null },
  hookState: {
    states: [] as unknown[],
    cursor: 0,
    queryResults: new Map<string, unknown>(),
  },
}));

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
    useEffect: () => {},
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts: { queryKey: unknown[] }) => {
    const key = JSON.stringify(opts.queryKey);
    return {
      data: hookState.queryResults.get(key) ?? null,
      isLoading: false,
      error: null,
    };
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
    auth: {
      getSession: async () => ({
        data: { session: authSessionMock.uid ? { user: { id: authSessionMock.uid } } : null },
      }),
    },
    from: () => ({ insert: vi.fn().mockResolvedValue({ error: null }) }),
  },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => (authSessionMock.uid ? { user: { id: authSessionMock.uid } } : null),
}));

import {
  flushPendingAttribution,
  parseUtmParams,
  readFirstTouchAttribution,
  storeFirstTouchAttribution,
} from "@/lib/attribution";
import {
  INTERNAL_TO_META_EVENT_MAP,
  META_PIXEL_ID,
  META_PIXEL_INTEGRATION_STATUS,
  buildMetaPixelEventPayload,
} from "@/lib/meta-pixel-mapping";
import { DropoffFunnelCard } from "@/components/admin/DropoffFunnelCard";
import { OnboardingFunnelCard } from "@/components/admin/OnboardingFunnelCard";

function installMemoryStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  (globalThis as any).window = {
    localStorage: mockStorage,
    location: { pathname: "/", search: "" },
  };
  return store;
}

describe("Phase 9C-1 — UTM Attribution, Sanitizing & Meta Pixel Mapping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hookState.states = [];
    hookState.cursor = 0;
    hookState.queryResults.clear();
    installMemoryStorage();
  });

  afterEach(() => {
    delete (globalThis as any).window;
  });

  it("rejects sensitive UTM/path tokens, emails, and scripts while preserving first-touch across OAuth", async () => {
    expect(
      parseUtmParams("?utm_source=Meta_Ads&utm_medium=Paid_Social&utm_campaign=Launch_Dec&code=secret_oauth_code", "/auth?code=123#access_token=xyz"),
    ).toMatchObject({
      utm_source: "meta_ads",
      utm_medium: "paid_social",
      utm_campaign: "launch_dec",
      landing_path: "/auth",
    });

    // Rejects emails, URLs, JWTs, token query fragments, and script characters.
    expect(parseUtmParams("?utm_source=user@example.com&utm_campaign=https://evil.test/token", "/")).toBeNull();
    expect(parseUtmParams("?utm_source=eyJhbGciOiJIUzI1NiJ9&utm_medium=access_token=abc", "/<script>")).toBeNull();

    storeFirstTouchAttribution("?utm_source=meta&utm_medium=cpc&utm_campaign=dec_launch", "/");
    storeFirstTouchAttribution("?utm_source=google&utm_medium=cpc&utm_campaign=later", "/scan");
    expect(readFirstTouchAttribution()).toMatchObject({
      utm_source: "meta",
      utm_medium: "cpc",
      utm_campaign: "dec_launch",
      landing_path: "/",
    });

    rpcMock.mockResolvedValue({ data: true, error: null });
    expect(await flushPendingAttribution("user-abc")).toBe(true);
    expect(await flushPendingAttribution("user-abc")).toBe(false);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith("record_acquisition_attribution", {
      _utm_source: "meta",
      _utm_medium: "cpc",
      _utm_campaign: "dec_launch",
      _landing_path: "/",
    });
  });

  it("configures NjikoTrade Official Pixel 1151175850877803 safely, disables FirstScanCompleted, and strips all sensitive & PII fields", () => {
    expect(META_PIXEL_INTEGRATION_STATUS).toEqual({
      pixelId: "1151175850877803",
      pixelIdConfigured: true,
      consentRequired: true,
      autoConfigDisabled: true,
      advancedMatchingDisabled: true,
      conversionsApiEnabled: false,
    });
    expect(META_PIXEL_ID).toBe("1151175850877803");
    expect(Object.keys(INTERNAL_TO_META_EVENT_MAP)).toEqual([
      "page_view",
      "registration_completed",
      "first_scan_completed",
      "checkout_initiated",
      "purchase_completed",
    ]);

    const firstScanBlocked = buildMetaPixelEventPayload("first_scan_completed", {
      content_category: "ai_scan",
      pair: "XAUUSD",
      score: 75,
    });
    expect(firstScanBlocked).toEqual({
      pixelId: "1151175850877803",
      sourceEvent: "first_scan_completed",
      metaEvent: "FirstScanCompleted",
      standard: false,
      permitted: false,
      params: {},
    });

    const mapped = buildMetaPixelEventPayload("purchase_completed", {
      content_type: "product",
      content_ids: ["njikotrade_monthly"],
      content_category: "subscription",
      plan_id: "monthly",
      currency: "NGN",
      value: 12950,
      transaction_id: "sub_ref_123",
      reference: "sub_ref_123",
      is_renewal: false,
      utm_source: "meta",
      screenshot: "base64...",
      image_url: "charts/secret.png",
      settlement_proof_path: "u1/proofs/t1/shot.png",
      account_balance: 50000,
      account_size: 100000,
      credits: 2500,
      risk_per_trade_pct: 1.5,
      entry: 3738,
      stop_loss: 3755,
      take_profit: 3695.5,
      trade_bias: "SELL",
      analysis: "Proprietary analysis",
      email: "trader@example.com",
      user_id: "11111111-1111-4111-8111-111111111111",
    });

    expect(mapped).toEqual({
      pixelId: "1151175850877803",
      sourceEvent: "purchase_completed",
      metaEvent: "Purchase",
      standard: true,
      permitted: false,
      params: {},
    });

    const pageViewMapped = buildMetaPixelEventPayload("page_view", {
      screenshot: "base64...",
      account_balance: 50000,
      email: "trader@example.com",
    });
    expect(pageViewMapped).toEqual({
      pixelId: "1151175850877803",
      sourceEvent: "page_view",
      metaEvent: "PageView",
      standard: true,
      permitted: true,
      params: {},
    });
  });

  it("renders mutually exclusive buyer counts, separated onboarding cohorts, repeat subscription caveats, and UTM breakdown", () => {
    hookState.queryResults.set(JSON.stringify(["admin", "acquisition-funnel", "all"]), {
      period: "all",
      since: null,
      total_registered_users: 907,
      new_registrations: 907,
      onboarding_free_scans_granted_users: 906,
      legacy_ad_scans_granted_users: 436,
      first_scan_completed: 359,
      current_three_free_completed: 121,
      current_three_free_completed_timestamped_in_period: 4,
      legacy_ad_three_completed: 80,
      users_three_plus_ai_scans: 178,
      pricing_visitors: 280,
      checkout_initiations: 75,
      checkout_users: 52,
      unique_paying_customers: 32,
      first_time_paying_customers: 23,
      returning_paying_customers: 9,
      ever_converted_customers: 32,
      qualifying_payments: 46,
      subscription_purchases: 16,
      initial_subscriptions: 13,
      repeat_subscription_purchases: 3,
      confirmed_auto_renewals: null,
      confirmed_auto_renewals_status: "unavailable_historically",
      topup_purchases: 30,
      wallet_deposit_users: 2,
      wallet_deposit_count: 3,
      attributed_users: 6,
      attributed_new_registrations: 5,
      utm_breakdown: [
        {
          utm_source: "meta",
          utm_medium: "cpc",
          utm_campaign: "ngn_pro_launch",
          new_registrations: 5,
          existing_user_touches: 1,
          cohort_first_scans: 4,
          cohort_three_free_scans: 2,
          cohort_paying_customers: 1,
          period_first_scans: 4,
          period_paying_customers: 2,
          qualifying_payments: 6,
        },
      ],
    });

    const funnelHtml = renderToStaticMarkup(React.createElement(DropoffFunnelCard));
    expect(funnelHtml).toContain("Today");
    expect(funnelHtml).toContain("7d");
    expect(funnelHtml).toContain("30d");
    expect(funnelHtml).toContain("All time");
    expect(funnelHtml).toContain("Single-order buyers");
    expect(funnelHtml).toContain("Repeat buyers (2+)");
    expect(funnelHtml).toContain("Initial subs: 13 · Repeat sub purchases: 3 · Auto-renewals: N/A historically · Credit packs: 30");
    expect(funnelHtml).toContain("Wallet deposits (held USD balance");
    expect(funnelHtml).toContain("meta / cpc / ngn_pro_launch");
    expect(funnelHtml).toContain("1 existing touches");

    hookState.states = [];
    hookState.cursor = 0;
    const onboardingHtml = renderToStaticMarkup(React.createElement(OnboardingFunnelCard));
    expect(onboardingHtml).toContain("Completed current 3-free-scan onboarding");
    expect(onboardingHtml).toContain("Completed legacy ad-scan onboarding (no timestamps)");
    expect(onboardingHtml).toContain("Users with 3+ AI scans (any funding source)");
    expect(onboardingHtml).toContain("1151175850877803");
    expect(onboardingHtml).toContain("Disabled (Financial Services / Core Setup policy)");
    expect(onboardingHtml).toContain("Standard · Permitted with consent");
  });
});

describe("Phase 9C-1 — PGlite Migration 0025 Full Analytics & Regression Verification", () => {
  async function setupDb() {
    const db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;

      CREATE TABLE public.user_roles (
        user_id uuid NOT NULL,
        role text NOT NULL,
        PRIMARY KEY (user_id, role)
      );
      CREATE OR REPLACE FUNCTION public.has_role(_uid uuid, _role text) RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = _role);
      $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        created_at timestamptz NOT NULL DEFAULT now(),
        onboarding_free_scans_granted integer NOT NULL DEFAULT 0,
        onboarding_free_scans_used integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_allowed integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_used integer NOT NULL DEFAULT 0
      );

      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        source text NOT NULL DEFAULT 'ai',
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.scan_credit_charges (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        scan_job_id uuid,
        user_id uuid NOT NULL,
        trade_id uuid,
        free_scan_consumed boolean NOT NULL DEFAULT false,
        free_scan_restored boolean NOT NULL DEFAULT false,
        debit_status text NOT NULL DEFAULT 'completed' CHECK (debit_status IN ('debited', 'completed', 'refunded')),
        refund_status text NOT NULL DEFAULT 'none' CHECK (refund_status IN (
          'none',
          'refunded',
          'free_scan_restored',
          'free_scan_not_restored',
          'partial_wallet_only_sub_expired',
          'partial_sub_capped',
          'sub_expired_not_restored',
          'not_eligible_completed'
        )),
        completed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.app_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        event text NOT NULL,
        meta jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.payment_intents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        reference text NOT NULL,
        user_id uuid NOT NULL,
        kind text NOT NULL,
        status text NOT NULL,
        confirmed_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.credit_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        type text NOT NULL,
        amount integer NOT NULL DEFAULT 0,
        description text,
        reference text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const sql0025 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0025_phase9c1_acquisition_analytics.sql"),
      "utf8",
    );
    await db.exec(sql0025);
    return db;
  }

  it("handles 1 registration with 5 payments without inflating campaign counts, separates onboarding cohorts, excludes non-payments, deduplicates across midnight boundaries, and blocks sensitive attribution inputs", async () => {
    const db = await setupDb();
    const adminId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const uFivePays = "11111111-1111-4111-8111-111111111111"; // Registered today under meta campaign, makes 5 distinct payments + completed current 3 free scans
    const uExistingOld = "22222222-2222-4222-8222-222222222222"; // Registered 45d ago (legacy ad onboarding), clicks meta campaign today + makes repeat purchase crossing midnight
    const uUnattrPaid = "33333333-3333-4333-8333-333333333333"; // Registered 3d ago, unattributed, paid once + admin grant + wallet deposit + refill
    const uManualOnly = "44444444-4444-4444-8444-444444444444"; // Registered today, only manual trades & failed/free restored scan + non-payment admin subscription grant

    await db.exec(`
      INSERT INTO auth.users (id) VALUES ('${adminId}'), ('${uFivePays}'), ('${uExistingOld}'), ('${uUnattrPaid}'), ('${uManualOnly}');
      INSERT INTO public.user_roles (user_id, role) VALUES ('${adminId}', 'admin');

      INSERT INTO public.profiles (id, created_at, onboarding_free_scans_granted, onboarding_free_scans_used, onboarding_ad_scans_allowed, onboarding_ad_scans_used)
      VALUES
        ('${uFivePays}', now() - interval '2 hours', 3, 3, 0, 0),
        ('${uExistingOld}', now() - interval '45 days', 0, 0, 3, 3),
        ('${uUnattrPaid}', now() - interval '3 days', 3, 1, 0, 0),
        ('${uManualOnly}', now() - interval '1 hour', 3, 0, 0, 0);

      -- Manual trade and restored failed scan must NOT count as successful AI scans
      INSERT INTO public.trades (id, user_id, source, created_at)
      VALUES
        ('f0000001-0000-4000-8000-000000000001', '${uManualOnly}', 'manual', now() - interval '30 minutes'),
        ('f0000001-0000-4000-8000-000000000002', '${uFivePays}', 'ai', now() - interval '90 minutes'),
        ('f0000001-0000-4000-8000-000000000003', '${uFivePays}', 'ai', now() - interval '80 minutes'),
        ('f0000001-0000-4000-8000-000000000004', '${uFivePays}', 'ai', now() - interval '70 minutes'),
        -- Historical user with 3+ AI scans even though legacy ad counter only is set
        ('f0000001-0000-4000-8000-000000000005', '${uExistingOld}', 'ai', now() - interval '40 days'),
        ('f0000001-0000-4000-8000-000000000006', '${uExistingOld}', 'ai', now() - interval '39 days'),
        ('f0000001-0000-4000-8000-000000000007', '${uExistingOld}', 'ai', now() - interval '38 days'),
        -- Unattributed user with 1 AI scan
        ('f0000001-0000-4000-8000-000000000008', '${uUnattrPaid}', 'ai', now() - interval '2 days');

      -- Authoritative completed free scan charges for uFivePays + 1 restored failed charge for uManualOnly
      INSERT INTO public.scan_credit_charges (user_id, trade_id, free_scan_consumed, free_scan_restored, debit_status, refund_status, created_at)
      VALUES
        ('${uFivePays}', 'f0000001-0000-4000-8000-000000000002', true, false, 'completed', 'not_eligible_completed', now() - interval '90 minutes'),
        ('${uFivePays}', 'f0000001-0000-4000-8000-000000000003', true, false, 'completed', 'not_eligible_completed', now() - interval '80 minutes'),
        ('${uFivePays}', 'f0000001-0000-4000-8000-000000000004', true, false, 'completed', 'not_eligible_completed', now() - interval '70 minutes'),
        ('${uManualOnly}', NULL, true, true, 'refunded', 'free_scan_restored', now() - interval '20 minutes');

      -- Five qualifying payments for uFivePays (4 subscriptions + 1 topup, one sharing intent/tx ref to test dedup!)
      INSERT INTO public.payment_intents (reference, user_id, kind, status, confirmed_at, created_at)
      VALUES
        ('pay_5_1', '${uFivePays}', 'subscription', 'confirmed', now() - interval '60 minutes', now() - interval '61 minutes'),
        -- Boundary test: intent timestamp was 2 days ago, ledger credit is today -> anchored to tx.paid_at so today count = 1, not double!
        ('pay_old_repeat', '${uExistingOld}', 'subscription', 'confirmed', now() - interval '2 days', now() - interval '2 days');

      INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, created_at)
      VALUES
        -- 5 distinct payments for uFivePays (pay_5_1 duplicated in intent+tx must dedup to 1)
        ('${uFivePays}', 'subscription', 0, 'Weekly Pro', 'pay_5_1', now() - interval '60 minutes'),
        ('${uFivePays}', 'subscription', 0, 'Weekly Pro', 'pay_5_2', now() - interval '50 minutes'),
        ('${uFivePays}', 'subscription', 0, 'Weekly Pro', 'pay_5_3', now() - interval '40 minutes'),
        ('${uFivePays}', 'subscription', 0, 'Weekly Pro', 'pay_5_4', now() - interval '30 minutes'),
        ('${uFivePays}', 'topup', 250, 'Korapay topup', 'pay_5_5', now() - interval '20 minutes'),
        -- uExistingOld first payment 40d ago + repeat today
        ('${uExistingOld}', 'topup', 100, 'Korapay topup', 'pay_old_1', now() - interval '40 days'),
        ('${uExistingOld}', 'subscription', 0, 'Monthly Pro', 'pay_old_repeat', now() - interval '10 minutes'),
        -- uUnattrPaid initial payment 2d ago + non-payment exclusions (usd_deposit, admin_adjust, subscription_refill)
        ('${uUnattrPaid}', 'subscription', 0, 'Weekly Pro', 'pay_unattr_1', now() - interval '2 days'),
        ('${uUnattrPaid}', 'usd_deposit', 0, 'USDT wallet deposit', 'dep_unattr_1', now() - interval '2 days'),
        ('${uUnattrPaid}', 'subscription_refill', 1500, 'Daily subscription refill', 'refill_1', now() - interval '1 day'),
        ('${uUnattrPaid}', 'admin_adjust', 500, 'Admin grant', NULL, now() - interval '1 day'),
        -- Non-payment subscription grant (uManualOnly) -> must be excluded from paid conversions!
        ('${uManualOnly}', 'subscription', 0, 'Complimentary admin grant', 'admin_comp_1', now() - interval '10 minutes');
    `);

    // Sensitive attribution rejection + first-touch preservation + existing-user distinction
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${uFivePays}', false);`);
    expect(
      (await db.query<{ ok: boolean }>(`SELECT public.record_acquisition_attribution('bad@email.com', 'access_token=123', NULL, '/auth?code=1') AS ok;`)).rows[0].ok,
    ).toBe(false);
    // Private landing paths like /admin must normalize to NULL; /ref/handle normalizes to /ref; direct client writes are revoked
    expect(
      (await db.query<{ ok: boolean }>(`SELECT public.record_acquisition_attribution('Meta', 'CPC', 'Camp1', '/admin?tab=money') AS ok;`)).rows[0].ok,
    ).toBe(true);
    const savedPrivatePath = await db.query<{ landing_path: string | null }>(
      `SELECT landing_path FROM public.user_acquisition_attribution WHERE user_id = '${uFivePays}';`,
    );
    expect(savedPrivatePath.rows[0].landing_path).toBeNull();

    await expect(
      db.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE authenticated;`);
        await tx.exec(
          `INSERT INTO public.user_acquisition_attribution (user_id, utm_source) VALUES ('${uManualOnly}', 'spoof');`,
        );
      }),
    ).rejects.toThrow();

    // Attempt overwrite fails
    expect(
      (await db.query<{ ok: boolean }>(`SELECT public.record_acquisition_attribution('Google', 'Organic', 'Other', '/scan') AS ok;`)).rows[0].ok,
    ).toBe(false);

    // Existing 45d-old user visiting Meta Camp1 via /ref/creator must normalize landing_path to /ref and be recorded as existing_user_touch
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${uExistingOld}', false);`);
    expect(
      (await db.query<{ ok: boolean }>(`SELECT public.record_acquisition_attribution('Meta', 'CPC', 'Camp1', '/ref/creator123') AS ok;`)).rows[0].ok,
    ).toBe(true);
    const savedRefPath = await db.query<{ landing_path: string | null }>(
      `SELECT landing_path FROM public.user_acquisition_attribution WHERE user_id = '${uExistingOld}';`,
    );
    expect(savedRefPath.rows[0].landing_path).toBe("/ref");

    // Inspect admin_acquisition_funnel across all, 7d, today
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${adminId}', false);`);

    const all = (await db.query<{ f: any }>(`SELECT public.admin_acquisition_funnel('all') AS f;`)).rows[0].f;
    expect(all.total_registered_users).toBe(4);
    expect(all.first_scan_completed).toBe(3); // uFivePays, uExistingOld, uUnattrPaid (excludes manual uManualOnly)
    expect(all.current_three_free_completed).toBe(1); // ONLY uFivePays
    expect(all.legacy_ad_three_completed).toBe(1); // ONLY uExistingOld
    expect(all.users_three_plus_ai_scans).toBe(2); // uFivePays + uExistingOld
    expect(all.unique_paying_customers).toBe(3); // excludes uManualOnly admin grant
    expect(all.first_time_paying_customers).toBe(1); // single-order uUnattrPaid
    expect(all.returning_paying_customers).toBe(2); // repeat uFivePays + uExistingOld
    expect(all.qualifying_payments).toBe(8); // 5 (uFivePays) + 2 (uExistingOld) + 1 (uUnattrPaid)
    expect(all.confirmed_auto_renewals).toBeNull();
    expect(all.confirmed_auto_renewals_status).toBe("unavailable_historically");
    expect(all.wallet_deposit_count).toBe(1);

    // Campaign row for meta / cpc / camp1: 1 new reg + 1 existing touch, 5 payments do NOT inflate registrations to 5!
    const metaRowAll = all.utm_breakdown.find((r: any) => r.utm_campaign === "camp1");
    expect(metaRowAll).toMatchObject({
      new_registrations: 1,
      existing_user_touches: 1,
      cohort_first_scans: 1,
      cohort_three_free_scans: 1,
      cohort_paying_customers: 1,
      period_paying_customers: 2,
      qualifying_payments: 7, // 5 (uFivePays) + 2 (uExistingOld all-time)
    });

    // Period 'today': uExistingOld's pay_old_repeat was intent 2d ago, ledger today -> counted once in 'today' as returning buyer!
    const today = (await db.query<{ f: any }>(`SELECT public.admin_acquisition_funnel('today') AS f;`)).rows[0].f;
    expect(today.new_registrations).toBe(2); // uFivePays + uManualOnly
    expect(today.unique_paying_customers).toBe(2); // uFivePays + uExistingOld
    expect(today.first_time_paying_customers).toBe(1); // uFivePays
    expect(today.returning_paying_customers).toBe(1); // uExistingOld (mutually exclusive!)
    expect(today.qualifying_payments).toBe(6); // 5 (uFivePays) + 1 today (pay_old_repeat)
    expect(today.current_three_free_completed_timestamped_in_period).toBe(1);

    const metaRowToday = today.utm_breakdown.find((r: any) => r.utm_campaign === "camp1");
    expect(metaRowToday).toMatchObject({
      new_registrations: 1, // NOT inflated by 5 payments or uExistingOld!
      existing_user_touches: 1,
      period_paying_customers: 2,
      qualifying_payments: 6,
    });

    // Period '7d': includes unattributed users (uUnattrPaid 3d ago + uManualOnly 1h ago = 2 new reg, 1 paid) in (unattributed) row
    const d7 = (await db.query<{ f: any }>(`SELECT public.admin_acquisition_funnel('7d') AS f;`)).rows[0].f;
    const unattrRow7d = d7.utm_breakdown.find((r: any) => r.utm_source === "(unattributed)");
    expect(unattrRow7d).toMatchObject({
      new_registrations: 2,
      cohort_paying_customers: 1,
      period_paying_customers: 1,
      qualifying_payments: 1,
    });

    await db.close();
  }, 30_000);
});
