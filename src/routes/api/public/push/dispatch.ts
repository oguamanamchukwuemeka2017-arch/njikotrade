import { createFileRoute } from "@tanstack/react-router";

/**
 * Cron endpoint: delivers due watch/trade alerts as real Web Push messages,
 * so users are notified even when the app is closed.
 * Protected by a shared secret header — never call it from the browser.
 */
export const Route = createFileRoute("/api/public/push/dispatch")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env["PUSH_DISPATCH_SECRET"];
        const provided = request.headers.get("x-dispatch-secret");
        if (!expected || provided !== expected) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { dispatchDueScanAlerts } = await import("@/lib/scan-reminders.server");

        const alertDispatch = await dispatchDueScanAlerts({ limit: 200 });
        const delivered = alertDispatch.delivered;

        // Scheduled engagement campaigns ride the same cron tick; the daily
        // dedupe log keeps each user to one push per campaign per day.
        let engagement: unknown = { skipped: true };
        try {
          const { campaignForNow, runEngagementCampaign } = await import("@/lib/engagement.server");
          const kind = campaignForNow();
          if (kind) engagement = await runEngagementCampaign(kind);
        } catch (err) {
          engagement = { error: err instanceof Error ? err.message : "engagement failed" };
        }

        let paymentReconcile: unknown = { skipped: true };
        try {
          const { createDefaultRecoveryDeps, reconcileDuePendingPayments } = await import(
            "@/lib/payments/recovery.server"
          );
          paymentReconcile = await reconcileDuePendingPayments(createDefaultRecoveryDeps(), { limit: 15 });
        } catch (err) {
          paymentReconcile = { error: err instanceof Error ? err.message : "reconcile failed" };
        }

        return Response.json({
          processed: alertDispatch.claimed,
          delivered,
          alerts: alertDispatch,
          engagement,
          paymentReconcile,
        });
      },
    },
  },
});
