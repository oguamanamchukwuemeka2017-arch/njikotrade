import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";



const schema = z.object({
  fingerprint: z.string().min(16).max(128),
  legacyFingerprint: z.string().min(16).max(128).optional(),
  installId: z.string().min(16).max(128).optional(),
});

async function hashIp(ip: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`njiko:${ip}`));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Grants the one-time ad-funded onboarding allowance (3 Scalp scans, each paid
 * for by a rewarded ad). Replaces the old 160 CR welcome bonus for new signups;
 * accounts that already received credits keep them untouched. The database
 * enforces one allowance per device fingerprint.
 */
export const claimSignupBonus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => schema.parse(input))
  .handler(async ({ data, context }) => {
    const request = getRequest();
    const rawIp =
      request?.headers.get("cf-connecting-ip") ??
      request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      request?.headers.get("x-real-ip") ??
      "";
    const ipHash = rawIp ? await hashIp(rawIp) : null;

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: result, error } = await supabaseAdmin.rpc("claim_onboarding_allowance", {
      _user_id: context.userId,
      _fingerprint: data.fingerprint,
      _ip_hash: ipHash as unknown as string,
      _legacy_fingerprint: (data.legacyFingerprint ?? null) as unknown as string,
      _install_id: (data.installId ?? null) as unknown as string,
    });
    if (error) throw new Error(error.message);

    return (result ?? { granted: false, reason: "unknown" }) as {
      granted: boolean;
      reason?: string;
      allowed?: number;
    };
  });
