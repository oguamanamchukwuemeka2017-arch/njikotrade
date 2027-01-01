import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { UpdateTradingProfileSchema } from "@/lib/profile-schemas";
import type { MyProfileRow } from "@/lib/profile.server";

/**
 * Authenticated Cloudflare Worker server function (served from njikotrade.com)
 * to read the signed-in customer's trading profile without requiring direct
 * client-side REST connectivity to *.supabase.co.
 */
export const getMyTradingProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({}).optional().parse(data))
  .handler(async ({ context }): Promise<MyProfileRow | null> => {
    const { fetchMyTradingProfileServer } = await import("@/lib/profile.server");
    return fetchMyTradingProfileServer({
      supabase: context.supabase,
      userId: context.userId,
    });
  });

/**
 * Authenticated Cloudflare Worker server function (served from njikotrade.com)
 * to save strictly allowlisted trading profile settings under caller RLS and
 * return the authoritative persisted profile row.
 */
export const updateMyTradingProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => UpdateTradingProfileSchema.parse(data))
  .handler(async ({ data, context }): Promise<MyProfileRow> => {
    const { updateMyTradingProfileServer } = await import("@/lib/profile.server");
    return updateMyTradingProfileServer({
      supabase: context.supabase,
      userId: context.userId,
      input: data,
    });
  });
