import { useEffect, useState } from "react";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";
import {
  INTERNAL_TO_META_EVENT_MAP,
  META_PIXEL_ID,
  META_PIXEL_INTEGRATION_STATUS,
  buildMetaPixelEventPayload,
} from "@/lib/meta-pixel-mapping";
import { SUBSCRIPTION_PLANS, type Currency, type PlanId } from "@/lib/payments/packs";

export type MarketingConsentState = "granted" | "denied" | null;

const CONSENT_KEY = "njiko:marketing-consent";
const CONSENT_EVENT = "njiko:marketing-consent-change";
const DEDUP_PREFIX = "njiko:meta:dedup:";
const OAUTH_PENDING_REG_KEY = "njiko:meta:pending-oauth-reg";
const EMAIL_CONFIRM_PENDING_KEY = "njiko:meta:pending-email-confirm";
const EMAIL_CONFIRM_PENDING_TTL_MS = 15 * 60 * 1000;
const META_SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js";

/**
 * Strictly public, privacy-safe routes permitted for automatic PageView tracking and consent UI.
 * Excludes authenticated scanner (`/scan`), wallet (`/wallet`), private profile (`/profile`),
 * settings (`/settings`), admin (`/admin`), OAuth callbacks, and API routes.
 */
const APPROVED_PUBLIC_PAGEVIEW_ROUTES = new Set([
  "/",
  "/auth",
  "/leaderboard",
  "/learn",
  "/privacy",
  "/terms",
  "/videos",
]);

/**
 * Only `/wallet` is permitted for browser checkout/purchase conversion events (and only when URL
 * query parameters & hash fragments are clean; automatic PageView remains disabled on `/wallet`).
 */
const APPROVED_CHECKOUT_ROUTES = new Set(["/wallet"]);

const ALLOWED_MARKETING_QUERY_KEYS = new Set(["utm_source", "utm_medium", "utm_campaign", "fbclid"]);
const SENSITIVE_VALUE_RE = /(@|https?:\/\/|^eyJ|[<>"{};\\])/i;
const SAFE_ENABLED_VALUES = new Set(["true", "1", "yes", "on"]);
const SAFE_DISABLED_VALUES = new Set(["false", "0", "no", "off", "disabled"]);

let runtimeEnabledOverride: boolean | null = null;
let initializedPixelId: string | null = null;
let lastTrackedPagePath: string | null = null;
let consentRevokedInMemory = false;
let pendingOAuthRegUserId: string | null = null;
let pendingEmailConfirmCapturedAt: number | null = null;
const sessionDedupKeys = new Set<string>();

type FbqFn = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[];
  push?: (...args: unknown[]) => void;
  loaded?: boolean;
  version?: string;
};

/**
 * Independent switch disabling Meta tracking cleanly without impacting internal analytics.
 * Fails closed (`false`) if compliance invariants are violated or env configuration is uncertain.
 */
export function setMetaTrackingEnabledOverride(enabled: boolean | null) {
  runtimeEnabledOverride = enabled;
}

export function isMetaTrackingEnabled(): boolean {
  try {
    if (
      !META_PIXEL_INTEGRATION_STATUS.pixelIdConfigured ||
      !/^\d{10,20}$/.test(META_PIXEL_ID) ||
      !META_PIXEL_INTEGRATION_STATUS.consentRequired ||
      !META_PIXEL_INTEGRATION_STATUS.autoConfigDisabled ||
      !META_PIXEL_INTEGRATION_STATUS.advancedMatchingDisabled ||
      META_PIXEL_INTEGRATION_STATUS.conversionsApiEnabled ||
      INTERNAL_TO_META_EVENT_MAP.first_scan_completed.metaPermitted
    ) {
      return false;
    }
    if (runtimeEnabledOverride !== null) return runtimeEnabledOverride === true;
    const importMetaFlag = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_META_PIXEL_ENABLED;
    const processFlag = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
      ?.VITE_META_PIXEL_ENABLED;
    const rawFlag = importMetaFlag !== undefined && importMetaFlag !== "" ? importMetaFlag : processFlag;
    if (rawFlag === undefined || rawFlag === "") return true;
    const normalized = String(rawFlag).trim().toLowerCase();
    if (SAFE_DISABLED_VALUES.has(normalized)) return false;
    if (SAFE_ENABLED_VALUES.has(normalized)) return true;
    // Any uncertain / unrecognized configuration value fails closed.
    return false;
  } catch {
    return false;
  }
}

/**
 * Strict host authorization: njikotrade.com and its subdomains over HTTPS/HTTP web only.
 * Blocks localhost, 127.0.0.1, *.workers.dev, *.pages.dev, preview domains, and native Capacitor webviews.
 */
export function isAuthorizedMetaDomain(hostname?: string | null, protocol?: string | null): boolean {
  if (typeof window === "undefined") return false;
  if (isNativeApp()) return false;
  const host = (hostname ?? window.location?.hostname ?? "").trim().toLowerCase();
  const proto = (protocol ?? window.location?.protocol ?? "").trim().toLowerCase();
  if (!host) return false;
  if (proto && proto !== "https:" && proto !== "http:") return false;
  if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".local")) return false;
  if (host === "njikotrade.com") return true;
  return host.endsWith(".njikotrade.com") && host.length > ".njikotrade.com".length;
}

