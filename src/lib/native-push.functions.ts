import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractVerifiedSessionId(claims: unknown): string {
  const raw =
    claims && typeof claims === "object" && "session_id" in claims
      ? (claims as { session_id?: unknown }).session_id
      : undefined;
  if (typeof raw !== "string" || !UUID_RE.test(raw.trim())) {
    throw new Error("Unauthorized: Missing active session identifier");
  }
  return raw.trim();
}

export const registerNativePushDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        platform: z.enum(["android", "ios", "web"]),
        deviceId: z.string().min(2).max(160),
        fcmToken: z.string().min(10).max(1024),
        appVersion: z.string().max(40).nullable().optional(),
        attemptSeq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const sessionId = extractVerifiedSessionId(context.claims);
    const { registerNativePushDeviceServer } = await import("@/lib/native-push.server");
    return registerNativePushDeviceServer({
      userId: context.userId,
      sessionId,
      platform: data.platform,
      deviceId: data.deviceId,
      fcmToken: data.fcmToken,
      appVersion: data.appVersion,
      attemptSeq: data.attemptSeq,
    });
  });

export const deactivateNativePushDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        deviceId: z.string().min(2).max(160),
        reason: z.enum(["user_sign_out", "account_switch", "client_timeout"]).optional(),
        attemptSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const sessionId = extractVerifiedSessionId(context.claims);
    const { deactivateNativePushDeviceServer } = await import("@/lib/native-push.server");
    return deactivateNativePushDeviceServer({
      userId: context.userId,
      sessionId,
      deviceId: data.deviceId,
      reason: data.reason,
      attemptSeq: data.attemptSeq,
    });
  });

export const updateNativePushPreferences = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        deviceId: z.string().min(2).max(160),
        notificationsEnabled: z.boolean(),
        marketingPushEnabled: z.boolean(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { updateNativePushPreferencesServer } = await import("@/lib/native-push.server");
    return updateNativePushPreferencesServer({
      userId: context.userId,
      deviceId: data.deviceId,
      notificationsEnabled: data.notificationsEnabled,
      marketingPushEnabled: data.marketingPushEnabled,
    });
  });
