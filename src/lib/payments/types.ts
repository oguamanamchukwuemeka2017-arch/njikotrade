/**
 * Provider-agnostic payment contract.
 *
 * Every provider adapter (Korapay, Paystack, Flutterwave, …) implements this
 * interface. Checkout and webhook logic only ever talk to this shape, so
 * switching providers is a config/adapter change, never a rewrite.
 *
 * Money is always expressed in MAJOR units (e.g. naira, not kobo). Adapters
 * convert to whatever unit their API expects.
 */

export type PaymentProviderId = "korapay" | "paystack" | "flutterwave" | "crypto";

export type ChargeStatus = "success" | "pending" | "failed";

export interface CreateChargeInput {
  /** Our own unique reference; also used for idempotent crediting. */
  reference: string;
  /** Amount in major units (NGN). */
  amount: number;
  currency: string;
  email: string;
  narration: string;
  redirectUrl: string;
  notificationUrl: string;
  /** Arbitrary key/value pairs echoed back on verify + webhook. */
  metadata: Record<string, string>;
}

export interface CreateChargeResult {
  /** Hosted checkout page the browser is sent to. */
  checkoutUrl: string;
  /** Provider-confirmed reference (usually equal to the one we sent). */
  reference: string;
}

export interface TransactionStatus {
  status: ChargeStatus;
  /** Raw provider status string, for logging/UI. */
  rawStatus: string;
  reference: string;
  /** Amount in major units, when the provider reports it. */
  amount: number | null;
  /** ISO currency the provider settled in, when reported. */
  currency?: string;
  metadata: Record<string, string>;
}

export interface WebhookRequest {
  rawBody: string;
  headers: Headers;
}

export type WebhookResult =
  | { valid: false; reason: string }
  | {
      valid: true;
      /** Normalised event name; only "charge.success" is acted on today. */
      type: "charge.success" | "other";
      transaction: TransactionStatus | null;
    };

export interface PaymentProvider {
  readonly id: PaymentProviderId;
  readonly label: string;
  /** True when the required secret(s) are present in the environment. */
  isConfigured(): boolean;
  createCharge(input: CreateChargeInput): Promise<CreateChargeResult>;
  getTransactionStatus(reference: string): Promise<TransactionStatus>;
  verifyWebhook(req: WebhookRequest): Promise<WebhookResult>;
}

/** Providers report metadata loosely; normalise everything to strings. */
export function normalizeMetadata(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "object") continue;
    out[k] = String(v);
  }
  return out;
}