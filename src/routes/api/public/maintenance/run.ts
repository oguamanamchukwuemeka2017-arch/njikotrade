import { createFileRoute } from "@tanstack/react-router";

/**
 * Server-authorized periodic maintenance endpoint:
 * - Bounded daily subscription refills & expiry cleanup (00:00 UTC / 01:00 WAT)
 * - Bounded stale scan-job reconciliation (`reconcile_stale_scan_jobs`)
 *
 * Protected by PUSH_DISPATCH_SECRET (`x-dispatch-secret`). Never callable anonymously.
 */
export const Route = createFileRoute("/api/public/maintenance/run")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleMaintenanceRunRequest } = await import("@/lib/maintenance.server");
        return handleMaintenanceRunRequest(request);
      },
    },
  },
});
