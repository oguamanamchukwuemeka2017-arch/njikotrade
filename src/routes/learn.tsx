import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ChevronDown, PlayCircle, GraduationCap } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { groupByTopic, useTutorials, youtubeEmbed, youtubeThumb, type Tutorial } from "@/lib/tutorials";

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
  const { data: videos = [], isLoading } = useTutorials();
  const groups = groupByTopic(videos);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [playing, setPlaying] = useState<Tutorial | null>(null);

  return (
    <AppShell title="Learn NjikoTrade" subtitle="Short videos on scanning, signals and account setup">
      {isLoading && <div className="mt-4 text-sm text-muted-foreground">Loading tutorials…</div>}

      {!isLoading && groups.length === 0 && (
        <div className="mt-6 rounded-2xl border border-border/60 bg-card p-6 text-center">
          <GraduationCap className="mx-auto h-8 w-8 text-primary" />
          <div className="mt-2 text-sm font-bold">No tutorials yet</div>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Video guides will show up here as soon as they&apos;re published.
          </p>
        </div>
      )}

      <div className="mt-2 space-y-3">
        {groups.map((g) => {
          const open = openMap[g.topic] ?? (topic ? g.topic === topic : true);
          return (
            <section key={g.topic} className="overflow-hidden rounded-2xl border border-border/60 bg-card">
              <button
                onClick={() => setOpenMap((m) => ({ ...m, [g.topic]: !open }))}
                className="flex w-full items-center gap-2 px-4 py-3 text-left"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold">{g.topic}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {g.items.length} video{g.items.length === 1 ? "" : "s"}
                  </div>
                </div>
                <ChevronDown className={cn("ml-auto h-4 w-4 shrink-0 transition", open && "rotate-180")} />
              </button>
              {open && (
                <div className="divide-y divide-border/60 border-t border-border/60">
                  {g.items.map((v) => (
                    <button
                      key={v.id}
                      onClick={() => setPlaying(v)}
                      className="flex w-full items-start gap-3 px-3 py-3 text-left hover:bg-background/40"
                    >
                      <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg bg-background">
                        {youtubeThumb(v.url) && (
                          <img
                            src={youtubeThumb(v.url)!}
                            alt={`${v.title} thumbnail`}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        )}
                        <PlayCircle className="absolute inset-0 m-auto h-6 w-6 text-primary drop-shadow" />
                        {v.duration && (
                          <span className="absolute bottom-0.5 right-0.5 rounded bg-background/85 px-1 text-[9px] font-bold">
                            {v.duration}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-semibold leading-snug">{v.title}</div>
                        {v.description && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                            {v.description}
                          </p>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <Dialog open={!!playing} onOpenChange={(o) => !o && setPlaying(null)}>
        <DialogContent className="max-w-md gap-3 p-4">
          <DialogTitle className="pr-6 text-sm font-bold">{playing?.title}</DialogTitle>
          {playing && youtubeEmbed(playing.url) ? (
            <div className="aspect-video w-full overflow-hidden rounded-xl bg-black">
              <iframe
                src={youtubeEmbed(playing.url)!}
                title={playing.title}
                className="h-full w-full"
                allow="accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
              />
            </div>
          ) : (
            <a
              href={playing?.url}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-semibold text-primary underline"
            >
              Open video
            </a>
          )}
          {playing?.description && (
            <p className="text-[12px] leading-relaxed text-muted-foreground">{playing.description}</p>
          )}
          <a
            href={playing?.url}
            target="_blank"
            rel="noreferrer"
            className="text-[11px] font-semibold text-muted-foreground underline"
          >
            Watch on YouTube
          </a>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
