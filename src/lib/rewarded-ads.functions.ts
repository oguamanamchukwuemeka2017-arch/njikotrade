import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

function getAuthSessionId(claims: unknown): string | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const NetworkSchema = z.enum(["admob", "unity", "web", "stub"]);

export const issueRewardedAdIntent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ network: NetworkSchema.default("admob") }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { issueRewardedAdIntentServer } = await import("@/lib/rewarded-ads.server");
    return issueRewardedAdIntentServer({
      userId: context.userId,
      network: data.network,
    });
  });

export const claimRewardedAdIntent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        nonceToken: z.string().min(6).max(120),
        ssvTransactionId: z.string().max(160).nullable().optional(),
        ssvSignature: z.string().max(512).nullable().optional(),
        ssvKeyId: z.string().max(120).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { claimRewardedAdIntentServer } = await import("@/lib/rewarded-ads.server");
    return claimRewardedAdIntentServer({
      userId: context.userId,
      nonceToken: data.nonceToken,
      ssvTransactionId: data.ssvTransactionId,
      ssvSignature: data.ssvSignature,
      ssvKeyId: data.ssvKeyId,
    });
  });

export const getRewardedAdAnalytics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ stepUpToken: z.string().max(256).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { getRewardedAdAnalyticsServer } = await import("@/lib/rewarded-ads.server");
    return getRewardedAdAnalyticsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });
