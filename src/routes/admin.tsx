import { PaymentMethodsCard } from "@/components/admin/PaymentMethodsCard";
import { ScanAuditPanel } from "@/components/admin/ScanAuditPanel";
import { ScanStatsPanel } from "@/components/admin/ScanStatsPanel";
import { DropoffFunnelCard } from "@/components/admin/DropoffFunnelCard";
import { OnboardingFunnelCard } from "@/components/admin/OnboardingFunnelCard";
import { MinStopCard } from "@/components/admin/MinStopCard";
import { UnresolvedTradesCard } from "@/components/admin/UnresolvedTradesCard";
import { AdminNavShell, ADMIN_SECTIONS, type AdminSectionId } from "@/components/admin/AdminNavShell";
import { SecuritySettingsSection } from "@/components/admin/SecuritySettingsSection";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  Server, Search, Check, X, RotateCw, ShieldOff, Lock, Plus, Pencil, Loader2, Eye, EyeOff, Trash2,
} from "lucide-react";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { expiresAt } from "@/lib/expiry";
import { usePaymentFlags } from "@/lib/payment-flags";
import { resolveTradeOutcomeDisplay } from "@/lib/trade-outcomes";
import { FieldMapCard } from "@/components/admin/FieldMapCard";
import { VideoLibraryCard } from "@/components/admin/VideoLibraryCard";
import { MonetizationCard } from "@/components/admin/MonetizationCard";
import { CommunityLinksCard } from "@/components/admin/CommunityLinksCard";
import { PayoutsCard } from "@/components/admin/PayoutsCard";
import { testGeminiKey, geminiKeyStatus, GEMINI_KEY_ERROR } from "@/lib/ai-config.functions";
import {
  getGeminiConfigSummary, saveGeminiKeyConfig, testSavedGeminiKey,
  getPaymentProviderSummary, savePaymentProviderConfig,
} from "@/lib/admin-credentials.functions";
import {
  activateAiPromptVersion,
  adjustUserCredits,
  adminListTrades,
  adminListUsers,
  adminResetFreeScans,
  adminSetCreatorFlags,
  changeAdminPin,
  getAdminStepUpStatus,
  getAiPromptForEdit,
  grantAdminRole,
  issueAdminStepUp,
  listAiPrompts,
  revokeAdminStepUp,
  saveAiPromptVersion,
  saveCreatorRevenueShare,
  saveSocialLinkAdmin,
  setTradeStatusAdmin,
  type AiPromptMeta,
} from "@/lib/admin-security.functions";
import { AdminStepUpProvider, useAdminStepUp } from "@/lib/admin-stepup";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [
      { title: "Admin · NjikoTrade" },
      { name: "description", content: "NjikoTrade admin — metrics, users, trades, provider, AI, and settings." },
      { property: "og:title", content: "Admin · NjikoTrade" },
      { property: "og:description", content: "NjikoTrade admin — metrics, users, trades, provider, AI, and settings." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Admin,
});

export { ADMIN_SECTIONS, type AdminSectionId };

function Admin() {
  const [section, setSection] = useState<AdminSectionId>("overview");
  const session = useSession();
  const uid = session?.user.id;
  const isAdminQ = useQuery({
    queryKey: ["is-admin", uid],
    enabled: !!uid,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_roles").select("role").eq("user_id", uid!).eq("role", "admin").maybeSingle();
      if (error) throw error;
      return !!data;
    },
  });

  if (!uid) {
    return <Gate title="Sign in required" body="Sign in with an admin account to access this panel." />;
  }
  if (isAdminQ.isLoading) {
    return <Gate title="Checking access…" body="Verifying admin role." />;
  }
  if (!isAdminQ.data) {
    return <Gate title="Access denied" body="Your account does not have the admin role." />;
  }

  return (
    <AdminStepUpProvider>
      <AdminPinGate uid={uid}>{renderAdminBody(section, setSection)}</AdminPinGate>
    </AdminStepUpProvider>
  );
}

export function AdminSectionContent({ section }: { section: AdminSectionId }) {
  return (
    <>
      {section === "overview" && <Metrics />}
      {section === "customers" && <UsersTab showMakeAdmin={false} />}
      {section === "finance" && (
        <div className="space-y-4">
          <PaymentMethodsCard />
          <CreatorRevenueShareCard />
          <PayoutsCard />
        </div>
      )}
      {section === "growth" && (
        <div className="space-y-4">
          <DropoffFunnelCard />
          <OnboardingFunnelCard />
        </div>
      )}
      {section === "ai-trading" && (
        <div className="space-y-4">
          <ScanStatsPanel />
          <ScanAuditPanel />
          <MinStopCard />
          <FieldMapCard />
          <AiTab />
        </div>
      )}
      {section === "community" && (
        <div className="space-y-4">
          <TradesTab />
          <UnresolvedTradesCard />
          <CommunityLinksCard />
          <div className="space-y-2">
            <div className="px-1 text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Follow &amp; Earn links
            </div>
            <SocialLinksCard />
          </div>
        </div>
      )}
      {section === "academy" && <VideoLibraryCard />}
      {section === "monetization" && <MonetizationCard />}
      {section === "integrations" && (
        <div className="space-y-4">
          <Provider />
          <ProviderConfigCard provider="korapay" label="Korapay" />
          <ProviderConfigCard provider="paystack" label="Paystack" />
          <BlockBeeConfigCard />
          <CryptoConfigCard />
          <GeminiKeyCard />
        </div>
      )}
      {section === "system-health" && <StorageUsageCard />}
      {section === "security" && <SecuritySettingsSection />}
    </>
  );
}

export function renderAdminBody(section: AdminSectionId, setSection: (s: AdminSectionId) => void) {
  return (
    <AdminNavShell activeSection={section} onSelectSection={setSection}>
      <AdminSectionContent section={section} />
    </AdminNavShell>
  );
}

