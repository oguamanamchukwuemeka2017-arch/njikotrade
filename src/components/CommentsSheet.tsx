import { useState } from "react";
import { Loader2, Send, Trash2 } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { CreatorLink } from "@/components/CreatorLink";
import { avatarFor } from "@/lib/mock";
import { useAddComment, useComments, useDeleteComment } from "@/lib/social";

export function CommentsSheet({
  tradeId,
  pair,
  open,
  onOpenChange,
}: {
  tradeId: string;
  pair: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const session = useSession();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const commentsQ = useComments(tradeId, open);
  const addMut = useAddComment(tradeId);
  const delMut = useDeleteComment(tradeId);
  const comments = commentsQ.data ?? [];

  return (
    <Drawer open={open} onOpenChange={onOpenChange} shouldScaleBackground={false}>
      <DrawerContent className="flex h-[72vh] max-h-[72vh] flex-col rounded-t-3xl border-border/60 bg-card p-0 [&>div:first-child]:mt-3 [&>div:first-child]:h-1.5 [&>div:first-child]:w-10 [&>div:first-child]:bg-border">
        <DrawerHeader className="border-b border-border/60 px-4 py-3 text-left">
          <DrawerTitle className="text-sm font-bold">Comments · {pair}</DrawerTitle>
        </DrawerHeader>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {commentsQ.isLoading ? (
            <div className="flex h-24 items-center justify-center text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : comments.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">No comments yet — start the conversation.</p>
          ) : (
            comments.map((c) => (
              <div key={c.id} className="flex gap-2">
                <CreatorLink handle={c.author?.handle}>
                  <img
                    src={c.author?.avatar_url || avatarFor(c.author?.handle || c.user_id)}
                    alt=""
                    className="h-8 w-8 shrink-0 rounded-full border border-border/60"
                  />
                </CreatorLink>
                <div className="min-w-0 flex-1 rounded-2xl border border-border/60 bg-background/60 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <CreatorLink handle={c.author?.handle} className="truncate text-xs font-bold">
                      @{c.author?.handle ?? "trader"}
                    </CreatorLink>
                    <span className="text-[10px] text-muted-foreground">
                      {new Date(c.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>
                    {session?.user.id === c.user_id && (
                      <button
                        className="ml-auto text-muted-foreground hover:text-destructive"
                        onClick={() => delMut.mutate(c.id)}
                        aria-label="Delete comment"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <p className="mt-1 break-words text-xs text-foreground/90">{c.body}</p>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="border-t border-border/60 p-3">
          {session ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                addMut.mutate(text, { onSuccess: () => setText("") });
              }}
            >
              <Input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Add a comment…"
                maxLength={1000}
                className="h-11 rounded-xl border-border/60 bg-background"
              />
              <Button type="submit" variant="hero" size="icon" className="h-11 w-11 shrink-0" disabled={addMut.isPending || !text.trim()}>
                {addMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </form>
          ) : (
            <Button variant="hero" className="w-full" onClick={() => navigate({ to: "/auth" })}>
              Sign in to comment
            </Button>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
