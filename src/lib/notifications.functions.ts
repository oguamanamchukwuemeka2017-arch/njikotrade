import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const schema = z.object({
  tradeId: z.string().uuid(),
  kind: z.enum(["like", "comment"]),
  preview: z.string().max(200).optional(),
});

/**
 * Records an in-app notification for the trade owner and pushes it to their
 * devices. Never notifies you about your own activity, and never throws into
 * the UI — a failed notification must not fail the like/comment itself.
 */
export const notifyTradeInteraction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => schema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: trade } = await supabaseAdmin
      .from("trades")
      .select("id, user_id, pair")
      .eq("id", data.tradeId)
      .maybeSingle();
    if (!trade || !trade.user_id || trade.user_id === context.userId) return { ok: false as const };

    const { data: actor } = await supabaseAdmin
      .from("profiles")
      .select("handle")
      .eq("id", context.userId)
      .maybeSingle();

    const who = actor?.handle ? `@${actor.handle}` : "Someone";
    const title =
      data.kind === "like"
        ? `${who} liked your ${trade.pair} setup`
        : `${who} commented on your ${trade.pair} setup`;
    const body =
      data.kind === "comment" && data.preview?.trim()
        ? data.preview.trim().slice(0, 160)
        : "Tap to open the discussion on NjikoTrade.";

    await supabaseAdmin.from("notifications").insert({
      user_id: trade.user_id,
      actor_id: context.userId,
      type: data.kind,
      trade_id: trade.id,
      title,
      body,
      url: "/",
    });

    const { sendPushToUser } = await import("./push.server");
    await sendPushToUser(trade.user_id, {
      title,
      body,
      url: "/",
      tag: `${data.kind}-${trade.id}`,
    }).catch(() => undefined);

    return { ok: true as const };
  });
