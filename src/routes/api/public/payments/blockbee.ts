import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

/**
 * BlockBee BEP-20 USDT callback. Trust comes from the per-payment HMAC token in the
 * callback URL (only BlockBee knows it). Credits only confirmed (pending=0) payments
 * of at least the plan price; crediting is idempotent on the reference.
 */
const OK = () => new Response("*ok*");

async function handle(params: URLSearchParams) {
  const parsed = z.object({
    ref: z.string().max(120), token: z.string().regex(/^[0-9a-f]{64}$/),
    value_coin: z.coerce.number().nonnegative(), pending: z.string().optional(), txid_in: z.string().max(200).optional(),
  }).safeParse(Object.fromEntries(params));
  if (!parsed.success) return new Response("bad request", { status: 400 });
  const { ref, token, value_coin, pending } = parsed.data;
  const bb = await import("@/lib/payments/adapters/blockbee.server");
  const apiKey = await bb.blockbeeApiKey();
  if (!apiKey) return new Response("Not configured", { status: 500 });
  if (!bb.verifyReferenceToken(apiKey, ref, token)) return new Response("invalid token", { status: 401 });
  const meta = bb.parseBlockbeeReference(ref);
  if (!meta) return new Response("invalid reference", { status: 400 });
  if (pending === "1") return new Response("pending"); // wait for the confirmed callback
  const { creditFromTransaction } = await import("@/lib/payments/credit.server");
  try {
    const outcome = await creditFromTransaction({
      status: "success", rawStatus: "confirmed", reference: ref, amount: value_coin, currency: "USD",
      metadata: { user_id: meta.userId, plan: meta.plan, credits: "0", currency: "USD" },
    } as never);
    if (!outcome.credited) {
      console.error("blockbee not credited:", outcome.reason, ref);
      return OK(); // underpaid: stop retries; admin can review
    }
  } catch (e) {
    console.error("blockbee credit failed", e);
    return new Response("Credit failed", { status: 500 });
  }
  return OK();
}

export const Route = createFileRoute("/api/public/payments/blockbee")({
  server: {
    handlers: {
      GET: async ({ request }) => handle(new URL(request.url).searchParams),
      POST: async ({ request }) => {
        const url = new URL(request.url);
        const form = new URLSearchParams(await request.text());
        for (const [k, v] of url.searchParams) form.set(k, v); // ref/token from our URL win
        return handle(form);
      },
    },
  },
});
