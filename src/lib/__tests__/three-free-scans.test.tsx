import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { describeFreeScanProgress, evaluateScanEntitlement } from "@/lib/scan-entitlement";

vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn(async () => ({ value: null })),
    set: vi.fn(async () => undefined),
  },
}));

vi.mock("@/integrations/supabase/nativeStorage", () => ({
  isNativeApp: () => false,
}));

import { getOrCreateInstallId } from "@/lib/device";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
    React.createElement("a", { href: to }, children),
}));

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

vi.mock("@/lib/session", () => ({
  useSession: () => ({ user: { id: "u-test" } }),
  useMyProfile: () => ({ data: null }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } },
}));

vi.mock("@/lib/currency", () => ({
  useWalletCurrency: () => ({ currency: "NGN" as const, setCurrency: vi.fn() }),
}));

vi.mock("@/lib/payment-flags", () => ({
  usePaymentFlags: () => ({ data: { usd_enabled: true, usdt_enabled: true } }),
}));

vi.mock("@/lib/blockbee", () => ({
  createBlockBeeSubscription: vi.fn(),
  getBlockBeeStatus: vi.fn(),
}));

import { FreeScanProgressBanner } from "@/components/FreeTrialBanner";
import { SubscriptionPaywallCard } from "@/components/SubscriptionPaywall";

describe("Phase 2 entitlement & onboarding progress logic", () => {
  it("tracks 3 free scans per eligible account and blocks scan #4 without paid entitlement", () => {
    const start = evaluateScanEntitlement(
      { credits: 0, free_scans_remaining: 3, onboarding_free_scans_granted: 3, onboarding_free_scans_used: 0, signup_bonus_claimed: true },
      60,
    );
    expect(start.canScan).toBe(true);
    expect(start.source).toBe("free");
    expect(start.paywallRequired).toBe(false);

    const after1 = describeFreeScanProgress({ remaining: 2, used: 1, limit: 3 });
    expect(after1.headline).toBe("Free scan 1 of 3 complete");
    expect(after1.subline).toContain("2 free scans left");
    expect(after1.showPaywallAfterScan).toBe(false);

    const after2 = describeFreeScanProgress({ remaining: 1, used: 2, limit: 3 });
    expect(after2.headline).toBe("Free scan 2 of 3 complete");
    expect(after2.subline).toContain("1 free scan left");
    expect(after2.showPaywallAfterScan).toBe(false);

    const after3 = describeFreeScanProgress({ remaining: 0, used: 3, limit: 3 });
    expect(after3.headline).toBe("All 3 free scans used");
    expect(after3.showPaywallAfterScan).toBe(true);

    const fourthAttempt = evaluateScanEntitlement(
      { credits: 0, free_scans_remaining: 0, onboarding_free_scans_granted: 3, onboarding_free_scans_used: 3, signup_bonus_claimed: true },
      60,
    );
    expect(fourthAttempt.canScan).toBe(false);
    expect(fourthAttempt.paywallRequired).toBe(true);
    expect(fourthAttempt.source).toBe("blocked");
  });

  it("blocks duplicate-device accounts granted 0 free scans", () => {
    const dup = evaluateScanEntitlement(
      { credits: 0, free_scans_remaining: 0, onboarding_free_scans_granted: 0, onboarding_free_scans_used: 0, signup_bonus_claimed: true },
      60,
    );
    expect(dup.ineligibleForFreeScans).toBe(true);
    expect(dup.canScan).toBe(false);
    expect(dup.paywallRequired).toBe(true);
  });

  it("keeps paywallRequired false while onboarding eligibility is still pending (prevents false paywall flash)", () => {
    const pending = evaluateScanEntitlement(
      {
        credits: 0,
        free_scans_remaining: 0,
        onboarding_free_scans_granted: 0,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: false,
      },
      60,
    );
    expect(pending.pendingOnboardingCheck).toBe(true);
    expect(pending.paywallRequired).toBe(false);
    expect(pending.canScan).toBe(false);
    expect(pending.ineligibleForFreeScans).toBe(false);
    expect(pending.source).toBe("pending");

    const paidUnclaimed = evaluateScanEntitlement(
      {
        credits: 200,
        free_scans_remaining: 0,
        onboarding_free_scans_granted: 0,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: false,
      },
      60,
    );
    expect(paidUnclaimed.pendingOnboardingCheck).toBe(false);
    expect(paidUnclaimed.canScan).toBe(true);
    expect(paidUnclaimed.source).toBe("paid");
  });

  it("blocks tampered free_scans_remaining when onboarding_free_scans_granted is 0", () => {
    const tampered = evaluateScanEntitlement(
      {
        credits: 0,
        free_scans_remaining: 3,
        onboarding_free_scans_granted: 0,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: true,
      },
      60,
    );
    expect(tampered.freeRemaining).toBe(0);
    expect(tampered.freeActive).toBe(false);
    expect(tampered.canScan).toBe(false);
    expect(tampered.paywallRequired).toBe(true);
  });

  it("persists device installId across sign-out / account switching in browser storage", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      const idOnAccount1 = await getOrCreateInstallId();
      expect(idOnAccount1).toMatch(/^dev_[0-9a-f]{32}$/);
      // Simulate Supabase session sign-out / account switch clearing auth tokens only.
      store.set("sb-auth-token", "session-account-1");
      store.delete("sb-auth-token");
      const idOnAccount2 = await getOrCreateInstallId();
      expect(idOnAccount2).toBe(idOnAccount1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves paid entitlements from active subscriptions and wallet credit balances", () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    const activeSub = evaluateScanEntitlement(
      {
        credits: 0,
        free_scans_remaining: 0,
        onboarding_free_scans_granted: 3,
        onboarding_free_scans_used: 3,
        subscription_credits: 1500,
        subscription_expires_at: future,
      },
      140,
    );
    expect(activeSub.canScan).toBe(true);
    expect(activeSub.hasPaidEntitlement).toBe(true);
    expect(activeSub.paywallRequired).toBe(false);
    expect(activeSub.source).toBe("paid");

    const walletUser = evaluateScanEntitlement(
      { credits: 200, free_scans_remaining: 0, onboarding_free_scans_granted: 0, onboarding_free_scans_used: 0 },
      140,
    );
    expect(walletUser.canScan).toBe(true);
    expect(walletUser.source).toBe("paid");

    const expiredSub = evaluateScanEntitlement(
      { credits: 0, free_scans_remaining: 0, signup_bonus_claimed: true, subscription_credits: 1500, subscription_expires_at: past },
      60,
    );
    expect(expiredSub.canScan).toBe(false);
    expect(expiredSub.paywallRequired).toBe(true);
  });
});

