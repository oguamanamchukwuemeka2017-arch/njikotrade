import { createFileRoute } from "@tanstack/react-router";

/**
 * Cron endpoint: delivers due watch/trade alerts as real Web Push messages,
 * so users are notified even when the app is closed.
 * Supports `?scope=reminders` for isolated reminder-only dispatch ticks.
 * Protected by a shared secret header — never call it from the browser.
 */
export const Route = createFileRoute("/api/public/push/dispatch")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handlePushDispatchRequest } = await import("@/lib/push-dispatch.server");
        return handlePushDispatchRequest(request);
      },
    },
  },
});
