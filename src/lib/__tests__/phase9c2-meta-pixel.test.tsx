import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { nativeState, trackInsertMock } = vi.hoisted(() => ({
  nativeState: { isNative: false },
  trackInsertMock: vi.fn().mockResolvedValue({ error: null }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => () => ({}),
    useNavigate: () => vi.fn(),
    Link: ({ children, to, className }: { children: React.ReactNode; to: string; className?: string }) =>
      React.createElement("a", { href: to, className }, children),
    useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
      select({
        location: {
          pathname: (globalThis as any).window?.location?.pathname ?? "/",
        },
      }),
  };
});

vi.mock("@/lib/native-oauth", () => ({
  signInWithGoogleNative: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/integrations/supabase/nativeStorage", () => ({
  isNativeApp: () => nativeState.isNative,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u-internal-1" } } } }),
    },
    from: () => ({ insert: trackInsertMock }),
  },
}));

import {
  buildOpaqueEventId,
  captureAuthCallbackFlowFromLocation,
  clearPendingEmailConfirmation,
  clearPendingOAuthRegistration,
  ensureMetaPixelInitialized,
  getMarketingConsent,
  hasPendingEmailConfirmation,
  hasPendingOAuthRegistration,
  isApprovedCheckoutPixelPath,
  isApprovedPublicPixelPath,
  isAuthorizedMetaDomain,
  isEligibleNewRegistration,
  isGenuineConfirmedEmailSignupUser,
  isGenuineNewOAuthSignupUser,
  isMetaTrackingEnabled,
  isSafeBrowserLocationForMeta,
  markPendingOAuthRegistration,
  resetMetaPixelRuntimeForTests,
  sanitizePixelPagePath,
  setMarketingConsent,
  setMetaTrackingEnabledOverride,
  trackMetaCompleteRegistration,
  trackMetaFirstScanCompleted,
  trackMetaInitiateCheckout,
  trackMetaPageView,
  trackMetaPurchase,
} from "@/lib/meta-pixel";
import { META_PIXEL_ID, buildMetaPixelEventPayload } from "@/lib/meta-pixel-mapping";
import { MetaConsentBanner } from "@/components/MetaConsentBanner";
import { formatAuthErrorDisplay } from "@/routes/auth";
import { storeFirstTouchAttribution, readFirstTouchAttribution } from "@/lib/attribution";
import { track } from "@/lib/track";

type InstalledDomHarness = {
  fbqCalls: unknown[][];
  appendedScripts: { src: string; attrs: Record<string, string> }[];
  cookiesSet: string[];
  localStorageMap: Map<string, string>;
  setLocation: (hostname: string, pathname: string, protocol?: string, search?: string) => void;
};

