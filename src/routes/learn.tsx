import { createFileRoute } from "@tanstack/react-router";
import { VideosPageContent } from "@/components/VideosPageContent";

export const Route = createFileRoute("/learn")({
  head: () => ({
    meta: [
      { title: "Learn NjikoTrade · Video Tutorials" },
      {
        name: "description",
        content:
          "Short video tutorials on scanning charts, reading NjikoTrade signals, gates, account setup and trade management.",
      },
      { property: "og:title", content: "Learn NjikoTrade · Video Tutorials" },
      {
        property: "og:description",
        content: "Watch quick tutorials on scanning charts, reading signals, gates and account setup.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>): { topic?: string } =>
    typeof s.topic === "string" && s.topic ? { topic: s.topic } : {},
  component: LearnPage,
});

function LearnPage() {
  const { topic } = Route.useSearch();
  return <VideosPageContent topic={topic} />;
}
