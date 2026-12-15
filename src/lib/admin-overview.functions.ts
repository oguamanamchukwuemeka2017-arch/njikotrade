import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

function getAuthSessionId(claims: unknown): string | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

export const getAdminPlatformMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ stepUpToken: z.string().max(256).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { getAdminPlatformMetricsServer } = await import("@/lib/admin-overview.server");
    return getAdminPlatformMetricsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });
