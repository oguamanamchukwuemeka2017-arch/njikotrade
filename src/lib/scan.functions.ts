import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AnalyzeInput } from "@/lib/scan-schemas";
import { isActionableBias, MANAGEMENT_CONTINUATION_FEE, MANAGEMENT_SCAN_FEE, normalizePair, TRADE_TYPE_COSTS } from "@/lib/scan-shared";
import { evaluateScanEntitlement } from "@/lib/scan-entitlement";
import {
  isOpenPositionAdvisoryResult,
  parseChartPositionExtraction,
  reverifyChartPositionDetection,
  type ChartPositionDetectionResult,
} from "@/lib/open-position-detection";
import { tryParseJson } from "@/lib/json-utils";
import { matchesIdempotentScanInput, selectReusableRecentJob } from "@/lib/scan-lifecycle";

const JobIdInput = z.object({ job_id: z.string().uuid() });

/**
 * Last live/pending call on a pair that the user has not yet told us the
 * outcome of. Drives the "what happened with your last EURUSD call?" prompt.
 */
export const getPriorCallForPair = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ pair: z.string().min(1).max(40) }).parse(data))
  .handler(async ({ data, context }) => {
    const pair = normalizePair(data.pair) || data.pair.trim().toUpperCase();
    const { data: row, error } = await context.supabase
      .from("scan_outcomes")
      .select("trade_id,pair,verdict_kind,trade_bias,scanned_at")
      .eq("user_id", context.userId)
      .eq("pair", pair)
      .eq("outcome", "pending")
      .in("verdict_kind", ["live", "pending", "binary"])
      .order("scanned_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return row ?? null;
  });

/** Stores the user's answer so the next scan on that pair can pass it to the AI. */
export const recordPriorOutcome = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        trade_id: z.string().uuid(),
        outcome: z.enum(["Win", "Loss", "Breakeven", "Didn't take it"]),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("scan_outcomes")
      .update({ outcome: data.outcome, manual: true, evaluated_at: new Date().toISOString() })
      .eq("trade_id", data.trade_id)
      .eq("user_id", context.userId);
    if (error) throw error;
    return { ok: true };
  });

const ClientRequestFields = {
  client_request_id: z.string().min(8).max(100).optional(),
  expected_cost: z.number().int().min(1).max(500).optional(),
};

/** Synchronous grading path (used when the chart could not be persisted to storage). */
export const analyzeChart = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    AnalyzeInput.extend(ClientRequestFields).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { runAnalysis } = await import("@/lib/scan-engine.server");
    const { client_request_id: clientRequestId, ...scanInput } = data;
    return runAnalysis(scanInput, {
      supabase: context.supabase,
      userId: context.userId,
      clientRequestId: clientRequestId?.trim() || null,
    });
  });

export type ManagementContinuationEligibility = {
  eligible: boolean;
  fee: number;
  standard_fee: number;
  credit_applied: number;
  combined_total_fee: number;
  source_charge_id: string | null;
  source_trade_id: string | null;
  expires_at: string | null;
};

const DEFAULT_CONTINUATION_ELIGIBILITY: ManagementContinuationEligibility = {
  eligible: false,
  fee: MANAGEMENT_SCAN_FEE,
  standard_fee: MANAGEMENT_SCAN_FEE,
  credit_applied: 0,
  combined_total_fee: MANAGEMENT_SCAN_FEE,
  source_charge_id: null,
  source_trade_id: null,
  expires_at: null,
};

