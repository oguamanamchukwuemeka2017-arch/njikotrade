import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const GEMINI_KEY_ERROR = "Invalid Gemini API key format — keys must start with AIzaSy.";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const StepUpInput = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const KeyInput = StepUpInput.extend({
  api_key: z
    .string()
    .trim()
    .min(10)
    .max(400)
    .refine((v) => v.startsWith("AIzaSy"), { message: GEMINI_KEY_ERROR }),
});

/** Validates a Gemini key without saving it. */
export const testGeminiKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => KeyInput.parse(d))
  .handler(async ({ data, context }) => {
    const { requireAdminStepUp, recordAdminAuditServer } = await import("@/lib/admin-security.server");
    await requireAdminStepUp({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      action: "ai_config.gemini.test_key",
      resourceType: "ai_provider_config",
      resourceId: "gemini",
    });

    try {
      const { pingGeminiKey } = await import("@/lib/gemini-key.server");
      const result = await pingGeminiKey(data.api_key.trim());
      await recordAdminAuditServer({
        adminUserId: context.userId,
        action: "ai_config.gemini.test_key",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "success",
        metadata: { ok: result.ok },
      });
      return result;
    } catch (err) {
      await recordAdminAuditServer({
        adminUserId: context.userId,
        action: "ai_config.gemini.test_key",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "failed",
        metadata: { error: err instanceof Error ? err.message : "unknown_error" },
      }).catch(() => {});
      throw err;
    }
  });

/** Reports which key the scan engine is currently using. */
export const geminiKeyStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInput.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { requireAdminStepUp, recordAdminAuditServer } = await import("@/lib/admin-security.server");
    await requireAdminStepUp({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      action: "ai_config.gemini.status",
      resourceType: "ai_provider_config",
      resourceId: "gemini",
    });

    try {
      const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
      const { key, source } = await resolveGeminiKey();
      const configured = Boolean(key);
      await recordAdminAuditServer({
        adminUserId: context.userId,
        action: "ai_config.gemini.status",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "success",
        metadata: { source, configured },
      });
      return { source, configured };
    } catch (err) {
      await recordAdminAuditServer({
        adminUserId: context.userId,
        action: "ai_config.gemini.status",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "failed",
        metadata: { error: err instanceof Error ? err.message : "unknown_error" },
      }).catch(() => {});
      throw err;
    }
  });

/** Clears the server-side key cache so a newly saved key takes effect instantly. */
export const refreshGeminiKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInput.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { requireAdminStepUp, recordAdminAuditServer } = await import("@/lib/admin-security.server");
    await requireAdminStepUp({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      action: "ai_config.gemini.refresh",
      resourceType: "ai_provider_config",
      resourceId: "gemini",
    });

    try {
      const { invalidateGeminiKeyCache, resolveGeminiKey } = await import("@/lib/gemini-key.server");
      invalidateGeminiKeyCache();
      const { key, source } = await resolveGeminiKey();
      const configured = Boolean(key);
      await recordAdminAuditServer({
        adminUserId: context.userId,
        action: "ai_config.gemini.refresh",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "success",
        metadata: { source, configured },
      });
      return { source, configured };
    } catch (err) {
      await recordAdminAuditServer({
        adminUserId: context.userId,
        action: "ai_config.gemini.refresh",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "failed",
        metadata: { error: err instanceof Error ? err.message : "unknown_error" },
      }).catch(() => {});
      throw err;
    }
  });
