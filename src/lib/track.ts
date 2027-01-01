import { supabase } from "@/integrations/supabase/client";
import { getSanitizedUtmMeta } from "@/lib/attribution";

export type AppEvent =
  | "view_pricing"
  | "checkout_initiated"
  | "purchase_completed"
  | "purchase_failed"
  | "registration_completed"
  | "onboarding_started"
  | "trading_profile_configured"
  | "scan_page_reached"
  | "chart_uploaded"
  | "first_scan_requested"
  | "first_scan_completed"
  | "first_scan_failed"
  | "onboarding_second_scan_completed"
  | "onboarding_3_scans_completed"
  | "demo_scan";

const DISALLOWED_EVENT_META_KEYS = new Set([
  "screenshot",
  "image",
  "image_url",
  "image_base64",
  "image_path",
  "settlement_proof_path",
  "trigger_proof_path",
  "balance",
  "current_balance",
  "account_size",
  "credits",
  "wallet_usd",
  "cash_ngn",
  "email",
  "phone",
  "detected_position",
  "detected_positions",
  "open_positions",
  "risk_per_trade_pct",
  "scan_audit",
]);

const sessionTrackedKeys = new Set<string>();
const DEDUP_STORAGE_PREFIX = "njiko:ev_dedup:v1:";

/** Strips screenshots, raw paths, balances, and PII before persisting internal funnel events. */
export function sanitizeInternalEventMeta(meta: Record<string, unknown> = {}): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(meta)) {
    const lower = key.trim().toLowerCase();
    if (!lower || DISALLOWED_EVENT_META_KEYS.has(lower)) continue;
    if (typeof val === "string") {
      if (val.startsWith("data:image/") || val.length > 240) continue;
      if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(val)) continue;
      clean[key] = val;
    } else if (typeof val === "number" || typeof val === "boolean" || val === null) {
      clean[key] = val;
    }
  }
  return clean;
}

/** Fire-and-forget funnel event enriched with sanitized UTM campaign tags. Never throws or blocks UI. */
export function track(event: AppEvent, meta: Record<string, unknown> = {}) {
  void (async () => {
    try {
      const { data } = await supabase.auth.getSession();
      const uid = data.session?.user.id;
      if (!uid) return;
      const utmMeta = getSanitizedUtmMeta();
      await (supabase.from as any)("app_events").insert({
        user_id: uid,
        event,
        meta: sanitizeInternalEventMeta({ ...utmMeta, ...meta }),
      });
    } catch {
      /* ignore */
    }
  })();
}

/**
 * Emits a deduplicated activation milestone at most once per `(userId, event, dedupKey)`
 * across in-memory renders and browser storage reloads.
 */
export function trackOnce(
  userId: string | null | undefined,
  event: AppEvent,
  dedupKey: string,
  meta: Record<string, unknown> = {},
): boolean {
  const uid = userId?.trim();
  const keyPart = dedupKey.trim();
  if (!uid || !keyPart) return false;
  const composite = `${uid}:${event}:${keyPart}`;
  if (sessionTrackedKeys.has(composite)) return false;

  if (typeof window !== "undefined") {
    try {
      if (window.localStorage.getItem(DEDUP_STORAGE_PREFIX + composite) === "1") {
        sessionTrackedKeys.add(composite);
        return false;
      }
      window.localStorage.setItem(DEDUP_STORAGE_PREFIX + composite, "1");
    } catch {
      /* ignore storage errors */
    }
  }
  sessionTrackedKeys.add(composite);
  track(event, meta);
  return true;
}

/** Test-only helper to clear in-memory deduplication state cleanly. */
export function resetTrackOnceForTests() {
  sessionTrackedKeys.clear();
}