async function sha256HexFromBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function resolveManagementContinuationEligibilityForInput(args: {
  userId: string;
  pair: string;
  timeframe: string;
  imagePath?: string | null;
  imageBase64?: string | null;
}): Promise<ManagementContinuationEligibility> {
  const normPair = normalizePair(args.pair) || args.pair.trim().toUpperCase();
  const normTf = args.timeframe.trim().toUpperCase();
  if (!normPair || !normTf) return DEFAULT_CONTINUATION_ELIGIBILITY;

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let imageSha256: string | null = null;

  if (args.imagePath) {
    const cleanPath = args.imagePath.trim();
    if (!cleanPath.startsWith(`${args.userId}/`)) {
      throw new Error("forbidden_image_path");
    }
    const { data: file, error: dlErr } = await supabaseAdmin.storage
      .from("chart-uploads")
      .download(cleanPath);
    if (dlErr || !file) return DEFAULT_CONTINUATION_ELIGIBILITY;
    imageSha256 = await sha256HexFromBytes(await file.arrayBuffer());
  } else if (args.imageBase64) {
    const { computeImageSha256 } = await import("@/lib/position-extraction.server");
    imageSha256 = await computeImageSha256(args.imageBase64);
  }

  if (!imageSha256) return DEFAULT_CONTINUATION_ELIGIBILITY;

  const { data: rpcRes, error: rpcErr } = await (supabaseAdmin as any).rpc(
    "check_management_continuation_eligibility",
    {
      _user_id: args.userId,
      _pair: normPair,
      _timeframe: normTf,
      _image_sha256: imageSha256,
    },
  );
  if (rpcErr || !rpcRes || typeof rpcRes !== "object") {
    return DEFAULT_CONTINUATION_ELIGIBILITY;
  }

  const eligible = Boolean((rpcRes as any).eligible);
  return {
    eligible,
    fee: eligible ? Number((rpcRes as any).fee ?? MANAGEMENT_CONTINUATION_FEE) : MANAGEMENT_SCAN_FEE,
    standard_fee: Number((rpcRes as any).standard_fee ?? MANAGEMENT_SCAN_FEE),
    credit_applied: eligible ? Number((rpcRes as any).credit_applied ?? MANAGEMENT_SCAN_FEE - MANAGEMENT_CONTINUATION_FEE) : 0,
    combined_total_fee: Number((rpcRes as any).combined_total_fee ?? MANAGEMENT_SCAN_FEE),
    source_charge_id: ((rpcRes as any).source_charge_id as string | null) ?? null,
    source_trade_id: ((rpcRes as any).source_trade_id as string | null) ?? null,
    expires_at: ((rpcRes as any).expires_at as string | null) ?? null,
  };
}

export const checkManagementContinuationEligibility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        pair: z.string().min(1).max(40),
        timeframe: z.string().min(1).max(16),
        image_path: z.string().min(1).max(300).optional().nullable(),
        image_base64: z.string().min(1).optional().nullable(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) =>
    resolveManagementContinuationEligibilityForInput({
      userId: context.userId,
      pair: data.pair,
      timeframe: data.timeframe,
      imagePath: data.image_path ?? null,
      imageBase64: data.image_base64 ?? null,
    }),
  );