describe("Phase 2 UI rendering (light & dark semantic tokens)", () => {
  it("renders progress after scan 1 and scan 2 without paywall", () => {
    const html1 = renderToStaticMarkup(<FreeScanProgressBanner remaining={2} used={1} limit={3} onUpgrade={() => {}} />);
    expect(html1).toContain("Free scan 1 of 3 complete");
    expect(html1).toContain("1/3");
    expect(html1).not.toContain("View subscription plans");

    const html2 = renderToStaticMarkup(<FreeScanProgressBanner remaining={1} used={2} limit={3} onUpgrade={() => {}} />);
    expect(html2).toContain("Free scan 2 of 3 complete");
    expect(html2).toContain("2/3");
    expect(html2).not.toContain("View subscription plans");
  });

  it("renders subscription paywall after scan 3 using semantic theme tokens", () => {
    const banner3 = renderToStaticMarkup(<FreeScanProgressBanner remaining={0} used={3} limit={3} onUpgrade={() => {}} />);
    expect(banner3).toContain("All 3 free scans used");
    expect(banner3).toContain("3/3");
    expect(banner3).toContain("View subscription plans");

    const paywall = renderToStaticMarkup(<SubscriptionPaywallCard />);
    expect(paywall).toContain("Unlock unlimited daily AI scans");
    expect(paywall).toContain("Premium Subscription");
    expect(paywall).toContain("Weekly Pro");
    expect(paywall).toContain("Monthly Pro");
    expect(paywall).toContain("Yearly Pro");
    expect(paywall).toContain("bg-card");
    expect(paywall).toContain("text-foreground");
    expect(paywall).not.toContain("bg-[#05070A]");
  });
});

