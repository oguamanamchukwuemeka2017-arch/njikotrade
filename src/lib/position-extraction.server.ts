import { tryParseJson } from "@/lib/json-utils";
import { geminiChat, DETECTION_MODELS, type ProviderAttemptLog } from "@/lib/gemini-fetch.server";
import {
  parseChartPositionExtraction,
  reverifyChartPositionDetection,
  type ChartPositionDetectionResult,
} from "@/lib/open-position-detection";

const ATTESTATION_TTL_MS = 30 * 60_000;
const EXTRACTION_CACHE_TTL_MS = 10 * 60_000;

const inFlightExtractions = new Map<string, Promise<ChartPositionDetectionResult>>();
const completedExtractions = new Map<string, { expiresAt: number; result: ChartPositionDetectionResult }>();

export function resetPositionExtractionCacheForTest() {
  inFlightExtractions.clear();
  completedExtractions.clear();
}

function getAttestationSecret(): string | null {
  const candidates = [
    process.env.POSITION_DETECTION_HMAC_SECRET,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.PUSH_DISPATCH_SECRET,
    process.env.GEMINI_API_KEY,
  ];
  for (const c of candidates) {
    const trimmed = typeof c === "string" ? c.trim() : "";
    if (trimmed) return trimmed;
  }
  return null;
}

