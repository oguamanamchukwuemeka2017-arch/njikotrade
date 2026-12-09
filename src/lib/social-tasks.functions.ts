import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const fpSchema = z.object({
  fingerprint: z.string().min(16).max(128),
  legacyFingerprint: z.string().min(16).max(128).optional(),
});

const selfReportSchema = fpSchema.extend({
  platform: z.enum(["instagram", "twitter", "tiktok"]),
});

export type ClaimResult = {
  granted: boolean;
  reason?: string;
  amount?: number;
  balance?: number;
};

/**
 * Self-reported follow claim (Instagram / X / TikTok). The database enforces
 * one claim per account AND one claim per physical device, ever.
 */
export const claimSocialTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => selfReportSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: result, error } = await context.supabase.rpc("claim_social_task", {
      _platform: data.platform,
      _fingerprint: data.fingerprint,
      _legacy_fingerprint: (data.legacyFingerprint ?? null) as unknown as string,
    });
    if (error) throw new Error(error.message);
    return (result ?? { granted: false, reason: "unknown" }) as ClaimResult;
  });

/**
 * Builds the Google OAuth consent URL for the YouTube subscription check.
 * The state token is HMAC-signed server-side and carries the user id plus the
 * device fingerprint, so the callback cannot be forged or replayed.
 */
export const startYoutubeVerification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => fpSchema.parse(input))
  .handler(async ({ data, context }) => {
    const clientId = process.env["GOOGLE_OAUTH_CLIENT_ID"];
    if (!clientId) throw new Error("YouTube verification is not configured yet.");

    const { data: link } = await context.supabase
      .from("social_links")
      .select("channel_id")
      .eq("platform", "youtube")
      .maybeSingle();
    if (!link?.channel_id) throw new Error("The YouTube channel is not configured yet.");

    const origin = new URL(getRequest()!.url).origin;
    const { encodeState } = await import("@/lib/social-state.server");
    const state = await encodeState({
      uid: context.userId,
      fp: data.fingerprint,
      legacy: data.legacyFingerprint,
      exp: Date.now() + 10 * 60 * 1000,
    });

    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", `${origin}/api/public/social/youtube-callback`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "https://www.googleapis.com/auth/youtube.readonly");
    url.searchParams.set("access_type", "online");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", state);
    return { url: url.toString() };
  });