describe("Phase 2 SQL migration enforcement (PGlite)", () => {
  const db = new PGlite();
  const u1 = "00000000-0000-4000-8000-000000000101";
  const u2 = "00000000-0000-4000-8000-000000000102";
  const uPaid = "00000000-0000-4000-8000-000000000103";
  const uLegacy146 = "00000000-0000-4000-8000-000000000104";
  const uLegacyUsed2 = "00000000-0000-4000-8000-000000000105";
  const uCreditedNew = "00000000-0000-4000-8000-000000000106";
  const uAdmin = "00000000-0000-4000-8000-000000000199";

  beforeAll(async () => {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

      CREATE TABLE public.user_roles (user_id uuid, role text);
      CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role text) RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role);
      $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        handle text UNIQUE,
        display_name text,
        avatar_url text,
        credits integer NOT NULL DEFAULT 0,
        purchased_credits integer NOT NULL DEFAULT 0,
        free_scans_remaining integer NOT NULL DEFAULT 3,
        free_scans_expires_at timestamptz,
        last_daily_free_on date,
        signup_bonus_claimed boolean NOT NULL DEFAULT false,
        onboarding_ad_scans_allowed integer NOT NULL DEFAULT 0,
        onboarding_ad_scans_used integer NOT NULL DEFAULT 0,
        referral_credits integer NOT NULL DEFAULT 0,
        referral_count integer NOT NULL DEFAULT 0,
        referral_credits_earned integer NOT NULL DEFAULT 0,
        creator_earnings_ngn integer NOT NULL DEFAULT 0,
        creator_access_granted boolean NOT NULL DEFAULT false,
        payout_approved boolean NOT NULL DEFAULT false,
        settled_trades integer NOT NULL DEFAULT 0,
        win_rate numeric NOT NULL DEFAULT 0,
        roi numeric NOT NULL DEFAULT 0,
        max_drawdown numeric NOT NULL DEFAULT 0,
        followers_count integer NOT NULL DEFAULT 0,
        following_count integer NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        win_streak integer NOT NULL DEFAULT 0,
        subscription_credits integer NOT NULL DEFAULT 0,
        subscription_plan text,
        subscription_daily_credits integer NOT NULL DEFAULT 0,
        subscription_expires_at timestamptz,
        subscription_next_refill_at timestamptz,
        wallet_usd numeric NOT NULL DEFAULT 0,
        timezone text
      );

      CREATE TABLE public.device_bonus_claims (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        fingerprint text NOT NULL UNIQUE,
        ip_hash text,
        user_id uuid NOT NULL,
        amount integer NOT NULL DEFAULT 500,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.onboarding_scan_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        step integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.credit_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        type text NOT NULL,
        amount integer NOT NULL,
        description text,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION public.consume_free_scan() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN -1; END $$;
      CREATE OR REPLACE FUNCTION public.consume_onboarding_ad_scan(_trade_type text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END $$;
      CREATE OR REPLACE FUNCTION public.guard_subscription_fields() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER guard_subscription_fields BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_subscription_fields();

      INSERT INTO public.user_roles (user_id, role) VALUES ('${uAdmin}', 'admin');

      INSERT INTO public.profiles (id, handle, credits, purchased_credits, subscription_credits, subscription_plan, subscription_expires_at, signup_bonus_claimed, free_scans_remaining)
      VALUES
        ('${u1}', 'newbie1', 0, 0, 0, NULL, NULL, false, 0),
        ('${u2}', 'repeatdev', 0, 0, 0, NULL, NULL, false, 0),
        ('${uPaid}', 'paidpro', 500, 500, 1500, 'Weekly Pro', now() + interval '5 days', true, 0),
        ('${uLegacy146}', 'legacy146', 0, 0, 0, NULL, NULL, false, 3),
        ('${uLegacyUsed2}', 'legacyused2', 0, 0, 0, NULL, NULL, true, 1),
        ('${uCreditedNew}', 'creditednew', 120, 120, 0, NULL, NULL, false, 0),
        ('${uAdmin}', 'adminuser', 0, 0, 0, NULL, NULL, true, 0);
    `);

    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0014_three_free_scan_onboarding.sql", import.meta.url), "utf8"));
  });

  afterAll(async () => {
    await db.close();
  });

  it("changes profiles.free_scans_remaining default to 0 for newly inserted profiles", async () => {
    const uFresh = "00000000-0000-4000-8000-000000000188";
    await db.query("INSERT INTO public.profiles (id, handle) VALUES ($1, 'freshdefault')", [uFresh]);
    const row = await db.query<{
      free_scans_remaining: number;
      onboarding_free_scans_granted: number;
      onboarding_free_scans_used: number;
      signup_bonus_claimed: boolean;
    }>(
      "SELECT free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used, signup_bonus_claimed FROM public.profiles WHERE id = $1",
      [uFresh],
    );
    expect(row.rows[0]).toEqual({
      free_scans_remaining: 0,
      onboarding_free_scans_granted: 0,
      onboarding_free_scans_used: 0,
      signup_bonus_claimed: false,
    });
  });

  it("grants 3 free scans once per device (including across account switches), enforces scans 1-3, blocks scan #4 & daily refill, and prevents tampering", async () => {
    const fp1 = "device_fingerprint_1234567890abcdef";
    const install1 = "dev_install_id_1234567890abcdef12";
    const ipHash = "ip_hash_1234567890abcdef12345678";

    const claim1 = await db.query<{ claim_onboarding_allowance: any }>(
      "SELECT public.claim_onboarding_allowance($1, $2, $3, NULL, $4)",
      [u1, fp1, ipHash, install1],
    );
    expect(claim1.rows[0]?.claim_onboarding_allowance).toMatchObject({ granted: true, allowed: 3, remaining: 3 });

    // Calling claim_onboarding_allowance again for the same user is strictly idempotent.
    const reclaim1 = await db.query<{ claim_onboarding_allowance: any }>(
      "SELECT public.claim_onboarding_allowance($1, $2, $3, NULL, $4)",
      [u1, fp1, ipHash, install1],
    );
    expect(reclaim1.rows[0]?.claim_onboarding_allowance).toEqual({
      granted: false,
      reason: "already_claimed",
      remaining: 3,
    });

    // Second email/account on the same device (matching fingerprint OR install_id) is blocked.
    const claim2 = await db.query<{ claim_onboarding_allowance: any }>(
      "SELECT public.claim_onboarding_allowance($1, $2, $3, NULL, $4)",
      [u2, "different_fp_after_webview_update_12", "different_ip_1234567890abcdef12", install1],
    );
    expect(claim2.rows[0]?.claim_onboarding_allowance).toMatchObject({
      granted: false,
      reason: "device_already_claimed",
      remaining: 0,
    });

    // Consume scans 1, 2, 3 atomically.
    const s1 = await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [u1]);
    expect(s1.rows[0]?.r).toEqual({ ok: true, remaining: 2, used: 1, limit: 3 });

    // Calling claim_onboarding_allowance mid-trial never resets remaining back to 3.
    const reclaimMid = await db.query<{ r: any }>(
      "SELECT public.claim_onboarding_allowance($1, $2, $3, NULL, $4) AS r",
      [u1, fp1, ipHash, install1],
    );
    expect(reclaimMid.rows[0]?.r).toEqual({ granted: false, reason: "already_claimed", remaining: 2 });

    // Simulate failed AI call refund -> restores back to remaining=3, used=0, and cannot exceed 3.
    await db.query("SELECT public.restore_free_scan($1)", [u1]);
    await db.query("SELECT public.restore_free_scan($1)", [u1]);
    const afterRestore = await db.query<{ free_scans_remaining: number; onboarding_free_scans_used: number }>(
      "SELECT free_scans_remaining, onboarding_free_scans_used FROM public.profiles WHERE id = $1",
      [u1],
    );
    expect(afterRestore.rows[0]).toEqual({ free_scans_remaining: 3, onboarding_free_scans_used: 0 });

    // Re-consume all 3 scans cleanly.
    expect((await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [u1])).rows[0]?.r).toEqual({ ok: true, remaining: 2, used: 1, limit: 3 });
    expect((await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [u1])).rows[0]?.r).toEqual({ ok: true, remaining: 1, used: 2, limit: 3 });
    expect((await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [u1])).rows[0]?.r).toEqual({ ok: true, remaining: 0, used: 3, limit: 3 });

    // 4th scan is strictly blocked.
    const s4 = await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [u1]);
    expect(s4.rows[0]?.r).toEqual({ ok: false, remaining: 0, used: 3, limit: 3 });

    // Daily refill cannot unlock a 4th free scan.
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [u1]);
    const dailyRefill = await db.query<{ r: any }>("SELECT public.claim_daily_free_scan() AS r");
    expect(dailyRefill.rows[0]?.r).toMatchObject({ granted: false, reason: "onboarding_only", remaining: 0 });

    // Client-side direct UPDATE tampering as authenticated role cannot reset free_scans_remaining or credits.
    await db.exec(`GRANT SELECT, UPDATE ON public.profiles TO authenticated`);
    await db.exec(`
      BEGIN;
      SET LOCAL ROLE authenticated;
      UPDATE public.profiles
        SET free_scans_remaining = 99, credits = 9999, onboarding_free_scans_used = 0, timezone = 'UTC'
        WHERE id = '${u1}';
      COMMIT;
    `);
    const tamperedCheck = await db.query<{ free_scans_remaining: number; credits: number; onboarding_free_scans_used: number; timezone: string }>(
      "SELECT free_scans_remaining, credits, onboarding_free_scans_used, timezone FROM public.profiles WHERE id = $1",
      [u1],
    );
    expect(tamperedCheck.rows[0]).toEqual({
      free_scans_remaining: 0,
      credits: 0,
      onboarding_free_scans_used: 3,
      timezone: "UTC",
    });

    // Existing paid user balances & subscription remain untouched.
    const paidRow = await db.query<{ credits: number; subscription_credits: number; free_scans_remaining: number }>(
      "SELECT credits, subscription_credits, free_scans_remaining FROM public.profiles WHERE id = $1",
      [uPaid],
    );
    expect(paidRow.rows[0]).toEqual({ credits: 500, subscription_credits: 1500, free_scans_remaining: 0 });
  });

  it("backfills 146-style legacy accounts safely without resetting to 3 after scan 1, and preserves partially-used accounts", async () => {
    const legacyRow = await db.query<{
      signup_bonus_claimed: boolean;
      free_scans_remaining: number;
      onboarding_free_scans_granted: number;
      onboarding_free_scans_used: number;
    }>(
      "SELECT signup_bonus_claimed, free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used FROM public.profiles WHERE id = $1",
      [uLegacy146],
    );
    expect(legacyRow.rows[0]).toEqual({
      signup_bonus_claimed: true,
      free_scans_remaining: 3,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 0,
    });

    // Consume scan 1 -> must drop to 2 and claim_onboarding_allowance must NOT reset back to 3.
    const scan1 = await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [uLegacy146]);
    expect(scan1.rows[0]?.r).toEqual({ ok: true, remaining: 2, used: 1, limit: 3 });

    const claimAgain = await db.query<{ r: any }>(
      "SELECT public.claim_onboarding_allowance($1, $2, $3, NULL, NULL) AS r",
      [uLegacy146, "legacy_fp_1234567890abcdef1234", "legacy_ip_1234567890abcdef1234"],
    );
    expect(claimAgain.rows[0]?.r).toEqual({ granted: false, reason: "already_claimed", remaining: 2 });

    // Partially-used account (1 remaining) keeps exact 1 scan left.
    const used2Row = await db.query<{
      free_scans_remaining: number;
      onboarding_free_scans_granted: number;
      onboarding_free_scans_used: number;
    }>(
      "SELECT free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used FROM public.profiles WHERE id = $1",
      [uLegacyUsed2],
    );
    expect(used2Row.rows[0]).toEqual({
      free_scans_remaining: 1,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 2,
    });
  });

  it("allows 3 separate physical devices sharing the same IP address (3 scans each = 9 total) and allows credited user on clean device", async () => {
    const ipSame = "ip_hash_same_network_1234567890abcd";
    const uA = "00000000-0000-4000-8000-000000000201";
    const uB = "00000000-0000-4000-8000-000000000202";
    const uC = "00000000-0000-4000-8000-000000000203";
    await db.exec(`
      INSERT INTO public.profiles (id, handle) VALUES
        ('${uA}', 'ipa'), ('${uB}', 'ipb'), ('${uC}', 'ipc');
    `);
    const rA = await db.query<{ r: any }>("SELECT public.claim_onboarding_allowance($1,$2,$3,NULL,$4) AS r", [uA, "fp_dev_a_1234567890abcdef", ipSame, "install_dev_a_1234567890"]);
    const rB = await db.query<{ r: any }>("SELECT public.claim_onboarding_allowance($1,$2,$3,NULL,$4) AS r", [uB, "fp_dev_b_1234567890abcdef", ipSame, "install_dev_b_1234567890"]);
    const rC = await db.query<{ r: any }>("SELECT public.claim_onboarding_allowance($1,$2,$3,NULL,$4) AS r", [uC, "fp_dev_c_1234567890abcdef", ipSame, "install_dev_c_1234567890"]);
    expect(rA.rows[0]?.r).toMatchObject({ granted: true, allowed: 3, remaining: 3 });
    expect(rB.rows[0]?.r).toMatchObject({ granted: true, allowed: 3, remaining: 3 });
    expect(rC.rows[0]?.r).toMatchObject({ granted: true, allowed: 3, remaining: 3 });

    // Clean device user who already has purchased credits is NOT blanket-rejected from eligible trial.
    const rCredited = await db.query<{ r: any }>(
      "SELECT public.claim_onboarding_allowance($1,$2,$3,NULL,$4) AS r",
      [uCreditedNew, "fp_dev_credited_1234567890", ipSame, "install_dev_credited_1234"],
    );
    expect(rCredited.rows[0]?.r).toMatchObject({ granted: true, allowed: 3, remaining: 3 });
  });

  it("enforces recorded onboarding_free_scans_granted and restricts admin_reset_free_scans to admins", async () => {
    const uUnbacked = "00000000-0000-4000-8000-000000000210";
    await db.query(
      "INSERT INTO public.profiles (id, handle, free_scans_remaining, onboarding_free_scans_granted, onboarding_free_scans_used) VALUES ($1, 'unbacked', 3, 0, 0)",
      [uUnbacked],
    );
    const blocked = await db.query<{ r: any }>("SELECT public.consume_onboarding_free_scan($1) AS r", [uUnbacked]);
    expect(blocked.rows[0]?.r).toEqual({ ok: false, remaining: 0, used: 0, limit: 0 });

    // Non-admin authenticated user cannot call admin_reset_free_scans.
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [u1]);
    await expect(
      db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT public.admin_reset_free_scans('${u1}', 3); COMMIT;`),
    ).rejects.toThrow("not_authorized");
    await db.exec("ROLLBACK").catch(() => {});

    // Admin user can call admin_reset_free_scans.
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uAdmin]);
    const resetRes = await db.query<{ admin_reset_free_scans: number }>(
      "SELECT public.admin_reset_free_scans($1, 3)",
      [u1],
    );
    expect(resetRes.rows[0]?.admin_reset_free_scans).toBe(3);

    // service_role (with NULL auth.uid()) can also call admin_reset_free_scans.
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    const svcReset = await db.query<{ admin_reset_free_scans: number }>(
      "SELECT public.admin_reset_free_scans($1, 2)",
      [u1],
    );
    expect(svcReset.rows[0]?.admin_reset_free_scans).toBe(2);
    await db.query("SELECT set_config('request.jwt.claim.role', '', false)");

    // Privilege matrix checks: client roles cannot execute internal/admin/legacy-bypass RPCs.
    const privs = await db.query<{
      anon_admin: boolean;
      anon_claim: boolean;
      auth_claim: boolean;
      auth_consume: boolean;
      auth_restore: boolean;
      auth_ad_scan: boolean;
      svc_claim: boolean;
    }>(`
      SELECT
        has_function_privilege('anon', 'public.admin_reset_free_scans(uuid, integer)', 'EXECUTE') AS anon_admin,
        has_function_privilege('anon', 'public.claim_onboarding_allowance(uuid, text, text, text, text)', 'EXECUTE') AS anon_claim,
        has_function_privilege('authenticated', 'public.claim_onboarding_allowance(uuid, text, text, text, text)', 'EXECUTE') AS auth_claim,
        has_function_privilege('authenticated', 'public.consume_onboarding_free_scan(uuid)', 'EXECUTE') AS auth_consume,
        has_function_privilege('authenticated', 'public.restore_free_scan(uuid)', 'EXECUTE') AS auth_restore,
        has_function_privilege('authenticated', 'public.consume_onboarding_ad_scan(text)', 'EXECUTE') AS auth_ad_scan,
        has_function_privilege('service_role', 'public.claim_onboarding_allowance(uuid, text, text, text, text)', 'EXECUTE') AS svc_claim
    `);
    expect(privs.rows[0]).toEqual({
      anon_admin: false,
      anon_claim: false,
      auth_claim: false,
      auth_consume: false,
      auth_restore: false,
      auth_ad_scan: false,
      svc_claim: true,
    });
  });

  it("serializes concurrent claims across overlapping install_id/legacy_fingerprint so only one account per device wins without leaving orphan keys", async () => {
    const uRace1 = "00000000-0000-4000-8000-000000000221";
    const uRace2 = "00000000-0000-4000-8000-000000000222";
    const sharedInstall = "dev_shared_race_install_1234567890";
    await db.exec(`
      INSERT INTO public.profiles (id, handle) VALUES
        ('${uRace1}', 'race1'), ('${uRace2}', 'race2');
    `);

    const [res1, res2] = await Promise.all([
      db.query<{ r: any }>(
        "SELECT public.claim_onboarding_allowance($1, $2, NULL, NULL, $3) AS r",
        [uRace1, "fp_race_distinct_alpha_1234567890", sharedInstall],
      ),
      db.query<{ r: any }>(
        "SELECT public.claim_onboarding_allowance($1, $2, NULL, NULL, $3) AS r",
        [uRace2, "fp_race_distinct_beta_12345678901", sharedInstall],
      ),
    ]);

    const outcomes = [res1.rows[0]?.r, res2.rows[0]?.r];
    const winners = outcomes.filter((o) => o?.granted === true);
    const blocked = outcomes.filter((o) => o?.granted === false && o?.reason === "device_already_claimed");
    expect(winners).toHaveLength(1);
    expect(blocked).toHaveLength(1);

    const loserId = res1.rows[0]?.r?.granted ? uRace2 : uRace1;
    const loserClaims = await db.query<{ c: string }>(
      "SELECT count(*) AS c FROM public.device_bonus_claims WHERE user_id = $1",
      [loserId],
    );
    expect(Number(loserClaims.rows[0]?.c)).toBe(0);
  });
});

