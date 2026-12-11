import { createFileRoute } from "@tanstack/react-router";
import { VideosPageContent } from "@/components/VideosPageContent";

export const Route = createFileRoute("/videos")({
  head: () => ({
    meta: [
      { title: "Videos & Learn · NjikoTrade" },
      {
        name: "description",
        content:
          "Short YouTube video tutorials on scanning charts, reading NjikoTrade signals, gates, account setup and trade management.",
      },
      { property: "og:title", content: "Videos & Learn · NjikoTrade" },
      {
        property: "og:description",
        content: "Watch quick YouTube tutorials on scanning charts, reading signals, gates and account setup.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>): { topic?: string } =>
    typeof s.topic === "string" && s.topic ? { topic: s.topic } : {},
  component: VideosPage,
});

function VideosPage() {
  const { topic } = Route.useSearch();
  return <VideosPageContent topic={topic} />;
}
