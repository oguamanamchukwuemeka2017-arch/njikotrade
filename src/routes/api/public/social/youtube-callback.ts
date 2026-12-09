import { createFileRoute } from "@tanstack/react-router";

/**
 * Google OAuth callback for the "Follow & Earn" YouTube task.
 *
 * Public by necessity (Google redirects the browser here), but nothing is
 * trusted from the query string except the HMAC-signed `state` token we issued
 * ourselves. The 5 CR is only awarded after the YouTube Data API confirms an
 * actual subscription to the configured channel.
 */
export const Route = createFileRoute("/api/public/social/youtube-callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const back = (status: string) =>
          Response.redirect(`${url.origin}/wallet?yt=${status}`, 302);

        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        if (!code || !state) return back("error");

        const { decodeState } = await import("@/lib/social-state.server");
        const payload = await decodeState(state);
        if (!payload) return back("error");

        const clientId = process.env["GOOGLE_OAUTH_CLIENT_ID"];
        const clientSecret = process.env["GOOGLE_OAUTH_CLIENT_SECRET"];
        if (!clientId || !clientSecret) return back("unconfigured");

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: link } = await supabaseAdmin
          .from("social_links")
          .select("channel_id")
          .eq("platform", "youtube")
          .maybeSingle();
        const channelId = link?.channel_id?.trim();
        if (!channelId) return back("unconfigured");

        // 1. Exchange the one-time code for a short-lived access token.
        const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: `${url.origin}/api/public/social/youtube-callback`,
            grant_type: "authorization_code",
          }),
        });
        if (!tokenRes.ok) return back("error");
        const token = (await tokenRes.json()) as { access_token?: string };
        if (!token.access_token) return back("error");

        // 2. Ask the YouTube Data API whether this Google account subscribes.
        const subRes = await fetch(
          `https://www.googleapis.com/youtube/v3/subscriptions?part=snippet&mine=true&forChannelId=${encodeURIComponent(channelId)}`,
          { headers: { Authorization: `Bearer ${token.access_token}` } },
        );
        if (!subRes.ok) return back("error");
        const subs = (await subRes.json()) as { items?: unknown[] };
        if (!subs.items || subs.items.length === 0) return back("nosub");

        // 3. Confirmed subscriber → award, device-gated by the database.
        const { data: result, error } = await supabaseAdmin.rpc("award_social_task", {
          _user_id: payload.uid,
          _platform: "youtube",
          _fingerprint: payload.fp,
          _legacy_fingerprint: (payload.legacy ?? null) as unknown as string,
          _verified: true,
        });
        if (error) return back("error");
        const out = result as { granted?: boolean; reason?: string } | null;
        if (out?.granted) return back("ok");
        if (out?.reason === "steps_pending") return back("steps");
        return back(out?.reason === "device_already_claimed" ? "device" : "claimed");
      },
    },
  },
});
