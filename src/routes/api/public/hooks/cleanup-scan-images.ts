import { createFileRoute } from "@tanstack/react-router";

/**
 * Cron endpoint: deletes raw chart screenshots that are no longer needed.
 *
 * Scan uploads are throwaway — once grading finishes, the score/gates/levels
 * live in `trades`, so only images still attached to a trade shared to the
 * feed are kept. Runs on a 5-minute cadence, with a daily 24h safety-net pass.
 */
export const Route = createFileRoute("/api/public/hooks/cleanup-scan-images")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Protected by shared secret header — never trust public Supabase keys.
        const secret = process.env["PUSH_DISPATCH_SECRET"];
        const provided = request.headers.get("x-dispatch-secret");
        if (!secret || provided !== secret) {
          return new Response("Unauthorized", { status: 401 });
        }

        let olderThanMinutes = 5;
        try {
          const body = (await request.json()) as { older_than_minutes?: number };
          if (typeof body?.older_than_minutes === "number") {
            // Never below 5 minutes — in-flight scans must keep their upload.
            olderThanMinutes = Math.min(Math.max(Math.round(body.older_than_minutes), 5), 60 * 24 * 30);
          }
        } catch {
          // empty body → default 5-minute sweep
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { cleanupScanImages } = await import("@/lib/chart-cleanup.server");
        const out = await cleanupScanImages(supabaseAdmin as any, olderThanMinutes);

        // Same cadence sweeps creator calls whose review deadline has passed
        // with no reported result, flagging them Unresolved.
        let unresolvedFlagged: number | null = null;
        try {
          const { data } = await supabaseAdmin.rpc("flag_unresolved_trades");
          unresolvedFlagged = typeof data === "number" ? data : null;
        } catch {
          // A sweep failure must never fail image cleanup.
        }
        return Response.json({ ...out, unresolved_flagged: unresolvedFlagged });
      },
    },
  },
});
