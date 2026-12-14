import { useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";

const UTM_STORAGE_KEY = "njiko:utm-first-touch";
const UTM_FLUSHED_PREFIX = "njiko:utm-flushed:";
const MAX_UTM_LEN = 120;

export type UtmAttribution = {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  landing_path: string | null;
  captured_at: string;
};

const SENSITIVE_UTM_RE =
  /(@|https?:\/\/|access_token=|refresh_token=|token=|code=|secret=|password=|apikey=|^eyJ|[<>"{};\\])/i;
const SENSITIVE_PATH_RE =
  /(@|access_token|refresh_token|bearer|secret|password|apikey|^eyJ|[<>"{};\\])/i;

function sanitizeUtmValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[\r\n\t\0]/g, "").slice(0, MAX_UTM_LEN).toLowerCase();
  if (!cleaned) return null;
  // Never store email addresses, URLs, JWTs, OAuth codes/tokens, or HTML/script characters.
  if (SENSITIVE_UTM_RE.test(cleaned)) return null;
  return cleaned;
}

const APPROVED_PUBLIC_EXACT_PATHS = new Set([
  "/",
  "/auth",
  "/leaderboard",
  "/learn",
  "/privacy",
  "/terms",
  "/videos",
  "/wallet",
  "/scan",
]);

export function sanitizeLandingPath(pathname: string | null | undefined): string | null {
  if (!pathname) return null;
  const pathOnly = pathname.split("?")[0]?.split("#")[0]?.trim() ?? "";
  if (!pathOnly || SENSITIVE_PATH_RE.test(pathOnly)) return null;
  const withSlash = (pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`).slice(0, 160);
  const normalized = withSlash.replace(/\/+$/, "").toLowerCase() || "/";
  if (APPROVED_PUBLIC_EXACT_PATHS.has(normalized)) return normalized;
  if (normalized === "/ref" || normalized.startsWith("/ref/")) return "/ref";
  if (normalized === "/u" || normalized.startsWith("/u/")) return "/u";
  return null;
}

/**
 * Extracts strictly `utm_source`, `utm_medium`, `utm_campaign` + path-only landing page.
 * Ignores OAuth codes, referral codes, and any sensitive query keys.
 */
export function parseUtmParams(search: string, pathname?: string): UtmAttribution | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const utm_source = sanitizeUtmValue(params.get("utm_source"));
  const utm_medium = sanitizeUtmValue(params.get("utm_medium"));
  const utm_campaign = sanitizeUtmValue(params.get("utm_campaign"));
  if (!utm_source && !utm_medium && !utm_campaign) return null;
  return {
    utm_source,
    utm_medium,
    utm_campaign,
    landing_path: sanitizeLandingPath(pathname ?? null),
    captured_at: new Date().toISOString(),
  };
}

export function readFirstTouchAttribution(): UtmAttribution | null {
  try {
    const raw = window.localStorage.getItem(UTM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UtmAttribution>;
    const utm_source = sanitizeUtmValue(parsed.utm_source);
    const utm_medium = sanitizeUtmValue(parsed.utm_medium);
    const utm_campaign = sanitizeUtmValue(parsed.utm_campaign);
    if (!utm_source && !utm_medium && !utm_campaign) return null;
    return {
      utm_source,
      utm_medium,
      utm_campaign,
      landing_path: sanitizeLandingPath(parsed.landing_path),
      captured_at: typeof parsed.captured_at === "string" ? parsed.captured_at : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Persists first-touch UTM campaign parameters from the initial landing URL without
 * overwriting an already-captured acquisition attribution.
 */
export function storeFirstTouchAttribution(search: string, pathname?: string): UtmAttribution | null {
  const parsed = parseUtmParams(search, pathname);
  if (!parsed) return null;
  try {
    const existing = readFirstTouchAttribution();
    if (existing) return existing;
    window.localStorage.setItem(UTM_STORAGE_KEY, JSON.stringify(parsed));
    return parsed;
  } catch {
    return parsed;
  }
}

export function getSanitizedUtmMeta(): Record<string, string> {
  const attr = readFirstTouchAttribution();
  if (!attr) return {};
  const meta: Record<string, string> = {};
  if (attr.utm_source) meta.utm_source = attr.utm_source;
  if (attr.utm_medium) meta.utm_medium = attr.utm_medium;
  if (attr.utm_campaign) meta.utm_campaign = attr.utm_campaign;
  return meta;
}

/**
 * Flushes stored first-touch UTM attribution once per user via the server-side
 * `record_acquisition_attribution` RPC (`ON CONFLICT (user_id) DO NOTHING`).
 */
export async function flushPendingAttribution(userId: string): Promise<boolean> {
  if (!userId) return false;
  const attr = readFirstTouchAttribution();
  if (!attr) return false;
  try {
    if (window.localStorage.getItem(`${UTM_FLUSHED_PREFIX}${userId}`) === "1") {
      return false;
    }
  } catch {
    /* ignore storage failures */
  }

  try {
    const { error } = await (supabase.rpc as any)("record_acquisition_attribution", {
      _utm_source: attr.utm_source,
      _utm_medium: attr.utm_medium,
      _utm_campaign: attr.utm_campaign,
      _landing_path: attr.landing_path,
    });
    if (error) return false;
    try {
      window.localStorage.setItem(`${UTM_FLUSHED_PREFIX}${userId}`, "1");
    } catch {
      /* ignore */
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Root-level listener: captures UTM params on initial landing and attaches first-touch
 * attribution as soon as an authenticated session is available (email signup or Google OAuth).
 */
export function useAcquisitionAttribution() {
  const session = useSession();
  const uid = session?.user.id ?? null;
  const inFlightForUid = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    storeFirstTouchAttribution(window.location.search, window.location.pathname);
  }, []);

  useEffect(() => {
    if (!uid || inFlightForUid.current === uid) return;
    inFlightForUid.current = uid;
    void flushPendingAttribution(uid).then((ok) => {
      if (!ok) inFlightForUid.current = null;
    });
  }, [uid]);
}
