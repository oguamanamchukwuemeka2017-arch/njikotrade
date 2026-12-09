import { createFileRoute } from "@tanstack/react-router";

/**
 * Cron endpoint for the scheduled engagement pushes (London open, New York
 * open, 24h inactive nudge). Protected by the same shared secret as /dispatch.
 * Body may pass { "kind": "london_open" } to force a campaign; otherwise the
 * campaign is derived from the current UTC time window.
 */
export const Route = createFileRoute("/api/public/push/engagement")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env["PUSH_DISPATCH_SECRET"];
        const provided = request.headers.get("x-dispatch-secret");
        if (!expected || provided !== expected) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { campaignForNow, runEngagementCampaign, CAMPAIGNS } = await import("@/lib/engagement.server");

        let forced: string | undefined;
        try {
          const body = (await request.json()) as { kind?: string };
          forced = body?.kind;
        } catch {
          /* empty body is fine */
        }

        const kind = forced && forced in CAMPAIGNS ? (forced as keyof typeof CAMPAIGNS) : campaignForNow();
        if (!kind) return Response.json({ skipped: true, reason: "outside campaign window" });

        const result = await runEngagementCampaign(kind);
        return Response.json(result);
      },
    },
  },
});