/** Queue a scan. Returns immediately so a slow grading call never blocks the request. */
export const enqueueScan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    AnalyzeInput.omit({ image_base64: true })
      .extend({
        image_path: z.string().min(1).max(300),
        ...ClientRequestFields,
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const clientRequestId = data.client_request_id?.trim() || null;
    let idempotencyColumnSupported = true;
    if (clientRequestId) {
      const { data: existingByKey, error: keyLookupErr } = await context.supabase
        .from("scan_jobs")
        .select("id,status,trade_id,error_code,input,created_at,started_at")
        .eq("user_id", context.userId)
        .eq("idempotency_key", clientRequestId)
        .maybeSingle();
      if (
        keyLookupErr &&
        (keyLookupErr.code === "42703" || /idempotency_key|schema cache/i.test(keyLookupErr.message ?? ""))
      ) {
        idempotencyColumnSupported = false;
      } else if (existingByKey) {
        if (!matchesIdempotentScanInput(existingByKey.input, data)) {
          throw new Error("idempotency_key_input_mismatch");
        }
        if (
          existingByKey.status === "running" ||
          (existingByKey.status === "error" && existingByKey.error_code === "timeout" && !existingByKey.trade_id)
        ) {
          const { recoverScanJobWithAdmin } = await import("@/lib/scan-recovery.server");
          await recoverScanJobWithAdmin(existingByKey, context.userId).catch(() => undefined);
        }
        return { job_id: existingByKey.id as string, reused: true };
      }
    }
    if (!clientRequestId || !idempotencyColumnSupported) {
      const cutoffIso = new Date(Date.now() - 4 * 60_000).toISOString();
      const { data: recentJobs } = await context.supabase
        .from("scan_jobs")
        .select("id,status,trade_id,error_code,input,created_at,started_at")
        .eq("user_id", context.userId)
        .gte("created_at", cutoffIso)
        .filter("input->>image_path", "eq", data.image_path)
        .order("created_at", { ascending: false })
        .limit(3);

      const candidate = selectReusableRecentJob(recentJobs ?? [], {
        pair: data.pair,
        timeframe: data.timeframe,
        trade_type: data.trade_type,
        scan_mode: data.scan_mode,
        request_context: data.request_context ?? null,
      });

      if (candidate.action === "reuse" && candidate.job) {
        return { job_id: candidate.job.id as string, reused: true };
      }
      if (candidate.action === "recover_then_reuse" && candidate.job) {
        const { recoverScanJobWithAdmin } = await import("@/lib/scan-recovery.server");
        const recovered = await recoverScanJobWithAdmin(candidate.job, context.userId);
        if (recovered.recovered && recovered.status === "done") {
          return { job_id: candidate.job.id as string, reused: true };
        }
      }
    }

    const { data: profRows, error: profErr } = await context.supabase.rpc("get_my_profile");
    if (profErr) throw profErr;
    const profile = (profRows as any[])?.[0] ?? null;
    let cost = data.scan_mode === "management" ? MANAGEMENT_SCAN_FEE : TRADE_TYPE_COSTS[data.trade_type];
    if (data.scan_mode === "management" && data.image_path) {
      const eligibility = await resolveManagementContinuationEligibilityForInput({
        userId: context.userId,
        pair: data.pair,
        timeframe: data.timeframe,
        imagePath: data.image_path,
      }).catch(() => null);
      if (eligibility?.eligible) {
        cost = eligibility.fee;
      }
    }
    const entitlement = evaluateScanEntitlement(profile, cost);
    if (!entitlement.freeActive && typeof data.expected_cost === "number" && cost > data.expected_cost) {
      throw new Error("continuation_price_changed");
    }
    if (!entitlement.canScan) {
      throw new Error("subscription_required");
    }

    const { client_request_id: _omitReqId, ...jobInput } = data;
    const { data: row, error } = await context.supabase
      .from("scan_jobs")
      .insert({
        user_id: context.userId,
        input: jobInput as any,
        status: "queued",
        ...(clientRequestId && idempotencyColumnSupported ? { idempotency_key: clientRequestId } : {}),
      })
      .select("id")
      .single();

    if (error) {
      if (clientRequestId && (error.code === "23505" || /duplicate key/i.test(error.message ?? ""))) {
        const { data: dupRow } = await context.supabase
          .from("scan_jobs")
          .select("id,input")
          .eq("user_id", context.userId)
          .eq("idempotency_key", clientRequestId)
          .maybeSingle();
        if (dupRow?.id) {
          if (!matchesIdempotentScanInput(dupRow.input, data)) {
            throw new Error("idempotency_key_input_mismatch");
          }
          return { job_id: dupRow.id as string, reused: true };
        }
      }
      throw error;
    }
    return { job_id: row.id as string, reused: false };
  });

/**
 * Attempt to run one queued job. Returns { status: "queued" } when the global
 * concurrency ceiling is hit so the client simply polls again shortly.
 */
export const runScanJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => JobIdInput.parse(data))
  .handler(async ({ data, context }) => {
    const { processScanJob } = await import("@/lib/scan-engine.server");
    return processScanJob(data.job_id, { supabase: context.supabase, userId: context.userId });
  });

