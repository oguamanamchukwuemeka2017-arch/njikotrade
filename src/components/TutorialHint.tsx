import { Link } from "@tanstack/react-router";
import { HelpCircle } from "lucide-react";
import { useTutorials } from "@/lib/tutorials";
import { cn } from "@/lib/utils";

/**
 * Small "?" affordance next to a complex section. Renders nothing when no
 * tutorial exists for that category, so links are never broken.
 */
export function TutorialHint({ topic, className }: { topic: string; className?: string }) {
  const { data: videos = [] } = useTutorials();
  const has = videos.some((v) => (v.topic ?? "").trim().toLowerCase() === topic.trim().toLowerCase());
  if (!has) return null;
  return (
    <Link
      to="/learn"
      search={{ topic }}
      aria-label={`Watch tutorial: ${topic}`}
      onClick={(e) => e.stopPropagation()}
      className={cn("inline-grid h-4 w-4 place-items-center text-muted-foreground hover:text-primary", className)}
    >
      <HelpCircle className="h-3.5 w-3.5" />
    </Link>
  );
}
