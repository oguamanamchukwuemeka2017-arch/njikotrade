import { createHmac, timingSafeEqual } from "crypto";
import { USDT_NETWORKS, parseCryptoDeposit, type UsdtNetwork } from "../crypto-checkout";
import type {
  CreateChargeInput,
  CreateChargeResult,
  PaymentProvider,
  TransactionStatus,
  WebhookRequest,
  WebhookResult,
} from "../types";

/**
 * Crypto (USDT) via NOWPayments hosted invoices.
 * Admin → Crypto stores: API key (secret_key_test/live) and IPN secret (public_key_test/live).
 * Live toggle picks api.nowpayments.io vs the sandbox. The hosted invoice
 * converts the fixed USD price into USDT after the payer chooses a network.
 * Our order_id encodes `ntcrypto_<userId>_<credits>_<rand>`; IPNs are HMAC-signed, so it's trusted.
 */

type Cfg = { apiKey: string | null; ipnSecret: string | null; live: boolean };
let cached: { value: Cfg; at: number } | null = null;

/** Clears cached legacy NOWPayments credentials after admin update. */
export function invalidateCryptoKeyCache() {
  cached = null;
}

async function config(): Promise<Cfg> {
  if (!cached || Date.now() - cached.at > 30_000) {
    let value: Cfg = { apiKey: null, ipnSecret: null, live: true };
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data } = await supabaseAdmin
        .from("payment_provider_config")
        .select("secret_key_test, secret_key_live, public_key_test, public_key_live, live")
        .eq("provider", "crypto")
        .maybeSingle();
      const live = Boolean(data?.live);
      value = {
        live,
        apiKey: ((live ? data?.secret_key_live : data?.secret_key_test) ?? "").trim() || null,
        ipnSecret: ((live ? data?.public_key_live : data?.public_key_test) ?? "").trim() || null,
      };
    } catch {
      /* keep defaults */
    }
    cached = { value, at: Date.now() };
  }
  return cached.value;
}

const apiBase = (live: boolean) =>
  live ? "https://api.nowpayments.io/v1" : "https://api-sandbox.nowpayments.io/v1";