/**
 * Strict route restriction for automatic PageView & consent banner: genuinely public pages only.
 * Excludes `/scan`, `/wallet`, `/profile`, `/settings`, `/admin`, `/auth/callback`,
 * `/auth/native-callback`, `/auth/native-complete`, and `/api/*`.
 */
export function isApprovedPublicPixelPath(pathname?: string | null): boolean {
  const raw = (pathname ?? (typeof window !== "undefined" ? window.location?.pathname : "") ?? "")
    .split("?")[0]
    ?.split("#")[0]
    ?.trim()
    .toLowerCase();
  if (!raw) return false;
  const normalized = raw.replace(/\/+$/, "") || "/";
  if (APPROVED_PUBLIC_PAGEVIEW_ROUTES.has(normalized)) return true;
  if (normalized === "/ref" || normalized.startsWith("/ref/")) return true;
  if (normalized === "/u" || normalized.startsWith("/u/")) return true;
  return false;
}

export function isApprovedCheckoutPixelPath(pathname?: string | null): boolean {
  const raw = (pathname ?? (typeof window !== "undefined" ? window.location?.pathname : "") ?? "")
    .split("?")[0]
    ?.split("#")[0]
    ?.trim()
    .toLowerCase();
  if (!raw) return false;
  const normalized = raw.replace(/\/+$/, "") || "/";
  return APPROVED_CHECKOUT_ROUTES.has(normalized);
}

/**
 * Ensures `fbevents.js` can never read or transmit sensitive browser query parameters,
 * auth hashes (`#access_token=...`), payment references (`?reference=...` / `?trxref=...`),
 * or private trading/profile/admin paths via `window.location.href`.
 */