export async function computeImageSha256(imageBase64: string): Promise<string> {
  const bytes = Buffer.from(imageBase64, "base64");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function canonicalPayloadForToken(
  detection: ChartPositionDetectionResult,
): string {
  return JSON.stringify({
    status: detection.status,
    source: detection.source,
    current_price: detection.current_price,
    ignored_pending_orders: detection.ignored_pending_orders,
    ignored_historical_markers: detection.ignored_historical_markers,
    positions: detection.positions.map((p) => ({
      instrument: p.instrument,
      direction: p.direction,
      entry: p.entry,
      current_price: p.current_price,
      sl: p.sl,
      tp: p.tp,
      lot_size: p.lot_size,
      floating_pnl: p.floating_pnl,
      floating_pnl_currency: p.floating_pnl_currency,
      status: p.status,
      label: p.label,
    })),
  });
}

async function hmacHex(message: string, secret: string): Promise<string> {
  const secretBytes = new TextEncoder().encode(secret);
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Signs a server-extracted `ChartPositionDetectionResult` bound to the
 * authenticated `userId`, exact `imageSha256`, and issuance timestamp.
 * Fails securely when no authorized signing secret is configured.
 */
export async function signChartPositionDetection(args: {
  userId: string;
  imageSha256: string;
  detection: ChartPositionDetectionResult;
  issuedAtMs?: number;
}): Promise<string> {
  const secret = getAttestationSecret();
  if (!secret) {
    throw new Error("missing_position_attestation_secret");
  }
  const ts = args.issuedAtMs ?? Date.now();
  const body = canonicalPayloadForToken(args.detection);
  const mac = await hmacHex(`${args.userId}|${args.imageSha256}|${ts}|${body}`, secret);
  return `v1.${ts}.${mac}`;
}

/**
 * Verifies client-relayed position detection metadata strictly against the
 * authenticated user ID, actual uploaded image SHA-256, and HMAC signature.
 * Fails closed (returns null) if no signing secret exists or payload is tampered.
 */
export async function verifyChartPositionDetection(args: {
  userId: string;
  imageSha256: string;
  detection: unknown;
  token: unknown;
  nowMs?: number;
}): Promise<ChartPositionDetectionResult | null> {
  const secret = getAttestationSecret();
  if (!secret) return null;
  if (!args.detection || typeof args.detection !== "object" || typeof args.token !== "string") {
    return null;
  }
  const parts = args.token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const ts = Number(parts[1]);
  const providedMac = parts[2] ?? "";
  if (!Number.isFinite(ts) || !/^[0-9a-f]{64}$/i.test(providedMac)) return null;

  const now = args.nowMs ?? Date.now();
  if (ts > now + 60_000 || now - ts > ATTESTATION_TTL_MS) return null;

  const parsed = args.detection as ChartPositionDetectionResult;
  if (parsed.image_sha256 && parsed.image_sha256 !== args.imageSha256) return null;

  const expectedMac = await hmacHex(
    `${args.userId}|${args.imageSha256}|${ts}|${canonicalPayloadForToken(parsed)}`,
    secret,
  );
  if (!timingSafeHexEqual(expectedMac, providedMac.toLowerCase())) {
    return null;
  }
  return reverifyChartPositionDetection({
    ...parsed,
    verified: true,
    image_sha256: args.imageSha256,
  });
}

/** Shared focused OCR prompt instructions for live position extraction (MT4/MT5/TradingView). */
export const FOCUSED_POSITION_EXTRACTION_PROMPT =
  'Read open-position markers carefully from the chart image (same precision as Trade Management):\n' +
  '- LIVE OPEN POSITIONS ONLY: Look for an active position row/label on the chart (e.g. "BUY 0.06, -11.22 USD", "SELL 0.15, +6.90 USD", active dashed horizontal entry line, live price pill on right axis, and dashed red/orange SL & TP lines). On MetaTrader mobile screenshots, the red "TP" label at top-left often overlaps the symbol/description text (e.g. "Gold vs US Dollar") while its numeric price (e.g. 3713.00) is on the right price axis.\n' +
  '- Extract ALL distinct active live positions into `positions[]`: `{"instrument":string|null,"direction":"Buy"|"Sell"|null,"entry":number|null,"current_price":number|null,"sl":number|null,"tp":number|null,"lot_size":number|null,"floating_pnl":number|null,"floating_pnl_currency":string|null,"label":string|null,"status":"confirmed"|"suspected","reason":string|null}`.\n' +
  '- IGNORE HISTORICAL / CLOSED TRADE MARKERS: Blue/red entry/exit triangles connected by diagonal dotted/dashed lines across earlier candles are closed trade history — list them in `ignored_historical_markers` and NEVER put them in `positions[]`.\n' +
  '- IGNORE RESTING PENDING ORDERS: Horizontal dashed lines labeled "BUY LIMIT", "SELL LIMIT", "BUY STOP", or "SELL STOP" without floating P&L are unfilled resting orders — list them in `ignored_pending_orders` and NEVER put them in `positions[]`.\n' +
  '- `position_status`: "confirmed" when at least one clear active live position badge/lines exist; "suspected" only if ambiguous/partial order lines appear without clear direction/lot/entry details (set missing fields to null — NEVER invent numbers); "none" ONLY when clearly no active open position markers exist on the chart.';

/**
 * Resolves a verified `ChartPositionDetectionResult` for a scan, accepting
 * valid HMAC-attested client metadata first or executing at most ONE
 * idempotent focused extraction request (`DETECTION_MODELS`) when missing,
 * tampered, `"unknown"`, or `"suspected"`.
 */
export async function resolveVerifiedChartPositionDetection(args: {
  userId: string;
  imageBase64: string;
  imageMime: string;
  pair?: string | null;
  geminiKeys: string[];
  clientDetection?: unknown;
  clientToken?: unknown;
  budgetMs?: number;
}): Promise<{
  detection: ChartPositionDetectionResult;
  token: string | null;
  fallbackCalled: boolean;
  attempts?: ProviderAttemptLog[];
}> {
  const imageSha256 = await computeImageSha256(args.imageBase64);

  if (!getAttestationSecret()) {
    return {
      detection: {
        ...parseChartPositionExtraction(null, {
          fallbackPair: args.pair,
          source: "unavailable",
          imageSha256,
          verified: false,
        }),
        reason: "position_attestation_secret_unavailable",
        clarification_needed: true,
      },
      token: null,
      fallbackCalled: false,
    };
  }

  const attested = await verifyChartPositionDetection({
    userId: args.userId,
    imageSha256,
    detection: args.clientDetection,
    token: args.clientToken,
  });

  if (attested && (attested.status === "confirmed" || attested.status === "none")) {
    return {
      detection: attested,
      token: typeof args.clientToken === "string" ? args.clientToken : null,
      fallbackCalled: false,
    };
  }

  const cacheKey = `${args.userId}:${imageSha256}`;
  const cached = completedExtractions.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    const tok = await signChartPositionDetection({
      userId: args.userId,
      imageSha256,
      detection: cached.result,
    });
    return { detection: cached.result, token: tok, fallbackCalled: false };
  }

  const existingPromise = inFlightExtractions.get(cacheKey);
  if (existingPromise) {
    const res = await existingPromise;
    const tok = await signChartPositionDetection({ userId: args.userId, imageSha256, detection: res });
    return { detection: res, token: tok, fallbackCalled: false };
  }

  if (typeof args.budgetMs === "number" && args.budgetMs < 2_000) {
    return {
      detection: {
        ...parseChartPositionExtraction(null, {
          fallbackPair: args.pair,
          source: "unavailable",
          imageSha256,
          verified: true,
        }),
        reason: "extraction_budget_reserved_for_grading",
        clarification_needed: true,
      },
      token: null,
      fallbackCalled: false,
      attempts: [],
    };
  }

  let capturedAttempts: ProviderAttemptLog[] = [];
  const extractTotalBudget = Math.min(30_000, Math.max(2_000, args.budgetMs ?? 30_000));
  const extractTimeout = Math.min(20_000, extractTotalBudget);

  const runPromise = (async (): Promise<ChartPositionDetectionResult> => {
    try {
      const dataUrl = `data:${args.imageMime};base64,${args.imageBase64}`;
      const call = await geminiChat(
        {
          max_tokens: 550,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text:
                    'Extract ONLY visible open-position markers and current live price from this trading chart screenshot. Respond with STRICT JSON only: {"position_status":"confirmed"|"suspected"|"none","current_price":number|null,"positions":[{"instrument":string|null,"direction":"Buy"|"Sell"|null,"entry":number|null,"current_price":number|null,"sl":number|null,"tp":number|null,"lot_size":number|null,"floating_pnl":number|null,"floating_pnl_currency":string|null,"label":string|null,"status":"confirmed"|"suspected","reason":string|null}],"ignored_pending_orders":[string],"ignored_historical_markers":[string],"reason":string|null}.\n' +
                    FOCUSED_POSITION_EXTRACTION_PROMPT,
                },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
          response_format: { type: "json_object" },
        },
        {
          apiKey: args.geminiKeys,
          models: DETECTION_MODELS,
          timeoutMs: extractTimeout,
          attemptsPerModel: 2,
          totalBudgetMs: extractTotalBudget,
        },
      );
      if (Array.isArray(call.attempts)) capturedAttempts = call.attempts;

      if (!call.ok) {
        return parseChartPositionExtraction(null, {
          fallbackPair: args.pair,
          source: "unavailable",
          imageSha256,
          verified: true,
        });
      }

      const content = call.body?.choices?.[0]?.message?.content ?? "";
      const parsed = tryParseJson(typeof content === "string" ? content : JSON.stringify(content));
      if (!parsed || typeof parsed !== "object") {
        return parseChartPositionExtraction(null, {
          fallbackPair: args.pair,
          source: "unavailable",
          imageSha256,
          verified: true,
        });
      }

      const result = parseChartPositionExtraction(parsed as Record<string, any>, {
        fallbackPair: args.pair,
        source: "server_fallback",
        imageSha256,
        verified: true,
      });
      completedExtractions.set(cacheKey, {
        expiresAt: Date.now() + EXTRACTION_CACHE_TTL_MS,
        result,
      });
      return result;
    } catch {
      return parseChartPositionExtraction(null, {
        fallbackPair: args.pair,
        source: "unavailable",
        imageSha256,
        verified: true,
      });
    } finally {
      inFlightExtractions.delete(cacheKey);
    }
  })();

  inFlightExtractions.set(cacheKey, runPromise);
  const result = await runPromise;
  const token = await signChartPositionDetection({
    userId: args.userId,
    imageSha256,
    detection: result,
  });
  return { detection: result, token, fallbackCalled: true, attempts: capturedAttempts };
}
