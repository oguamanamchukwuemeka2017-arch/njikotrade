import { createFileRoute } from "@tanstack/react-router";

/**
 * Provider-agnostic payment webhook: /api/public/payments/{korapay|paystack|flutterwave}
 * Signature verification, Korapay status re-check, and idempotent crediting live in recovery.server.ts.
 */
export const Route = createFileRoute("/api/public/payments/$provider")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { createDefaultRecoveryDeps, processPaymentWebhook } = await import("@/lib/payments/recovery.server");
        const rawBody = await request.text();
        const out = await processPaymentWebhook(createDefaultRecoveryDeps(), {
          providerId: params.provider,
          rawBody,
          headers: request.headers,
        });
        return new Response(out.body, { status: out.statusCode });
      },
    },
  },
});