function installDomHarness(opts?: {
  hostname?: string;
  pathname?: string;
  protocol?: string;
  search?: string;
  preinstallFbq?: boolean;
}): InstalledDomHarness {
  const localStorageMap = new Map<string, string>();
  const sessionStorageMap = new Map<string, string>();
  const fbqCalls: unknown[][] = [];
  const appendedScripts: { src: string; attrs: Record<string, string> }[] = [];
  const cookiesSet: string[] = [];

  const locationObj = {
    hostname: opts?.hostname ?? "njikotrade.com",
    pathname: opts?.pathname ?? "/",
    protocol: opts?.protocol ?? "https:",
    search: opts?.search ?? "",
  };

  const listeners = new Map<string, Set<(ev: unknown) => void>>();

  const fbqFn = Object.assign(
    (...args: unknown[]) => {
      fbqCalls.push(args);
    },
    { queue: [] as unknown[], loaded: true, version: "2.0" },
  );

  const wObj: Record<string, unknown> = {
    location: locationObj,
    localStorage: {
      getItem: (k: string) => localStorageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        localStorageMap.set(k, v);
      },
      removeItem: (k: string) => {
        localStorageMap.delete(k);
      },
    },
    sessionStorage: {
      getItem: (k: string) => sessionStorageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        sessionStorageMap.set(k, v);
      },
      removeItem: (k: string) => {
        sessionStorageMap.delete(k);
      },
    },
    addEventListener: (name: string, fn: (ev: unknown) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
    },
    removeEventListener: (name: string, fn: (ev: unknown) => void) => {
      listeners.get(name)?.delete(fn);
    },
    dispatchEvent: (ev: { type?: string }) => {
      const set = listeners.get(ev?.type ?? "");
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  };
  if (opts?.preinstallFbq !== false) {
    wObj.fbq = fbqFn;
    wObj._fbq = fbqFn;
  }
  (globalThis as any).window = wObj;

  (globalThis as any).CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };

  (globalThis as any).document = {
    head: {
      appendChild: (el: { src: string; attrs: Record<string, string> }) => {
        appendedScripts.push(el);
        return el;
      },
    },
    querySelector: (sel: string) => {
      const m = /data-meta-pixel="([^"]+)"/.exec(sel);
      if (!m) return null;
      return appendedScripts.find((s) => s.attrs["data-meta-pixel"] === m[1]) ?? null;
    },
    createElement: () => {
      const attrs: Record<string, string> = {};
      return {
        async: false,
        src: "",
        attrs,
        setAttribute: (k: string, v: string) => {
          attrs[k] = v;
        },
      };
    },
    set cookie(val: string) {
      cookiesSet.push(val);
    },
    get cookie() {
      return cookiesSet.join("; ");
    },
  };

  return {
    fbqCalls,
    appendedScripts,
    cookiesSet,
    localStorageMap,
    setLocation: (hostname, pathname, protocol = "https:", search = "") => {
      locationObj.hostname = hostname;
      locationObj.pathname = pathname;
      locationObj.protocol = protocol;
      locationObj.search = search;
    },
  };
}

