import { sendPushToUser } from "@/lib/push.server";

export type EngagementKind = "london_open" | "ny_open" | "inactive_nudge";

type Campaign = { kind: EngagementKind; title: string; body: string; url: string };

/** Copy for each scheduled campaign. Times below are WAT (UTC+1). */
export const CAMPAIGNS: Record<EngagementKind, Campaign> = {
  london_open: {
    kind: "london_open",
    title: "London Session is Live! 📊",
    body: "Scan your Gold (XAUUSD) & Forex charts now.",
    url: "/scan",
  },
  ny_open: {
    kind: "ny_open",
    title: "High volatility ahead! 🔥",
    body: "Check the community feed for verified winning setups.",
    url: "/",
  },
  inactive_nudge: {
    kind: "inactive_nudge",
    title: "Start trading smarter today! 💡",
    body: "Tap here to scan your next setup.",
    url: "/scan",
  },
};

/**
 * Maps the current UTC time onto a campaign window.
 * 08:00 WAT = 07:00 UTC (London open), 13:30 WAT = 12:30 UTC (New York open).
 * Windows are generous because the cron only needs to land inside them once;
 * the per-day dedupe log guarantees a single send per user.
 */
export function campaignForNow(now = new Date()): EngagementKind | null {
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (minutes >= 7 * 60 && minutes < 10 * 60) return "london_open";
  if (minutes >= 12 * 60 + 30 && minutes < 15 * 60) return "ny_open";
  if (minutes >= 17 * 60 && minutes < 20 * 60) return "inactive_nudge";
  return null;
}

const INACTIVE_MS = 24 * 60 * 60 * 1000;

/**
 * Sends one engagement campaign to every user with a registered push device.
 * Each user receives a given campaign at most once per UTC day.
 */
export async function runEngagementCampaign(kind: EngagementKind) {
  const campaign = CAMPAIGNS[kind];
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const { data: subs, error } = await supabaseAdmin
    .from("push_subscriptions")
    .select("user_id")
    .limit(5000);
  if (error) throw new Error(error.message);

  let userIds = Array.from(new Set((subs ?? []).map((s: { user_id: string }) => s.user_id)));
  if (!userIds.length) return { kind, targeted: 0, sent: 0 };

  // The inactive nudge only goes to people who haven't scanned in the last 24h.
  if (kind === "inactive_nudge") {
    const since = new Date(Date.now() - INACTIVE_MS).toISOString();
    const { data: active } = await supabaseAdmin
      .from("trades")
      .select("user_id")
      .gte("created_at", since)
      .limit(5000);
    const activeSet = new Set((active ?? []).map((t: { user_id: string }) => t.user_id));
    userIds = userIds.filter((id) => !activeSet.has(id));
  }

  const day = new Date().toISOString().slice(0, 10);
  let sent = 0;
  let targeted = 0;

  for (const userId of userIds) {
    // Insert-first dedupe: a conflict means this user already got today's push.
    const { data: claimed, error: claimErr } = await supabaseAdmin
      .from("engagement_push_log")
      .upsert({ user_id: userId, kind, day }, { onConflict: "user_id,kind,day", ignoreDuplicates: true })
      .select("id");
    if (claimErr || !claimed?.length) continue;

    targeted += 1;
    try {
      const res = await sendPushToUser(userId, {
        title: campaign.title,
        body: campaign.body,
        url: campaign.url,
        tag: `engagement-${kind}`,
      });
      sent += res.sent;
    } catch (err) {
      console.warn("[engagement] push failed", err instanceof Error ? err.message : err);
    }
  }

  return { kind, targeted, sent };
}
