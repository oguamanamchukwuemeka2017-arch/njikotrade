import { createFileRoute } from "@tanstack/react-router";

/**
 * Background recovery endpoint for delayed bank transfers whose Korapay webhook
 * was missed or retried. Protected by PUSH_DISPATCH_SECRET (`x-dispatch-secret`).
 */
export const Route = createFileRoute("/api/public/payments/reconcile")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env["PUSH_DISPATCH_SECRET"];
        const provided = request.headers.get("x-dispatch-secret");
        if (!expected || provided !== expected) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { createDefaultRecoveryDeps, reconcileDuePendingPayments } = await import(
          "@/lib/payments/recovery.server"
        );
        const result = await reconcileDuePendingPayments(createDefaultRecoveryDeps(), { limit: 25 });
        return Response.json(result);
      },
    },
  },
});
