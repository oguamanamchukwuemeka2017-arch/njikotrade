import { createFileRoute } from "@tanstack/react-router";

/**
 * Legacy Korapay webhook URL. Kept so dashboards pointing here continue working
 * with the same HMAC verification, Korapay re-verification, and idempotent crediting.
 */
export const Route = createFileRoute("/api/public/korapay-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { createDefaultRecoveryDeps, processPaymentWebhook } = await import("@/lib/payments/recovery.server");
        const rawBody = await request.text();
        const out = await processPaymentWebhook(createDefaultRecoveryDeps(), {
          providerId: "korapay",
          rawBody,
          headers: request.headers,
        });
        return new Response(out.body, { status: out.statusCode });
      },
    },
  },
});
