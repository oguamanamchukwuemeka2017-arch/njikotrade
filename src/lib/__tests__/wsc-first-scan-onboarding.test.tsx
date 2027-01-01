import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const insertMock = vi.fn(async () => ({ error: null }));
const getSessionMock = vi.fn(async () => ({
  data: { session: { user: { id: "user-wsc-1" } } },
}));
const profileUpdateEqMock = vi.fn(async () => ({ error: null }));
const headCountMock = vi.fn(async () => ({ count: 0, error: null }));

let mockSession: { user: { id: string } } | null = { user: { id: "user-wsc-1" } };
let mockProfile: Record<string, any> | null = null;
let mockRouterLocation = { pathname: "/", searchStr: "" };

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: any) => React.createElement("a", { href: to, ...rest }, children),
  useRouterState: ({ select }: any) => select({ location: mockRouterLocation }),
}));

vi.mock("@/lib/session", () => ({
  useSession: () => mockSession,
  useMyProfile: () => ({ data: mockProfile, isLoading: false }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => getSessionMock() },
    from: (table: string) => {
      if (table === "app_events") {
        return { insert: insertMock };
      }
      if (table === "trades") {
        return {
          select: () => ({
            eq: () => ({
              or: () => headCountMock(),
            }),
          }),
        };
      }
      if (table === "profiles") {
        return {
          update: () => ({
            eq: profileUpdateEqMock,
          }),
        };
      }
      return { select: vi.fn() };
    },
  },
}));

import {
  BASELINE_ACTIVATION_METRICS,
  classifyScanFailureCategory,
  evaluateGuidedOnboarding,
  hasCompletedFirstAiScan,
  readGuidedOnboardingPref,
  resolvePostAuthDestination,
  SCREENSHOT_CHECKLIST,
  VERDICT_GUIDE,
  writeGuidedOnboardingPref,
} from "@/lib/onboarding";
import { resetTrackOnceForTests, sanitizeInternalEventMeta, trackOnce } from "@/lib/track";
import { GuidedFirstScanCard } from "@/components/GuidedFirstScanCard";
import { OnboardingTour } from "@/components/OnboardingTour";
import { isSafeBrowserLocationForMeta, trackMetaFirstScanCompleted } from "@/lib/meta-pixel";
import { buildMetaPixelEventPayload } from "@/lib/meta-pixel-mapping";

function wrapWithQuery(node: React.ReactElement) {
  const qc = new QueryClient();
  return React.createElement(QueryClientProvider, { client: qc }, node);
}

