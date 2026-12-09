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

let cached: { value: string | null; live: boolean; at: number } | null = null;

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
  if (raw === "success") return "success";
  if (raw === "failed" || raw === "expired" || raw === "cancelled") return "failed";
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
    metadata: normalizeMetadata(tx?.metadata),
  };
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
      throw new Error(body?.message || `Korapay init failed (${res.status})`);
    }
    return {
      checkoutUrl: String(body.data.checkout_url),
      reference: String(body.data.reference || input.reference),
    };
  },

  async getTransactionStatus(reference: string): Promise<TransactionStatus> {
    const key = await secretKey();
    const res = await fetch(`${API}/charges/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.status) {
      throw new Error(body?.message || `Korapay verify failed (${res.status})`);
    }
    return toTransaction(body.data);
  },

  async verifyWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { valid: false, reason: "invalid_json" };
    }
    // Korapay signs the JSON-stringified `data` object with the secret key.
    const signature = headers.get("x-korapay-signature") ?? "";
    const expected = createHmac("sha256", await secretKey())
      .update(JSON.stringify(payload?.data ?? {}))
      .digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { valid: false, reason: "invalid_signature" };
    }
    const isCharge = String(payload?.event ?? "") === "charge.success";
    return {
      valid: true,
      type: isCharge ? "charge.success" : "other",
      transaction: isCharge ? toTransaction(payload?.data) : null,
    };
  },
};