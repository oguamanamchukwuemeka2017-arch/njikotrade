import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const GEMINI_KEY_ERROR = "Invalid Gemini API key format — keys must start with AIzaSy.";

const KeyInput = z.object({
  api_key: z
    .string()
    .trim()
    .min(10)
    .max(400)
    .refine((v) => v.startsWith("AIzaSy"), { message: GEMINI_KEY_ERROR }),
});

async function assertAdmin(context: any) {
  const { data, error } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden");
}

/** Validates a Gemini key without saving it. */
export const testGeminiKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => KeyInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { pingGeminiKey } = await import("@/lib/gemini-key.server");
    return pingGeminiKey(data.api_key.trim());
  });

/** Reports which key the scan engine is currently using. */
export const geminiKeyStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
    const { key, source } = await resolveGeminiKey();
    return { source, configured: Boolean(key) };
  });

/** Clears the server-side key cache so a newly saved key takes effect instantly. */
export const refreshGeminiKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { invalidateGeminiKeyCache, resolveGeminiKey } = await import("@/lib/gemini-key.server");
    invalidateGeminiKeyCache();
    const { key, source } = await resolveGeminiKey();
    return { source, configured: Boolean(key) };
  });
