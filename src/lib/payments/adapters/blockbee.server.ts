import { createHmac, timingSafeEqual } from "crypto";
import { SUBSCRIPTION_PLANS, type PlanId } from "../packs";

/**
 * BlockBee direct BEP-20 USDT deposits for subscriptions.
 * Admin → BlockBee stores the API key in payment_provider_config (provider "blockbee", secret_key_live).
 * Each checkout gets its own address; the callback URL carries an HMAC token of the
 * reference (keyed by the API key), so only BlockBee — who received that URL — can trigger crediting.
 */
export const BLOCKBEE_REF_PREFIX = "ntbb_";
const TICKER = "bep20/usdt";

let cached: { key: string | null; at: number } | null = null;

/** Clears cached BlockBee API key after admin update. */
export function invalidateBlockbeeKeyCache() {
  cached = null;
}
export async function blockbeeApiKey(): Promise<string | null> {
  if (!cached || Date.now() - cached.at > 30_000) {
    let key: string | null = null;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data } = await supabaseAdmin.from("payment_provider_config").select("secret_key_live").eq("provider", "blockbee").maybeSingle();
      key = (data?.secret_key_live ?? "").trim() || null;
    } catch { /* not configured */ }
    cached = { key, at: Date.now() };
  }
  return cached.key;
}

export function signReference(apiKey: string, reference: string) {
  return createHmac("sha256", apiKey).update(reference).digest("hex");
}

export function verifyReferenceToken(apiKey: string, reference: string, token: string) {
  const a = Buffer.from(token);
  const b = Buffer.from(signReference(apiKey, reference));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseBlockbeeReference(reference: string): { userId: string; plan: PlanId } | null {
  const m = /^ntbb_([0-9a-f-]{36})_(weekly|monthly|yearly)_[0-9a-f-]{36}$/.exec(reference);
  return m ? { userId: m[1], plan: m[2] as PlanId } : null;
}

export async function createBep20Deposit(input: { userId: string; plan: PlanId; origin: string }) {
  const apiKey = await blockbeeApiKey();
  if (!apiKey) throw new Error("USDT checkout is not configured yet. Please choose another currency.");
  const plan = SUBSCRIPTION_PLANS[input.plan];
  const reference = `${BLOCKBEE_REF_PREFIX}${input.userId}_${plan.id}_${crypto.randomUUID()}`;
  const callback = `${input.origin}/api/public/payments/blockbee?ref=${encodeURIComponent(reference)}&token=${signReference(apiKey, reference)}`;
  const url = `https://api.blockbee.io/${TICKER}/create/?apikey=${encodeURIComponent(apiKey)}&callback=${encodeURIComponent(callback)}&pending=0&convert=0&post=0`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || body?.status !== "success" || typeof body.address_in !== "string" || !body.address_in) {
    console.error("[blockbee] create failed", res.status, body?.error);
    throw new Error("USDT payment details are unavailable right now. Please retry or choose another currency.");
  }
  return { reference, address: body.address_in, amount: plan.usd.toFixed(2), network: "BEP-20 · BNB Smart Chain", plan: plan.id };
}
