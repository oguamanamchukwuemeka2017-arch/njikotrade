import { createFileRoute } from "@tanstack/react-router";

/**
 * Legacy Korapay webhook URL. Kept so a dashboard already pointing here keeps
 * working; all logic lives in the provider-agnostic handler.
 */
export const Route = createFileRoute("/api/public/korapay-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { getProvider } = await import("@/lib/payments/registry.server");
        const provider = getProvider("korapay")!;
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
          if (!outcome.credited) return new Response(outcome.reason, { status: 400 });
        } catch (e) {
          console.error("korapay webhook credit failed", e);
          return new Response("Credit failed", { status: 500 });
        }
        return new Response("ok");
      },
    },
  },
});