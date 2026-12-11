import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, PlayCircle, GraduationCap } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  getUnseenVideoIds,
  groupByTopic,
  markVideosSeen,
  readSeenVideosState,
  useTutorials,
  youtubeEmbed,
  youtubeThumb,
  type Tutorial,
} from "@/lib/tutorials";

export function VideosPageView({
  videos,
  isLoading,
  topic,
  unseenIds,
}: {
  videos: Tutorial[];
  isLoading?: boolean;
  topic?: string;
  unseenIds?: Set<string>;
}) {
  const groups = useMemo(() => groupByTopic(videos), [videos]);
  const [selectedTopic, setSelectedTopic] = useState<string | null>(topic ?? null);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [playing, setPlaying] = useState<Tutorial | null>(null);

  useEffect(() => {
    setSelectedTopic(topic ?? null);
  }, [topic]);

  const visibleGroups = useMemo(() => {
    if (!selectedTopic) return groups;
    const match = groups.filter((g) => g.topic.toLowerCase() === selectedTopic.toLowerCase());
    return match.length > 0 ? match : groups;
  }, [groups, selectedTopic]);

  return (
    <>
      {isLoading && <div className="mt-4 text-sm text-muted-foreground">Loading tutorials…</div>}

      {!isLoading && groups.length === 0 && (
        <div className="mt-6 rounded-2xl border border-border/60 bg-card p-6 text-center">
          <GraduationCap className="mx-auto h-8 w-8 text-primary" />
          <div className="mt-2 text-sm font-bold text-foreground">No tutorials yet</div>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Video guides will show up here as soon as they&apos;re published.
          </p>
        </div>
      )}

      {groups.length > 1 && (
        <div className="mt-2 flex gap-1.5 overflow-x-auto pb-2">
          <button
            type="button"
            onClick={() => setSelectedTopic(null)}
            className={cn(
              "shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition",
              !selectedTopic
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border/60 bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            All ({videos.length})
          </button>
          {groups.map((g) => {
            const active = selectedTopic?.toLowerCase() === g.topic.toLowerCase();
            return (
              <button
                key={g.topic}
                type="button"
                onClick={() => setSelectedTopic(active ? null : g.topic)}
                className={cn(
                  "shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition",
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/60 bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {g.topic} ({g.items.length})
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-2 space-y-3">
        {visibleGroups.map((g) => {
          const open = openMap[g.topic] ?? true;
          return (
            <section key={g.topic} className="overflow-hidden rounded-2xl border border-border/60 bg-card">
              <button
                type="button"
                onClick={() => setOpenMap((m) => ({ ...m, [g.topic]: !open }))}
                className="flex w-full items-center gap-2 px-4 py-3 text-left"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-foreground">{g.topic}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {g.items.length} video{g.items.length === 1 ? "" : "s"}
                  </div>
                </div>
                <ChevronDown className={cn("ml-auto h-4 w-4 shrink-0 text-muted-foreground transition", open && "rotate-180")} />
              </button>
              {open && (
                <div className="grid grid-cols-1 divide-y divide-border/60 border-t border-border/60 md:grid-cols-2 md:gap-3 md:divide-y-0 md:p-3">
                  {g.items.map((v) => {
                    const isNew = unseenIds?.has(v.id) ?? false;
                    return (
                      <button
                        type="button"
                        key={v.id}
                        onClick={() => setPlaying(v)}
                        className="flex w-full items-start gap-3 px-3 py-3 text-left transition hover:bg-background/40 md:flex-col md:rounded-xl md:border md:border-border/60 md:bg-background/30 md:p-3"
                      >
                        <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg bg-muted md:aspect-video md:h-auto md:w-full">
                          {youtubeThumb(v.url) && (
                            <img
                              src={youtubeThumb(v.url)!}
                              alt={`${v.title} thumbnail`}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          )}
                          <PlayCircle className="absolute inset-0 m-auto h-6 w-6 text-primary drop-shadow md:h-9 md:w-9" />
                          {v.duration && (
                            <span className="absolute bottom-1 right-1 rounded bg-background/85 px-1.5 py-0.5 text-[9px] font-bold text-foreground">
                              {v.duration}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1 md:w-full">
                          <div className="flex items-start gap-2">
                            <div className="text-[13px] font-semibold leading-snug text-foreground md:text-sm">
                              {v.title}
                            </div>
                            {isNew && (
                              <span className="shrink-0 rounded-full border border-primary/40 bg-primary/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary">
                                New
                              </span>
                            )}
                          </div>
                          {v.description && (
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground md:text-xs">
                              {v.description}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <Dialog open={!!playing} onOpenChange={(o) => !o && setPlaying(null)}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-md gap-3 rounded-2xl p-4 sm:max-w-2xl">
          <DialogTitle className="pr-6 text-sm font-bold text-foreground sm:text-base">{playing?.title}</DialogTitle>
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
            <p className="text-[12px] leading-relaxed text-muted-foreground sm:text-sm">{playing.description}</p>
          )}
          <a
            href={playing?.url}
            target="_blank"
            rel="noreferrer"
            className="text-[11px] font-semibold text-muted-foreground underline hover:text-foreground"
          >
            Watch on YouTube
          </a>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function VideosPageContent({ topic }: { topic?: string }) {
  const { data: videos = [], isLoading } = useTutorials();
  const capturedForRef = useRef<string>("");
  const [unseenIds, setUnseenIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!videos.length) return;
    const key = videos.map((v) => v.id).join(",");
    if (capturedForRef.current === key) return;
    capturedForRef.current = key;
    const fresh = getUnseenVideoIds(videos, readSeenVideosState());
    if (fresh.length > 0) setUnseenIds(new Set(fresh));
    markVideosSeen(videos);
  }, [videos]);

  return (
    <AppShell
      title="Videos & Learn"
      subtitle="Short YouTube guides on scanning charts, reading signals and setup"
      wide
    >
      <VideosPageView videos={videos} isLoading={isLoading} topic={topic} unseenIds={unseenIds} />
    </AppShell>
  );
}