export const getScanJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => JobIdInput.parse(data))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("scan_jobs")
      .select("id,user_id,status,result,trade_id,error_code,input,created_at,started_at")
      .eq("id", data.job_id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw error;
    if (!row) {
      return {
        id: data.job_id,
        status: null,
        result: null,
        trade_id: null,
        error_code: null,
        scanned_at: null,
        refund_confirmed: false,
        refund_status: null,
      };
    }

    if (row.status === "done" && row.trade_id) {
      const { data: trade } = await context.supabase
        .from("trades")
        .select("scanned_at")
        .eq("id", row.trade_id)
        .maybeSingle();
      return {
        id: row.id,
        status: row.status,
        result: row.result,
        trade_id: row.trade_id,
        error_code: row.error_code,
        scanned_at: trade?.scanned_at ?? null,
        refund_confirmed: false,
        refund_status: "not_eligible_completed",
      };
    }

    if (
      row.status === "running" ||
      (row.status === "error" && row.error_code === "timeout" && !row.trade_id) ||
      (row.status === "done" && !row.trade_id)
    ) {
      const { recoverScanJobWithAdmin } = await import("@/lib/scan-recovery.server");
      const recovered = await recoverScanJobWithAdmin(row, context.userId);
      if (recovered.recovered) {
        return {
          id: row.id,
          status: recovered.status,
          result: recovered.result,
          trade_id: recovered.trade_id,
          error_code: recovered.error_code,
          scanned_at: recovered.scanned_at,
          recovered: recovered.status === "done",
          refund_confirmed:
            recovered.status === "error" ? Boolean(recovered.refund_confirmed) : false,
          refund_status:
            recovered.status === "error"
              ? (recovered.refund_status ?? null)
              : "not_eligible_completed",
        };
      }
    }

    let refundConfirmed = false;
    let refundStatus: string | null = null;
    if (row.status === "error") {
      const { data: charge, error: chargeErr } = await context.supabase
        .from("scan_credit_charges")
        .select("debit_status,refund_status,free_scan_restored,refunded_wallet_credits,refunded_subscription_credits")
        .eq("scan_job_id", row.id)
        .maybeSingle();
      if (!chargeErr && charge) {
        refundStatus = charge.refund_status ?? null;
        const anyRestored =
          Boolean(charge.free_scan_restored) ||
          Number(charge.refunded_wallet_credits ?? 0) > 0 ||
          Number(charge.refunded_subscription_credits ?? 0) > 0;
        refundConfirmed = charge.debit_status === "refunded" && anyRestored;
      }
    }

    return {
      id: row.id,
      status: row.status,
      result: row.result,
      trade_id: row.trade_id,
      error_code: row.error_code,
      scanned_at: null,
      refund_confirmed: refundConfirmed,
      refund_status: refundStatus,
    };
  });

const DetectInput = z.object({
  image_base64: z.string().min(50).max(12_000_000),
  image_mime: z.string().regex(/^image\/(png|jpe?g|webp)$/i),
});

