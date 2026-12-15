/**
 * Server-side Native Push Device Registry, Sign-Out Cleanup, Channel Dedup & FCM v1 Readiness (C10).
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type NativePushPlatform = "android" | "ios" | "web";

export interface FcmReadinessStatus {
  fcmConfigured: boolean;
  missingSecrets: string[];
  note: string;
}

export function getFcmServerReadiness(): FcmReadinessStatus {
  const missing: string[] = [];
  if (!process.env.FIREBASE_PROJECT_ID?.trim()) missing.push("FIREBASE_PROJECT_ID");
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) missing.push("FIREBASE_SERVICE_ACCOUNT_JSON");
  return {
    fcmConfigured: missing.length === 0,
    missingSecrets: missing,
    note:
      missing.length === 0
        ? "Firebase Cloud Messaging v1 credentials present."
        : `FCM v1 live push dispatch requires setting ${missing.join(", ")} plus native @capacitor/push-notifications & google-services.json.`,
  };
}

export async function registerNativePushDeviceServer(input: {
  userId: string;
  platform: NativePushPlatform;
  deviceId: string;
  fcmToken: string;
  appVersion?: string | null;
}): Promise<{ ok: true; deviceId: string }> {
  const nowIso = new Date().toISOString();
  const cleanToken = input.fcmToken.trim();
  const cleanDevice = input.deviceId.trim();

  // Deactivate any stale user binding holding the same active FCM token (token rotation / account switch).
  await (supabaseAdmin as any)
    .from("native_push_devices")
    .update({
      is_active: false,
      invalidated_reason: "token_reassigned",
      updated_at: nowIso,
    })
    .eq("fcm_token", cleanToken)
    .neq("user_id", input.userId);

  const { error } = await (supabaseAdmin as any)
    .from("native_push_devices")
    .upsert(
      {
        user_id: input.userId,
        platform: input.platform,
        device_id: cleanDevice,
        fcm_token: cleanToken,
        app_version: input.appVersion?.trim() || null,
        is_active: true,
        signed_out_at: null,
        invalidated_reason: null,
        last_seen_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: "user_id,device_id" },
    );

  if (error) throw new Error(error.message);
  return { ok: true, deviceId: cleanDevice };
}

export async function deactivateNativePushDeviceServer(input: {
  userId: string;
  deviceId: string;
  reason?: string;
}): Promise<{ ok: true }> {
  const nowIso = new Date().toISOString();
  await (supabaseAdmin as any)
    .from("native_push_devices")
    .update({
      is_active: false,
      signed_out_at: nowIso,
      invalidated_reason: input.reason ?? "user_sign_out",
      updated_at: nowIso,
    })
    .eq("user_id", input.userId)
    .eq("device_id", input.deviceId.trim());

  return { ok: true };
}

export async function updateNativePushPreferencesServer(input: {
  userId: string;
  deviceId: string;
  notificationsEnabled: boolean;
  marketingPushEnabled: boolean;
}): Promise<{ ok: true }> {
  const { error } = await (supabaseAdmin as any)
    .from("native_push_devices")
    .update({
      notifications_enabled: input.notificationsEnabled,
      marketing_push_enabled: input.marketingPushEnabled,
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", input.userId)
    .eq("device_id", input.deviceId.trim());

  if (error) throw new Error(error.message);
  return { ok: true };
}

/**
 * Pure deduplication helper: when a user has active native FCM tokens and
 * also holds Web Push subscriptions, avoid sending duplicate mobile notifications
 * while preserving desktop/other web targets when desired.
 */
export function selectPreferredPushChannels<
  TWeb extends { id: string; user_agent?: string | null },
  TNative extends { id: string; platform: string; notifications_enabled: boolean },
>(input: {
  nativeDevices: readonly TNative[];
  webSubscriptions: readonly TWeb[];
}): {
  nativeTargets: TNative[];
  webTargets: TWeb[];
  suppressedMobileWebCount: number;
} {
  const nativeTargets = input.nativeDevices.filter((d) => d.notifications_enabled);
  if (nativeTargets.length === 0) {
    return {
      nativeTargets: [],
      webTargets: [...input.webSubscriptions],
      suppressedMobileWebCount: 0,
    };
  }
  const webTargets: TWeb[] = [];
  let suppressedMobileWebCount = 0;
  for (const w of input.webSubscriptions) {
    const isAndroidWebview = /android|wv/i.test(w.user_agent ?? "");
    if (isAndroidWebview) {
      suppressedMobileWebCount += 1;
    } else {
      webTargets.push(w);
    }
  }
  return { nativeTargets, webTargets, suppressedMobileWebCount };
}
