import { createFileRoute } from "@tanstack/react-router";

/**
 * BlockBee domain-ownership verification.
 *
 * BlockBee fetches https://njikotrade.com/.well-known/blockbee-verification.txt
 * and requires a plain 200 with the exact token below — no redirect, no HTML.
 * The static copy lives in public/.well-known/ and is served first when the
 * build ships it; this handler is the fallback so the path never 404s.
 */
const VERIFICATION_BODY = "blockbee-verification=253233b2b302d528df22288f81341dbc";

export const Route = createFileRoute("/.well-known/blockbee-verification.txt")({
  server: {
    handlers: {
      GET: () =>
        new Response(VERIFICATION_BODY, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          },
        }),
    },
  },
});