function AdminPinGate({ uid, children }: { uid: string; children: React.ReactNode }) {
  const { token, expiresAt: stepUpExpiresAt, setStepUp, clearStepUp } = useAdminStepUp();
  const statusQ = useQuery({
    queryKey: ["admin-stepup-status", uid],
    queryFn: () => getAdminStepUpStatus({ data: undefined }),
  });

  const [pin, setPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Revoke step-up token on auth sign-out.
  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        if (token) {
          void revokeAdminStepUp({ data: { token } }).catch(() => {});
        }
        clearStepUp();
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [token, clearStepUp]);

  if (statusQ.isLoading) return <Gate title="Checking access…" body="Verifying admin PIN." />;

  const isExpired = stepUpExpiresAt ? Date.parse(stepUpExpiresAt) <= Date.now() : false;
  const unlocked = Boolean(token) && !isExpired;

  const lockSession = async () => {
    const activeToken = token;
    clearStepUp();
    if (activeToken) {
      await revokeAdminStepUp({ data: { token: activeToken } }).catch(() => {});
    }
    toast.success("Admin session locked");
  };

  if (unlocked) {
    return (
      <>
        <div className="border-b border-border/40 bg-card/60 px-4 py-1.5 text-[11px] text-muted-foreground">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2">
            <span>
              Server-verified 15-minute step-up session active
              {stepUpExpiresAt ? ` · expires ${new Date(stepUpExpiresAt).toLocaleTimeString()}` : ""}
            </span>
            <Button size="sm" variant="ghost" className="h-6 rounded-full px-2.5 text-[11px]" onClick={lockSession}>
              <Lock className="mr-1 h-3 w-3" /> Lock admin
            </Button>
          </div>
        </div>
        {children}
      </>
    );
  }

  const submitVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!/^\d{6}$/.test(pin)) { setErr("Enter your 6-digit PIN."); return; }
    setBusy(true);
    try {
      const res = await issueAdminStepUp({ data: { pin } });
      if (!res.ok) {
        if (res.lockedUntil) {
          setErr(`Too many failed attempts. Locked until ${new Date(res.lockedUntil).toLocaleTimeString()}.`);
        } else if (typeof res.failedAttempts === "number") {
          setErr(`Incorrect PIN (${res.failedAttempts} failed attempt${res.failedAttempts === 1 ? "" : "s"}).`);
        } else {
          setErr(res.error === "invalid_pin" ? "Incorrect PIN." : res.error);
        }
        setPin("");
        return;
      }
      setStepUp(res.token, res.expiresAt);
      setPin("");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const submitSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!/^\d{6}$/.test(newPin)) { setErr("PIN must be exactly 6 digits."); return; }
    if (newPin !== confirmPin) { setErr("PINs don't match."); return; }
    setBusy(true);
    try {
      const pinRes = await changeAdminPin({ data: { newPin } });
      if (!pinRes.ok) {
        setErr(pinRes.error || "Could not set PIN.");
        return;
      }
      const stepUpRes = await issueAdminStepUp({ data: { pin: newPin } });
      if (!stepUpRes.ok) {
        setErr(stepUpRes.error || "PIN set, but step-up verification failed.");
        return;
      }
      toast.success("Admin PIN set");
      setStepUp(stepUpRes.token, stepUpRes.expiresAt);
      setNewPin(""); setConfirmPin("");
      void statusQ.refetch();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not set PIN.");
    } finally {
      setBusy(false);
    }
  };

  const setup = !statusQ.data?.hasPin;
  const lockedUntil = statusQ.data?.lockedUntil;
  const isLockedOut = Boolean(lockedUntil && Date.parse(lockedUntil) > Date.now());

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6">
        <div className="rounded-3xl border border-border/60 bg-card p-6 shadow-lg">
          <div className="grid h-12 w-12 place-items-center rounded-2xl bg-primary/10 text-primary">
            <Lock className="h-6 w-6" />
          </div>
          <div className="mt-4 text-lg font-black">
            {setup ? "Set your admin PIN" : "Enter admin PIN"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {setup
              ? "Create a 6-digit PIN to protect the admin panel. You'll verify it for a 15-minute server-enforced step-up session."
              : "Required in addition to your admin role. Unlocks a server-verified 15-minute step-up session bound to your login."}
          </div>

          {isLockedOut && lockedUntil && (
            <div className="mt-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              PIN temporarily locked until {new Date(lockedUntil).toLocaleTimeString()}.
            </div>
          )}

          {setup ? (
            <form onSubmit={submitSetup} className="mt-5 space-y-3">
              <PinInput label="New PIN" value={newPin} onChange={setNewPin} autoFocus />
              <PinInput label="Confirm PIN" value={confirmPin} onChange={setConfirmPin} />
              {err && <div className="text-xs text-destructive">{err}</div>}
              <Button type="submit" variant="hero" className="w-full" disabled={busy}>
                {busy ? "Saving…" : "Set PIN & continue"}
              </Button>
            </form>
          ) : (
            <form onSubmit={submitVerify} className="mt-5 space-y-3">
              <PinInput label="6-digit PIN" value={pin} onChange={setPin} autoFocus />
              {err && <div className="text-xs text-destructive">{err}</div>}
              <Button type="submit" variant="hero" className="w-full" disabled={busy || isLockedOut}>
                {busy ? "Verifying…" : "Unlock admin"}
              </Button>
            </form>
          )}

          <Link to="/" className="mt-4 block text-center text-[11px] font-semibold text-muted-foreground underline">
            Back to app
          </Link>
        </div>
      </div>
    </div>
  );
}

function PinInput({
  label, value, onChange, autoFocus,
}: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <label className="block">
      <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">{label}</span>
      <input
        type="password"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-3 text-center text-lg font-black tracking-[0.5em] outline-none focus:border-primary"
        placeholder="••••••"
      />
    </label>
  );
}

function Gate({ title, body }: { title: string; body: string }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
        <ShieldOff className="h-10 w-10 text-muted-foreground" />
        <div className="text-lg font-black">{title}</div>
        <div className="text-sm text-muted-foreground">{body}</div>
        <Link to="/" className="mt-4 text-xs font-semibold text-primary underline">Back home</Link>
      </div>
    </div>
  );
}

function Stat({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{k}</div>
      <div className="mt-1 text-2xl font-black tabular-nums">{v}</div>
      {sub && <div className="mt-0.5 text-[11px] text-primary">{sub}</div>}
    </div>
  );
}

function fmtBytes(n: number) {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** Chart-upload storage footprint, so the auto-cleanup impact is visible. */
function StorageUsageCard() {
  const [before, setBefore] = useState<{ bytes: number; at: string } | null>(null);
  const usageQ = useQuery({
    queryKey: ["admin", "storage-usage"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("chart_storage_usage");
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as any;
      return {
        total_objects: Number(row?.total_objects ?? 0),
        total_bytes: Number(row?.total_bytes ?? 0),
        shared_objects: Number(row?.shared_objects ?? 0),
        shared_bytes: Number(row?.shared_bytes ?? 0),
        temp_objects: Number(row?.temp_objects ?? 0),
        temp_bytes: Number(row?.temp_bytes ?? 0),
      };
    },
  });
  const u = usageQ.data;
  const delta = u && before ? before.bytes - u.total_bytes : null;
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-bold">Chart storage</div>
        <button
          type="button"
          className="rounded-lg border border-border/60 px-2 py-1 text-[11px] font-semibold"
          onClick={() => {
            if (u) setBefore({ bytes: u.total_bytes, at: new Date().toLocaleTimeString() });
            usageQ.refetch();
          }}
        >
          Mark &amp; refresh
        </button>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Stat k="Total used" v={u ? fmtBytes(u.total_bytes) : "…"} sub={u ? `${u.total_objects} files` : undefined} />
        <Stat k="Shared cards (kept)" v={u ? fmtBytes(u.shared_bytes) : "…"} sub={u ? `${u.shared_objects} files` : undefined} />
        <Stat k="Temp scan uploads" v={u ? fmtBytes(u.temp_bytes) : "…"} sub={u ? `${u.temp_objects} files` : undefined} />
        <Stat
          k="Since marker"
          v={delta === null ? "—" : `${delta >= 0 ? "−" : "+"}${fmtBytes(Math.abs(delta))}`}
          sub={before ? `marked ${before.at} · ${fmtBytes(before.bytes)}` : "tap mark & refresh"}
        />
      </div>
      <p className="mt-3 text-[11px] text-muted-foreground">
        Failed scan uploads are deleted inline during failed scan handling. Automated scheduled cleanup sweeps
        (5-minute and 24-hour cron sweeps) are not currently active on Cloudflare Cron; shared community trade images
        are excluded from deletion.
      </p>
    </div>
  );
}

