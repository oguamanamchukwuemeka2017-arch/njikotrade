import { createFileRoute } from "@tanstack/react-router";

/**
 * Provider-agnostic payment webhook: /api/public/payments/{korapay|paystack|flutterwave}
 * Signature verification is delegated to the matching adapter; crediting is shared.
 */
export const Route = createFileRoute("/api/public/payments/$provider")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { getProvider } = await import("@/lib/payments/registry.server");
        const provider = getProvider(params.provider);
        if (!provider) return new Response("Unknown provider", { status: 404 });
        if (!provider.isConfigured()) return new Response("Not configured", { status: 500 });

        const rawBody = await request.text();
        const result = await provider.verifyWebhook({ rawBody, headers: request.headers });
        if (!result.valid) {
          return new Response(result.reason, {
            status: result.reason === "invalid_json" ? 400 : 401,
          });
        }
        if (result.type !== "charge.success" || !result.transaction) {
          return new Response("ignored");
        }

        const { creditFromTransaction } = await import("@/lib/payments/credit.server");
        try {
          const outcome = await creditFromTransaction(result.transaction);
          if (!outcome.credited) {
            console.error(`${provider.id} webhook not credited:`, outcome.reason);
            return new Response(outcome.reason, { status: 400 });
          }
        } catch (e) {
          console.error(`${provider.id} webhook credit failed`, e);
          return new Response("Credit failed", { status: 500 });
        }
        return new Response("ok");
      },
    },
  },
});