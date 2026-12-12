import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const SettleInput = z.object({
  tradeId: z.string().uuid(),
  result: z.enum(["WIN", "LOSS", "BE", "VOID"]),
  note: z.string().max(300).optional(),
  proof_path: z.string().max(300).optional(),
  image_base64: z.string().optional(),
  image_mime: z.string().max(60).optional(),
});

type Verdict = {
  verified: boolean;
  reason: string;
  detected_pair?: string | null;
  detected_direction?: string | null;
  detected_profit?: string | null;
};

/** Vision check: does this screenshot actually show a closed profit on this trade? */
async function verifyWinScreenshot(
  trade: { pair: string; direction: string | null; entry: number | null; tp: number | null; timeframe: string },
  image: { base64: string; mime: string },
): Promise<Verdict> {
  const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
  const { keys: geminiKeys } = await resolveGeminiKey();
  if (geminiKeys.length === 0) return { verified: false, reason: "Verification service unavailable — try again shortly." };

  const { geminiChat, GRADING_MODELS } = await import("@/lib/gemini-fetch.server");
  const call = await geminiChat(
    {
      messages: [
        {
          role: "system",
          content:
            "You verify trading profit screenshots (MT4/MT5/broker/exchange). Broker symbols may carry suffixes (EURUSDm, XAUUSD.a) — treat them as the same pair. Respond with STRICT JSON only: {\"verified\":boolean,\"reason\":string,\"detected_pair\":string|null,\"detected_direction\":string|null,\"detected_profit\":string|null}. Set verified=true ONLY if the screenshot clearly shows (a) the same instrument as the claimed trade, (b) the same direction when a direction is visible, and (c) a positive/profitable result for that position. If the image is unreadable, shows a loss, or shows a different instrument, set verified=false and explain briefly in reason.",
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "Claimed trade:\n" +
                JSON.stringify(trade, null, 2) +
                "\nVerify the attached screenshot against it.",
            },
            { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } },
          ],
        },
      ],
      response_format: { type: "json_object" },
    },
    { apiKey: geminiKeys, models: GRADING_MODELS, timeoutMs: 60_000, attemptsPerModel: 3 },
  );

  if (!call.ok) {
    if (call.status === 429) return { verified: false, reason: "Verification is busy right now — try again in a moment." };
    return { verified: false, reason: "Could not verify the screenshot — try a clearer image." };
  }

  const json = call.body as { choices?: { message?: { content?: string } }[] };
  const raw = (json.choices?.[0]?.message?.content ?? "")
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    const parsed = JSON.parse(raw) as Verdict;
    return {
      verified: !!parsed.verified,
      reason: parsed.reason || (parsed.verified ? "Verified" : "Screenshot did not match this trade."),
      detected_pair: parsed.detected_pair ?? null,
      detected_direction: parsed.detected_direction ?? null,
      detected_profit: parsed.detected_profit ?? null,
    };
  } catch {
    return { verified: false, reason: "Could not read the screenshot — upload a clearer profit screenshot." };
  }
}

/**
 * Creator-only settlement. Wins must pass screenshot verification before the
 * trade (and therefore the creator's stats) records a win.
 */
export const settleTrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => SettleInput.parse(input))
  .handler(async ({ data, context }) => {
    const { data: trade, error: tradeErr } = await context.supabase
      .from("trades")
      .select("id,user_id,pair,timeframe,direction,entry,tp,settled_at")
      .eq("id", data.tradeId)
      .maybeSingle();
    if (tradeErr) throw tradeErr;
    if (!trade) return { ok: false as const, reason: "Trade not found." };
    if (trade.user_id !== context.userId) return { ok: false as const, reason: "Only the creator can settle this trade." };
    if (trade.settled_at) return { ok: false as const, reason: "This trade is already settled." };

    let verified = false;
    if (data.result === "WIN") {
      if (!data.image_base64 || !data.image_mime) {
        return { ok: false as const, reason: "A profit screenshot is required to settle a win." };
      }
      const verdict = await verifyWinScreenshot(
        {
          pair: trade.pair,
          direction: trade.direction,
          entry: trade.entry,
          tp: trade.tp,
          timeframe: trade.timeframe,
        },
        { base64: data.image_base64, mime: data.image_mime },
      );
      if (!verdict.verified) return { ok: false as const, reason: verdict.reason };
      verified = true;
    }

    const { error } = await context.supabase.rpc("settle_trade", {
      _trade_id: data.tradeId,
      _result: data.result,
      _verified: verified,
      _proof_path: data.proof_path ?? undefined,
      _note: data.note ?? undefined,
    });
    if (error) return { ok: false as const, reason: error.message };

    try {
      const { cancelAutomaticRemindersForTrade } = await import("@/lib/scan-reminders.server");
      await cancelAutomaticRemindersForTrade({
        tradeId: data.tradeId,
        userId: context.userId,
        types: ["check_back", "setup_expiry"],
      });
    } catch {
      // Reminder cleanup must not fail settlement.
    }

    // Tell everyone holding this setup how it closed.
    void notifyHolders(data.tradeId, trade.pair, data.result, context.userId).catch(() => undefined);

    return { ok: true as const, result: data.result, verified };
  });

const LABEL: Record<string, string> = { WIN: "Win", LOSS: "Loss", BE: "Breakeven", VOID: "Void" };

async function notifyHolders(tradeId: string, pair: string, result: string, ownerId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { sendPushToUser } = await import("./push.server");

  const [{ data: unlocks }, { data: likes }, { data: owner }] = await Promise.all([
    supabaseAdmin.from("trade_unlocks").select("user_id").eq("trade_id", tradeId),
    supabaseAdmin.from("trade_likes").select("user_id").eq("trade_id", tradeId),
    supabaseAdmin.from("profiles").select("handle").eq("id", ownerId).maybeSingle(),
  ]);

  const ids = Array.from(
    new Set([...(unlocks ?? []), ...(likes ?? [])].map((r) => r.user_id as string)),
  ).filter((id) => id !== ownerId);
  if (!ids.length) return;

  const who = owner?.handle ? `@${owner.handle}` : "A trader";
  const title = `${pair} settled · ${LABEL[result] ?? result}`;
  const body = `${who} closed the ${pair} setup as ${LABEL[result] ?? result}. Review your own position.`;

  await supabaseAdmin.from("notifications").insert(
    ids.map((id) => ({
      user_id: id,
      actor_id: ownerId,
      type: "settlement",
      trade_id: tradeId,
      title,
      body,
      url: "/",
    })),
  );

  await Promise.all(
    ids.map((id) =>
      sendPushToUser(id, { title, body, url: "/", tag: `settle-${tradeId}` }).catch(() => undefined),
    ),
  );
}