describe("Phase 9C-2 — Njikotrade Meta Pixel Integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nativeState.isNative = false;
    resetMetaPixelRuntimeForTests();
  });

  afterEach(() => {
    delete (globalThis as any).window;
    delete (globalThis as any).document;
    delete (globalThis as any).CustomEvent;
    resetMetaPixelRuntimeForTests();
  });

  it("removes obsolete Pixel ID 1370360264665101 everywhere in src/ and removes unconsented inline script from __root.tsx", () => {
    const srcDir = path.resolve(process.cwd(), "src");
    const matches: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (full === path.resolve(srcDir, "lib/__tests__/phase9c2-meta-pixel.test.tsx")) continue;
        const text = fs.readFileSync(full, "utf8");
        if (text.includes("1370360264665101")) {
          matches.push(path.relative(srcDir, full));
        }
      }
    };

    walk(srcDir);
    expect(matches).toEqual([]);

    const rootSource = fs.readFileSync(path.resolve(srcDir, "routes/__root.tsx"), "utf8");
    expect(rootSource).not.toContain("connect.facebook.net");
    expect(rootSource).not.toContain("fbq(");
    expect(rootSource).toContain("MetaPixelRouterTracker");
    expect(rootSource).toContain("MetaConsentBanner");
  });

  it("enforces marketing consent before script load, initializes Pixel 1167574149077800 once with autoConfig=false & no advanced matching, and cleans up on withdrawal", () => {
    const dom = installDomHarness({ hostname: "njikotrade.com", pathname: "/", preinstallFbq: false });

    // Before consent decision: null consent -> zero script loads, zero fbq installed, banner renders
    expect(getMarketingConsent()).toBeNull();
    expect(trackMetaPageView("/")).toBe(false);
    expect(dom.appendedScripts).toHaveLength(0);
    expect((globalThis as any).window.fbq).toBeUndefined();
    expect(renderToStaticMarkup(React.createElement(MetaConsentBanner))).toContain("Allow ad cookies");

    // Denied consent -> still zero script loads, zero fbq installed, banner hidden
    setMarketingConsent("denied");
    expect(trackMetaPageView("/")).toBe(false);
    expect(dom.appendedScripts).toHaveLength(0);
    expect((globalThis as any).window.fbq).toBeUndefined();
    expect(renderToStaticMarkup(React.createElement(MetaConsentBanner))).toBe("");

    // Grant consent -> initializes once with autoConfig=false and no user-data arg in init
    setMarketingConsent("granted");
    expect(ensureMetaPixelInitialized("pageview")).toBe(true);
    dom.setLocation("njikotrade.com", "/leaderboard");
    expect(ensureMetaPixelInitialized("pageview")).toBe(true);
    expect(dom.appendedScripts).toHaveLength(1);
    expect(dom.appendedScripts[0].src).toBe("https://connect.facebook.net/en_US/fbevents.js");

    const fbqQueue = (globalThis as any).window.fbq.queue as unknown[][];
    expect(fbqQueue).toEqual([
      ["set", "autoConfig", false, META_PIXEL_ID],
      ["consent", "grant"],
      ["init", META_PIXEL_ID],
    ]);
    // Verify init takes ONLY ("init", "1167574149077800") with zero 3rd advanced-matching argument
    const initCall = fbqQueue.find((c) => c[0] === "init");
    expect(initCall).toHaveLength(2);
    expect(initCall?.[1]).toBe("1167574149077800");

    dom.setLocation("njikotrade.com", "/leaderboard", "https:", "?utm_source=meta");
    expect(trackMetaPageView("/leaderboard")).toBe(true);
    const pvCall = fbqQueue.find((c) => c[0] === "track" && c[1] === "PageView");
    expect(pvCall).toEqual(["track", "PageView"]);
    expect((globalThis as any).window.fbq.push).toBe((globalThis as any).window.fbq);

    // Withdraw consent -> invokes fbq('consent', 'revoke'), clears _fbp/_fbc cookies, blocks subsequent events even after navigation
    const callsBeforeRevoke = fbqQueue.length;
    setMarketingConsent("denied");
    expect(fbqQueue[callsBeforeRevoke]).toEqual(["consent", "revoke"]);
    expect(dom.cookiesSet.some((c) => c.startsWith("_fbp=; Max-Age=0"))).toBe(true);
    expect(dom.cookiesSet.some((c) => c.startsWith("_fbc=; Max-Age=0"))).toBe(true);

    dom.setLocation("njikotrade.com", "/auth", "https:", "");
    expect(trackMetaPageView("/auth")).toBe(false);
    expect(trackMetaCompleteRegistration({ userId: "u-after-revoke", method: "email" })).toBe(false);
    dom.setLocation("njikotrade.com", "/wallet", "https:", "");
    expect(
      trackMetaPurchase({ reference: "sub_after_revoke", planId: "weekly", currency: "NGN", amount: 4950 }),
    ).toBe(false);
    expect(fbqQueue.slice(callsBeforeRevoke + 1)).toEqual([]);
  });

  it("restricts Pixel strictly to njikotrade.com web and approved public routes, and shuts down cleanly via independent switch", async () => {
    const dom = installDomHarness({ hostname: "njikotrade.com", pathname: "/" });
    setMarketingConsent("granted");

    // Authorized production hosts
    expect(isAuthorizedMetaDomain("njikotrade.com", "https:")).toBe(true);
    expect(isAuthorizedMetaDomain("app.njikotrade.com", "https:")).toBe(true);

    // Blocked non-production / foreign / native environments
    expect(isAuthorizedMetaDomain("localhost", "http:")).toBe(false);
    expect(isAuthorizedMetaDomain("127.0.0.1", "http:")).toBe(false);
    expect(isAuthorizedMetaDomain("njikotrade.workers.dev", "https:")).toBe(false);
    expect(isAuthorizedMetaDomain("preview-123.pages.dev", "https:")).toBe(false);
    expect(isAuthorizedMetaDomain("njikostore.com", "https:")).toBe(false);

    dom.setLocation("localhost", "/");
    expect(trackMetaPageView("/")).toBe(false);

    dom.setLocation("njikotrade.workers.dev", "/");
    expect(trackMetaPageView("/")).toBe(false);

    dom.setLocation("njikotrade.com", "/");
    nativeState.isNative = true;
    expect(isAuthorizedMetaDomain("njikotrade.com", "https:")).toBe(false);
    expect(trackMetaPageView("/")).toBe(false);
    nativeState.isNative = false;

    // Route restrictions: scanner, wallet, profile, settings, admin, OAuth callbacks, and API excluded from automatic PageView
    expect(isApprovedPublicPixelPath("/scan")).toBe(false);
    expect(isApprovedPublicPixelPath("/wallet")).toBe(false);
    expect(isApprovedPublicPixelPath("/admin")).toBe(false);
    expect(isApprovedPublicPixelPath("/auth/callback")).toBe(false);
    expect(isApprovedPublicPixelPath("/auth/native-callback")).toBe(false);
    expect(isApprovedPublicPixelPath("/auth/native-complete")).toBe(false);
    expect(isApprovedPublicPixelPath("/api/public/push/dispatch")).toBe(false);
    expect(isApprovedPublicPixelPath("/profile")).toBe(false);
    expect(isApprovedPublicPixelPath("/settings")).toBe(false);
    expect(isApprovedCheckoutPixelPath("/wallet")).toBe(true);
    expect(isApprovedCheckoutPixelPath("/scan")).toBe(false);

    expect(sanitizePixelPagePath("/ref/somehandle?utm_source=meta")).toBe("/ref");
    expect(sanitizePixelPagePath("/u/creator?code=oauth")).toBe("/u");
    expect(sanitizePixelPagePath("/wallet?reference=123#hash")).toBeNull();
    expect(sanitizePixelPagePath("/scan")).toBeNull();

    // Scanner (/scan) never loads Meta SDK even when SubscriptionPaywall or PageView runs there
    dom.setLocation("njikotrade.com", "/scan");
    expect(trackMetaPageView("/scan")).toBe(false);
    expect(trackMetaInitiateCheckout({ reference: "sub_from_scan", planId: "weekly", currency: "NGN", amount: 4950 })).toBe(false);
    expect(renderToStaticMarkup(React.createElement(MetaConsentBanner))).toBe("");

    // Wallet (/wallet) never triggers automatic PageView and never loads SDK while payment query params or hashes exist
    dom.setLocation("njikotrade.com", "/wallet");
    expect(trackMetaPageView("/wallet")).toBe(false);
    expect(renderToStaticMarkup(React.createElement(MetaConsentBanner))).toBe("");
    dom.setLocation("njikotrade.com", "/wallet", "https:", "?reference=secret_ref_1");
    expect(isSafeBrowserLocationForMeta("checkout")).toBe(false);
    expect(trackMetaPurchase({ reference: "secret_ref_1", planName: "Weekly Pro", currency: "NGN", amount: 4950 })).toBe(false);

    // Public routes block SDK if sensitive query params or auth hashes exist in browser URL
    dom.setLocation("njikotrade.com", "/auth", "https:", "?code=oauth_code_123");
    expect(isSafeBrowserLocationForMeta("pageview")).toBe(false);
    expect(trackMetaPageView("/auth")).toBe(false);
    dom.setLocation("njikotrade.com", "/", "https:", "");
    (globalThis as any).window.location.hash = "#access_token=jwt_secret";
    expect(isSafeBrowserLocationForMeta("pageview")).toBe(false);
    expect(trackMetaPageView("/")).toBe(false);
    (globalThis as any).window.location.hash = "";

    dom.setLocation("njikotrade.com", "/admin");
    expect(trackMetaPageView("/admin")).toBe(false);
    dom.setLocation("njikotrade.com", "/settings");
    expect(trackMetaPageView("/settings")).toBe(false);
    expect(dom.appendedScripts).toHaveLength(0);

    // Uncertain VITE_META_PIXEL_ENABLED configuration defaults safely to false (disabled)
    vi.stubEnv("VITE_META_PIXEL_ENABLED", "uncertain_state");
    expect(isMetaTrackingEnabled()).toBe(false);
    vi.unstubAllEnvs();

    // Independent kill-switch disables Meta Pixel without breaking internal track() or UTM attribution
    setMetaTrackingEnabledOverride(false);
    dom.setLocation("njikotrade.com", "/");
    expect(trackMetaPageView("/")).toBe(false);
    dom.setLocation("njikotrade.com", "/wallet");
    expect(
      trackMetaInitiateCheckout({ reference: "sub_ref_disabled", planId: "weekly", currency: "NGN", amount: 4950 }),
    ).toBe(false);

    storeFirstTouchAttribution("?utm_source=meta&utm_medium=cpc&utm_campaign=launch", "/");
    expect(readFirstTouchAttribution()?.utm_campaign).toBe("launch");
    track("view_pricing", { source: "test" });
    await vi.waitFor(() => {
      expect(trackInsertMock).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps FirstScanCompleted disabled, enforces registration eligibility & dedup, converts USDT to USD, excludes non-subscriptions, and strips all PII/trading fields", () => {
    const dom = installDomHarness({ hostname: "njikotrade.com", pathname: "/auth" });
    setMarketingConsent("granted");

    // 1. FirstScanCompleted stays disabled for Meta transmission
    expect(trackMetaFirstScanCompleted()).toBe(false);
    expect(buildMetaPixelEventPayload("first_scan_completed", { pair: "XAUUSD" }).permitted).toBe(false);

    // 2. CompleteRegistration eligibility & per-user deduplication with opaque hashed eventID (never raw UUID)
    const now = Date.now();
    expect(isEligibleNewRegistration(new Date(now - 5 * 60_000).toISOString(), now)).toBe(true);
    expect(isEligibleNewRegistration(new Date(now - 2 * 60 * 60_000).toISOString(), now)).toBe(false);

    const rawUid = "11111111-1111-4111-8111-111111111111";
    expect(trackMetaCompleteRegistration({ userId: rawUid, method: "email" })).toBe(true);
    expect(trackMetaCompleteRegistration({ userId: rawUid, method: "oauth" })).toBe(false);

    const regCall = dom.fbqCalls.find((c) => c[0] === "track" && c[1] === "CompleteRegistration");
    expect(regCall).toBeDefined();
    expect(regCall?.[2]).toEqual({ content_name: "email_signup", status: true });
    const regEventId = (regCall?.[3] as { eventID?: string })?.eventID ?? "";
    expect(regEventId).toBe(buildOpaqueEventId("reg", rawUid));
    expect(regEventId).not.toContain(rawUid);

    // 2b. Google OAuth genuine signup vs existing account < 15 minutes old re-login
    const oauthUid = "22222222-2222-4222-8222-222222222222";
    const recentCreatedIso = new Date(now - 2 * 60_000).toISOString();
    const firstSignInIso = new Date(Date.parse(recentCreatedIso) + 120).toISOString();
    const reloginSignInIso = new Date(Date.parse(recentCreatedIso) + 28_000).toISOString();

    // Suppresses accounts < 15m old that lack last_sign_in_at, aren't Google OAuth, or re-logged in 28s later
    expect(
      isGenuineNewOAuthSignupUser(
        { id: oauthUid, created_at: recentCreatedIso, last_sign_in_at: null, app_metadata: { provider: "google" } },
        now,
      ),
    ).toBe(false);
    expect(
      isGenuineNewOAuthSignupUser(
        { id: oauthUid, created_at: recentCreatedIso, last_sign_in_at: firstSignInIso, app_metadata: { provider: "email" } },
        now,
      ),
    ).toBe(false);
    expect(
      isGenuineNewOAuthSignupUser(
        { id: oauthUid, created_at: recentCreatedIso, last_sign_in_at: reloginSignInIso, app_metadata: { provider: "google" } },
        now,
      ),
    ).toBe(false);

    // Without a pending callback marker, even a fresh account does not have OAuth callback evidence
    expect(hasPendingOAuthRegistration(oauthUid)).toBe(false);

    const genuineGoogleUser = {
      id: oauthUid,
      created_at: recentCreatedIso,
      last_sign_in_at: firstSignInIso,
      app_metadata: { provider: "google" },
    };
    expect(isGenuineNewOAuthSignupUser(genuineGoogleUser, now)).toBe(true);
    markPendingOAuthRegistration(oauthUid);
    expect(hasPendingOAuthRegistration(oauthUid)).toBe(true);

    dom.setLocation("njikotrade.com", "/");
    expect(trackMetaCompleteRegistration({ userId: oauthUid, method: "oauth" })).toBe(true);
    // Consuming CompleteRegistration clears the pending marker so it cannot re-fire
    expect(hasPendingOAuthRegistration(oauthUid)).toBe(false);
    const oauthRegCall = dom.fbqCalls.filter((c) => c[0] === "track" && c[1] === "CompleteRegistration")[1];
    expect(oauthRegCall?.[2]).toEqual({ content_name: "google_oauth_signup", status: true });

    // Denying consent clears any pending OAuth marker
    markPendingOAuthRegistration("33333333-3333-4333-8333-333333333333");
    setMarketingConsent("denied");
    expect(hasPendingOAuthRegistration("33333333-3333-4333-8333-333333333333")).toBe(false);
    clearPendingOAuthRegistration();
    setMarketingConsent("granted");

    // 2d. Email confirmation tracking across browsers/devices without relying on signup sessionStorage
    clearPendingEmailConfirmation();
    expect(hasPendingEmailConfirmation(now)).toBe(false);

    // Password reset (type=recovery) or magiclink never sets pending email confirmation
    expect(captureAuthCallbackFlowFromLocation("#access_token=secret&type=recovery", "")).toBe(false);
    expect(captureAuthCallbackFlowFromLocation("#access_token=secret&type=magiclink", "")).toBe(false);
    expect(hasPendingEmailConfirmation(now)).toBe(false);

    // Cross-device/browser confirmation link (#access_token=...&type=signup) sets callback marker
    // WITHOUT storing access tokens, while Meta SDK stays blocked until hash is stripped.
    (globalThis as any).window.location.hash = "#access_token=secret_jwt&refresh_token=secret_rt&type=signup";
    expect(captureAuthCallbackFlowFromLocation()).toBe(true);
    expect(hasPendingEmailConfirmation(now)).toBe(true);
    expect((globalThis as any).window.sessionStorage.getItem("njiko:meta:pending-email-confirm")).not.toContain("secret");
    expect(isSafeBrowserLocationForMeta("pageview")).toBe(false);
    (globalThis as any).window.location.hash = "";

    const emailUid = "44444444-4444-4444-8444-444444444444";
    const emailCreatedIso = new Date(now - 5 * 60_000).toISOString();
    const emailConfirmedIso = new Date(now - 30_000).toISOString();
    const emailSignInAtConfirmIso = new Date(now - 29_950).toISOString();
    const emailLaterLoginIso = new Date(now - 5_000).toISOString();
    const legacyCreatedIso = new Date(now - 5 * 24 * 60 * 60_000).toISOString();

    // Unconfirmed, ordinary later sign-in, and legacy account confirming late must be suppressed
    expect(
      isGenuineConfirmedEmailSignupUser(
        { id: emailUid, created_at: emailCreatedIso, last_sign_in_at: emailSignInAtConfirmIso, email_confirmed_at: null, app_metadata: { provider: "email" } },
        now,
      ),
    ).toBe(false);
    expect(
      isGenuineConfirmedEmailSignupUser(
        { id: emailUid, created_at: emailCreatedIso, last_sign_in_at: emailLaterLoginIso, email_confirmed_at: emailConfirmedIso, app_metadata: { provider: "email" } },
        now,
      ),
    ).toBe(false);
    expect(
      isGenuineConfirmedEmailSignupUser(
        { id: emailUid, created_at: legacyCreatedIso, last_sign_in_at: emailSignInAtConfirmIso, email_confirmed_at: emailConfirmedIso, app_metadata: { provider: "email" } },
        now,
      ),
    ).toBe(false);

    // Genuine newly confirmed email user triggers CompleteRegistration once and clears pending marker
    const genuineEmailConfirmedUser = {
      id: emailUid,
      created_at: emailCreatedIso,
      last_sign_in_at: emailSignInAtConfirmIso,
      email_confirmed_at: emailConfirmedIso,
      app_metadata: { provider: "email" },
    };
    expect(isGenuineConfirmedEmailSignupUser(genuineEmailConfirmedUser, now)).toBe(true);
    expect(trackMetaCompleteRegistration({ userId: emailUid, method: "email" })).toBe(true);
    expect(hasPendingEmailConfirmation(now)).toBe(false);
    expect(trackMetaCompleteRegistration({ userId: emailUid, method: "email" })).toBe(false);

    // Denying consent clears pending email confirmation marker
    captureAuthCallbackFlowFromLocation("#type=signup", "");
    expect(hasPendingEmailConfirmation(now)).toBe(true);
    setMarketingConsent("denied");
    expect(hasPendingEmailConfirmation(now)).toBe(false);
    setMarketingConsent("granted");

    // 2c. Banner overlap & OAuth/Email callback safety checks
    const rootSrc = fs.readFileSync(path.resolve(process.cwd(), "src/routes/__root.tsx"), "utf8");
    const routerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/router.tsx"), "utf8");
    const consentSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/MetaConsentBanner.tsx"), "utf8");
    const appBannerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/AppDownloadBanner.tsx"), "utf8");
    const authCallbackSrc = fs.readFileSync(path.resolve(process.cwd(), "src/routes/auth_.callback.tsx"), "utf8");
    const authSrc = fs.readFileSync(path.resolve(process.cwd(), "src/routes/auth.tsx"), "utf8");

    expect(routerSrc.indexOf("@/lib/meta-pixel")).toBeLessThan(routerSrc.indexOf("./routeTree.gen"));
    expect(rootSrc).toContain("flex-col gap-2");
    expect(rootSrc).toContain("hasPendingOAuthRegistration");
    expect(rootSrc).toContain("hasPendingEmailConfirmation");
    expect(rootSrc).toContain("isGenuineConfirmedEmailSignupUser");
    expect(consentSrc).not.toContain("fixed bottom-20");
    expect(appBannerSrc).not.toContain("fixed inset-x-0 bottom-20");
    expect(authCallbackSrc).toContain("setSession");
    expect(authCallbackSrc).toContain("markPendingOAuthRegistration");
    expect(authSrc).toContain("isGenuineConfirmedEmailSignupUser");
    expect(authSrc).toContain('setAuthSuccess("Account created — check your email to confirm it, then sign in.")');
    expect(authSrc).toContain("border-emerald-500/50 bg-emerald-500/10");
    expect(authSrc).not.toContain('setAuthError({ message: "Account created');
    expect(authSrc).toContain("over_email_send_rate_limit");
    expect(authSrc).toContain("Continue with Google");

    expect(formatAuthErrorDisplay({ message: "email rate limit exceeded", status: 429 })).toEqual({
      message:
        "Email sign-up is temporarily busy because the confirmation email limit was reached. Use Continue with Google above for instant access, or try email sign-up again in a few minutes.",
      status: 429,
    });
    expect(formatAuthErrorDisplay({ message: "over_email_send_rate_limit", code: "over_email_send_rate_limit" }).status).toBe(429);
    expect(formatAuthErrorDisplay({ message: "Invalid login credentials", status: 400 })).toEqual({
      message: "Invalid login credentials",
      status: 400,
    });

    // 3. InitiateCheckout & Purchase deduplication + currency handling (USDT -> catalogue USD) + exclusions
    dom.setLocation("njikotrade.com", "/wallet");
    expect(
      trackMetaInitiateCheckout({
        reference: "sub_bb_1",
        planId: "monthly",
        currency: "USDT",
        amount: 9.99,
      }),
    ).toBe(true);
    // Duplicate same reference is ignored
    expect(
      trackMetaInitiateCheckout({
        reference: "sub_bb_1",
        planId: "monthly",
        currency: "USDT",
        amount: 9.99,
      }),
    ).toBe(false);

    const icCall = dom.fbqCalls.find((c) => c[0] === "track" && c[1] === "InitiateCheckout");
    expect(icCall).toEqual([
      "track",
      "InitiateCheckout",
      {
        content_type: "product",
        content_ids: ["monthly"],
        content_category: "subscription",
        plan_id: "monthly",
        currency: "USD",
        value: 10,
      },
      { eventID: buildOpaqueEventId("ic", "sub_bb_1") },
    ]);

    // Excludes non-subscription records: topup / usd_deposit / unknown planName
    expect(
      trackMetaPurchase({
        reference: "topup_ref_1",
        planName: null,
        planId: null,
        currency: "NGN",
        amount: 5000,
      }),
    ).toBe(false);
    expect(
      trackMetaPurchase({
        reference: "dep_ref_1",
        planName: "usd_deposit",
        currency: "USDT",
        amount: 25,
      }),
    ).toBe(false);

    // Server-confirmed NGN Yearly Pro purchase fires once & deduplicates across reload/reconcile/callback
    expect(
      trackMetaPurchase({
        reference: "sub_kora_99",
        planName: "Yearly Pro",
        currency: "NGN",
        amount: 79950,
      }),
    ).toBe(true);
    expect(
      trackMetaPurchase({
        reference: "sub_kora_99",
        planName: "Yearly Pro",
        currency: "NGN",
        amount: 79950,
      }),
    ).toBe(false);

    // BlockBee confirmed USDT purchase uses USD ISO currency and server catalogue USD price
    expect(
      trackMetaPurchase({
        reference: "sub_bb_1",
        planId: "weekly",
        currency: "USDT",
        amount: 3.01,
      }),
    ).toBe(true);

    const purchaseCalls = dom.fbqCalls.filter((c) => c[0] === "track" && c[1] === "Purchase");
    expect(purchaseCalls).toHaveLength(2);
    expect(purchaseCalls[0]).toEqual([
      "track",
      "Purchase",
      {
        content_type: "product",
        content_ids: ["yearly"],
        content_category: "subscription",
        plan_id: "yearly",
        currency: "NGN",
        value: 79950,
      },
      { eventID: buildOpaqueEventId("pur", "sub_kora_99") },
    ]);
    expect(purchaseCalls[1]).toEqual([
      "track",
      "Purchase",
      {
        content_type: "product",
        content_ids: ["weekly"],
        content_category: "subscription",
        plan_id: "weekly",
        currency: "USD",
        value: 3,
      },
      { eventID: buildOpaqueEventId("pur", "sub_bb_1") },
    ]);

    // Verify no raw userId, payment reference, email, token, or trading intel leaked into any fbq call
    const serializedCalls = JSON.stringify(dom.fbqCalls);
    expect(serializedCalls).not.toContain(rawUid);
    expect(serializedCalls).not.toContain("sub_kora_99");
    expect(serializedCalls).not.toContain("sub_bb_1");
    expect(serializedCalls).not.toContain("XAUUSD");
  });
});