function Metrics() {
  const metricsQ = useQuery({
    queryKey: ["admin", "metrics"],
    queryFn: async () => {
      const [users, tradesAll, tradesShared, topups, scans, top] = await Promise.all([
        supabase.from("profiles").select("id", { count: "exact", head: true }),
        supabase.from("trades").select("id", { count: "exact", head: true }),
        supabase.from("trades").select("id", { count: "exact", head: true }).eq("shared", true),
        supabase.from("credit_transactions").select("amount").eq("type", "topup"),
        supabase.from("credit_transactions").select("id", { count: "exact", head: true }).eq("type", "scan"),
        supabase.from("profiles").select("id,handle,avatar_url,roi,followers_count").order("roi", { ascending: false }).limit(5),
      ]);
      const creditsPurchased = (topups.data ?? []).reduce((s, r) => s + (r.amount ?? 0), 0);
      return {
        users: users.count ?? 0,
        trades: tradesAll.count ?? 0,
        shared: tradesShared.count ?? 0,
        scans: scans.count ?? 0,
        creditsPurchased,
        top: top.data ?? [],
      };
    },
  });
  const m = metricsQ.data;
  const fmt = (n: number) => n.toLocaleString();
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <Stat k="Total users" v={m ? fmt(m.users) : "…"} />
        <Stat
          k="Legacy top-up credits (CR)"
          v={m ? `${fmt(m.creditsPurchased)} CR` : "…"}
          sub="Incomplete legacy metric (excludes subscriptions until Phase 9C)"
        />
        <Stat k="Trades logged" v={m ? fmt(m.trades) : "…"} />
        <Stat k="Shared to feed" v={m ? fmt(m.shared) : "…"} sub={m && m.trades > 0 ? `${Math.round((m.shared / m.trades) * 100)}% share rate` : undefined} />
      </div>
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Top creators</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          Anomalous historical ROI values require investigation (sensitive to legacy risk-per-trade settings); stored
          profile stats are shown unchanged.
        </div>
        {!m || m.top.length === 0 ? (
          <div className="mt-3 text-xs text-muted-foreground">No creators yet.</div>
        ) : (
          <div className="mt-3 space-y-2">
            {m.top.map((t, i) => {
              const roiVal = Number(t.roi ?? 0);
              const isAnomalousRoi = Math.abs(roiVal) >= 500;
              return (
              <div key={t.id} className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-3">
                <div className="grid h-6 w-6 place-items-center rounded-full bg-secondary text-[11px] font-black">{i + 1}</div>
                {t.avatar_url ? (
                  <img src={t.avatar_url} alt="" className="h-8 w-8 rounded-full border border-border/60" />
                ) : (
                  <div className="h-8 w-8 rounded-full border border-border/60 bg-secondary" />
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">@{t.handle}</div>
                  {isAnomalousRoi && (
                    <span className="inline-block rounded-full border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[9px] font-bold text-warning">
                      Anomalous ROI · review
                    </span>
                  )}
                </div>
                <div className={cn("text-xs font-bold", isAnomalousRoi ? "text-warning" : "text-primary")}>
                  {roiVal.toFixed(1)}%
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

type PendingUserAction =
  | { kind: "adjust"; user_id: string; handle: string; delta: 100 | -100 }
  | { kind: "reset_free_scans"; user_id: string; handle: string }
  | { kind: "make_admin"; user_id: string; handle: string };

export function UsersTab({ showMakeAdmin = true }: { showMakeAdmin?: boolean } = {}) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [q, setQ] = useState("");
  const [pendingAction, setPendingAction] = useState<PendingUserAction | null>(null);
  const inFlightRef = useRef(false);
  const usersQ = useQuery({
    queryKey: ["admin", "users", q, token],
    queryFn: async () => {
      try {
        const data = await adminListUsers({
          data: {
            stepUpToken: token ?? undefined,
            search: q.trim() || undefined,
            limit: 50,
          },
        });
        return (data as any[]) ?? [];
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const finishAction = () => {
    inFlightRef.current = false;
    setPendingAction(null);
  };
  const adjust = useMutation({
    mutationFn: async (vars: { user_id: string; delta: number }) => {
      await adjustUserCredits({
        data: {
          stepUpToken: token ?? undefined,
          userId: vars.user_id,
          delta: vars.delta,
          description: vars.delta > 0 ? "Admin credit grant" : "Admin credit deduct",
        },
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "users"] }); toast.success("Balance updated"); },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not update balance");
    },
    onSettled: finishAction,
  });
  const resetFreeScans = useMutation({
    mutationFn: async (user_id: string) => {
      await adminResetFreeScans({
        data: {
          stepUpToken: token ?? undefined,
          userId: user_id,
          count: 3,
        },
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "users"] }); toast.success("3 free scans granted"); },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not reset free scans");
    },
    onSettled: finishAction,
  });
  const makeAdmin = useMutation({
    mutationFn: async (user_id: string) => {
      await grantAdminRole({
        data: {
          stepUpToken: token ?? undefined,
          userId: user_id,
        },
      });
    },
    onSuccess: () => toast.success("Admin role granted"),
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not grant admin role");
    },
    onSettled: finishAction,
  });
  const actionBusy = adjust.isPending || resetFreeScans.isPending || makeAdmin.isPending;
  const confirmUserAction = () => {
    if (!pendingAction || inFlightRef.current || actionBusy) return;
    inFlightRef.current = true;
    if (pendingAction.kind === "adjust") {
      adjust.mutate({ user_id: pendingAction.user_id, delta: pendingAction.delta });
    } else if (pendingAction.kind === "reset_free_scans") {
      resetFreeScans.mutate(pendingAction.user_id);
    } else {
      makeAdmin.mutate(pendingAction.user_id);
    }
  };
  // Posting access and payout approval are deliberately separate switches.
  const setFlags = useMutation({
    mutationFn: async (vars: { user_id: string; creator?: boolean; payout?: boolean }) => {
      await adminSetCreatorFlags({
        data: {
          stepUpToken: token ?? undefined,
          userId: vars.user_id,
          creatorAccess: vars.creator,
          payoutApproved: vars.payout,
        },
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "users"] }); toast.success("Creator settings updated"); },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not update creator settings");
    },
  });


  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by handle…" className="h-10 rounded-xl bg-card pl-9" />
      </div>
      <div className="mt-3 space-y-2">
        {usersQ.isLoading && <div className="text-xs text-muted-foreground">Loading users…</div>}
        {usersQ.data && usersQ.data.length === 0 && <div className="text-xs text-muted-foreground">No users match.</div>}
        {(usersQ.data ?? []).map((u) => (
          <div key={u.id} className="rounded-2xl border border-border/60 bg-card p-3">
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
              {u.avatar_url ? (
                <img src={u.avatar_url} alt="" className="h-10 w-10 rounded-full border border-border/60" />
              ) : (
                <div className="h-10 w-10 rounded-full border border-border/60 bg-secondary" />
              )}
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">@{u.handle}</div>
                <div className="truncate text-[11px] text-muted-foreground">{u.display_name ?? "—"}</div>
                <div className="mt-1 text-[10px] font-bold">
                  <span
                    className={
                      u.signup_bonus_claimed
                        ? "rounded-full border border-success/40 bg-success/10 px-1.5 py-0.5 text-success"
                        : "rounded-full border border-border/60 bg-secondary px-1.5 py-0.5 text-muted-foreground"
                    }
                  >
                    Bonus claimed: {u.signup_bonus_claimed ? "Yes" : "No"}
                  </span>
                  <span className="ml-1 rounded-full border border-border/60 bg-secondary px-1.5 py-0.5 text-muted-foreground">
                    Referrals: {u.referral_count ?? 0}
                  </span>
                  <span className="ml-1 rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-primary">
                    Referral CR: {u.referral_credits_earned ?? 0}
                  </span>
                  <span className="ml-1 rounded-full border border-border/60 bg-secondary px-1.5 py-0.5 text-muted-foreground">
                    Paid CR: {u.purchased_credits ?? 0}
                  </span>
                  {Number(u.unresolved_trades ?? 0) > 0 && (
                    <span className="ml-1 rounded-full border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-warning">
                      Unresolved: {u.unresolved_trades}
                    </span>
                  )}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs font-bold text-primary">{u.credits.toLocaleString()} CR</div>
                <div className="text-[10px] text-muted-foreground tabular-nums">
                  ₦{Number(u.cash_ngn ?? 0).toLocaleString()}
                </div>
              </div>
            </div>

            <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/40 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-semibold">
                  Creator posting access
                  <div className="text-[10px] font-normal text-muted-foreground">
                    Lets them post manual signals without meeting the follower/trade bar.
                  </div>
                </div>
                <Switch
                  checked={!!u.creator_access_granted}
                  aria-label={`Toggle creator access for ${u.handle}`}
                  disabled={setFlags.isPending}
                  onCheckedChange={(v) => setFlags.mutate({ user_id: u.id, creator: v })}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-semibold">
                  Withdrawals enabled
                  <div className="text-[10px] font-normal text-muted-foreground">
                    Separate approval — lets them request payouts of earned cash.
                  </div>
                </div>
                <Switch
                  checked={!!u.payout_approved}
                  aria-label={`Toggle payouts for ${u.handle}`}
                  disabled={setFlags.isPending}
                  onCheckedChange={(v) => setFlags.mutate({ user_id: u.id, payout: v })}
                />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="neon" size="sm" className="rounded-full" disabled={actionBusy}
                onClick={() => !actionBusy && setPendingAction({ kind: "adjust", user_id: u.id, handle: u.handle, delta: 100 })}>+ 100 CR</Button>
              <Button variant="secondary" size="sm" className="rounded-full" disabled={actionBusy}
                onClick={() => !actionBusy && setPendingAction({ kind: "adjust", user_id: u.id, handle: u.handle, delta: -100 })}>− 100 CR</Button>
              <Button variant="outline" size="sm" className="rounded-full" disabled={actionBusy}
                onClick={() => !actionBusy && setPendingAction({ kind: "reset_free_scans", user_id: u.id, handle: u.handle })}>Reset 3 Free Scans</Button>
              {showMakeAdmin && (
                <Button variant="outline" size="sm" className="rounded-full" disabled={actionBusy}
                  onClick={() => !actionBusy && setPendingAction({ kind: "make_admin", user_id: u.id, handle: u.handle })}>Make admin</Button>
              )}

            </div>
          </div>
        ))}
      </div>
      <AdminActionConfirmDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open && !inFlightRef.current && !actionBusy) setPendingAction(null);
        }}
        title={
          pendingAction?.kind === "adjust"
            ? pendingAction.delta > 0
              ? "Add 100 credits?"
              : "Remove 100 credits?"
            : pendingAction?.kind === "reset_free_scans"
              ? "Reset three free scans?"
              : "Grant admin role?"
        }
        targetLabel={pendingAction ? `@${pendingAction.handle} (${pendingAction.user_id})` : undefined}
        actionDescription={
          pendingAction?.kind === "adjust"
            ? pendingAction.delta > 0
              ? "Credits this user's balance by +100 CR via adjust_credits."
              : "Deducts 100 CR from this user's balance via adjust_credits."
            : pendingAction?.kind === "reset_free_scans"
              ? "Resets this user's onboarding free scan allowance to 3 scans via admin_reset_free_scans."
              : "Grants full admin privileges to this account via grant_admin_role."
        }
        confirmLabel={
          pendingAction?.kind === "adjust"
            ? pendingAction.delta > 0
              ? "Add 100 CR"
              : "Remove 100 CR"
            : pendingAction?.kind === "reset_free_scans"
              ? "Reset 3 Free Scans"
              : "Grant admin role"
        }
        destructive={
          pendingAction?.kind === "make_admin" ||
          (pendingAction?.kind === "adjust" && pendingAction.delta < 0)
        }
        pending={actionBusy}
        onConfirm={confirmUserAction}
      />
    </div>
  );
}

export type AdminTradeFilter = "All" | "OPEN" | "PENDING" | "WIN" | "LOSS" | "BE" | "VOID";

export type AdminModerationTradeRow = {
  id: string;
  user_id: string;
  market: string;
  pair: string;
  timeframe: string;
  trade_type: string;
  status: string;
  score: number | null;
  created_at: string;
  shared: boolean;
  settled_at: string | null;
  execution_state?: string | null;
  user_outcome?: string | null;
  outcome_target?: string | null;
  outcome_provenance?: string | null;
  settlement_verified?: boolean | null;
  verification_method?: string | null;
};

export function filterAdminTrades<T extends AdminModerationTradeRow>(
  rows: T[],
  filter: AdminTradeFilter,
): T[] {
  if (filter === "All") return rows;
  return rows.filter((t) => {
    const display = resolveTradeOutcomeDisplay(t);
    const statusUpper = String(t.status ?? "").toUpperCase();
    if (filter === "WIN" || filter === "LOSS" || filter === "BE" || filter === "VOID") {
      return display.isFinal && display.badgeKey === filter;
    }
    if (filter === "OPEN") {
      return (
        !display.isFinal &&
        (statusUpper === "OPEN" ||
          display.executionState === "IN_TRADE" ||
          (String(t.execution_state ?? "").toUpperCase() === "OPEN" && statusUpper !== "PENDING"))
      );
    }
    return !display.isFinal && statusUpper === "PENDING" && display.executionState !== "IN_TRADE";
  });
}

type PendingTradeOverride = {
  id: string;
  pair: string;
  timeframe: string;
  currentStatus: string;
  nextStatus: "WIN" | "LOSS" | "VOID" | "PENDING";
};

export function TradesTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [filter, setFilter] = useState<AdminTradeFilter>("All");
  const [pendingOverride, setPendingOverride] = useState<PendingTradeOverride | null>(null);
  const inFlightRef = useRef(false);
  const filters: { label: string; k: AdminTradeFilter }[] = [
    { label: "All", k: "All" },
    { label: "OPEN", k: "OPEN" },
    { label: "PENDING", k: "PENDING" },
    { label: "WIN", k: "WIN" },
    { label: "LOSS", k: "LOSS" },
    { label: "BE", k: "BE" },
    { label: "VOID", k: "VOID" },
  ];
  const tradesQ = useQuery({
    queryKey: ["admin", "trades", filter, token],
    queryFn: async () => {
      try {
        const data = await adminListTrades({
          data: {
            stepUpToken: token ?? undefined,
            filter,
          },
        });
        return filterAdminTrades((data ?? []) as AdminModerationTradeRow[], filter);
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const setStatus = useMutation({
    mutationFn: async (vars: { id: string; status: "WIN" | "LOSS" | "VOID" | "PENDING" }) => {
      await setTradeStatusAdmin({
        data: {
          stepUpToken: token ?? undefined,
          tradeId: vars.id,
          status: vars.status,
        },
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "trades"] }); toast.success("Status updated"); },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not update trade status");
    },
    onSettled: () => {
      inFlightRef.current = false;
      setPendingOverride(null);
    },
  });
  const confirmTradeOverride = () => {
    if (!pendingOverride || inFlightRef.current || setStatus.isPending) return;
    inFlightRef.current = true;
    setStatus.mutate({ id: pendingOverride.id, status: pendingOverride.nextStatus });
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {filters.map((f) => (
          <button
            key={f.k}
            onClick={() => setFilter(f.k)}
            className={cn(
              "rounded-full border px-3 py-1 text-[11px] font-semibold",
              filter === f.k ? "border-primary bg-primary text-primary-foreground" : "border-border/60 bg-card text-muted-foreground",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-2">
        {tradesQ.isLoading && <div className="text-xs text-muted-foreground">Loading trades…</div>}
        {tradesQ.data && tradesQ.data.length === 0 && <div className="text-xs text-muted-foreground">No trades in this filter.</div>}
        {(tradesQ.data ?? []).map((t) => {
          const needsSettling =
            !t.settled_at && Date.now() >= expiresAt(t.created_at, t.trade_type, t.timeframe);
          const display = resolveTradeOutcomeDisplay(t);
          const executionLabel = t.execution_state ?? display.executionState;
          return (
          <div key={t.id} className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border bg-card p-3",
            needsSettling ? "border-warning/60 bg-warning/5" : "border-border/60",
          )}>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-bold">{t.pair} · {t.timeframe}</span>
                <span className="rounded-full border border-border/60 bg-secondary px-1.5 py-0.5 text-[9px] font-bold uppercase text-foreground">
                  {display.badgeLabel}
                </span>
                <span className="text-[10px] text-muted-foreground">({t.status})</span>
                {needsSettling && (
                  <span className="shrink-0 rounded-full border border-warning/50 bg-warning/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-warning">
                    Expired · unsettled
                  </span>
                )}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">{t.trade_type} · {t.market} · score {t.score ?? "—"} · {new Date(t.created_at).toLocaleString()}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                <span
                  className={cn(
                    "rounded-full border px-1.5 py-0.5 font-semibold",
                    display.isVerified
                      ? "border-success/40 bg-success/10 text-success"
                      : display.isUserReported
                        ? "border-warning/40 bg-warning/10 text-warning"
                        : "border-border/60 bg-secondary text-muted-foreground",
                  )}
                >
                  {display.isVerified
                    ? "Verified"
                    : display.isUserReported
                      ? "Creator-reported"
                      : "Unsettled"}
                </span>
                <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                  Execution: {executionLabel}
                </span>
                {t.user_outcome && (
                  <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                    Reported: {t.user_outcome}
                  </span>
                )}
                {display.outcomeTarget && (
                  <span className="rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-semibold text-primary">
                    Target: {display.outcomeTarget}
                  </span>
                )}
                {t.outcome_provenance && (
                  <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                    Provenance: {t.outcome_provenance}
                  </span>
                )}
              </div>
            </div>
            <div className="flex gap-1">
              <button title="Win" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "WIN" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-success/15 text-success"><Check className="h-4 w-4" /></button>
              <button title="Loss" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "LOSS" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-destructive/15 text-destructive"><X className="h-4 w-4" /></button>
              <button title="Void" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "VOID" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-muted text-muted-foreground"><RotateCw className="h-4 w-4" /></button>
              <button title="Pending" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "PENDING" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-secondary text-secondary-foreground text-[10px] font-black">P</button>
            </div>
          </div>
          );
        })}
      </div>
      <AdminActionConfirmDialog
        open={pendingOverride !== null}
        onOpenChange={(open) => {
          if (!open && !inFlightRef.current && !setStatus.isPending) setPendingOverride(null);
        }}
        title={pendingOverride ? `Set trade status to ${pendingOverride.nextStatus}?` : "Override trade status?"}
        targetLabel={pendingOverride ? `${pendingOverride.pair} ${pendingOverride.timeframe} (${pendingOverride.id})` : undefined}
        actionDescription={
          pendingOverride
            ? `Overrides this trade's admin-reviewed status from ${pendingOverride.currentStatus} to ${pendingOverride.nextStatus} via set_trade_status.`
            : "Overrides trade status via set_trade_status."
        }
        confirmLabel={pendingOverride ? `Set ${pendingOverride.nextStatus}` : "Confirm"}
        destructive={pendingOverride?.nextStatus === "LOSS" || pendingOverride?.nextStatus === "VOID"}
        pending={setStatus.isPending}
        onConfirm={confirmTradeOverride}
      />
    </div>
  );
}

function StatusPill({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: "active" | "warning" | "neutral";
}) {
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide",
        tone === "active"
          ? "border-primary/40 bg-primary/10 text-primary"
          : tone === "warning"
            ? "border-warning/40 bg-warning/10 text-warning"
            : "border-border/60 bg-secondary text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}

function Provider() {
  return (
    <div className="rounded-2xl border border-dashed border-border/60 bg-card p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Server className="h-4 w-4 text-muted-foreground" /> Market-data provider
        </div>
        <StatusPill label="Not connected" tone="neutral" />
      </div>
      <div className="mt-2 text-[11px] text-muted-foreground">
        No provider connected. Connect a market-data provider to enable auto-settlement of shared trades. Nothing is
        wired up yet.
      </div>
    </div>
  );
}

function AiTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const promptsQ = useQuery({
    queryKey: ["admin", "prompts", token],
    queryFn: async () => {
      try {
        return await listAiPrompts({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const active = promptsQ.data?.find((p) => p.active) ?? null;
  const [editor, setEditor] = useState<
    | { mode: "new" }
    | { mode: "edit"; id: string; label: string; content: string }
    | null
  >(null);
  const [label, setLabel] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);

  const openNew = () => { setLabel(""); setContent(""); setEditor({ mode: "new" }); };
  const openEdit = async (v: AiPromptMeta) => {
    setBusy(true);
    try {
      const detail = await getAiPromptForEdit({
        data: { stepUpToken: token ?? undefined, id: v.id },
      });
      setLabel(detail.version_label);
      setContent(detail.content ?? "");
      setEditor({ mode: "edit", id: detail.id, label: detail.version_label, content: detail.content ?? "" });
    } catch (e) {
      if (!handleStepUpError(e)) {
        toast.error(e instanceof Error ? e.message : "Could not load prompt content");
      }
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!editor) return;
    const trimmedLabel = label.trim();
    if (!trimmedLabel) { toast.error("Version name is required"); return; }
    if (!content.trim()) { toast.error("Prompt content is required"); return; }
    setBusy(true);
    try {
      await saveAiPromptVersion({
        data: {
          stepUpToken: token ?? undefined,
          id: editor.mode === "edit" ? editor.id : undefined,
          versionLabel: trimmedLabel,
          content,
        },
      });
      toast.success(editor.mode === "new" ? "Version created" : "Version updated");
      setEditor(null);
      qc.invalidateQueries({ queryKey: ["admin", "prompts"] });
    } catch (e: unknown) {
      if (!handleStepUpError(e)) {
        toast.error(e instanceof Error ? e.message : "Save failed");
      }
    } finally {
      setBusy(false);
    }
  };

  const activate = async (id: string) => {
    setBusy(true);
    try {
      await activateAiPromptVersion({
        data: {
          stepUpToken: token ?? undefined,
          id,
        },
      });
      toast.success("Version activated");
      qc.invalidateQueries({ queryKey: ["admin", "prompts"] });
    } catch (e: unknown) {
      if (!handleStepUpError(e)) {
        toast.error(e instanceof Error ? e.message : "Activate failed");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {active ? (
        <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[10px] uppercase tracking-widest text-primary">Active master prompt</div>
              <div className="mt-1 text-sm font-bold">{active.version_label}</div>
              <div className="text-[11px] text-muted-foreground">
                Updated {new Date(active.updated_at).toLocaleDateString()} · {active.char_count.toLocaleString()} chars
              </div>
            </div>
            <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold text-primary-foreground shadow-[var(--shadow-neon)]">LIVE</span>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-border/60 bg-card p-4 text-center text-xs text-muted-foreground">
          {promptsQ.isLoading ? "Loading…" : "No active prompt."}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="text-sm font-bold">Prompt versions</div>
        <Button size="sm" variant="hero" onClick={openNew} disabled={busy}>
          <Plus className="h-3.5 w-3.5" /> New Version
        </Button>
      </div>
      <div className="space-y-2">
        {(promptsQ.data ?? []).map((v) => (
          <div key={v.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-border/60 bg-card p-3">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{v.version_label}</div>
              <div className="truncate text-[11px] text-muted-foreground">{v.char_count.toLocaleString()} chars · updated {new Date(v.updated_at).toLocaleDateString()}</div>
            </div>
            <div className="flex items-center gap-1.5">
              {v.active ? (
                <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-bold text-primary">ACTIVE</span>
              ) : (
                <Button size="sm" variant="outline" onClick={() => activate(v.id)} disabled={busy}>
                  Activate
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => openEdit(v)} disabled={busy}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        ))}
      </div>

      {editor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
          <div className="w-full max-w-lg rounded-2xl border border-border/60 bg-card p-4 shadow-xl">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold">
                {editor.mode === "new" ? "New prompt version" : "Edit prompt version"}
              </div>
              <Button size="sm" variant="ghost" onClick={() => setEditor(null)} disabled={busy}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="mt-3 space-y-3">
              <label className="block">
                <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Version name</span>
                <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="v13.0-njikotrade-elite" className="mt-1" />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Prompt content</span>
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={12}
                  placeholder="Paste the full master prompt here…"
                  className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 font-mono text-[11px] outline-none focus:border-primary"
                />
                <span className="mt-1 block text-[10px] text-muted-foreground">{content.length.toLocaleString()} chars</span>
              </label>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditor(null)} disabled={busy}>Cancel</Button>
                <Button size="sm" variant="hero" onClick={save} disabled={busy}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (editor.mode === "new" ? "Create version" : "Save changes")}
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground">
                New versions are created inactive. Use Activate on the list to make one LIVE — this automatically deactivates the previous active version.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CreatorRevenueShareCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const settingsQ = useQuery({
    queryKey: ["platform_settings"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("platform_settings")
        .select("creator_revenue_share_pct")
        .eq("id", true)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const [share, setShare] = useState<string>("");
  useEffect(() => {
    if (settingsQ.data?.creator_revenue_share_pct != null) {
      setShare(String(settingsQ.data.creator_revenue_share_pct));
    }
  }, [settingsQ.data]);
  const saveShare = useMutation({
    mutationFn: async () => {
      const pct = Number(share);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error("Enter 0–100");
      await saveCreatorRevenueShare({
        data: {
          stepUpToken: token ?? undefined,
          pct: Math.round(pct),
        },
      });
    },
    onSuccess: () => {
      toast.success("Revenue share updated");
      qc.invalidateQueries({ queryKey: ["platform_settings"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Update failed");
    },
  });
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-sm font-bold">Creator revenue share</div>
      <div className="text-[11px] text-muted-foreground">
        Share percentage stored in platform settings for creator payouts.
      </div>
      <div className="mt-3 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2 text-[11px]">
        <span className="text-[10px] uppercase tracking-widest text-muted-foreground">Share %</span>
        <Input
          type="number"
          min={0}
          max={100}
          value={share}
          onChange={(e) => setShare(e.target.value)}
          className="h-8 text-right font-mono text-[11px]"
        />
        <Button size="sm" variant="hero" onClick={() => saveShare.mutate()} disabled={saveShare.isPending}>
          {saveShare.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
        </Button>
      </div>
    </div>
  );
}

function GeminiKeyCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const cfgQ = useQuery({
    queryKey: ["ai_provider_config", "gemini", token],
    queryFn: async () => {
      try {
        return await getGeminiConfigSummary({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const statusQ = useQuery({
    queryKey: ["gemini-key-status", token],
    queryFn: async () => {
      try {
        return await geminiKeyStatus({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [testing, setTesting] = useState(false);
  const saved = cfgQ.data?.customConfigured ? (cfgQ.data.customMasked ?? "configured") : "";
  const masked = saved || "none";

  const save = useMutation({
    mutationFn: async (value: string | null) => {
      // Reject obviously-wrong keys before they can break live scans.
      if (value && !value.startsWith("AIzaSy")) throw new Error(GEMINI_KEY_ERROR);
      await saveGeminiKeyConfig({
        data: value
          ? { stepUpToken: token ?? undefined, apiKey: value }
          : { stepUpToken: token ?? undefined, remove: true },
      });
    },
    onSuccess: () => {
      setKey("");
      toast.success("Gemini key updated — live within seconds");
      qc.invalidateQueries({ queryKey: ["ai_provider_config", "gemini"] });
      qc.invalidateQueries({ queryKey: ["gemini-key-status"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  const test = async () => {
    const candidate = key.trim();
    if (candidate && !candidate.startsWith("AIzaSy")) { toast.error(GEMINI_KEY_ERROR); return; }
    setTesting(true);
    try {
      const r = candidate
        ? await testGeminiKey({ data: { stepUpToken: token ?? undefined, api_key: candidate } })
        : await testSavedGeminiKey({ data: { stepUpToken: token ?? undefined } });
      r.ok ? toast.success("Connection OK — key is valid") : toast.error(r.detail);
    } catch (e: unknown) {
      if (!handleStepUpError(e)) {
        toast.error(e instanceof Error ? e.message : "Test failed");
      }
    } finally {
      setTesting(false);
    }
  };

  const geminiBadge = statusQ.isLoading
    ? { label: "Checking config…", tone: "neutral" as const }
    : statusQ.data?.source === "admin" || saved
      ? { label: "Configured provider · custom key", tone: "active" as const }
      : statusQ.data?.source === "env"
        ? { label: "Configured provider · default env", tone: "active" as const }
        : { label: "Not configured", tone: "warning" as const };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">Gemini API key</div>
        <div className="flex items-center gap-2">
          <StatusPill label={geminiBadge.label} tone={geminiBadge.tone} />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Field label="In use" value={statusQ.data ? (statusQ.data.source === "admin" ? "Custom key" : statusQ.data.source === "env" ? "Default env key" : "None") : "…"} />
        <Field label="Custom" value={masked} muted={!saved} />
      </div>
      <div className="mt-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2">
        <span className="text-[10px] uppercase tracking-widest text-muted-foreground">Custom Gemini API key</span>
        <div className="mt-1 flex items-center gap-2">
          <Input
            type={show ? "text" : "password"}
            value={key}
            placeholder={saved ? "Enter a new key to replace (write-only)" : "AIzaSy…"}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && key.trim()) save.mutate(key.trim()); }}
            className="h-8 font-mono text-[11px]"
          />
          <Button size="sm" variant="ghost" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide key" : "Show key"}>
            {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </Button>
          <Button size="sm" variant="hero" onClick={() => key.trim() ? save.mutate(key.trim()) : toast.error("Enter a new key to save")} disabled={save.isPending}>
            {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? "Update" : "Save"}
          </Button>
        </div>
      </div>
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="outline" onClick={test} disabled={testing}>
          {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Test connection
        </Button>
        {saved ? (
          <Button size="sm" variant="ghost" onClick={() => { setKey(""); save.mutate(null); }} disabled={save.isPending}>
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
        Configured provider uses this custom key when set, otherwise the default environment key. Switching takes effect
        within ~15s and never interrupts in-flight scans. Live API reachability is not auto-polled; use Test connection
        to check manually.
      </p>
    </div>
  );
}

function Field({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-xl border border-border/60 bg-background/40 px-3 py-2">
      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
      <span className={cn("truncate text-right font-mono text-[11px]", muted ? "text-muted-foreground" : "text-foreground")}>{value}</span>
    </div>
  );
}

function ProviderConfigCard({ provider, label }: { provider: "korapay" | "paystack"; label: string }) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const paymentFlags = usePaymentFlags();
  const cfgQ = useQuery({
    queryKey: ["payment_provider_config", provider, token],
    queryFn: async () => {
      try {
        return await getPaymentProviderSummary({ data: { stepUpToken: token ?? undefined, provider } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [pkTest, setPkTest] = useState("");
  const [skTest, setSkTest] = useState("");
  const [pkLive, setPkLive] = useState("");
  const [skLive, setSkLive] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [showTest, setShowTest] = useState(false);
  const [showLive, setShowLive] = useState(false);

  useEffect(() => {
    if (!cfgQ.data) return;
    setPkTest(cfgQ.data.publicKeyTest ?? "");
    setPkLive(cfgQ.data.publicKeyLive ?? "");
    setWebhookUrl(cfgQ.data.webhookUrl ?? "");
  }, [cfgQ.data]);

  const save = useMutation({
    mutationFn: async (patch: Record<string, string | boolean | null>) => {
      await savePaymentProviderConfig({ data: { stepUpToken: token ?? undefined, provider, ...patch } as any });
    },
    onSuccess: () => {
      setSkTest(""); setSkLive("");
      toast.success(`${label} settings saved`);
      qc.invalidateQueries({ queryKey: ["payment_provider_config", provider] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  const isLive = Boolean(cfgQ.data?.live);
  const activeHas = isLive ? cfgQ.data?.hasSecretLive : cfgQ.data?.hasSecretTest;
  const mismatch = Boolean(activeHas) && (isLive ? cfgQ.data?.secretLiveMatchesPrefix : cfgQ.data?.secretTestMatchesPrefix) === false;
  const missingActive = !activeHas;

  const isPaystackDisabled = provider === "paystack" && paymentFlags.data?.usd_enabled === false;
  const providerStatus =
    provider === "korapay"
      ? { label: "Active · previously verified", tone: "active" as const }
      : isPaystackDisabled
        ? { label: "Disabled under current configuration", tone: "neutral" as const }
        : { label: paymentFlags.data?.usd_enabled ? "Enabled in settings" : "Unverified", tone: "warning" as const };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">{label} configuration</div>
        <div className="flex items-center gap-2">
          <StatusPill label={providerStatus.label} tone={providerStatus.tone} />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      {isPaystackDisabled && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          USD Paystack checkout is currently disabled in platform payment settings.
        </p>
      )}
      <div className="mt-3 flex items-center justify-between rounded-xl border border-border/60 bg-background/40 p-3">
        <div>
          <div className="text-xs font-semibold">Environment</div>
          <div className="text-[11px] text-muted-foreground">{cfgQ.data?.live ? "Live" : "Test"}</div>
        </div>
        <Switch
          checked={Boolean(cfgQ.data?.live)}
          onCheckedChange={(v) => save.mutate({ live: v })}
        />
      </div>
      {mismatch ? (
        <div className="mt-2 flex items-start gap-2 rounded-xl border border-destructive/60 bg-destructive/10 p-3 text-[11px] font-semibold leading-relaxed text-destructive">
          <ShieldOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Key mismatch — your saved key appears to be a {isLive ? "test" : "live"} key but Environment is set to {isLive ? "Live" : "Test"}.
          </span>
        </div>
      ) : null}
      {missingActive && !isPaystackDisabled ? (
        <div className="mt-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-[11px] leading-relaxed text-destructive">
          No {isLive ? "live" : "test"} secret key saved — the server will fall back to the environment secret, whose mode is unverified.
        </div>
      ) : null}
      <div className="mt-2 space-y-2">
        <div className="pt-1 text-[10px] uppercase tracking-widest text-muted-foreground">
          Test keys {isLive ? "" : "(active)"}
        </div>
        <EditableField
          label="Public key (test)"
          value={pkTest}
          onChange={setPkTest}
          placeholder="pk_test_…"
          onSave={() => save.mutate({ publicKeyTest: pkTest.trim() || null })}
          saving={save.isPending}
        />
        <EditableField
          label="Secret key (test)"
          value={skTest}
          onChange={setSkTest}
          placeholder={cfgQ.data?.hasSecretTest ? `Saved ${cfgQ.data.secretTestMasked ?? ""} — enter new to replace` : "sk_test_…"}
          type={showTest ? "text" : "password"}
          onSave={() => skTest.trim() ? save.mutate({ secretKeyTest: skTest.trim() }) : toast.error("Enter a new secret to replace the saved one")}
          saving={save.isPending}
          adornment={
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-7 w-7 shrink-0"
              onClick={() => setShowTest((s) => !s)}
              aria-label={showTest ? "Hide test secret key" : "Show test secret key"}
            >
              {showTest ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </Button>
          }
        />
        <div className="pt-2 text-[10px] uppercase tracking-widest text-muted-foreground">
          Live keys {isLive ? "(active)" : ""}
        </div>
        <EditableField
          label="Public key (live)"
          value={pkLive}
          onChange={setPkLive}
          placeholder="pk_live_…"
          onSave={() => save.mutate({ publicKeyLive: pkLive.trim() || null })}
          saving={save.isPending}
        />
        <EditableField
          label="Secret key (live)"
          value={skLive}
          onChange={setSkLive}
          placeholder={cfgQ.data?.hasSecretLive ? `Saved ${cfgQ.data.secretLiveMasked ?? ""} — enter new to replace` : "sk_live_…"}
          type={showLive ? "text" : "password"}
          onSave={() => skLive.trim() ? save.mutate({ secretKeyLive: skLive.trim() }) : toast.error("Enter a new secret to replace the saved one")}
          saving={save.isPending}
          adornment={
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-7 w-7 shrink-0"
              onClick={() => setShowLive((s) => !s)}
              aria-label={showLive ? "Hide live secret key" : "Show live secret key"}
            >
              {showLive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </Button>
          }
        />
        <div className="pt-2" />
        <EditableField
          label="Webhook URL"
          value={webhookUrl}
          onChange={setWebhookUrl}
          placeholder={`https://njikotrade.com/api/public/payments/${provider}`}
          onSave={() => save.mutate({ webhookUrl: webhookUrl.trim() || null })}
          saving={save.isPending}
        />
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
        The payment server reads the pair matching the Environment toggle at runtime (cached ~30s). Secret keys are write-only and never sent to the browser.
      </p>
    </div>
  );
}

function EditableField({
  label, value, onChange, onSave, saving, type = "text", placeholder, adornment,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  saving?: boolean;
  type?: "text" | "password";
  placeholder?: string;
  adornment?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
      <div className="mt-1 flex items-center gap-2">
        <Input
          type={type}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") onSave(); }}
          className="h-8 font-mono text-[11px]"
        />
        {adornment}
        <Button size="sm" variant="hero" onClick={onSave} disabled={saving}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
        </Button>
      </div>
    </div>
  );
}

const SOCIAL_FIELDS = [
  { platform: "youtube", label: "YouTube", placeholder: "https://youtube.com/@njikotrade" },
  { platform: "instagram", label: "Instagram", placeholder: "https://instagram.com/njikotrade" },
  { platform: "twitter", label: "Twitter / X", placeholder: "https://x.com/njikotrade" },
  { platform: "tiktok", label: "TikTok", placeholder: "https://tiktok.com/@njikotrade" },
] as const;

/** Live-editable "Follow & Earn" destinations — no deploy needed. */
function SocialLinksCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const linksQ = useQuery({
    queryKey: ["social_links", "admin"],
    queryFn: async () => {
      const { data, error } = await supabase.from("social_links").select("platform, url, channel_id");
      if (error) throw error;
      return data ?? [];
    },
  });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [channel, setChannel] = useState("");
  useEffect(() => {
    if (!linksQ.data) return;
    setDraft(Object.fromEntries(linksQ.data.map((l) => [l.platform, l.url ?? ""])));
    setChannel(linksQ.data.find((l) => l.platform === "youtube")?.channel_id ?? "");
  }, [linksQ.data]);

  const save = useMutation({
    mutationFn: async (platform: string) => {
      const url = (draft[platform] ?? "").trim();
      if (url && !/^https?:\/\//i.test(url)) throw new Error("Enter a full https:// link");
      await saveSocialLinkAdmin({
        data: {
          stepUpToken: token ?? undefined,
          platform,
          url: url || null,
          channelId: platform === "youtube" ? channel.trim() || null : undefined,
          includeChannel: platform === "youtube",
        },
      });
    },
    onSuccess: () => {
      toast.success("Social link updated");
      qc.invalidateQueries({ queryKey: ["social_links"] });
      qc.invalidateQueries({ queryKey: ["social_links", "admin"] });
    },
    onError: (e: unknown) => {
      handleStepUpError(e);
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex items-center justify-between">
        <div className="text-sm font-bold">Follow &amp; Earn links</div>
        {linksQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
      </div>
      <div className="mt-3 space-y-2">
        {SOCIAL_FIELDS.map((f) => (
          <div key={f.platform} className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
            <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{f.label}</span>
            <div className="mt-1 flex items-center gap-2">
              <Input
                value={draft[f.platform] ?? ""}
                placeholder={f.placeholder}
                onChange={(e) => setDraft((d) => ({ ...d, [f.platform]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Enter") save.mutate(f.platform); }}
                className="h-8 font-mono text-[11px]"
              />
              <Button size="sm" variant="hero" onClick={() => save.mutate(f.platform)} disabled={save.isPending}>
                {save.isPending && save.variables === f.platform ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
              </Button>
            </div>
            {f.platform === "youtube" ? (
              <div className="mt-2 flex items-center gap-2">
                <Input
                  value={channel}
                  placeholder="Channel ID (UC…) — used for subscription verification"
                  onChange={(e) => setChannel(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") save.mutate("youtube"); }}
                  className="h-8 font-mono text-[11px]"
                />
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
        Task cards read these links live. YouTube pays 5 CR only after the YouTube Data API confirms a real subscription to the
        channel ID above; the other three are self-reported at 2 CR each. Every task is one claim per device, ever.
      </p>
    </div>
  );
}

/** BlockBee — direct BEP-20 USDT subscription checkout. API key → secret_key_live. */
function BlockBeeConfigCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const paymentFlags = usePaymentFlags();
  const cfgQ = useQuery({
    queryKey: ["payment_provider_config", "blockbee", token],
    queryFn: async () => {
      try {
        return await getPaymentProviderSummary({ data: { stepUpToken: token ?? undefined, provider: "blockbee" } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const [apiKey, setApiKey] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      if (!apiKey.trim()) throw new Error("Enter a new API key to replace the saved one");
      await savePaymentProviderConfig({
        data: { stepUpToken: token ?? undefined, provider: "blockbee", secretKeyLive: apiKey.trim(), live: true },
      });
    },
    onSuccess: () => { setApiKey(""); toast.success("BlockBee settings saved"); qc.invalidateQueries({ queryKey: ["payment_provider_config", "blockbee"] }); },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });
  const blockBeeConfigured = Boolean(cfgQ.data?.hasSecretLive);
  const blockBeeStatus = blockBeeConfigured
    ? "Configured · live settlement unverified"
    : "Unconfigured in admin · live settlement unverified";

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">BlockBee (USDT BEP-20) configuration</div>
        <StatusPill label={blockBeeStatus} tone="warning" />
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        All USDT subscriptions use BlockBee direct BEP-20 deposits. Callback settlement arrives at
        https://njikotrade.com/api/public/payments/blockbee; live end-to-end settlement remains unverified here
        {paymentFlags.data?.usdt_enabled === false ? " (USDT checkout currently disabled in payment settings)." : "."}
      </p>
      <div className="mt-2">
        <EditableField label={cfgQ.data?.hasSecretLive ? `API key (saved ${cfgQ.data.secretLiveMasked ?? ""})` : "API key"} value={apiKey} onChange={setApiKey} type="password" placeholder={cfgQ.data?.hasSecretLive ? "Enter new key to replace (write-only)" : undefined} onSave={() => save.mutate()} saving={save.isPending} />
      </div>
    </div>
  );
}

/** Crypto (USDT) gateway — NOWPayments. API key → secret_key_*, IPN secret → public_key_*. */
function CryptoConfigCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const cfgQ = useQuery({
    queryKey: ["payment_provider_config", "crypto", token],
    queryFn: async () => {
      try {
        return await getPaymentProviderSummary({ data: { stepUpToken: token ?? undefined, provider: "crypto" } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const [merchantId, setMerchantId] = useState("");
  const [apiTest, setApiTest] = useState("");
  const [ipnTest, setIpnTest] = useState("");
  const [apiLive, setApiLive] = useState("");
  const [ipnLive, setIpnLive] = useState("");
  useEffect(() => {
    if (!cfgQ.data) return;
    setMerchantId(cfgQ.data.publicKey ?? "");
  }, [cfgQ.data]);
  const save = useMutation({
    mutationFn: async (patch: Record<string, string | boolean | null>) => {
      await savePaymentProviderConfig({ data: { stepUpToken: token ?? undefined, provider: "crypto", ...patch } as any });
    },
    onSuccess: () => {
      setApiTest(""); setIpnTest(""); setApiLive(""); setIpnLive("");
      toast.success("Crypto settings saved");
      qc.invalidateQueries({ queryKey: ["payment_provider_config", "crypto"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });
  const isLive = Boolean(cfgQ.data?.live);
  const f = (label: string, v: string, set: (s: string) => void, col: string, secret = false, savedHint?: string | null) => (
    <EditableField
      label={savedHint ? `${label} (saved ${savedHint})` : label}
      value={v}
      onChange={set}
      type={secret ? "password" : "text"}
      placeholder={savedHint ? "Enter new value to replace (write-only)" : undefined}
      onSave={() => {
        if (secret && !v.trim()) { toast.error("Enter a new value to replace the saved one"); return; }
        save.mutate({ [col]: v.trim() || null });
      }}
      saving={save.isPending}
    />
  );
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">Crypto (USDT) configuration</div>
        <div className="flex items-center gap-2">
          <StatusPill label="Legacy integration" tone="neutral" />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        NOWPayments · legacy integration retained for historical records (BlockBee handles active BEP-20 USDT
        checkouts). Callback URL: https://njikotrade.com/api/public/payments/crypto
      </p>
      <div className="mt-3 flex items-center justify-between rounded-xl border border-border/60 bg-background/40 p-3">
        <div>
          <div className="text-xs font-semibold">Environment</div>
          <div className="text-[11px] text-muted-foreground">{isLive ? "Live" : "Sandbox"}</div>
        </div>
        <Switch checked={isLive} onCheckedChange={(v) => save.mutate({ live: v })} />
      </div>
      <div className="mt-2 space-y-2">
        {f("Merchant ID", merchantId, setMerchantId, "publicKey")}
        <div className="pt-1 text-[10px] uppercase tracking-widest text-muted-foreground">Sandbox {isLive ? "" : "(active)"}</div>
        {f("API key (sandbox)", apiTest, setApiTest, "secretKeyTest", true, cfgQ.data?.hasSecretTest ? cfgQ.data.secretTestMasked : null)}
        {f("IPN secret (sandbox)", ipnTest, setIpnTest, "ipnSecretTest", true, cfgQ.data?.hasIpnTest ? cfgQ.data.ipnTestMasked : null)}
        <div className="pt-1 text-[10px] uppercase tracking-widest text-muted-foreground">Live {isLive ? "(active)" : ""}</div>
        {f("API key (live)", apiLive, setApiLive, "secretKeyLive", true, cfgQ.data?.hasSecretLive ? cfgQ.data.secretLiveMasked : null)}
        {f("IPN secret (live)", ipnLive, setIpnLive, "ipnSecretLive", true, cfgQ.data?.hasIpnLive ? cfgQ.data.ipnLiveMasked : null)}
      </div>
    </div>
  );
}
