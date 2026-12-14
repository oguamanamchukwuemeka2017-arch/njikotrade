import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type {
  GeminiConfigSummary,
  PaymentProviderId,
  PaymentProviderSaveInput,
  PaymentProviderSummary,
} from "@/lib/admin-credentials.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const ProviderEnum = z.enum(["korapay", "paystack", "blockbee", "crypto"]);

const StepUpOnlyInput = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const PaymentSummaryInput = StepUpOnlyInput.extend({
  provider: ProviderEnum,
});

const PaymentSaveInput = StepUpOnlyInput.extend({
  provider: ProviderEnum,
  live: z.boolean().optional(),
  publicKey: z.string().max(300).nullable().optional(),
  publicKeyTest: z.string().max(300).nullable().optional(),
  publicKeyLive: z.string().max(300).nullable().optional(),
  webhookUrl: z.string().max(500).nullable().optional(),
  secretKeyTest: z.string().max(500).optional(),
  clearSecretKeyTest: z.boolean().optional(),
  secretKeyLive: z.string().max(500).optional(),
  clearSecretKeyLive: z.boolean().optional(),
  ipnSecretTest: z.string().max(500).optional(),
  clearIpnSecretTest: z.boolean().optional(),
  ipnSecretLive: z.string().max(500).optional(),
  clearIpnSecretLive: z.boolean().optional(),
});

const GeminiSaveInput = StepUpOnlyInput.extend({
  apiKey: z.string().max(400).optional(),
  remove: z.boolean().optional(),
});

/** Masked Gemini configuration status for authenticated admins only (never returns raw key). */
export const getGeminiConfigSummary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpOnlyInput.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getGeminiConfigSummaryServer } = await import("@/lib/admin-credentials.server");
    return getGeminiConfigSummaryServer(context.userId, undefined, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

/** Write-only replacement or explicit removal of the admin Gemini API key. */
export const saveGeminiKeyConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GeminiSaveInput.parse(d))
  .handler(async ({ data, context }) => {
    const { saveGeminiKeyConfigServer } = await import("@/lib/admin-credentials.server");
    const { stepUpToken, ...payload } = data;
    return saveGeminiKeyConfigServer(context.userId, payload, undefined, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

/** Tests the currently configured server Gemini key without returning it to the browser. */
export const testSavedGeminiKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpOnlyInput.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { testSavedGeminiKeyServer } = await import("@/lib/admin-credentials.server");
    return testSavedGeminiKeyServer(context.userId, undefined, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

/** Masked payment provider configuration summary for authenticated admins only. */
export const getPaymentProviderSummary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PaymentSummaryInput.parse(d))
  .handler(async ({ data, context }) => {
    const { getPaymentProviderSummaryServer } = await import("@/lib/admin-credentials.server");
    return getPaymentProviderSummaryServer(context.userId, data.provider, undefined, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

/** Write-only update for payment provider credentials and non-secret configuration. */
export const savePaymentProviderConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PaymentSaveInput.parse(d))
  .handler(async ({ data, context }) => {
    const { savePaymentProviderConfigServer } = await import("@/lib/admin-credentials.server");
    const { stepUpToken, ...payload } = data;
    return savePaymentProviderConfigServer(context.userId, payload, undefined, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });
