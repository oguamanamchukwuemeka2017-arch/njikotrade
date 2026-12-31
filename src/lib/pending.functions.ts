import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Unlock price a pending card takes on once it triggers into a live trade. */
export const LIVE_UNLOCK_COST = 50;

type TriggerVerdict = { verified: boolean; reason: string };

/**
 * Vision check: does this screenshot actually show an open position on this
 * pair, filled at (or extremely close to) the resting pending entry price?
 */
async function verifyTriggerScreenshot(
  trade: { pair: string; timeframe: string; order_type: string; pending_entry: number },
  image: { base64: string; mime: string },
): Promise<TriggerVerdict> {
  const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
  const { keys: geminiKeys } = await resolveGeminiKey();
  if (geminiKeys.length === 0)
    return { verified: false, reason: "Verification service unavailable — try again shortly." };

  const { geminiChat, GRADING_MODELS } = await import("@/lib/gemini-fetch.server");
  const call = await geminiChat(
    {
      messages: [
        {
          role: "system",
          content:
            'You verify trading platform screenshots (MT4/MT5/broker/exchange) that claim a resting pending order has been filled. Broker symbols may carry suffixes (EURUSDm, XAUUSD.a) — treat them as the same pair. Respond with STRICT JSON only: {"verified":boolean,"reason":string}. Set verified=true ONLY if the screenshot clearly shows an OPEN (live, running) position — not a pending/limit/stop order still waiting — on the same instrument, in the same direction implied by the order type, with an open/entry price that matches the claimed entry within roughly 0.3%. If the image is unreadable, still shows a pending order, shows a different instrument, or shows a clearly different fill price, set verified=false and explain briefly in reason.',
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "Claimed trigger:\n" +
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
    if (call.status === 429)
      return { verified: false, reason: "Verification is busy right now — try again in a moment." };
    return { verified: false, reason: "Could not verify the screenshot — try a clearer image." };
  }

  const json = call.body as { choices?: { message?: { content?: string } }[] };
  const raw = (json.choices?.[0]?.message?.content ?? "")
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    const parsed = JSON.parse(raw) as TriggerVerdict;
    return {
      verified: !!parsed.verified,
      reason: parsed.reason || (parsed.verified ? "Verified fill" : "Screenshot did not match this setup."),
    };
  } catch {
    return { verified: false, reason: "Could not read the screenshot — upload a clearer one." };
  }
}

/**
 * Creator-only: price reached the resting entry, so the posted pending card
 * becomes a normal live trade post (levels promoted, live unlock pricing).
 * Viewers already paid to unlock this card, so the transition is only marked
 * as verified when a platform screenshot proves the fill; a creator may still
 * self-report, but the card then says so publicly.
 */
export const markPendingTriggered = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        trade_id: z.string().uuid(),
        image_base64: z.string().optional(),
        image_mime: z.string().max(60).optional(),
        proof_path: z.string().max(300).optional(),
        self_reported: z.boolean().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { data: trade, error: readErr } = await context.supabase
      .from("trades")
      .select("id,pair,timeframe,pending_order_type,pending_entry,pending_sl,pending_tp,entry")
      .eq("id", data.trade_id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!trade) throw new Error("trade_not_found");
    if (!trade.pending_order_type || trade.pending_entry == null) throw new Error("not_pending");

    let verified = false;
    let note = "Self-reported by the creator — no fill screenshot provided.";
    if (data.image_base64 && data.image_mime) {
      const verdict = await verifyTriggerScreenshot(
        {
          pair: trade.pair,
          timeframe: trade.timeframe,
          order_type: trade.pending_order_type,
          pending_entry: Number(trade.pending_entry),
        },
        { base64: data.image_base64, mime: data.image_mime },
      );
      if (!verdict.verified) return { ok: false as const, verified: false, reason: verdict.reason };
      verified = true;
      note = verdict.reason;
    } else if (!data.self_reported) {
      return {
        ok: false as const,
        verified: false,
        reason: "Upload a screenshot of the filled position, or confirm this as self-reported.",
      };
    }

    const nowIso = new Date().toISOString();
    const { error } = await context.supabase
      .from("trades")
      .update({
        entry: trade.pending_entry,
        sl: trade.pending_sl,
        tp: trade.pending_tp,
        pending_order_type: null,
        unlock_cost: LIVE_UNLOCK_COST,
        execution_state: "IN_TRADE",
        execution_updated_at: nowIso,
        trigger_verified: verified,
        trigger_proof_path: verified ? (data.proof_path ?? null) : null,
        trigger_note: note,
        triggered_at: nowIso,
      })
      .eq("id", data.trade_id)
      .eq("user_id", context.userId);
    if (error) throw error;
    try {
      const { cancelAutomaticRemindersForTrade } = await import("@/lib/scan-reminders.server");
      await cancelAutomaticRemindersForTrade({
        tradeId: data.trade_id,
        userId: context.userId,
        types: ["setup_expiry"],
      });
    } catch {
      // Reminder cleanup must not fail trigger verification.
    }
    return { ok: true as const, verified };
  });