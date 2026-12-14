import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2, Pencil, ArrowUp, ArrowDown, PlayCircle, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { TUTORIAL_TOPICS, useTutorials, youtubeId, youtubeThumb, type Tutorial } from "@/lib/tutorials";
import {
  deleteTutorialLinkAdmin,
  reorderTutorialLinkAdmin,
  saveTutorialLinkAdmin,
} from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

type Draft = {
  id?: string;
  title: string;
  url: string;
  description: string;
  topic: string;
  duration: string;
  sort_order: number;
};

const empty = (order: number): Draft => ({
  title: "",
  url: "",
  description: "",
  topic: TUTORIAL_TOPICS[0],
  duration: "",
  sort_order: order,
});

export function VideoLibraryCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const { data: videos = [], isLoading } = useTutorials();
  const [draft, setDraft] = useState<Draft | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ["tutorial-links"] });

  const save = useMutation({
    mutationFn: async (d: Draft) => {
      if (!d.title.trim()) throw new Error("Title is required.");
      if (!youtubeId(d.url)) throw new Error("Enter a valid YouTube URL or 11-character video ID.");
      await saveTutorialLinkAdmin({
        data: {
          stepUpToken: token ?? undefined,
          id: d.id ?? null,
          title: d.title.trim(),
          url: d.url.trim(),
          description: d.description.trim() || null,
          topic: d.topic.trim() || "General",
          duration: d.duration.trim() || null,
          sortOrder: Number.isFinite(d.sort_order) ? d.sort_order : 0,
        },
      });
    },
    onSuccess: () => {
      toast.success("Video saved");
      setDraft(null);
      invalidate();
    },
    onError: (e: unknown) => {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Could not save video");
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      await deleteTutorialLinkAdmin({
        data: { stepUpToken: token ?? undefined, id },
      });
    },
    onSuccess: () => {
      toast.success("Video deleted");
      invalidate();
    },
    onError: (e) => {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Could not delete video");
    },
  });

  const move = useMutation({
    mutationFn: async ({ v, dir }: { v: Tutorial; dir: -1 | 1 }) => {
      await reorderTutorialLinkAdmin({
        data: { stepUpToken: token ?? undefined, id: v.id, sortOrder: v.sort_order + dir },
      });
    },
    onSuccess: invalidate,
    onError: (e) => {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Could not reorder");
    },
  });

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0">
          <div className="text-sm font-bold">Video library</div>
          <div className="text-[11px] text-muted-foreground">YouTube tutorials shown on the Videos tab</div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Link
            to="/videos"
            className="inline-flex h-8 items-center gap-1 rounded-full border border-border/60 bg-background/60 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
          >
            Open tab <ExternalLink className="h-3 w-3" />
          </Link>
          <Button
            size="sm"
            variant="hero"
            className="h-8 rounded-full text-[11px]"
            onClick={() => setDraft(empty((videos.at(-1)?.sort_order ?? 0) + 10))}
          >
            <Plus className="h-3.5 w-3.5" /> Add video
          </Button>
        </div>
      </div>

      {draft && (
        <form
          className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/40 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(draft);
          }}
        >
          <Input
            placeholder="Title"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <Input
            placeholder="YouTube URL"
            value={draft.url}
            onChange={(e) => setDraft({ ...draft, url: e.target.value })}
          />
          <Input
            placeholder="Short description"
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
          <div className="grid grid-cols-3 gap-2">
            <Input
              className="col-span-2"
              list="njiko-tutorial-topics"
              placeholder="Category"
              value={draft.topic}
              onChange={(e) => setDraft({ ...draft, topic: e.target.value })}
            />
            <Input
              placeholder="3:45"
              value={draft.duration}
              onChange={(e) => setDraft({ ...draft, duration: e.target.value })}
            />
          </div>
          <datalist id="njiko-tutorial-topics">
            {TUTORIAL_TOPICS.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <Input
            type="number"
            placeholder="Display order"
            value={draft.sort_order}
            onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) })}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="hero" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
            </Button>
          </div>
        </form>
      )}

      {isLoading && <div className="mt-3 text-[11px] text-muted-foreground">Loading…</div>}
      {!isLoading && videos.length === 0 && !draft && (
        <div className="mt-3 text-[11px] text-muted-foreground">No videos yet — add your first tutorial.</div>
      )}

      <div className="mt-3 space-y-2">
        {videos.map((v, i) => (
          <div key={v.id} className="flex items-start gap-2 rounded-xl border border-border/60 bg-background/40 p-2">
            <div className="relative h-11 w-20 shrink-0 overflow-hidden rounded-md bg-background">
              {youtubeThumb(v.url) && (
                <img src={youtubeThumb(v.url)!} alt="" loading="lazy" className="h-full w-full object-cover" />
              )}
              <PlayCircle className="absolute inset-0 m-auto h-4 w-4 text-primary" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-semibold">{v.title}</div>
              <div className="truncate text-[10px] text-muted-foreground">
                {v.topic} · #{v.sort_order}
                {v.duration ? ` · ${v.duration}` : ""}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => move.mutate({ v, dir: -1 })}
                className="grid h-7 w-7 place-items-center rounded-lg border border-border/60 disabled:opacity-40"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                aria-label="Move down"
                disabled={i === videos.length - 1}
                onClick={() => move.mutate({ v, dir: 1 })}
                className="grid h-7 w-7 place-items-center rounded-lg border border-border/60 disabled:opacity-40"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                aria-label="Edit"
                onClick={() =>
                  setDraft({
                    id: v.id,
                    title: v.title,
                    url: v.url,
                    description: v.description ?? "",
                    topic: v.topic,
                    duration: v.duration ?? "",
                    sort_order: v.sort_order,
                  })
                }
                className="grid h-7 w-7 place-items-center rounded-lg border border-border/60"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                aria-label="Delete"
                onClick={() => remove.mutate(v.id)}
                className="grid h-7 w-7 place-items-center rounded-lg border border-destructive/50 text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