describe("Workstream C — Customer Activation & Guided First-Scan Onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTrackOnceForTests();
    mockSession = { user: { id: "user-wsc-1" } };
    mockProfile = null;
    mockRouterLocation = { pathname: "/", searchStr: "" };
    const mem = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => mem.set(k, v),
        removeItem: (k: string) => mem.delete(k),
      },
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  it("1. Identifies new eligible customer (3 free scans, 0 completed) and renders complete non-blocking guidance", () => {
    mockProfile = {
      id: "user-wsc-1",
      free_scans_remaining: 3,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 0,
      signup_bonus_claimed: true,
      settled_trades: 0,
      unresolved_trades: 0,
      account_type: "personal",
      risk_per_trade_pct: 1,
      timezone: "WAT",
    };

    const st = evaluateGuidedOnboarding(mockProfile, { hasAnyAiScanRow: false });
    expect(st.needsOnboarding).toBe(true);
    expect(st.entitlementKind).toBe("eligible_free");
    expect(st.freeRemaining).toBe(3);
    expect(st.canStartScan).toBe(true);

    const html = renderToStaticMarkup(
      wrapWithQuery(
        React.createElement(GuidedFirstScanCard, {
          surface: "scan",
          autoExpand: true,
        }),
      ),
    );
    expect(html).toContain("3 / 3 free left");
    expect(html).toContain("Your 3 free AI chart scans are ready");
    expect(html).toContain("never guarantees trading profits");
    for (const v of ["BUY", "SELL", "PENDING", "CONDITIONAL", "WAIT"]) {
      expect(html).toContain(v);
    }
    expect(html).toContain("MT4, MT5, or TradingView");
    expect(html).toContain("Skip for later");
    expect(VERDICT_GUIDE.map((v) => v.code)).toEqual(["BUY", "SELL", "PENDING", "CONDITIONAL", "WAIT"]);
    expect(SCREENSHOT_CHECKLIST.length).toBeGreaterThanOrEqual(3);
    expect(BASELINE_ACTIVATION_METRICS.baselineFirstScanRatePct).toBe(39.04);
  });

  it("2. Supports returning customer skip and resume without resetting state", () => {
    expect(readGuidedOnboardingPref("user-wsc-1")).toBe("active");
    writeGuidedOnboardingPref("user-wsc-1", "skipped");
    expect(readGuidedOnboardingPref("user-wsc-1")).toBe("skipped");
    writeGuidedOnboardingPref("user-wsc-1", "active");
    expect(readGuidedOnboardingPref("user-wsc-1")).toBe("active");
  });

  it("3. Never prompts returning customers who already completed a free or paid AI scan", () => {
    const freeDone = evaluateGuidedOnboarding({
      free_scans_remaining: 2,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 1,
      signup_bonus_claimed: true,
    });
    expect(freeDone.needsOnboarding).toBe(false);
    expect(freeDone.completedFirstScan).toBe(true);

    const paidDone = evaluateGuidedOnboarding(
      {
        credits: 200,
        free_scans_remaining: 0,
        onboarding_free_scans_granted: 0,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: true,
      },
      { hasAnyAiScanRow: true },
    );
    expect(paidDone.needsOnboarding).toBe(false);
    expect(paidDone.entitlementKind).toBe("completed");
    expect(hasCompletedFirstAiScan({ settled_trades: 1 })).toBe(true);

    mockProfile = {
      id: "user-wsc-1",
      free_scans_remaining: 2,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 1,
      signup_bonus_claimed: true,
    };
    const html = renderToStaticMarkup(wrapWithQuery(React.createElement(OnboardingTour)));
    expect(html).toBe("");
  });

  it("4. Explains repeat-device block accurately without granting extra free credits", () => {
    const dup = evaluateGuidedOnboarding(
      {
        credits: 0,
        free_scans_remaining: 0,
        onboarding_free_scans_granted: 0,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: true,
      },
      { hasAnyAiScanRow: false },
    );
    expect(dup.needsOnboarding).toBe(true);
    expect(dup.entitlementKind).toBe("device_claimed_blocked");
    expect(dup.canStartScan).toBe(false);
    expect(dup.freeRemaining).toBe(0);
    expect(dup.headline).toContain("already claimed on this device");
  });

  it("5. Explains zero remaining free scans accurately without paid entitlement", () => {
    const expired = evaluateGuidedOnboarding(
      {
        credits: 0,
        free_scans_remaining: 3,
        free_scans_expires_at: "2026-01-01T00:00:00Z",
        onboarding_free_scans_granted: 3,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: true,
      },
      { hasAnyAiScanRow: false, nowMs: Date.parse("2027-01-01T06:00:00Z") },
    );
    expect(expired.entitlementKind).toBe("trial_exhausted_no_scan");
    expect(expired.canStartScan).toBe(false);
    expect(expired.headline).toBe("No free scans remaining");
  });

  it("6. Handles paid subscriber with zero completed scans without false free-trial paywall", () => {
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const subZero = evaluateGuidedOnboarding(
      {
        credits: 0,
        subscription_credits: 500,
        subscription_expires_at: future,
        free_scans_remaining: 0,
        onboarding_free_scans_granted: 0,
        onboarding_free_scans_used: 0,
        signup_bonus_claimed: true,
      },
      { hasAnyAiScanRow: false },
    );
    expect(subZero.entitlementKind).toBe("eligible_paid");
    expect(subZero.canStartScan).toBe(true);
    expect(subZero.explanation).toContain("active subscription daily credits are ready");
  });

  it("7. Preserves post-auth routing safeguards (new signup -> /scan?onboarding=1, returning -> /, deletion -> deletion target)", () => {
    expect(resolvePostAuthDestination({ isGenuineNewSignup: true })).toEqual({
      to: "/scan",
      search: { onboarding: "1" },
    });
    expect(resolvePostAuthDestination({ isGenuineNewSignup: false })).toEqual({ to: "/" });
    expect(
      resolvePostAuthDestination({
        isGenuineNewSignup: true,
        deletionReturn: { to: "/settings", search: { deletion_reauth: "verified" } },
      }),
    ).toEqual({
      to: "/settings",
      search: { deletion_reauth: "verified" },
    });
  });

  it("8. Preserves shared trade links, notification deep links, messages, wallet, and settings without onboarding popups", () => {
    mockProfile = {
      id: "user-wsc-1",
      free_scans_remaining: 3,
      onboarding_free_scans_granted: 3,
      onboarding_free_scans_used: 0,
      signup_bonus_claimed: true,
    };

    for (const loc of [
      { pathname: "/", searchStr: "?trade=11111111-1111-4111-8111-111111111111" },
      { pathname: "/messages/thread-1", searchStr: "" },
      { pathname: "/wallet", searchStr: "?ref=sub_123" },
      { pathname: "/settings", searchStr: "" },
      { pathname: "/scan", searchStr: "?trade=11111111-1111-4111-8111-111111111111" },
    ]) {
      mockRouterLocation = loc;
      expect(renderToStaticMarkup(wrapWithQuery(React.createElement(OnboardingTour)))).toBe("");
    }
  });

  it("9. Sanitizes scan failure categories, deduplicates activation events, and never leaks screenshots/PII or sends FirstScanCompleted to Meta", async () => {
    expect(classifyScanFailureCategory("provider overloaded 503")).toBe("overload");
    expect(classifyScanFailureCategory("Request timeout after 120s")).toBe("timeout");
    expect(classifyScanFailureCategory("subscription_required")).toBe("ineligible");
    expect(classifyScanFailureCategory("Please choose a chart screenshot first")).toBe("validation");

    const sanitized = sanitizeInternalEventMeta({
      pair: "XAUUSD",
      image_base64: "data:image/png;base64,AAA",
      screenshot: "secret.png",
      risk_per_trade_pct: 15000,
      balance: 99999,
      email: "private@example.com",
      raw_email_note: "reach trader@example.com now",
      free: true,
    });
    expect(sanitized).toEqual({ pair: "XAUUSD", free: true });

    const sent1 = trackOnce("user-wsc-1", "first_scan_completed", "v1", { trade_type: "Single" });
    const sent2 = trackOnce("user-wsc-1", "first_scan_completed", "v1", { trade_type: "Single" });
    expect(sent1).toBe(true);
    expect(sent2).toBe(false);

    await vi.waitFor(() => {
      expect(insertMock).toHaveBeenCalledTimes(1);
    });

    expect(trackMetaFirstScanCompleted()).toBe(false);
    expect(buildMetaPixelEventPayload("first_scan_completed", {}).permitted).toBe(false);
    expect(isSafeBrowserLocationForMeta("pageview")).toBe(false);
  });
});
