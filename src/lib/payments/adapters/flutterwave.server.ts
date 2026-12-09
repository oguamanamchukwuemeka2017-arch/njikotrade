import { timingSafeEqual } from "crypto";
import {
  normalizeMetadata,
  type CreateChargeInput,
  type CreateChargeResult,
  type PaymentProvider,
  type TransactionStatus,
  type WebhookRequest,
  type WebhookResult,
} from "../types";

const API = "https://api.flutterwave.com/v3";

function secretKey(): string {
  const secret = process.env.FLUTTERWAVE_SECRET_KEY;
  if (!secret) throw new Error("Flutterwave is not configured");
  return secret;
}

function mapStatus(raw: string): TransactionStatus["status"] {
  const s = raw.toLowerCase();
  if (s === "successful" || s === "success") return "success";
  if (s === "failed" || s === "cancelled") return "failed";
  return "pending";
}

function toTransaction(tx: any): TransactionStatus {
  const raw = String(tx?.status ?? "unknown");
  return {
    status: mapStatus(raw),
    rawStatus: raw,
    reference: String(tx?.tx_ref ?? tx?.reference ?? ""),
    amount: Number.isFinite(Number(tx?.amount)) ? Number(tx.amount) : null,
    metadata: normalizeMetadata(tx?.meta ?? tx?.metadata),
  };
}

export const flutterwaveProvider: PaymentProvider = {
  id: "flutterwave",
  label: "Flutterwave",

  isConfigured: () => Boolean(process.env.FLUTTERWAVE_SECRET_KEY),

  async createCharge(input: CreateChargeInput): Promise<CreateChargeResult> {
    const res = await fetch(`${API}/payments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tx_ref: input.reference,
        amount: input.amount, // major units
        currency: input.currency,
        redirect_url: input.redirectUrl,
        customer: { email: input.email },
        customizations: { title: input.narration },
        meta: input.metadata,
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.status !== "success") {
      throw new Error(body?.message || `Flutterwave init failed (${res.status})`);
    }
    return {
      checkoutUrl: String(body.data.link),
      reference: input.reference,
    };
  },

  async getTransactionStatus(reference: string): Promise<TransactionStatus> {
    const res = await fetch(
      `${API}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${secretKey()}` } },
    );
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.status !== "success") {
      throw new Error(body?.message || `Flutterwave verify failed (${res.status})`);
    }
    return toTransaction(body.data);
  },

  async verifyWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    // Flutterwave sends a shared secret hash rather than an HMAC.
    const configured = process.env.FLUTTERWAVE_WEBHOOK_HASH ?? "";
    const received = headers.get("verif-hash") ?? "";
    if (!configured) return { valid: false, reason: "webhook_hash_not_configured" };
    const a = Buffer.from(received);
    const b = Buffer.from(configured);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { valid: false, reason: "invalid_signature" };
    }
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { valid: false, reason: "invalid_json" };
    }
    const tx = payload?.data ?? {};
    const isCharge =
      String(payload?.event ?? "") === "charge.completed" &&
      mapStatus(String(tx?.status ?? "")) === "success";
    return {
      valid: true,
      type: isCharge ? "charge.success" : "other",
      transaction: isCharge ? toTransaction(tx) : null,
    };
  },
};