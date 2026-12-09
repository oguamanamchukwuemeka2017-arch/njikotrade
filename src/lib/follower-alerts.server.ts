import { expiryWindowMinutes } from "./expiry";

/**
 * Fans a "new setup" alert out to a creator's followers the moment a trade is
 * shared, so they can act inside the entry-validity window.
 */
export async function notifyFollowersOfNewTrade(creatorId: string, tradeId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const { data: trade } = await supabaseAdmin
    .from("trades")
    .select("id, pair, timeframe, trade_type, direction")
    .eq("id", tradeId)
    .maybeSingle();
  if (!trade) return;

  const { data: creator } = await supabaseAdmin
    .from("profiles")
    .select("handle")
    .eq("id", creatorId)
    .maybeSingle();

  const { data: followers } = await supabaseAdmin
    .from("follows")
    .select("follower_id")
    .eq("following_id", creatorId);
  const ids = Array.from(new Set((followers ?? []).map((f) => f.follower_id))).filter(
    (id) => id && id !== creatorId,
  );
  if (ids.length === 0) return;

  const mins = expiryWindowMinutes(trade.trade_type, trade.timeframe);
  const window = mins >= 60 ? `${Math.round(mins / 60)} hr` : `${mins} min`;
  const dir = (trade.direction || "").trim().toUpperCase().startsWith("S") ? "SELL" : "BUY";
  const who = creator?.handle ? `@${creator.handle}` : "A trader you follow";
  const title = `${who} posted ${dir} ${trade.pair}`;
  const body = `${trade.timeframe} setup · entry open for ${window} — act inside the window.`;

  await supabaseAdmin.from("notifications").insert(
    ids.map((user_id) => ({
      user_id,
      actor_id: creatorId,
      type: "new_trade",
      trade_id: trade.id,
      title,
      body,
      url: "/",
    })),
  );

  const { sendPushToUser } = await import("./push.server");
  await Promise.all(
    ids.map((id) =>
      sendPushToUser(id, { title, body, url: "/", tag: `new-trade-${trade.id}` }).catch(
        () => undefined,
      ),
    ),
  );
}