import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { clampManualUnlockCost, manualSignalEligibility, riskReward } from "@/lib/creator-tier";

const ManualSignalInput = z.object({
  market: z.string().min(1).max(40),
  pair: z.string().min(1).max(40),
  timeframe: z.string().min(1).max(20),
  trade_type: z.enum(["Single", "Scalp", "Swing", "Position"]),
  direction: z.enum(["BUY", "SELL"]),
  entry: z.number().finite().positive(),
  sl: z.number().finite().positive(),
  tp: z.number().finite().positive(),
  lot_size: z.number().finite().nonnegative().max(1000).nullable().optional(),
  unlock_cost: z.number().int().min(1).max(500),
  entry_window_minutes: z.union([z.literal(2), z.literal(5), z.literal(10), z.literal(15)]).default(5),
  note: z.string().max(400).optional(),
  image_base64: z.string().optional(),
  image_mime: z.string().max(60).optional(),
  image_path: z.string().max(300).nullable().optional(),
});

type Grade = {
  gates?: Record<string, { passed?: boolean; detail?: string }> | null;
  gates_passed?: number | null;
  confidence_pct?: number | null;
  risk_assessment?: string | null;
  overall_rationale?: string | null;
};

/**
 * Independent NjikoAI read on a creator's own call. Informational only — a
 * weak grade never blocks the post, it is published alongside it.
 */
async function gradeManualSignal(
  signal: Record<string, unknown>,
  image?: { base64: string; mime: string },
): Promise<Grade> {
  const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
  const { keys } = await resolveGeminiKey();
  if (keys.length === 0) return {};

  const { geminiChat, GRADING_MODELS } = await import("@/lib/gemini-fetch.server");
  const system =
    "You are NjikoAI grading a HUMAN trader's own manual trade call. You never approve or reject the trade — you only report an honest, independent read. " +
    "Score the five NjikoTrade gates: trend_ema_sync, liquidity_sweep, candle_displacement, premium_discount, correlation_sync. " +
    "Gates are BIAS-RELATIVE: bearish alignment qualifies a SELL exactly as bullish alignment qualifies a BUY. correlation_sync defaults to passed=true when no correlated-asset data is supplied. " +
    "If NO chart image is attached, you cannot verify chart structure: set trend_ema_sync, liquidity_sweep, candle_displacement and premium_discount to passed=false with detail 'no chart supplied — unverified', and judge confidence from the level geometry and reward:risk alone. " +
    'Respond with STRICT JSON only: {"gates":{"trend_ema_sync":{"passed":boolean,"detail":string},"liquidity_sweep":{...},"candle_displacement":{...},"premium_discount":{...},"correlation_sync":{...}},"gates_passed":number,"confidence_pct":number,"risk_assessment":string,"overall_rationale":string}.';

  const content: unknown[] = [
    { type: "text", text: "Creator's manual call:\n" + JSON.stringify(signal, null, 2) },
  ];
  if (image)
    content.push({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } });

  const call = await geminiChat(
    {
      messages: [
        { role: "system", content: system },
        { role: "user", content: content as never },
      ],
      response_format: { type: "json_object" },
    },
    { apiKey: keys, models: GRADING_MODELS, timeoutMs: 60_000, attemptsPerModel: 2 },
  );
  if (!call.ok) return {};

  const body = call.body as { choices?: { message?: { content?: string } }[] };
  const raw = (body.choices?.[0]?.message?.content ?? "")
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    const parsed = JSON.parse(raw) as Grade;
    const gates = parsed.gates ?? null;
    const counted =
      gates && typeof gates === "object"
        ? Object.values(gates).filter((g) => g?.passed === true).length
        : null;
    return { ...parsed, gates, gates_passed: counted };
  } catch {
    return {};
  }
}

/**
 * Creator-only: publish a manual (non-AI) trade call to the feed. Gated to
 * creators who already clear the monetization bar; price is clamped to the
 * creator's tier cap server-side.
 */
