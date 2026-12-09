import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const schema = z.object({ code: z.string().min(1).max(60) });

/**
 * Links a brand-new account to the referrer whose link they arrived from and
 * auto-follows that referrer. Existing accounts are rejected server-side.
 */
export const attachReferral = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => schema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: result, error } = await context.supabase.rpc("attach_referral", { _code: data.code });
    if (error) throw new Error(error.message);
    return (result ?? { attached: false, reason: "unknown" }) as { attached: boolean; reason?: string };
  });