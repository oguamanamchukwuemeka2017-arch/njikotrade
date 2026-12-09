import { useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";

/**
 * Creator-only "delete post" action.
 *
 * This is a visibility change ONLY: the RPC flips `shared` off and stamps
 * `unpublished_at`. Status, settled_at, settlement_verified, verification_method
 * and risk_reward_ratio are never touched, so win rate, ROI, max drawdown,
 * settled count and leaderboard rank stay exactly the same — for wins and
 * losses alike. The trade stays visible to the creator under "My trades ·
 * private" and to admins.
 */
export function UnpublishPostButton({ tradeId }: { tradeId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  const mut = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("unpublish_trade", { _trade_id: tradeId });
      if (error) throw error;
    },
    onSuccess: async () => {
      setOpen(false);
      toast.success("Post removed from the Feed", {
        description: "Your win/loss record is unchanged — it still counts on your stats.",
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["feed"] }),
        qc.invalidateQueries({ queryKey: ["profile"] }),
        qc.invalidateQueries({ queryKey: ["creator"] }),
      ]);
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not remove the post"),
  });

  return (
    <>
      <button
        type="button"
        aria-label="Delete post"
        onClick={() => setOpen(true)}
        className="-mr-1 flex min-h-11 touch-manipulation items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2 text-[10px] font-bold uppercase tracking-wide text-destructive"
      >
        <Trash2 className="h-4 w-4" /> Delete
      </button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this post?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the post from your Feed — your win/loss record is unaffected and stays on
              your stats. The trade stays in “My trades · private”, and traders who already unlocked
              it keep their access. No new unlocks are possible.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mut.isPending}>Keep post</AlertDialogCancel>
            <AlertDialogAction
              disabled={mut.isPending}
              onClick={(e) => {
                e.preventDefault();
                mut.mutate();
              }}
            >
              {mut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete post"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
