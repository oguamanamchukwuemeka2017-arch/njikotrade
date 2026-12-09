import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";
import { notifyTradeInteraction } from "@/lib/notifications.functions";

export type TradeComment = {
  id: string;
  trade_id: string;
  user_id: string;
  body: string;
  created_at: string;
  author?: { handle: string; avatar_url: string | null } | null;
};

export function useLikeMutation() {
  const qc = useQueryClient();
  const session = useSession();
  return useMutation({
    mutationFn: async ({ tradeId, like }: { tradeId: string; like: boolean }) => {
      const uid = session?.user.id;
      if (!uid) throw new Error("not_authenticated");
      if (like) {
        const { error } = await supabase.from("trade_likes").insert({ user_id: uid, trade_id: tradeId });
        if (error && !/duplicate key/i.test(error.message)) throw error;
        // Best-effort: notify the setup owner in-app and on their phone.
        void notifyTradeInteraction({ data: { tradeId, kind: "like" } }).catch(() => undefined);
      } else {
        const { error } = await supabase.from("trade_likes").delete()
          .eq("user_id", uid).eq("trade_id", tradeId);
        if (error) throw error;
      }
      return { tradeId, like };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["feed", "likes"] });
      qc.invalidateQueries({ queryKey: ["feed", "trades"] });
      qc.invalidateQueries({ queryKey: ["profile", "myTrades"] });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Could not like";
      toast.error(/not_authenticated/.test(msg) ? "Sign in to like setups." : msg);
    },
  });
}

export function useComments(tradeId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["trade", "comments", tradeId],
    enabled,
    queryFn: async (): Promise<TradeComment[]> => {
      const { data, error } = await supabase
        .from("trade_comments")
        .select("id,trade_id,user_id,body,created_at")
        .eq("trade_id", tradeId)
        .order("created_at", { ascending: true })
        .limit(200);
      if (error) throw error;
      const rows = (data ?? []) as TradeComment[];
      const ids = Array.from(new Set(rows.map((r) => r.user_id)));
      if (ids.length === 0) return rows;
      const { data: people } = await supabase
        .from("profiles_public")
        .select("id,handle,avatar_url")
        .in("id", ids);
      const map = new Map((people ?? []).map((p) => [p.id as string, p]));
      return rows.map((r) => {
        const p = map.get(r.user_id);
        return { ...r, author: p ? { handle: (p.handle as string) ?? "trader", avatar_url: (p.avatar_url as string) ?? null } : null };
      });
    },
  });
}

export function useAddComment(tradeId: string) {
  const qc = useQueryClient();
  const session = useSession();
  return useMutation({
    mutationFn: async (body: string) => {
      const uid = session?.user.id;
      if (!uid) throw new Error("not_authenticated");
      const text = body.trim();
      if (!text) throw new Error("empty_comment");
      const { error } = await supabase.from("trade_comments").insert({ trade_id: tradeId, user_id: uid, body: text.slice(0, 1000) });
      if (error) throw error;
      void notifyTradeInteraction({
        data: { tradeId, kind: "comment", preview: text.slice(0, 160) },
      }).catch(() => undefined);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["trade", "comments", tradeId] });
      qc.invalidateQueries({ queryKey: ["feed", "trades"] });
      qc.invalidateQueries({ queryKey: ["profile", "myTrades"] });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Could not post comment";
      toast.error(/not_authenticated/.test(msg) ? "Sign in to comment." : msg);
    },
  });
}

export function useDeleteComment(tradeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("trade_comments").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["trade", "comments", tradeId] });
      qc.invalidateQueries({ queryKey: ["feed", "trades"] });
    },
  });
}
