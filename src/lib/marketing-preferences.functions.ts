import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export interface MarketingPreferencesState {
  marketingOptOut: boolean;
  emailOptInAt: string | null;
  emailUnsubscribed: boolean;
  pushOptIn: boolean;
  pushOptInAt: string | null;
  pushUnsubscribed: boolean;
  unsubscribedAt: string | null;
}

export const getMyMarketingPreferences = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({}).optional().parse(d))
  .handler(async ({ context }): Promise<MarketingPreferencesState> => {
    const { data, error } = await (supabaseAdmin as any)
      .from("profiles")
      .select(
        "marketing_opt_out,marketing_email_opt_in_at,marketing_email_unsubscribed,marketing_push_opt_in,marketing_push_opt_in_at,marketing_push_unsubscribed,marketing_unsubscribed_at",
      )
      .eq("id", context.userId)
      .maybeSingle();

    if (error) {
      // Pre-0029 schema fallback
      const { data: base } = await supabaseAdmin
        .from("profiles")
        .select("marketing_opt_out,marketing_email_opt_in_at")
        .eq("id", context.userId)
        .maybeSingle();
      return {
        marketingOptOut: Boolean((base as any)?.marketing_opt_out ?? false),
        emailOptInAt: (base as any)?.marketing_email_opt_in_at ?? null,
        emailUnsubscribed: false,
        pushOptIn: false,
        pushOptInAt: null,
        pushUnsubscribed: false,
        unsubscribedAt: null,
      };
    }

    return {
      marketingOptOut: Boolean(data?.marketing_opt_out ?? false),
      emailOptInAt: data?.marketing_email_opt_in_at ?? null,
      emailUnsubscribed: Boolean(data?.marketing_email_unsubscribed ?? false),
      pushOptIn: Boolean(data?.marketing_push_opt_in ?? false),
      pushOptInAt: data?.marketing_push_opt_in_at ?? null,
      pushUnsubscribed: Boolean(data?.marketing_push_unsubscribed ?? false),
      unsubscribedAt: data?.marketing_unsubscribed_at ?? null,
    };
  });

const UpdateMarketingPrefsSchema = z.object({
  emailOptIn: z.boolean().optional(),
  pushOptIn: z.boolean().optional(),
  unsubscribeAll: z.boolean().optional(),
});

export const updateMyMarketingPreferences = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UpdateMarketingPrefsSchema.parse(d))
  .handler(async ({ data, context }): Promise<MarketingPreferencesState> => {
    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = {};

    if (data.unsubscribeAll === true) {
      patch.marketing_opt_out = true;
      patch.marketing_opt_out_at = nowIso;
      patch.marketing_email_opt_in_at = null;
      patch.marketing_email_unsubscribed = true;
      patch.marketing_push_opt_in = false;
      patch.marketing_push_unsubscribed = true;
      patch.marketing_unsubscribed_at = nowIso;
    } else {
      if (typeof data.emailOptIn === "boolean") {
        if (data.emailOptIn) {
          patch.marketing_opt_out = false;
          patch.marketing_opt_out_at = null;
          patch.marketing_email_opt_in_at = nowIso;
          patch.marketing_email_unsubscribed = false;
        } else {
          patch.marketing_email_opt_in_at = null;
          patch.marketing_email_unsubscribed = true;
          patch.marketing_unsubscribed_at = nowIso;
        }
      }
      if (typeof data.pushOptIn === "boolean") {
        if (data.pushOptIn) {
          patch.marketing_opt_out = false;
          patch.marketing_opt_out_at = null;
          patch.marketing_push_opt_in = true;
          patch.marketing_push_opt_in_at = nowIso;
          patch.marketing_push_unsubscribed = false;
        } else {
          patch.marketing_push_opt_in = false;
          patch.marketing_push_unsubscribed = true;
          patch.marketing_unsubscribed_at = nowIso;
        }
      }
    }

    if (Object.keys(patch).length > 0) {
      const { error } = await (supabaseAdmin as any)
        .from("profiles")
        .update(patch)
        .eq("id", context.userId);
      if (error) {
        // Fallback pre-0029
        const basePatch: Record<string, unknown> = {};
        if ("marketing_opt_out" in patch) basePatch.marketing_opt_out = patch.marketing_opt_out;
        if ("marketing_opt_out_at" in patch) basePatch.marketing_opt_out_at = patch.marketing_opt_out_at;
        if ("marketing_email_opt_in_at" in patch) {
          basePatch.marketing_email_opt_in_at = patch.marketing_email_opt_in_at;
        }
        if (Object.keys(basePatch).length > 0) {
          await (supabaseAdmin as any).from("profiles").update(basePatch).eq("id", context.userId);
        }
      }
    }

    const { data: updated } = await (supabaseAdmin as any)
      .from("profiles")
      .select(
        "marketing_opt_out,marketing_email_opt_in_at,marketing_email_unsubscribed,marketing_push_opt_in,marketing_push_opt_in_at,marketing_push_unsubscribed,marketing_unsubscribed_at",
      )
      .eq("id", context.userId)
      .maybeSingle();

    return {
      marketingOptOut: Boolean(updated?.marketing_opt_out ?? false),
      emailOptInAt: updated?.marketing_email_opt_in_at ?? null,
      emailUnsubscribed: Boolean(updated?.marketing_email_unsubscribed ?? false),
      pushOptIn: Boolean(updated?.marketing_push_opt_in ?? false),
      pushOptInAt: updated?.marketing_push_opt_in_at ?? null,
      pushUnsubscribed: Boolean(updated?.marketing_push_unsubscribed ?? false),
      unsubscribedAt: updated?.marketing_unsubscribed_at ?? null,
    };
  });
