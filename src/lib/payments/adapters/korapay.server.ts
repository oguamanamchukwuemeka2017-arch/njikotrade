import { createHmac, timingSafeEqual } from "crypto";
import {
  normalizeMetadata,
  type CreateChargeInput,
  type CreateChargeResult,
  type PaymentProvider,
  type TransactionStatus,
  type WebhookRequest,
  type WebhookResult,
} from "../types";

const API = "https://api.korapay.com/merchant/api/v1";

export class KorapayApiError extends Error {
  readonly status?: number;
  readonly transient: boolean;

  constructor(message: string, opts: { status?: number; transient: boolean }) {
    super(message);
    this.name = "KorapayApiError";
    this.status = opts.status;
    this.transient = opts.transient;
  }
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function isJsonWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function scanJsonStringEnd(raw: string, start: number): number {
  let escaped = false;
  for (let i = start + 1; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === '"') {
      return i;
    }
  }
  return -1;
}

/**
 * Extracts the raw JSON object substring for the unique top-level `"data": {...}`
 * entry without re-formatting numbers. Returns `null` if missing, non-object,
 * duplicated at the root level, or malformed.
 */
function extractRawDataObject(rawBody: string): string | null {
  const len = rawBody.length;
  let i = 0;
  while (i < len && isJsonWhitespace(rawBody[i])) i += 1;
  if (i >= len || rawBody[i] !== "{") return null;

  const stack: ("{" | "[")[] = ["{"];
  let state:
    | "expect_key_or_end"
    | "expect_key"
    | "expect_colon"
    | "expect_value"
    | "expect_comma_or_end" = "expect_key_or_end";
  let currentKeyIsData = false;
  let dataKeyCount = 0;
  let dataValueStart = -1;
  let dataSlice: string | null = null;

  for (i += 1; i < len; i += 1) {
    const ch = rawBody[i];

    // Inside nested objects/arrays (depth > 1), track only strings and container nesting.
    if (stack.length > 1) {
      if (ch === '"') {
        const strEnd = scanJsonStringEnd(rawBody, i);
        if (strEnd < 0) return null;
        i = strEnd;
      } else if (ch === "{" || ch === "[") {
        stack.push(ch);
      } else if (ch === "}" || ch === "]") {
        const expected = ch === "}" ? "{" : "[";
        if (stack.pop() !== expected) return null;
        if (stack.length === 1) {
          if (dataValueStart >= 0) {
            dataSlice = rawBody.slice(dataValueStart, i + 1);
            dataValueStart = -1;
          }
          currentKeyIsData = false;
          state = "expect_comma_or_end";
        }
      }
      continue;
    }

    // Root object level (depth === 1).
    if (isJsonWhitespace(ch)) continue;

    if (state === "expect_key_or_end" || state === "expect_key") {
      if (ch === "}" && state === "expect_key_or_end") {
        stack.pop();
        break;
      }
      if (ch !== '"') return null;
      const keyEnd = scanJsonStringEnd(rawBody, i);
      if (keyEnd < 0) return null;
      let key: unknown;
      try {
        key = JSON.parse(rawBody.slice(i, keyEnd + 1));
      } catch {
        return null;
      }
      currentKeyIsData = key === "data";
      if (currentKeyIsData) {
        dataKeyCount += 1;
        if (dataKeyCount > 1) return null;
      }
      i = keyEnd;
      state = "expect_colon";
    } else if (state === "expect_colon") {
      if (ch !== ":") return null;
      state = "expect_value";
    } else if (state === "expect_value") {
      if (ch === "{") {
        if (currentKeyIsData) dataValueStart = i;
        stack.push("{");
      } else if (ch === "[") {
        stack.push("[");
      } else if (ch === '"') {
        const valEnd = scanJsonStringEnd(rawBody, i);
        if (valEnd < 0) return null;
        i = valEnd;
        currentKeyIsData = false;
        state = "expect_comma_or_end";
      } else if (ch === "," || ch === "}" || ch === "]") {
        return null;
      } else {
        while (
          i + 1 < len &&
          !isJsonWhitespace(rawBody[i + 1]) &&
          rawBody[i + 1] !== "," &&
          rawBody[i + 1] !== "}"
        ) {
          i += 1;
        }
        currentKeyIsData = false;
        state = "expect_comma_or_end";
      }
    } else {
      if (ch === ",") {
        state = "expect_key";
      } else if (ch === "}") {
        stack.pop();
        break;
      } else {
        return null;
      }
    }
  }

  if (stack.length !== 0) return null;
  for (i += 1; i < len; i += 1) {
    if (!isJsonWhitespace(rawBody[i])) return null;
  }
  return dataKeyCount === 1 ? dataSlice : null;
}

