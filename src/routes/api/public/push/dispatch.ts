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

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { sendPushToUser } = await import("@/lib/push.server");

        const { data: due, error } = await supabaseAdmin
          .from("scan_alerts")
          .select("id, user_id, pair, timeframe, zone_label, note")
          .eq("dismissed", false)
          .is("notified_at", null)
          .lte("remind_at", new Date().toISOString())
          .limit(200);

        if (error) return new Response(error.message, { status: 500 });

        let delivered = 0;
        for (const alert of due ?? []) {
          const title = `${alert.pair} · zone ready`;
          const body = `${alert.zone_label}${alert.timeframe ? ` (${alert.timeframe})` : ""} — run a fresh scan to check if it's still valid.`;
          const result = await sendPushToUser(alert.user_id, {
            title,
            body,
            url: "/scan",
            tag: `watch-${alert.id}`,
            requireInteraction: true,
          });
          delivered += result.sent;
          // Mirror it into the in-app bell so the reminder survives a missed push.
          await supabaseAdmin.from("notifications").insert({
            user_id: alert.user_id,
            type: "watch_ready",
            title,
            body,
            url: "/scan",
          });
          await supabaseAdmin
            .from("scan_alerts")
            .update({ notified_at: new Date().toISOString() })
            .eq("id", alert.id);
        }

        // Open positions from a Trade Management scan: remind the trader to
        // re-check the position once its review window comes round.
        const { data: rechecks } = await supabaseAdmin
          .from("trades")
          .select("id, user_id, pair, timeframe, management_action")
          .not("recheck_at", "is", null)
          .is("recheck_notified_at", null)
          .eq("scan_mode", "management")
          .lte("recheck_at", new Date().toISOString())
          .limit(200);

        for (const t of rechecks ?? []) {
          const title = `${t.pair} · time to re-check`;
          const body = `Your open ${t.pair}${t.timeframe ? ` ${t.timeframe}` : ""} position was last graded "${
            t.management_action ?? "HOLD"
          }". Run a Trade Management scan to see if that still holds.`;
          const result = await sendPushToUser(t.user_id, {
            title,
            body,
            url: "/scan",
            tag: `recheck-${t.id}`,
          });
          delivered += result.sent;
          await supabaseAdmin.from("notifications").insert({
            user_id: t.user_id,
            type: "position_recheck",
            title,
            body,
            url: "/scan",
            trade_id: t.id,
          });
          await supabaseAdmin
            .from("trades")
            .update({ recheck_notified_at: new Date().toISOString() })
            .eq("id", t.id);
        }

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
          processed: (due?.length ?? 0) + (rechecks?.length ?? 0),
          delivered,
          engagement,
          paymentReconcile,
        });
      },
    },
  },
});