describe("Server-side scan engine blocks 4th scan and ad bypass", () => {
  it("throws subscription_required when free scans are exhausted and deduct_scan_credits reports insufficient_credits, ignoring pay_with='ad'", async () => {
    vi.resetModules();
    vi.doMock("@/lib/gemini-key.server", () => ({
      resolveGeminiKey: async () => ({ key: "dummy-key", keys: ["dummy-key"] }),
    }));
    const geminiMock = vi.fn();
    vi.doMock("@/lib/gemini-fetch.server", () => ({
      geminiChat: geminiMock,
      GRADING_MODELS: ["gemini-2.5-flash"],
    }));
    vi.doMock("@/integrations/supabase/client.server", () => ({
      supabaseAdmin: {
        from: () => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: { content: "MASTER PROMPT v25", version_label: "v25" }, error: null }),
                }),
              }),
            }),
          }),
        }),
        rpc: async (fn: string) => {
          if (fn === "consume_onboarding_free_scan") {
            return { data: { ok: false, remaining: 0, used: 3, limit: 3 }, error: null };
          }
          return { data: null, error: null };
        },
      },
    }));

    const { runAnalysis } = await import("@/lib/scan-engine.server");
    const userSupabase = {
      rpc: async (fn: string) => {
        if (fn === "get_my_profile") {
          return { data: [{ id: "u-blocked", credits: 0, free_scans_remaining: 0 }], error: null };
        }
        if (fn === "deduct_scan_credits") {
          return { data: null, error: { message: "insufficient_credits" } };
        }
        throw new Error(`Unexpected fallback RPC call: ${fn}`);
      },
    };

    await expect(
      runAnalysis(
        {
          image_base64: "A".repeat(80),
          image_mime: "image/jpeg",
          market: "Forex",
          pair: "EURUSD",
          timeframe: "H1",
          trade_type: "Scalp",
          scan_mode: "entry",
          pay_with: "ad",
        },
        { supabase: userSupabase, userId: "u-blocked" },
      ),
    ).rejects.toThrow("subscription_required");

    expect(geminiMock).not.toHaveBeenCalled();
  });
});