export function isSafeBrowserLocationForMeta(mode: "pageview" | "checkout" = "pageview"): boolean {
  if (typeof window === "undefined" || !window.location) return false;
  try {
    const pathname = window.location.pathname ?? "";
    const routeAllowed =
      mode === "checkout"
        ? isApprovedCheckoutPixelPath(pathname) || isApprovedPublicPixelPath(pathname)
        : isApprovedPublicPixelPath(pathname);
    if (!routeAllowed) return false;

    const hash = (window.location.hash ?? "").trim();
    if (hash.length > 0) return false;

    const search = (window.location.search ?? "").trim();
    if (!search) return true;

    // On checkout routes (`/wallet`), require completely clean query string so `?reference=` / `?trxref=` cannot leak.
    if (mode === "checkout" || isApprovedCheckoutPixelPath(pathname)) return false;

    const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
    for (const [k, v] of params.entries()) {
      const key = k.trim().toLowerCase();
      if (!ALLOWED_MARKETING_QUERY_KEYS.has(key)) return false;
      if (SENSITIVE_VALUE_RE.test(v)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function sanitizePixelPagePath(pathname?: string | null): string | null {
  if (!isApprovedPublicPixelPath(pathname)) return null;
  const raw = (pathname ?? (typeof window !== "undefined" ? window.location?.pathname : "") ?? "")
    .split("?")[0]
    ?.split("#")[0]
    ?.trim()
    .toLowerCase();
  if (!raw) return null;
  const normalized = raw.replace(/\/+$/, "") || "/";
  if (normalized === "/ref" || normalized.startsWith("/ref/")) return "/ref";
  if (normalized === "/u" || normalized.startsWith("/u/")) return "/u";
  return normalized;
}

export function getMarketingConsent(): MarketingConsentState {
  if (consentRevokedInMemory) return "denied";
  if (typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(CONSENT_KEY);
    if (v === "granted" || v === "denied") return v;
    return null;
  } catch {
    return null;
  }
}

function clearMetaCookies() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const host = window.location?.hostname ?? "";
  const domains = [host, ".njikotrade.com"].filter(Boolean);
  for (const name of ["_fbp", "_fbc"]) {
    try {
      document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax`;
      for (const d of domains) {
        document.cookie = `${name}=; Max-Age=0; path=/; domain=${d}; SameSite=Lax`;
      }
    } catch {
      /* ignore cookie errors */
    }
  }
}

export function setMarketingConsent(state: "granted" | "denied"): MarketingConsentState {
  if (typeof window === "undefined") return null;
  consentRevokedInMemory = state === "denied";
  try {
    window.localStorage.setItem(CONSENT_KEY, state);
  } catch {
    /* ignore */
  }

  const fbq = (window as { fbq?: FbqFn }).fbq;
  if (state === "denied") {
    lastTrackedPagePath = null;
    clearPendingOAuthRegistration();
    clearPendingEmailConfirmation();
    if (typeof fbq === "function") {
      try {
        fbq("consent", "revoke");
      } catch {
        /* ignore */
      }
    }
    clearMetaCookies();
  } else if (state === "granted") {
    consentRevokedInMemory = false;
    if (typeof fbq === "function" && initializedPixelId === META_PIXEL_ID) {
      try {
        fbq("consent", "grant");
      } catch {
        /* ignore */
      }
    }
  }

  try {
    window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: state }));
  } catch {
    /* ignore */
  }
  return state;
}

export function useMarketingConsent(): {
  consent: MarketingConsentState;
  setConsent: (next: "granted" | "denied") => void;
  domainAuthorized: boolean;
} {
  const [consent, setConsentState] = useState<MarketingConsentState>(() => getMarketingConsent());
  useEffect(() => {
    const onChange = () => setConsentState(getMarketingConsent());
    window.addEventListener(CONSENT_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(CONSENT_EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, []);

  return {
    consent,
    setConsent: (next) => {
      setMarketingConsent(next);
      setConsentState(next);
    },
    domainAuthorized: isAuthorizedMetaDomain(),
  };
}

/**
 * Irreversible non-PII opaque eventID derivation (64-bit FNV-1a) used for browser-local
 * best-effort deduplication only (does NOT guarantee cross-device / cross-browser deduplication).
 */
export function buildOpaqueEventId(prefix: string, rawKey: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = `${prefix}:${rawKey}`;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x01000193);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${prefix}_${hex1}${hex2}`;
}

function hasRecordedDedup(key: string): boolean {
  if (sessionDedupKeys.has(key)) return true;
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(`${DEDUP_PREFIX}${key}`) === "1";
  } catch {
    return false;
  }
}

function markRecordedDedup(key: string) {
  sessionDedupKeys.add(key);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${DEDUP_PREFIX}${key}`, "1");
  } catch {
    /* ignore */
  }
}

export function resetMetaPixelRuntimeForTests() {
  initializedPixelId = null;
  lastTrackedPagePath = null;
  consentRevokedInMemory = false;
  pendingOAuthRegUserId = null;
  pendingEmailConfirmCapturedAt = null;
  sessionDedupKeys.clear();
  runtimeEnabledOverride = null;
}

export function clearPendingEmailConfirmation() {
  pendingEmailConfirmCapturedAt = null;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.removeItem(EMAIL_CONFIRM_PENDING_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Synchronously captures strictly the Supabase auth callback `type=signup` flag before
 * `supabase-js` strips `#access_token=...&type=signup` from the browser URL.
 * Works across browsers/devices when an email confirmation link is opened elsewhere,
 * while never storing tokens, emails, or credentials and ignoring `recovery` / `magiclink`.
 */
export function captureAuthCallbackFlowFromLocation(rawHash?: string | null, rawSearch?: string | null): boolean {
  if (typeof window === "undefined" && !rawHash && !rawSearch) return false;
  try {
    const hashStr = (rawHash ?? window.location?.hash ?? "").replace(/^#/, "");
    const searchStr = (rawSearch ?? window.location?.search ?? "").replace(/^\?/, "");
    const hashType = new URLSearchParams(hashStr).get("type")?.trim().toLowerCase();
    const searchType = new URLSearchParams(searchStr).get("type")?.trim().toLowerCase();
    const flowType = hashType || searchType;
    if (flowType !== "signup") return false;

    const now = Date.now();
    pendingEmailConfirmCapturedAt = now;
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage?.setItem(EMAIL_CONFIRM_PENDING_KEY, String(now));
      } catch {
        /* ignore */
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function hasPendingEmailConfirmation(nowMs = Date.now()): boolean {
  if (
    pendingEmailConfirmCapturedAt !== null &&
    nowMs - pendingEmailConfirmCapturedAt >= -60_000 &&
    nowMs - pendingEmailConfirmCapturedAt <= EMAIL_CONFIRM_PENDING_TTL_MS
  ) {
    return true;
  }
  if (typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage?.getItem(EMAIL_CONFIRM_PENDING_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || nowMs - ts < -60_000 || nowMs - ts > EMAIL_CONFIRM_PENDING_TTL_MS) {
      window.sessionStorage?.removeItem(EMAIL_CONFIRM_PENDING_KEY);
      return false;
    }
    pendingEmailConfirmCapturedAt = ts;
    return true;
  } catch {
    return false;
  }
}

/**
 * Verifies a Supabase email account was genuinely created recently and just confirmed via signup
 * (never an ordinary sign-in, password reset, token refresh, or legacy account confirming late).
 */
export function isGenuineConfirmedEmailSignupUser(
  user:
    | {
        id?: string | null;
        created_at?: string | null;
        last_sign_in_at?: string | null;
        email_confirmed_at?: string | null;
        confirmed_at?: string | null;
        app_metadata?: { provider?: string | null } | null;
      }
    | null
    | undefined,
  nowMs = Date.now(),
): boolean {
  if (!user?.id || !user.created_at || !user.last_sign_in_at) return false;
  if (user.app_metadata?.provider && user.app_metadata.provider !== "email") return false;

  const confirmedIso = user.email_confirmed_at || user.confirmed_at;
  if (!confirmedIso) return false;
  if (!isEligibleNewRegistration(confirmedIso, nowMs)) return false;

  const createdMs = Date.parse(user.created_at);
  const confirmedMs = Date.parse(confirmedIso);
  const lastSignInMs = Date.parse(user.last_sign_in_at);
  if (!Number.isFinite(createdMs) || !Number.isFinite(confirmedMs) || !Number.isFinite(lastSignInMs)) {
    return false;
  }

  // Confirmation link click signs in atomically at confirmation time; reject later sign-ins.
  if (Math.abs(lastSignInMs - confirmedMs) > 10_000) return false;

  // Reject multi-day/week legacy accounts confirming late; require creation within 24h before confirmation.
  const sinceCreateMs = confirmedMs - createdMs;
  return sinceCreateMs >= -60_000 && sinceCreateMs <= 24 * 60 * 60 * 1000;
}

if (typeof window !== "undefined") {
  captureAuthCallbackFlowFromLocation();
}

export function clearPendingOAuthRegistration() {
  pendingOAuthRegUserId = null;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.removeItem(OAUTH_PENDING_REG_KEY);
  } catch {
    /* ignore */
  }
}

export function markPendingOAuthRegistration(userId: string) {
  const uid = userId?.trim();
  if (!uid) return;
  pendingOAuthRegUserId = uid;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.setItem(OAUTH_PENDING_REG_KEY, uid);
  } catch {
    /* ignore */
  }
}

export function hasPendingOAuthRegistration(userId: string | null | undefined): boolean {
  const uid = userId?.trim();
  if (!uid) return false;
  if (pendingOAuthRegUserId === uid) return true;
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage?.getItem(OAUTH_PENDING_REG_KEY) === uid;
  } catch {
    return false;
  }
}

/**
 * Verifies a Supabase Auth user came directly from an initial Google OAuth signup rather than
 * a repeat sign-in on an account created earlier (even < 15 minutes old). Suppresses uncertain cases.
 */
export function isGenuineNewOAuthSignupUser(
  user:
    | {
        id?: string | null;
        created_at?: string | null;
        last_sign_in_at?: string | null;
        app_metadata?: { provider?: string | null } | null;
      }
    | null
    | undefined,
  nowMs = Date.now(),
): boolean {
  if (!user?.id || !user.created_at || !user.last_sign_in_at) return false;
  if (user.app_metadata?.provider !== "google") return false;
  if (!isEligibleNewRegistration(user.created_at, nowMs)) return false;
  const createdMs = Date.parse(user.created_at);
  const lastSignInMs = Date.parse(user.last_sign_in_at);
  if (!Number.isFinite(createdMs) || !Number.isFinite(lastSignInMs)) return false;
  return Math.abs(lastSignInMs - createdMs) <= 10_000;
}

function canLoadOrDispatch(mode: "pageview" | "checkout" = "pageview"): boolean {
  if (!isMetaTrackingEnabled()) return false;
  if (consentRevokedInMemory || getMarketingConsent() !== "granted") return false;
  if (!isAuthorizedMetaDomain()) return false;
  if (!isSafeBrowserLocationForMeta(mode)) return false;
  return true;
}

/**
 * Loads `fbevents.js` and initializes Pixel `1151175850877803` at most once, strictly
 * with `autoConfig = false`, zero automatic/advanced matching, and after marketing consent.
 */
export function ensureMetaPixelInitialized(mode: "pageview" | "checkout" = "pageview"): boolean {
  if (!canLoadOrDispatch(mode)) return false;
  if (initializedPixelId === META_PIXEL_ID) return true;

  const w = window as unknown as { fbq?: FbqFn; _fbq?: FbqFn };
  if (!w.fbq) {
    const queue: unknown[] = [];
    const stub: FbqFn = function (...args: unknown[]) {
      if (stub.callMethod) {
        stub.callMethod.apply(stub, args);
      } else {
        queue.push(args);
      }
    };
    stub.queue = queue;
    stub.push = stub;
    stub.loaded = true;
    stub.version = "2.0";
    w.fbq = stub;
    if (!w._fbq) w._fbq = stub;
  }

  if (typeof document !== "undefined") {
    const existing =
      document.querySelector(`script[data-meta-pixel="${META_PIXEL_ID}"]`) ??
      document.querySelector(`script[src="${META_SCRIPT_SRC}"]`);
    if (!existing && document.head) {
      const script = document.createElement("script");
      script.async = true;
      script.src = META_SCRIPT_SRC;
      script.setAttribute("data-meta-pixel", META_PIXEL_ID);
      document.head.appendChild(script);
    }
  }

  // Disable Meta automatic microdata / button-click config & pass no user-data object (no advanced matching).
  w.fbq("set", "autoConfig", false, META_PIXEL_ID);
  w.fbq("consent", "grant");
  w.fbq("init", META_PIXEL_ID);
  initializedPixelId = META_PIXEL_ID;
  return true;
}

function dispatchToFbq(
  metaEvent: string,
  params: Record<string, string | number | boolean | string[]>,
  eventID?: string,
): boolean {
  if (typeof window === "undefined") return false;
  const fbq = (window as unknown as { fbq?: FbqFn }).fbq;
  if (typeof fbq !== "function") return false;
  try {
    const hasParams = Object.keys(params).length > 0;
    if (eventID) {
      fbq("track", metaEvent, params, { eventID });
    } else if (hasParams) {
      fbq("track", metaEvent, params);
    } else {
      // Standard events without parameters (e.g. PageView) must use 2-arg fbq('track', 'PageView').
      fbq("track", metaEvent);
    }
    return true;
  } catch {
    return false;
  }
}

export function trackMetaPageView(pathname?: string | null): boolean {
  const realPath = typeof window !== "undefined" ? window.location?.pathname : pathname;
  const cleanPath = sanitizePixelPagePath(pathname ?? realPath);
  if (!cleanPath || !isApprovedPublicPixelPath(realPath)) return false;
  if (!ensureMetaPixelInitialized("pageview")) return false;
  if (lastTrackedPagePath === cleanPath) return false;

  const mapped = buildMetaPixelEventPayload("page_view");
  if (!mapped.permitted) return false;

  const ok = dispatchToFbq(mapped.metaEvent, mapped.params);
  if (ok) lastTrackedPagePath = cleanPath;
  return ok;
}

/**
 * Checks whether a profile `created_at` timestamp represents a fresh registration
 * eligible for CompleteRegistration attribution (within 15 minutes of signup).
 */
export function isEligibleNewRegistration(createdAtIso: string | null | undefined, nowMs = Date.now()): boolean {
  if (!createdAtIso) return false;
  const ts = Date.parse(createdAtIso);
  if (!Number.isFinite(ts)) return false;
  const ageMs = nowMs - ts;
  return ageMs >= -60_000 && ageMs <= 15 * 60 * 1000;
}

export function trackMetaCompleteRegistration(input: {
  userId: string;
  method: "email" | "oauth";
}): boolean {
  const uid = input.userId?.trim();
  if (!uid) return false;
  const dedupKey = `reg:${uid}`;
  if (hasRecordedDedup(dedupKey)) return false;

  if (!ensureMetaPixelInitialized("pageview")) return false;

  const mapped = buildMetaPixelEventPayload("registration_completed", {
    content_name: input.method === "oauth" ? "google_oauth_signup" : "email_signup",
    status: true,
  });
  if (!mapped.permitted) return false;

  const ok = dispatchToFbq(mapped.metaEvent, mapped.params, buildOpaqueEventId("reg", uid));
  if (ok) {
    markRecordedDedup(dedupKey);
    if (hasPendingOAuthRegistration(uid)) clearPendingOAuthRegistration();
    if (input.method === "email") clearPendingEmailConfirmation();
  }
  return ok;
}

/**
 * FirstScanCompleted is intentionally disabled for Meta transmission under Business Tools
 * Financial Services / Core Setup data restrictions; internal funnel analytics still record scans.
 */
export function trackMetaFirstScanCompleted(): false {
  return false;
}

function normalizeSubscriptionCurrencyAndValue(input: {
  planId?: string | null;
  planName?: string | null;
  currency?: string | null;
  amount?: number | null;
}): { planId: PlanId; currency: "NGN" | "USD"; value: number } | null {
  const byId = input.planId ? SUBSCRIPTION_PLANS[input.planId as PlanId] : undefined;
  const byName =
    byId ??
    Object.values(SUBSCRIPTION_PLANS).find(
      (p) => p.name.toLowerCase() === String(input.planName ?? "").trim().toLowerCase(),
    );
  if (!byName) return null;

  const rawCurr = String(input.currency ?? "NGN").trim().toUpperCase();
  if (!["NGN", "USD", "USDT"].includes(rawCurr)) return null;

  const isoCurrency: "NGN" | "USD" = rawCurr === "NGN" ? "NGN" : "USD";
  const catalogueValue = isoCurrency === "NGN" ? byName.naira : byName.usd;
  const numericAmount =
    typeof input.amount === "number" && Number.isFinite(input.amount) && input.amount > 0
      ? input.amount
      : catalogueValue;

  if (isoCurrency === "USD" && rawCurr === "USDT") {
    // Use server catalogue USD price when BlockBee crypto checkout returns USDT quote.
    return { planId: byName.id, currency: "USD", value: byName.usd };
  }

  return {
    planId: byName.id,
    currency: isoCurrency,
    value: Math.round(numericAmount * 100) / 100,
  };
}

export function trackMetaInitiateCheckout(input: {
  reference: string;
  planId: PlanId;
  currency: Currency;
  amount?: number | null;
}): boolean {
  const ref = input.reference?.trim();
  if (!ref) return false;
  const dedupKey = `ic:${ref}`;
  if (hasRecordedDedup(dedupKey)) return false;

  const normalized = normalizeSubscriptionCurrencyAndValue({
    planId: input.planId,
    currency: input.currency,
    amount: input.amount,
  });
  if (!normalized) return false;

  if (!ensureMetaPixelInitialized("checkout")) return false;

  const mapped = buildMetaPixelEventPayload("checkout_initiated", {
    content_type: "product",
    content_ids: [normalized.planId],
    content_category: "subscription",
    plan_id: normalized.planId,
    currency: normalized.currency,
    value: normalized.value,
  });
  if (!mapped.permitted) return false;

  const ok = dispatchToFbq(mapped.metaEvent, mapped.params, buildOpaqueEventId("ic", ref));
  if (ok) markRecordedDedup(dedupKey);
  return ok;
}

/**
 * Browser-based Purchase tracking (single-browser deduplication only; does not fire if customer
 * closes the browser before returning to the app after payment).
 */
export function trackMetaPurchase(input: {
  reference: string;
  planId?: string | null;
  planName?: string | null;
  currency?: string | null;
  amount?: number | null;
}): boolean {
  const ref = input.reference?.trim();
  if (!ref) return false;
  const dedupKey = `pur:${ref}`;
  if (hasRecordedDedup(dedupKey)) return false;

  // Exclude non-subscription records strictly (no wallet deposits, topups, credits, or free scans).
  const normalized = normalizeSubscriptionCurrencyAndValue(input);
  if (!normalized) return false;

  if (!ensureMetaPixelInitialized("checkout")) return false;

  const mapped = buildMetaPixelEventPayload("purchase_completed", {
    content_type: "product",
    content_ids: [normalized.planId],
    content_category: "subscription",
    plan_id: normalized.planId,
    currency: normalized.currency,
    value: normalized.value,
  });
  if (!mapped.permitted) return false;

  const ok = dispatchToFbq(mapped.metaEvent, mapped.params, buildOpaqueEventId("pur", ref));
  if (ok) markRecordedDedup(dedupKey);
  return ok;
}
