import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";
import { toast } from "sonner";

export function useFollowMutation() {
  const qc = useQueryClient();
  const session = useSession();
  return useMutation({
    mutationFn: async ({ targetId, follow }: { targetId: string; follow: boolean }) => {
      const uid = session?.user.id;
      if (!uid) throw new Error("not_authenticated");
      if (uid === targetId) throw new Error("cannot_follow_self");
      if (follow) {
        const { error } = await supabase.from("follows").insert({ follower_id: uid, following_id: targetId });
        if (error && !/duplicate key/i.test(error.message)) throw error;
      } else {
        const { error } = await supabase.from("follows").delete()
          .eq("follower_id", uid).eq("following_id", targetId);
        if (error) throw error;
      }
      return { targetId, follow };
    },
    onSuccess: ({ follow }) => {
      toast.success(follow ? "Following" : "Unfollowed");
      qc.invalidateQueries({ queryKey: ["follows"] });
      qc.invalidateQueries({ queryKey: ["feed", "creators"] });
      qc.invalidateQueries({ queryKey: ["profiles", "top"] });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Follow failed";
      toast.error(msg);
    },
  });
}