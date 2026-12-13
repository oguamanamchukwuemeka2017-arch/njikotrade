import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  p256dh: z.string().min(10).max(500),
  auth: z.string().min(4).max(500),
  userAgent: z.string().max(400).optional(),
});

/** Public VAPID key the browser needs to create a subscription. */
export const getPushPublicKey = createServerFn({ method: "GET" }).handler(async () => {
  return { publicKey: process.env["VAPID_PUBLIC_KEY"] ?? null };
});

export const savePushSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => subscriptionSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("push_subscriptions").upsert(
      {
        user_id: context.userId,
        endpoint: data.endpoint,
        p256dh: data.p256dh,
        auth: data.auth,
        user_agent: data.userAgent ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "endpoint" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const removePushSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ endpoint: z.string().max(2000) }).parse(input))
  .handler(async ({ data, context }) => {
    await context.supabase.from("push_subscriptions").delete().eq("endpoint", data.endpoint);
    return { ok: true };
  });

export const PushHealthInput = z.object({
  endpoint: z.string().max(2000).nullable().optional(),
});

export type PushSubscriptionHealth = {
  pushConfigured: boolean;
  currentDeviceActive: boolean;
  totalUserDevices: number;
};

export async function getPushSubscriptionHealthWithDeps(
  userId: string,
  rawInput: unknown,
  deps: {
    isConfigured: () => boolean;
    loadUserSubscriptions: (userId: string) => Promise<Array<{ id: string; endpoint: string }>>;
  },
): Promise<PushSubscriptionHealth> {
  const { endpoint } = PushHealthInput.parse(rawInput ?? {});
  const pushConfigured = deps.isConfigured();
  const rows = await deps.loadUserSubscriptions(userId);
  const cleanEndpoint = endpoint?.trim() || null;
  return {
    pushConfigured,
    currentDeviceActive: Boolean(cleanEndpoint && rows.some((r) => r.endpoint === cleanEndpoint)),
    totalUserDevices: rows.length,
  };
}

/** Reports push configuration and whether this exact browser endpoint is currently registered. */
export const getPushSubscriptionHealth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => PushHealthInput.parse(input ?? {}))
  .handler(async ({ data, context }) => {
    const { isPushConfigured } = await import("./push.server");
    return getPushSubscriptionHealthWithDeps(context.userId, data, {
      isConfigured: isPushConfigured,
      async loadUserSubscriptions(userId) {
        const { data: rows, error } = await context.supabase
          .from("push_subscriptions")
          .select("id, endpoint")
          .eq("user_id", userId);
        if (error) throw new Error(error.message);
        return (rows ?? []) as Array<{ id: string; endpoint: string }>;
      },
    });
  });

/** Fires a test notification to the caller's own devices. */
export const sendTestPush = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { sendPushToUser } = await import("./push.server");
    try {
      return await sendPushToUser(context.userId, {
        title: "NjikoTrade",
        body: "Push notifications are live on this device.",
        url: "/scan",
        tag: "njiko-test",
      });
    } catch (err) {
      if (err instanceof Error && err.message === "push_not_configured") {
        return {
          sent: 0,
          failed: 0,
          permanentFailed: 0,
          transientFailed: 0,
          authFailed: 0,
          payloadRejected: 0,
          gonePruned: 0,
          configError: "push_not_configured",
        };
      }
      throw err;
    }
  });
