import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const registerNativePushDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        platform: z.enum(["android", "ios", "web"]),
        deviceId: z.string().min(2).max(160),
        fcmToken: z.string().min(10).max(1024),
        appVersion: z.string().max(40).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { registerNativePushDeviceServer } = await import("@/lib/native-push.server");
    return registerNativePushDeviceServer({
      userId: context.userId,
      platform: data.platform,
      deviceId: data.deviceId,
      fcmToken: data.fcmToken,
      appVersion: data.appVersion,
    });
  });

export const deactivateNativePushDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ deviceId: z.string().min(2).max(160) }).parse(d))
  .handler(async ({ data, context }) => {
    const { deactivateNativePushDeviceServer } = await import("@/lib/native-push.server");
    return deactivateNativePushDeviceServer({
      userId: context.userId,
      deviceId: data.deviceId,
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