export const createManualSignal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => data)
  .handler(async ({ data: rawData, context }) => {
    // Validate inside the handler so failures return a readable reason instead
    // of a thrown ZodError that loses its message across the wire.
    const parsed = ManualSignalInput.safeParse(rawData);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const field = first?.path.join(".") || "input";
      return { ok: false as const, reason: `Invalid ${field}: ${first?.message ?? "bad value"}` };
    }
    const data = parsed.data;

    try {
    const { data: profile, error: profErr } = await context.supabase
      .from("profiles")
      .select("followers_count,settled_trades,win_rate,creator_access_granted")
      .eq("id", context.userId)
      .maybeSingle();
    if (profErr) return { ok: false as const, reason: `Could not load your profile (${profErr.message})` };
    if (!profile) return { ok: false as const, reason: "Profile not found — sign out and back in." };

    const eligibility = manualSignalEligibility(profile);
    if (!eligibility.eligible)
      return { ok: false as const, reason: `Not eligible yet — you still need ${eligibility.missing.join(", ")}.` };

    // Resolution deadline: the entry window plus an admin-configurable grace
    // period, after which an unsettled call is auto-flagged Unresolved.
    const { data: settings } = await context.supabase
      .from("platform_settings")
      .select("resolution_deadline_hours")
      .eq("id", true)
      .maybeSingle();
    const graceHours = Number(settings?.resolution_deadline_hours ?? 24) || 24;
    const resolutionDeadline = new Date(
      Date.now() + data.entry_window_minutes * 60_000 + graceHours * 3_600_000,
    ).toISOString();

    const unlockCost = clampManualUnlockCost(data.unlock_cost, profile);
    const rr = riskReward(data.entry, data.sl, data.tp);
    const { normalizePair } = await import("@/lib/scan-shared");
    const pair = normalizePair(data.pair) || data.pair.trim().toUpperCase();

    const grade = await gradeManualSignal(
      {
        pair,
        timeframe: data.timeframe,
        trade_type: data.trade_type,
        direction: data.direction,
        entry: data.entry,
        stop_loss: data.sl,
        take_profit: data.tp,
        reward_risk: rr,
        creator_note: data.note ?? null,
        chart_attached: !!data.image_base64,
      },
      data.image_base64 && data.image_mime
        ? { base64: data.image_base64, mime: data.image_mime }
        : undefined,
    );

    const gatesPassed = typeof grade.gates_passed === "number" ? grade.gates_passed : null;
    const confidence =
      typeof grade.confidence_pct === "number"
        ? Math.max(0, Math.min(100, Math.round(grade.confidence_pct)))
        : null;

    const { data: inserted, error } = await context.supabase
      .from("trades")
      .insert({
        user_id: context.userId,
        source: "manual",
        market: data.market,
        pair,
        timeframe: data.timeframe,
        trade_type: data.trade_type,
        status: "PENDING",
        shared: true,
        unlock_cost: unlockCost,
        entry: data.entry,
        sl: data.sl,
        tp: data.tp,
        pending_lot_size: data.lot_size ?? null,
        direction: data.direction === "SELL" ? "short" : "long",
        score: confidence,
        gates: (grade.gates ?? null) as never,
        gates_passed: gatesPassed,
        confidence_pct: confidence,
        trade_bias: data.direction,
        risk_reward_ratio: rr,
        risk_assessment: grade.risk_assessment ?? null,
        overall_rationale: grade.overall_rationale ?? null,
        manual_note: data.note ?? null,
        image_url: data.image_path ?? null,
        entry_window_minutes: data.entry_window_minutes,
        resolution_deadline_at: resolutionDeadline,
      })
      .select("id")
      .single();
    if (error)
      return {
        ok: false as const,
        reason: `Save failed: ${error.message}${error.hint ? ` (${error.hint})` : ""}`,
      };

    try {
      const { notifyFollowersOfNewTrade } = await import("@/lib/follower-alerts.server");
      await notifyFollowersOfNewTrade(context.userId, inserted.id as string);
    } catch {
      // A failed fan-out must never fail the post.
    }

    return {
      ok: true as const,
      trade_id: inserted.id as string,
      unlock_cost: unlockCost,
      gates_passed: gatesPassed,
      risk_reward_ratio: rr,
      confidence_pct: confidence,
      entry_window_minutes: data.entry_window_minutes,
      resolution_deadline_at: resolutionDeadline,
    };
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : typeof (e as { message?: unknown })?.message === "string"
            ? (e as { message: string }).message
            : "Unexpected server error while posting the signal.";
      return { ok: false as const, reason: msg };
    }
  });