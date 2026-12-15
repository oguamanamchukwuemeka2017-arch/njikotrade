import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

function getAuthSessionId(claims: unknown): string | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

export const previewStorageLifecycle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        stepUpToken: z.string().max(256).optional(),
        cutoffDays: z.number().int().min(7).max(365).optional(),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { previewStorageLifecycleServer } = await import("@/lib/storage-lifecycle.server");
    return previewStorageLifecycleServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      cutoffDays: data.cutoffDays,
    });
  });

export const getScanDurabilityAndDrOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ stepUpToken: z.string().max(256).optional() }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const [{ getScanDurabilityDiagnosticsServer }, { getBackupDrReadinessServer }] =
      await Promise.all([
        import("@/lib/scan-durability.server"),
        import("@/lib/backup-dr.server"),
      ]);
    const authCtx = {
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    };
    const [durability, backupDr] = await Promise.all([
      getScanDurabilityDiagnosticsServer(authCtx),
      getBackupDrReadinessServer(authCtx),
    ]);
    return { durability, backupDr };
  });
