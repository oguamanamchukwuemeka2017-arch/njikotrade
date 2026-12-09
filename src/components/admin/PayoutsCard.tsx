import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Check, X, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

type PayoutRow = {
  id: string;
  user_id: string;
  handle: string;
  display_name: string | null;
  amount_ngn: number;
  payout_details: string;
  status: string;
  admin_note: string | null;
  requested_at: string;
  paid_at: string | null;
};

type UnresolvedRow = {
  id: string;
  handle: string;
  pair: string;
  timeframe: string;
  trade_type: string;
  created_at: string;
  resolution_deadline_at: string | null;
  unresolved_at: string | null;
};

/** Admin queues: manual payout requests and auto-flagged unresolved trades. */
export function PayoutsCard() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<"pending" | "paid" | "rejected" | "all">("pending");

  const payoutsQ = useQuery({
    queryKey: ["admin", "payouts", filter],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_list_payouts", {
        _status: filter === "all" ? undefined : filter,
      });
      if (error) throw error;
      return (data as PayoutRow[]) ?? [];
    },
  });

  const unresolvedQ = useQuery({
    queryKey: ["admin", "unresolved"],
    queryFn: async () => {
      const { error: sweepErr } = await supabase.rpc("flag_unresolved_trades");
      if (sweepErr) throw sweepErr;
      const { data, error } = await supabase.rpc("admin_list_unresolved_trades");
      if (error) throw error;
      return (data as UnresolvedRow[]) ?? [];
    },
  });

  const resolve = useMutation({
    mutationFn: async (vars: { id: string; status: "paid" | "rejected"; note?: string }) => {
      const { error } = await supabase.rpc("admin_resolve_payout", {
        _payout_id: vars.id,
        _status: vars.status,
        _note: vars.note,
      });
      if (error) throw error;
    },
    onSuccess: (_d, vars) => {
      toast.success(vars.status === "paid" ? "Marked as paid" : "Request rejected — funds returned");
      qc.invalidateQueries({ queryKey: ["admin", "payouts"] });
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Payout requests</div>
        <div className="text-[11px] text-muted-foreground">
          Pay the creator outside the app, then mark it paid here. Rejecting returns the money to their balance.
        </div>
        <div className="mt-3 flex gap-2">
          {(["pending", "paid", "rejected", "all"] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] font-bold capitalize",
                filter === f
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/60 bg-background/40 text-muted-foreground",
              )}
            >
              {f}
            </button>
          ))}
        </div>

        <div className="mt-3 space-y-2">
          {payoutsQ.isLoading && (
            <div className="flex h-12 items-center justify-center text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          )}
          {payoutsQ.data?.length === 0 && (
            <div className="text-[11px] text-muted-foreground">No requests here.</div>
          )}
          {(payoutsQ.data ?? []).map((p) => (
            <div key={p.id} className="rounded-xl border border-border/60 bg-background/40 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-bold">@{p.handle}</div>
                  <div className="truncate text-[10px] text-muted-foreground">{p.payout_details}</div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                    Requested {new Date(p.requested_at).toLocaleString()}
                    {p.paid_at ? ` · paid ${new Date(p.paid_at).toLocaleString()}` : ""}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-sm font-black tabular-nums">₦{p.amount_ngn.toLocaleString()}</div>
                  <div className="text-[10px] font-bold capitalize text-muted-foreground">{p.status}</div>
                </div>
              </div>
              {p.status === "pending" && (
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    variant="neon"
                    className="h-7 rounded-full text-[11px]"
                    disabled={resolve.isPending}
                    onClick={() => resolve.mutate({ id: p.id, status: "paid", note: "Paid manually" })}
                  >
                    <Check className="h-3 w-3" /> Mark paid
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-full text-[11px]"
                    disabled={resolve.isPending}
                    onClick={() => resolve.mutate({ id: p.id, status: "rejected", note: "Rejected by admin" })}
                  >
                    <X className="h-3 w-3" /> Reject
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-1.5 text-sm font-bold">
          <AlertTriangle className="h-4 w-4 text-warning" /> Unresolved trades
        </div>
        <div className="text-[11px] text-muted-foreground">
          Past their review deadline with no Win / Loss / BE reported. They stay visible on the creator's record.
        </div>
        <div className="mt-3 space-y-2">
          {unresolvedQ.isLoading && (
            <div className="flex h-12 items-center justify-center text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          )}
          {unresolvedQ.data?.length === 0 && (
            <div className="text-[11px] text-muted-foreground">Nothing unresolved right now.</div>
          )}
          {(unresolvedQ.data ?? []).map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 p-3">
              <div className="min-w-0">
                <div className="truncate text-[12px] font-bold">
                  {t.pair} · {t.timeframe}
                </div>
                <div className="truncate text-[10px] text-muted-foreground">
                  @{t.handle} · posted {new Date(t.created_at).toLocaleString()}
                </div>
              </div>
              <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold text-warning">
                Unresolved
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
