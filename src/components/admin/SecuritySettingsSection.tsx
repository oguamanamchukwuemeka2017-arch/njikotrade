import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Lock, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";

type AdminUserLookupRow = {
  id: string;
  handle: string;
  display_name: string | null;
};

/**
 * Security & Settings section (`ADMIN_SECTIONS` -> `security`):
 * - Relocates `grant_admin_role` (`Make admin`) into a dedicated security view with ADM-2B confirmation.
 * - Documents the existing 6-digit Admin PIN gate (`AdminPinGate`) and session timeout behavior.
 */
export function SecuritySettingsSection() {
  const [search, setSearch] = useState("");
  const [pendingTarget, setPendingTarget] = useState<{ id: string; handle: string } | null>(null);
  const inFlightRef = useRef(false);

  const usersQ = useQuery({
    queryKey: ["admin", "security-user-lookup", search],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_list_users", {
        _search: search.trim() || undefined,
        _limit: 20,
      });
      if (error) throw error;
      return (data as AdminUserLookupRow[]) ?? [];
    },
  });

  const hasPinQ = useQuery({
    queryKey: ["admin", "pin-configured"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("has_admin_pin");
      if (error) throw error;
      return !!data;
    },
  });

  const makeAdmin = useMutation({
    mutationFn: async (userId: string) => {
      const { error } = await supabase.rpc("grant_admin_role", { _user_id: userId });
      if (error) throw error;
    },
    onSuccess: () => toast.success("Admin role granted"),
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => {
      inFlightRef.current = false;
      setPendingTarget(null);
    },
  });

  const confirmGrant = () => {
    if (!pendingTarget || inFlightRef.current || makeAdmin.isPending) return;
    inFlightRef.current = true;
    makeAdmin.mutate(pendingTarget.id);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-bold">
          <ShieldCheck className="h-4 w-4 text-primary" /> Administrator grant controls
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          Grant the admin role by searching for an existing user handle. Requires explicit confirmation and is
          authorized server-side by <code className="font-mono">grant_admin_role</code>.
        </div>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user by @handle…"
            className="h-9 rounded-xl bg-background pl-9"
          />
        </div>

        <div className="mt-3 space-y-2">
          {usersQ.isLoading && <div className="text-xs text-muted-foreground">Loading accounts…</div>}
          {!usersQ.isLoading && (usersQ.data?.length ?? 0) === 0 && (
            <div className="text-xs text-muted-foreground">No matching users.</div>
          )}
          {(usersQ.data ?? []).map((u) => (
            <div
              key={u.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-bold">@{u.handle}</div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {u.display_name ?? "—"} · <span className="font-mono">{u.id}</span>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 rounded-full text-[11px]"
                disabled={makeAdmin.isPending}
                onClick={() => !makeAdmin.isPending && setPendingTarget({ id: u.id, handle: u.handle })}
              >
                Make admin
              </Button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Lock className="h-4 w-4 text-primary" /> Admin PIN information
        </div>
        <div className="mt-2 space-y-2 text-[11px] leading-relaxed text-muted-foreground">
          <div>
            Status:{" "}
            <span className="font-semibold text-foreground">
              {hasPinQ.isLoading ? "Checking…" : hasPinQ.data ? "6-digit Admin PIN configured" : "Not set yet"}
            </span>
          </div>
          <p>
            Access to the admin route checks your <code className="font-mono">user_roles</code> admin role. The
            6-digit Admin PIN (<code className="font-mono">verify_admin_pin</code>) is a{" "}
            <span className="font-semibold text-foreground">client-side interface safeguard</span> that caches unlock
            state in <code className="font-mono">sessionStorage</code> for 30 minutes of inactivity; it is not
            server-enforced step-up authentication on individual admin RPCs.
          </p>
        </div>
      </div>

      <AdminActionConfirmDialog
        open={pendingTarget !== null}
        onOpenChange={(open) => {
          if (!open && !inFlightRef.current && !makeAdmin.isPending) setPendingTarget(null);
        }}
        title="Grant admin role?"
        targetLabel={pendingTarget ? `@${pendingTarget.handle} (${pendingTarget.id})` : undefined}
        actionDescription="Grants full admin privileges to this account via grant_admin_role."
        confirmLabel="Grant admin role"
        destructive
        pending={makeAdmin.isPending}
        onConfirm={confirmGrant}
      />
    </div>
  );
}