/** Cheap vision pass that reads the pair + timeframe + visible open position labels on the chart. */
export const detectChartMeta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => DetectInput.parse(data))
  .handler(async ({ data, context }) => {
    const {
      computeImageSha256,
      FOCUSED_POSITION_EXTRACTION_PROMPT,
      signChartPositionDetection,
    } = await import("@/lib/position-extraction.server");
    const imageSha256 = await computeImageSha256(data.image_base64);
    const unavailableDetection: ChartPositionDetectionResult = {
      status: "unknown",
      source: "unavailable",
      positions: [],
      current_price: null,
      ignored_pending_orders: [],
      ignored_historical_markers: [],
      reason: "position_detection_unavailable",
      clarification_needed: true,
      verified: false,
      image_sha256: imageSha256,
    };

    const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
    const { keys: geminiKeys } = await resolveGeminiKey();
    if (geminiKeys.length === 0) {
      return {
        pair: null,
        timeframe: null,
        market: null,
        platform: null,
        is_binary_platform: false,
        binary_timer: null,
        confidence: 0,
        image_sha256: imageSha256,
        position_detection: unavailableDetection,
        position_detection_token: null,
      };
    }
    try {
      const dataUrl = `data:${data.image_mime};base64,${data.image_base64}`;
      const { geminiChat, DETECTION_MODELS } = await import("@/lib/gemini-fetch.server");
      const models =
        Array.isArray(DETECTION_MODELS) && DETECTION_MODELS.length > 0
          ? DETECTION_MODELS
          : ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
      const call = await geminiChat(
        {
          max_tokens: 750,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text:
                    'Read ONLY the on-screen labels and any live open position markers of this trading chart screenshot. Return STRICT JSON: {"pair":string|null,"timeframe":string|null,"market":"Forex"|"Crypto"|"Stocks"|"Indices"|null,"platform":string|null,"is_binary_platform":boolean,"binary_timer":string|null,"confidence":0-1,"position_status":"confirmed"|"suspected"|"none"|"unknown","positions":[...],"current_price":number|null,"position_reason":string|null,"ignored_pending_orders":[string],"ignored_historical_markers":[string]}.\n' +
                    'pair = the instrument symbol in uppercase with no separators (e.g. XAUUSD, EURUSD, BTCUSD, USDPHP — "USD/PHP" becomes USDPHP; drop any "OTC" suffix but keep the currencies). timeframe = normalised to one of M1,M5,M15,M30,H1,H4,D1,W1 ("5m"->M5, "1H"->H1, "Daily"->D1).\n' +
                    'FIRST decide which platform this is. MetaTrader 4/5, TradingView, cTrader: the symbol and timeframe sit in the TOP-LEFT of the chart or in the window/tab title, with a timeframe toolbar (M1 M5 M15 H1 H4 D1), OR MetaTrader mobile/web with BUY/SELL lot badges and dashed entry/SL/TP lines — do NOT label MetaTrader/cTrader screenshots as TradingView. Set is_binary_platform=false and binary_timer=null for these.\n' +
                    'BINARY PLATFORMS — Quotex, IQ Option, Expert Option, Pocket Option — look completely different: dark UI, a large coloured candle chart, big green "UP"/"Higher" and red "DOWN"/"Lower" buttons on the RIGHT side, an investment/amount field, and a purchase time / expiration field.\n' +
                    '• Quotex: the asset name is at the BOTTOM-LEFT of the screen (e.g. "USD/PHP", "EUR/USD OTC", often with a payout percentage next to it), and the expiry TIMER is in the bottom-left/left timer field shown as a clock value like "00:01:00" or "M1"/"S30". Read the pair from that bottom-left label and the timer from that timer field.\n' +
                    '• IQ Option / Expert Option: asset name is in the TOP-LEFT selector pill; the expiry/purchase time is on the right panel above the amount and Higher/Lower buttons.\n' +
                    '• Pocket Option: asset name top-left or on the asset tab; the time field sits on the right trade panel with +/- steppers.\n' +
                    'For any binary platform set is_binary_platform=true, platform to the platform name, and binary_timer to the EXACT expiry duration shown (copy it verbatim, e.g. "00:01:00", "1 min", "00:05:00", "1:00:00", "2 hours"). If the field shows an end-of-candle clock counting down, still report the duration string you can see. Also set timeframe to the chart timeframe that matches that timer (1 min -> M1, 5 min -> M5, 15 min -> M15, 1 hour -> H1, 2 hours -> H1).\n' +
                    'If a value is not clearly legible, set it to null and lower confidence. Never guess from candle shapes — only read printed text.\n\n' +
                    FOCUSED_POSITION_EXTRACTION_PROMPT,
                },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
          response_format: { type: "json_object" },
        },
        // Best-effort assist: short timeout, but still retried so a 503 burst
        // doesn't make the app claim it "couldn't read pair/timeframe".
        // Backoff retries + model chain + admin→env key fallback so detection
        // survives 503 bursts and a stale custom key.
        { apiKey: geminiKeys, models, timeoutMs: 20_000, attemptsPerModel: 3 },
      );
      if (!call.ok) {
        console.error("detectChartMeta gemini call failed", call.status, call.detail);
        return {
          pair: null,
          timeframe: null,
          market: null,
          platform: null,
          is_binary_platform: false,
          binary_timer: null,
          confidence: 0,
          image_sha256: imageSha256,
          position_detection: { ...unavailableDetection, reason: `detection_http_${call.status || "failed"}` },
          position_detection_token: null,
        };
      }
      const body = call.body as any;
      const content = body?.choices?.[0]?.message?.content ?? "";
      const parsed = tryParseJson(typeof content === "string" ? content : JSON.stringify(content)) as any;
      if (!parsed) {
        return {
          pair: null,
          timeframe: null,
          market: null,
          platform: null,
          is_binary_platform: false,
          binary_timer: null,
          confidence: 0,
          image_sha256: imageSha256,
          position_detection: { ...unavailableDetection, reason: "detection_invalid_json" },
          position_detection_token: null,
        };
      }
      const tfRaw = typeof parsed.timeframe === "string" ? parsed.timeframe.toUpperCase().trim() : "";
      const allowedTf = ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"];
      const cleanedPair =
        typeof parsed.pair === "string" && parsed.pair.trim()
          ? parsed.pair.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20)
          : null;
      const isBinaryPlatform = parsed.is_binary_platform === true;
      const cleanedMarket = ["Forex", "Crypto", "Stocks", "Indices"].includes(parsed.market)
        ? (parsed.market as string)
        : null;
      const positionDetectionRaw: ChartPositionDetectionResult = isBinaryPlatform
        ? {
            status: "none",
            source: "chart_meta",
            positions: [],
            current_price: null,
            ignored_pending_orders: [],
            ignored_historical_markers: [],
            reason: "binary_platform",
            clarification_needed: false,
            image_sha256: imageSha256,
            verified: true,
          }
        : parseChartPositionExtraction(parsed, {
            fallbackPair: cleanedPair,
            source: "chart_meta",
            imageSha256,
            verified: true,
          });
      const positionDetection = isBinaryPlatform
        ? positionDetectionRaw
        : reverifyChartPositionDetection(positionDetectionRaw, { market: cleanedMarket });
      let positionDetectionToken: string | null = null;
      let attestedDetection = positionDetection;
      try {
        positionDetectionToken = await signChartPositionDetection({
          userId: context.userId,
          imageSha256,
          detection: positionDetection,
        });
      } catch (signErr: any) {
        console.error("detectChartMeta signing failed closed:", signErr?.message ?? signErr);
        attestedDetection = {
          ...unavailableDetection,
          reason: "position_attestation_secret_unavailable",
        };
      }

      return {
        pair: cleanedPair,
        timeframe: allowedTf.includes(tfRaw) ? tfRaw : null,
        market: cleanedMarket,
        platform: typeof parsed.platform === "string" ? parsed.platform.trim().slice(0, 40) || null : null,
        is_binary_platform: isBinaryPlatform,
        binary_timer:
          typeof parsed.binary_timer === "string" && parsed.binary_timer.trim()
            ? parsed.binary_timer.trim().slice(0, 30)
            : null,
        confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0,
        image_sha256: imageSha256,
        position_detection: attestedDetection,
        position_detection_token: positionDetectionToken,
      };
    } catch (e) {
      console.error("detectChartMeta failed", e);
      return {
        pair: null,
        timeframe: null,
        market: null,
        platform: null,
        is_binary_platform: false,
        binary_timer: null,
        confidence: 0,
        image_sha256: imageSha256,
        position_detection: unavailableDetection,
        position_detection_token: null,
      };
    }
  });

