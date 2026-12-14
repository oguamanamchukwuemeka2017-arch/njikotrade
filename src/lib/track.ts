import { supabase } from "@/integrations/supabase/client";
import { getSanitizedUtmMeta } from "@/lib/attribution";

export type AppEvent =
  | "view_pricing"
  | "checkout_initiated"
  | "purchase_completed"
  | "purchase_failed"
  | "registration_completed"
  | "first_scan_completed"
  | "onboarding_3_scans_completed"
  | "demo_scan";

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
        meta: { ...utmMeta, ...meta },
      });
    } catch {
      /* ignore */
    }
  })();
}
