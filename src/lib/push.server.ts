import { buildPushPayload, type PushSubscription } from "@block65/webcrypto-web-push";

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  requireInteraction?: boolean;
};

type SubscriptionRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

function vapid() {
  const publicKey = process.env["VAPID_PUBLIC_KEY"];
  const privateKey = process.env["VAPID_PRIVATE_KEY"];
  const subject = process.env["VAPID_SUBJECT"] || "mailto:support@njikotrade.com";
  if (!publicKey || !privateKey) throw new Error("push_not_configured");
  return { subject, publicKey, privateKey };
}

/** Sends one payload to a single stored subscription. */
async function sendToSubscription(row: SubscriptionRow, payload: PushPayload) {
  const subscription: PushSubscription = {
    endpoint: row.endpoint,
    expirationTime: null,
    keys: { p256dh: row.p256dh, auth: row.auth },
  };

  const request = await buildPushPayload(
    { data: payload as unknown as Record<string, string>, options: { ttl: 3600, urgency: "high" } },
    subscription,
    vapid(),
  );

  const res = await fetch(row.endpoint, request as unknown as RequestInit);
  return { ok: res.ok, status: res.status };
}

/**
 * Fan-out a notification to every device a user registered.
 * Dead endpoints (404/410) are pruned so we stop retrying them.
 */
export async function sendPushToUser(userId: string, payload: PushPayload) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: subs } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId);

  if (!subs?.length) return { sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;
  const dead: string[] = [];

  await Promise.all(
    (subs as SubscriptionRow[]).map(async (row) => {
      try {
        const res = await sendToSubscription(row, payload);
        if (res.ok) {
          sent += 1;
        } else {
          failed += 1;
          if (res.status === 404 || res.status === 410) dead.push(row.id);
          else console.warn(`[push] endpoint responded ${res.status}`);
        }
      } catch (err) {
        failed += 1;
        console.warn("[push] send failed", err instanceof Error ? err.message : err);
      }
    }),
  );

  if (dead.length) {
    await supabaseAdmin.from("push_subscriptions").delete().in("id", dead);
  }

  return { sent, failed };
}