export const shareTradeToFeed = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z.object({
      trade_id: z.string().uuid(),
      unlock_cost: z.number().int().min(0).max(10000),
    }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { data: trade, error: readErr } = await context.supabase
      .from("trades")
      .select("trade_bias, entry, sl, tp, flags, detected_position, scan_audit")
      .eq("id", data.trade_id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!trade) throw new Error("trade_not_found");
    const audit = (trade.scan_audit ?? {}) as Record<string, any>;
    if (
      isOpenPositionAdvisoryResult({ ...trade, ...audit }) ||
      audit.execution_authorized === false ||
      audit.chart_detection_status === "suspected" ||
      audit.chart_detection_status === "unknown" ||
      (audit.request_context === "additional_entry" && audit.additional_entry_exposure_verified !== true) ||
      !isActionableBias(trade.trade_bias) ||
      trade.entry == null ||
      trade.sl == null ||
      trade.tp == null
    ) {
      throw new Error("not_actionable");
    }
    const { error } = await context.supabase
      .from("trades")
      .update({ shared: true, unlock_cost: data.unlock_cost })
      .eq("id", data.trade_id)
      .eq("user_id", context.userId);
    if (error) throw error;

    // Followers get pinged immediately so they can act inside the entry window.
    try {
      const { notifyFollowersOfNewTrade } = await import("./follower-alerts.server");
      await notifyFollowersOfNewTrade(context.userId, data.trade_id);
    } catch {
      // Never fail the share because a notification fan-out failed.
    }
    return { ok: true };
  });