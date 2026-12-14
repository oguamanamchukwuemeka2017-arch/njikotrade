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

const API = "https://api.paystack.co";

let cached: { value: string | null; at: number } | null = null;

/** Clears cached Paystack secret key after admin update. */
export function invalidatePaystackKeyCache() {
  cached = null;
}

/** Admin-saved key for the active Environment (Admin → Paystack); env var is the fallback. */
async function secretKey(): Promise<string> {
  if (!cached || Date.now() - cached.at > 30_000) {
    let value: string | null = null;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data } = await supabaseAdmin
        .from("payment_provider_config")
        .select("secret_key_test, secret_key_live, live")
        .eq("provider", "paystack")
        .maybeSingle();
      value = ((data?.live ? data?.secret_key_live : data?.secret_key_test) ?? "").trim() || null;
    } catch {
      value = null;
    }
    cached = { value, at: Date.now() };
  }
  const secret = cached.value || process.env.PAYSTACK_SECRET_KEY;
  if (!secret) throw new Error("Paystack is not configured");
  return secret;
}

function mapStatus(raw: string): TransactionStatus["status"] {
  if (raw === "success") return "success";
  if (raw === "failed" || raw === "abandoned" || raw === "reversed") return "failed";
  return "pending";
}

function toTransaction(tx: any): TransactionStatus {
  const raw = String(tx?.status ?? "unknown");
  return {
    status: mapStatus(raw),
    rawStatus: raw,
    reference: String(tx?.reference ?? ""),
    // Paystack works in kobo — convert back to major units.
    amount: Number.isFinite(Number(tx?.amount)) ? Number(tx.amount) / 100 : null,
    currency: tx?.currency ? String(tx.currency).toUpperCase() : undefined,
    metadata: normalizeMetadata(tx?.metadata),
  };
}

export const paystackProvider: PaymentProvider = {
  id: "paystack",
  label: "Paystack",

  isConfigured: () => Boolean(process.env.PAYSTACK_SECRET_KEY) || cached === null || Boolean(cached.value),

  async createCharge(input: CreateChargeInput): Promise<CreateChargeResult> {
    const res = await fetch(`${API}/transaction/initialize`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await secretKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: input.email,
        amount: Math.round(input.amount * 100), // kobo
        currency: input.currency,
        reference: input.reference,
        callback_url: input.redirectUrl,
        metadata: input.metadata,
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.status) {
      throw new Error(body?.message || `Paystack init failed (${res.status})`);
    }
    return {
      checkoutUrl: String(body.data.authorization_url),
      reference: String(body.data.reference || input.reference),
    };
  },

  async getTransactionStatus(reference: string): Promise<TransactionStatus> {
    const res = await fetch(`${API}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${await secretKey()}` },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.status) {
      throw new Error(body?.message || `Paystack verify failed (${res.status})`);
    }
    return toTransaction(body.data);
  },

  async verifyWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    // Paystack signs the entire raw body with HMAC SHA512.
    const signature = headers.get("x-paystack-signature") ?? "";
    const expected = createHmac("sha512", await secretKey()).update(rawBody).digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { valid: false, reason: "invalid_signature" };
    }
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { valid: false, reason: "invalid_json" };
    }
    const isCharge = String(payload?.event ?? "") === "charge.success";
    return {
      valid: true,
      type: isCharge ? "charge.success" : "other",
      transaction: isCharge ? toTransaction(payload?.data) : null,
    };
  },
};