import { supabase } from "@/integrations/supabase/client";

export type AppEvent =
  | "view_pricing"
  | "checkout_initiated"
  | "purchase_completed"
  | "purchase_failed"
  | "demo_scan";

/** Fire-and-forget funnel event. Never throws, never blocks the UI. */
export function track(event: AppEvent, meta: Record<string, unknown> = {}) {
  void (async () => {
    try {
      const { data } = await supabase.auth.getSession();
      const uid = data.session?.user.id;
      if (!uid) return;
      await (supabase.from as any)("app_events").insert({ user_id: uid, event, meta });
    } catch {
      /* ignore */
    }
  })();
}