function hmacMatches(key: string, candidate: string, signatureHex: string): boolean {
  if (!signatureHex) return false;
  const expected = createHmac("sha256", key).update(candidate).digest("hex");
  const a = Buffer.from(signatureHex);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

let cached: { value: string | null; live: boolean; at: number } | null = null;

/** Clears cached Korapay secret key after admin update. */
export function invalidateKorapayKeyCache() {
  cached = null;
}

/**
 * Admin-configured secret from the database, selected by the Environment flag:
 * `live = true` uses the live pair, `live = false` uses the test pair.
 * The KORAPAY_SECRET_KEY env var is a last resort only and logs loudly.
 */
async function secretKey(): Promise<string> {
  if (!cached || Date.now() - cached.at > 30_000) {
    let value: string | null = null;
    let live = false;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data } = await supabaseAdmin
        .from("payment_provider_config")
        .select("secret_key_test, secret_key_live, live")
        .eq("provider", "korapay")
        .maybeSingle();
      live = Boolean(data?.live);
      value = (live ? data?.secret_key_live : data?.secret_key_test)?.trim() || null;
    } catch {
      value = null;
    }
    cached = { value, live, at: Date.now() };
  }

  if (cached.value) {
    const expectedPrefix = cached.live ? "sk_live_" : "sk_test_";
    if (!cached.value.startsWith(expectedPrefix)) {
      console.warn(
        `[Korapay] KEY MISMATCH: environment is ${cached.live ? "LIVE" : "TEST"} but the saved secret key does not start with ${expectedPrefix}.`,
      );
    }
    return cached.value;
  }

  const fallback = process.env.KORAPAY_SECRET_KEY;
  if (fallback) {
    console.warn(
      "[Korapay] No secret key saved for the active environment — falling back to the KORAPAY_SECRET_KEY env var. " +
        "This key's environment is NOT verified against the Environment toggle. Save keys in Admin → Korapay configuration.",
    );
    return fallback;
  }
  throw new Error("Korapay is not configured for the active environment");
}

function mapStatus(raw: string): TransactionStatus["status"] {
  const normalized = raw.toLowerCase();
  if (normalized === "success") return "success";
  if (
    normalized === "failed" ||
    normalized === "expired" ||
    normalized === "cancelled" ||
    normalized === "declined" ||
    normalized === "reversed"
  ) {
    return "failed";
  }
  return "pending";
}

function toTransaction(tx: any): TransactionStatus {
  const raw = String(tx?.status ?? "unknown");
  return {
    status: mapStatus(raw),
    rawStatus: raw,
    reference: String(tx?.reference ?? ""),
    // Korapay reports amounts in major units already.
    amount: Number.isFinite(Number(tx?.amount)) ? Number(tx.amount) : null,
    currency: typeof tx?.currency === "string" ? tx.currency : undefined,
    metadata: normalizeMetadata(tx?.metadata),
  };
}

export function isTransientKorapayError(err: unknown): boolean {
  if (err instanceof KorapayApiError) return err.transient;
  if (!(err instanceof Error)) return true;
  if (err.name === "AbortError" || err.name === "TimeoutError" || err.name === "TypeError") return true;
  return /\b(408|429|5\d\d)\b|timeout|network|fetch failed|ECONNRESET|ETIMEDOUT/i.test(err.message);
}

export const korapayProvider: PaymentProvider = {
  id: "korapay",
  label: "Korapay",

  // Unknown until the DB config is read once; assume configured so the lookup runs.
  isConfigured: () => Boolean(process.env.KORAPAY_SECRET_KEY) || cached === null || Boolean(cached.value),

  async createCharge(input: CreateChargeInput): Promise<CreateChargeResult> {
    const key = await secretKey();
    const res = await fetch(`${API}/charges/initialize`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        reference: input.reference,
        amount: input.amount, // major units
        currency: input.currency,
        narration: input.narration,
        redirect_url: input.redirectUrl,
        notification_url: input.notificationUrl,
        customer: { email: input.email },
        metadata: input.metadata, // Korapay requires string values
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.status) {
      throw new KorapayApiError(body?.message || `Korapay init failed (${res.status})`, {
        status: res.status,
        transient: isTransientStatus(res.status),
      });
    }
    return {
      checkoutUrl: String(body.data.checkout_url),
      reference: String(body.data.reference || input.reference),
    };
  },

  async getTransactionStatus(reference: string): Promise<TransactionStatus> {
    const key = await secretKey();
    const delays = [200, 500];
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        const res = await fetch(`${API}/charges/${encodeURIComponent(reference)}`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(8_000),
        });
        const body = await res.json().catch(() => null);
        // A newly opened bank-transfer checkout may not be indexed yet until the customer sends funds.
        if (res.status === 404) {
          return {
            status: "pending",
            rawStatus: "not_found",
            reference,
            amount: null,
            metadata: {},
          };
        }
        if (!res.ok || !body?.status) {
          throw new KorapayApiError(body?.message || `Korapay verify failed (${res.status})`, {
            status: res.status,
            transient: isTransientStatus(res.status),
          });
        }
        return toTransaction(body.data);
      } catch (err) {
        lastError = err;
        if (!isTransientKorapayError(err) || attempt === delays.length) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
    throw lastError;
  },

  async verifyWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { valid: false, reason: "invalid_json" };
    }
    // Korapay signs the JSON-stringified `data` object with the secret key.
    // Accept either the re-serialized `data` or the exact raw `data` slice from the signed body.
    const signature = headers.get("x-korapay-signature") ?? "";
    const key = await secretKey();
    const normalizedMatches = hmacMatches(key, JSON.stringify(payload?.data ?? {}), signature);
    const rawData = normalizedMatches ? null : extractRawDataObject(rawBody);
    const rawMatches = rawData ? hmacMatches(key, rawData, signature) : false;
    if (!normalizedMatches && !rawMatches) {
      return { valid: false, reason: "invalid_signature" };
    }
    const event = String(payload?.event ?? "");
    const isSuccess = event === "charge.success";
    const isTerminal = event === "charge.failed" || event === "charge.expired";
    return {
      valid: true,
      type: isSuccess ? "charge.success" : "other",
      transaction: isSuccess || isTerminal ? toTransaction(payload?.data) : null,
    };
  },
};