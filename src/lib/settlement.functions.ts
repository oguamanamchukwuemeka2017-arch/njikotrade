import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  OUTCOME_REPORT_ACTIONS,
  isFinalUserOutcome,
  isValidLegacyUploadObjectPath,
  isValidTradeProofObjectPath,
  type OutcomeReportAction,
} from "@/lib/trade-outcomes";

const SettleInput = z.object({
  tradeId: z.string().uuid(),
  result: z.enum(["WIN", "LOSS", "BE", "VOID"]),
  note: z.string().max(300).optional(),
  proof_path: z.string().max(300).optional(),
  image_base64: z.string().optional(),
  image_mime: z.string().max(60).optional(),
});

export const ReportTradeOutcomeInput = z.object({
  tradeId: z.string().uuid(),
  action: z.enum(OUTCOME_REPORT_ACTIONS),
  note: z.string().max(300).optional(),
  proof_path: z.string().max(300).optional(),
});

export type ReportTradeOutcomeResult =
  | {
      ok: true;
      trade_id: string;
      execution_state: "OPEN" | "IN_TRADE";
      status: string;
      user_outcome: "WIN" | "LOSS" | "BE" | "VOID" | null;
      outcome_provenance: "user_reported" | null;
      outcome_reported_at: string | null;
      settlement_verified: false;
    }
  | {
      ok: false;
      reason: string;
    };

export type ReportOutcomeDeps = {
  loadTradeOwnerAndState: (tradeId: string) => Promise<{
    id: string;
    user_id: string;
    status: string;
    settled_at: string | null;
    user_outcome?: string | null;
  } | null>;
  callReportOutcomeRpc: (args: {
    _trade_id: string;
    _user_id: string;
    _action: OutcomeReportAction;
    _proof_path: string | null;
    _note: string | null;
  }) => Promise<{ data: unknown; error: { message: string } | null }>;
};

const OUTCOME_ERROR_MESSAGES: Record<string, string> = {
  not_authenticated: "Sign in to report a trade outcome.",
  invalid_outcome_action: "Invalid trade outcome action.",
  trade_not_found: "Trade not found.",
  forbidden: "Only the trade creator can report its outcome.",
  already_settled: "An outcome has already been recorded for this trade.",
  invalid_state_transition: "This trade is already marked as in trade.",
  proof_not_allowed_for_execution_state:
    "Proof screenshots can only be attached when reporting a final outcome.",
  invalid_proof_path: "Proof screenshot must belong to your account and this exact trade.",
  proof_already_used: "This proof screenshot is already attached to another trade.",
};

function friendlyOutcomeError(raw: string): string {
  for (const [code, message] of Object.entries(OUTCOME_ERROR_MESSAGES)) {
    if (raw.includes(code)) return message;
  }
  return raw;
}

/**
 * Pure server core for reporting user execution state (`OPEN` | `IN_TRADE`) or
 * user-reported final outcomes (`WIN` | `LOSS` | `BE` | `VOID`).
 */
export async function reportTradeOutcomeWithDeps(
  userId: string,
  rawInput: unknown,
  deps: ReportOutcomeDeps,
): Promise<ReportTradeOutcomeResult> {
  const data = ReportTradeOutcomeInput.parse(rawInput);
  const trade = await deps.loadTradeOwnerAndState(data.tradeId);
  if (!trade) return { ok: false, reason: OUTCOME_ERROR_MESSAGES.trade_not_found };
  if (trade.user_id !== userId) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.forbidden };
  }
  if (
    trade.settled_at ||
    trade.user_outcome ||
    ["WIN", "LOSS", "BE", "VOID"].includes(trade.status)
  ) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.already_settled };
  }

  const trimmedProof = data.proof_path?.trim() || null;
  if (trimmedProof) {
    if (!isFinalUserOutcome(data.action)) {
      return {
        ok: false,
        reason: OUTCOME_ERROR_MESSAGES.proof_not_allowed_for_execution_state,
      };
    }
    if (!isValidTradeProofObjectPath(userId, data.tradeId, trimmedProof)) {
      return { ok: false, reason: OUTCOME_ERROR_MESSAGES.invalid_proof_path };
    }
  }

  const trimmedNote = data.note?.trim() || null;
  const { data: rpcData, error } = await deps.callReportOutcomeRpc({
    _trade_id: data.tradeId,
    _user_id: userId,
    _action: data.action,
    _proof_path: trimmedProof,
    _note: trimmedNote,
  });

  if (error) {
    return { ok: false, reason: friendlyOutcomeError(error.message) };
  }

  const payload = (rpcData ?? {}) as {
    trade_id?: string;
    execution_state?: "OPEN" | "IN_TRADE";
    status?: string;
    user_outcome?: "WIN" | "LOSS" | "BE" | "VOID" | null;
    outcome_provenance?: "user_reported" | null;
    outcome_reported_at?: string | null;
  };

  return {
    ok: true,
    trade_id: payload.trade_id ?? data.tradeId,
    execution_state:
      payload.execution_state ?? (data.action === "OPEN" ? "OPEN" : "IN_TRADE"),
    status: payload.status ?? data.action,
    user_outcome: payload.user_outcome ?? null,
    outcome_provenance: payload.outcome_provenance ?? null,
    outcome_reported_at: payload.outcome_reported_at ?? null,
    settlement_verified: false,
  };
}

/**
 * Authenticated user-reported outcome endpoint (per-trade lifecycle).
 * Keeps user-reported outcomes strictly separate from verified performance metrics.
 */
export const reportTradeOutcome = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => ReportTradeOutcomeInput.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return reportTradeOutcomeWithDeps(context.userId, data, {
      async loadTradeOwnerAndState(tradeId) {
        const { data: row, error } = await supabaseAdmin
          .from("trades")
          .select("id,user_id,status,settled_at,user_outcome")
          .eq("id", tradeId)
          .maybeSingle();
        if (error) throw error;
        return row;
      },
      async callReportOutcomeRpc(args) {
        return supabaseAdmin.rpc("report_trade_outcome", {
          _trade_id: args._trade_id,
          _user_id: args._user_id,
          _action: args._action,
          _proof_path: args._proof_path ?? undefined,
          _note: args._note ?? undefined,
        });
      },
    });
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

    const cleanProofPath = data.proof_path?.trim() || undefined;
    if (
      cleanProofPath &&
      !isValidTradeProofObjectPath(context.userId, data.tradeId, cleanProofPath) &&
      !isValidLegacyUploadObjectPath(context.userId, cleanProofPath)
    ) {
      return { ok: false as const, reason: "Invalid proof screenshot path." };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("settle_trade_verified", {
      _trade_id: data.tradeId,
      _user_id: context.userId,
      _result: data.result,
      _verified: verified,
      _proof_path: cleanProofPath,
      _note: data.note ?? undefined,
    });
    if (error) return { ok: false as const, reason: friendlyOutcomeError(error.message) };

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