async function paymentApi(path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = await config();
  if (!cfg.apiKey || !cfg.ipnSecret) throw new Error("USDT checkout is not configured yet. Please choose another currency.");
  const response = await fetch(`${apiBase(cfg.live)}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-api-key": cfg.apiKey, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !result) {
    const code = String(result?.code ?? "");
    if (/MIN|SMALL/i.test(code)) throw new Error("This plan is below the network's minimum payment. Try the other network or another currency.");
    if (/CURRENCY/i.test(code)) throw new Error("This USDT network is temporarily unavailable. Try the other network.");
    throw new Error("USDT payment details are unavailable right now. Please retry or choose another currency.");
  }
  return result;
}

/** Live USDT networks with NOWPayments' current minimum payment in USD (null if unknown). */
export async function getUsdtNetworks() {
  const result = await paymentApi("/currencies?fixed_rate=false");
  const currencies = Array.isArray(result.currencies) ? result.currencies.map((c) => String(c).toLowerCase()) : [];
  const live = USDT_NETWORKS.filter((network) => currencies.includes(network.id));
  return Promise.all(live.map(async (network) => {
    let minUsd: number | null = null;
    try {
      const m = await paymentApi(`/min-amount?currency_from=${network.id}&currency_to=${network.id}&fiat_equivalent=usd`);
      const v = Number(m.fiat_equivalent ?? m.min_amount);
      if (Number.isFinite(v) && v > 0) minUsd = Math.ceil(v * 100) / 100;
    } catch { /* unknown minimum — let the payment request decide */ }
    return { id: network.id, label: network.label, minUsd };
  }));
}

export async function createUsdtDeposit(input: { amount: number; reference: string; narration: string; network: UsdtNetwork; notificationUrl: string }) {
  const result = await paymentApi("/payment", {
    price_amount: input.amount, price_currency: "usd", pay_currency: input.network,
    order_id: input.reference, order_description: input.narration,
    ipn_callback_url: input.notificationUrl, is_fixed_rate: false, is_fee_paid_by_user: false,
  });
  return parseCryptoDeposit(result, input.reference, input.network);
}

export async function readUsdtPayment(paymentId: string, userId: string) {
  const result = await paymentApi(`/payment/${encodeURIComponent(paymentId)}`);
  const reference = String(result.order_id ?? "");
  if (parseOrderId(reference).user_id !== userId) throw new Error("Payment does not belong to this account.");
  return { reference, status: String(result.payment_status ?? "waiting") };
}

export const CRYPTO_REF_PREFIX = "ntcrypto_";

/** Deep key-sorted JSON, as NOWPayments signs it. */
function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === "object") {
    return Object.keys(v as object)
      .sort()
      .reduce<Record<string, unknown>>((o, k) => {
        o[k] = sortDeep((v as Record<string, unknown>)[k]);
        return o;
      }, {});
  }
  return v;
}

function mapStatus(raw: string): TransactionStatus["status"] {
  if (raw === "finished") return "success";
  if (raw === "failed" || raw === "expired" || raw === "refunded") return "failed";
  return "pending";
}

function parseOrderId(orderId: string): { user_id?: string; credits?: string; plan?: string; deposit?: string } {
  const m = /^ntcrypto_([0-9a-f-]{36})_(\d+|weekly|monthly|yearly|deposit)_/.exec(orderId);
  if (!m) return {};
  if (m[2] === "deposit") return { user_id: m[1], credits: "0", deposit: "1" };
  return /^\d+$/.test(m[2]) ? { user_id: m[1], credits: m[2] } : { user_id: m[1], credits: "0", plan: m[2] };
}

export const cryptoProvider: PaymentProvider = {
  id: "crypto",
  label: "Crypto (USDT)",

  isConfigured: () => cached === null || Boolean(cached.value.apiKey),

  async createCharge(input: CreateChargeInput): Promise<CreateChargeResult> {
    const cfg = await config();
    if (!cfg.apiKey) throw new Error("Crypto payments are not configured");
    const base = apiBase(cfg.live);
    const headers = { "x-api-key": cfg.apiKey, "Content-Type": "application/json" };

    // Ask NOWPayments which USDT tickers are live right now; pick a low-fee one.
    let candidates: (string | null)[] = [];
    try {
      const r = await fetch(`${base}/currencies?fixed_rate=false`, { headers });
      const j: any = await r.json().catch(() => null);
      const active = new Set<string>(
        (Array.isArray(j?.currencies) ? j.currencies : []).map((c: unknown) => String(c).toLowerCase()),
      );
      candidates = ["usdttrc20", "usdtbsc", "usdtmatic", "usdterc20"].filter((t) => active.has(t));
    } catch {
      /* fall through to the open selector */
    }
    // Final fallback: no pre-selection — payer picks any asset on the hosted page.
    candidates = [...candidates.slice(0, 2), null];

    let body: any = null;
    let res: Response | null = null;
    for (const payCurrency of candidates) {
      res = await fetch(`${base}/invoice`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          price_amount: input.amount,
          price_currency: "usd",
          ...(payCurrency ? { pay_currency: payCurrency } : {}),
          order_id: input.reference,
          order_description: input.narration,
          ipn_callback_url: input.notificationUrl,
          success_url: input.redirectUrl,
          cancel_url: input.redirectUrl,
          is_fee_paid_by_user: false,
        }),
      });
      body = await res.json().catch(() => null);
      if (res.ok && body?.invoice_url) break;
      console.warn("[crypto] invoice failed for", payCurrency ?? "open selector", res.status, body?.message);
    }
    if (!res?.ok || !body?.invoice_url) {
      throw new Error(body?.message || `Crypto checkout failed (${res?.status ?? 0})`);
    }
    const checkoutUrl = new URL(String(body.invoice_url));
    if (checkoutUrl.protocol !== "https:" || !/(^|\.)nowpayments\.io$/.test(checkoutUrl.hostname)) {
      throw new Error("Crypto checkout returned an unexpected payment page");
    }
    return { checkoutUrl: checkoutUrl.toString(), reference: input.reference };
  },

  // Crypto confirms on-chain asynchronously; crediting happens via the IPN webhook.
  async getTransactionStatus(reference: string): Promise<TransactionStatus> {
    return { status: "pending", rawStatus: "awaiting_confirmation", reference, amount: null, metadata: {} };
  },

  async verifyWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    const cfg = await config();
    if (!cfg.ipnSecret) return { valid: false, reason: "ipn_secret_missing" };
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { valid: false, reason: "invalid_json" };
    }
    const signature = headers.get("x-nowpayments-sig") ?? "";
    const expected = createHmac("sha512", cfg.ipnSecret)
      .update(JSON.stringify(sortDeep(payload)))
      .digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { valid: false, reason: "invalid_signature" };
    }
    const raw = String(payload?.payment_status ?? "unknown");
    const status = mapStatus(raw);
    const reference = String(payload?.order_id ?? "");
    if (status !== "success" || !reference.startsWith(CRYPTO_REF_PREFIX)) {
      return { valid: true, type: "other", transaction: null };
    }
    const amount = Number(payload?.price_amount);
    return {
      valid: true,
      type: "charge.success",
      transaction: {
        status,
        rawStatus: raw,
        reference,
        amount: Number.isFinite(amount) ? amount : null,
        currency: "USD",
        metadata: { ...parseOrderId(reference), currency: "USD" } as Record<string, string>,
      },
    };
  },
};
