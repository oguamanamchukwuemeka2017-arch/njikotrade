import { useEffect } from "react";
import { createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { storePendingReferral } from "@/lib/referral";

export const Route = createFileRoute("/ref/$handle")({
  head: () => ({
    meta: [
      { title: "Join NjikoTrade · Invite" },
      { name: "description", content: "You've been invited to NjikoTrade — AI-graded trade setups and a community of traders." },
      { property: "og:title", content: "Join NjikoTrade · Invite" },
      { property: "og:description", content: "You've been invited to NjikoTrade — AI-graded trade setups and a community of traders." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ReferralLanding,
});

function ReferralLanding() {
  const { handle } = useParams({ from: "/ref/$handle" });
  const navigate = useNavigate();

  useEffect(() => {
    storePendingReferral(handle);
    navigate({ to: "/auth", replace: true });
  }, [handle, navigate]);

  return (
    <main className="grid min-h-dvh place-items-center bg-background px-6 text-center">
      <div>
        <h1 className="text-lg font-black">Joining via @{handle.replace(/^@/, "")}</h1>
        <p className="mt-1 text-xs text-muted-foreground">Taking you to sign up…</p>
        <Loader2 className="mx-auto mt-4 h-5 w-5 animate-spin text-primary" />
      </div>
    </main>
  );
}