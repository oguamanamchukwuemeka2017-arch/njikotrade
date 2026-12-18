import { PaymentMethodsCard } from "@/components/admin/PaymentMethodsCard";
import { ScanAuditPanel } from "@/components/admin/ScanAuditPanel";
import { ScanStatsPanel } from "@/components/admin/ScanStatsPanel";
import { DropoffFunnelCard } from "@/components/admin/DropoffFunnelCard";
import { OnboardingFunnelCard } from "@/components/admin/OnboardingFunnelCard";
import { MinStopCard } from "@/components/admin/MinStopCard";
import { UnresolvedTradesCard } from "@/components/admin/UnresolvedTradesCard";
import { AdminNavShell, ADMIN_SECTIONS, type AdminSectionId } from "@/components/admin/AdminNavShell";
import { AdminCardErrorBoundary, AdminSubNav } from "@/components/admin/AdminUiShared";
import { SecuritySettingsSection } from "@/components/admin/SecuritySettingsSection";
import { AccountDeletionAdminCard } from "@/components/admin/AccountDeletionAdminCard";
import { IntegrationsSection } from "@/components/admin/IntegrationsSection";
import { FinanceCenterSection } from "@/components/admin/FinanceCenterSection";
import { AdsAnalyticsSection } from "@/components/admin/AdsAnalyticsSection";
import { RetentionCenterSection } from "@/components/admin/RetentionCenterSection";
import { CommunityRoiIntegrityCard } from "@/components/admin/CommunityRoiIntegrityCard";
import { MessageReportsCard } from "@/components/admin/MessageReportsCard";
import { SystemHealthCenterSection } from "@/components/admin/SystemHealthCenterSection";
import { EngagementCenterSection } from "@/components/admin/EngagementCenterSection";
import { ReferralAffiliateSection } from "@/components/admin/ReferralAffiliateSection";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  Search, Check, X, RotateCw, ShieldOff, Lock, Plus, Pencil, Loader2, Camera,
} from "lucide-react";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { TradeEvidenceViewer } from "@/components/TradeEvidenceViewer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { expiresAt } from "@/lib/expiry";
import {
  OUTCOME_PLATFORM_LABELS,
  normalizeOutcomePlatform,
  resolveTradeOutcomeDisplay,
} from "@/lib/trade-outcomes";
import { FieldMapCard } from "@/components/admin/FieldMapCard";
import { VideoLibraryCard } from "@/components/admin/VideoLibraryCard";
import { MonetizationCard } from "@/components/admin/MonetizationCard";
import { CommunityLinksCard } from "@/components/admin/CommunityLinksCard";
import { PayoutsCard } from "@/components/admin/PayoutsCard";
import { getAdminPlatformMetrics } from "@/lib/admin-overview.functions";
import { getLeaderboardRoiCaveat } from "@/lib/roi-integrity";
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

function CustomersSection() {
  const [subTab, setSubTab] = useState<"users" | "retention">("users");
  return (
    <div className="space-y-4">
      <AdminSubNav
        ariaLabel="Customers sub-navigation"
        activeId={subTab}
        onSelect={setSubTab}
        items={[
          { id: "users", label: "Users" },
          { id: "retention", label: "Retention & Segments" },
        ]}
      />
      {subTab === "users" && (
        <AdminCardErrorBoundary title="Users">
          <UsersTab showMakeAdmin={false} />
        </AdminCardErrorBoundary>
      )}
      {subTab === "retention" && (
        <AdminCardErrorBoundary title="Retention & Segments">
          <RetentionCenterSection />
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

function FinanceSection() {
  const [subTab, setSubTab] = useState<"settings" | "ledger">("settings");
  return (
    <div className="space-y-4">
      <AdminSubNav
        ariaLabel="Finance sub-navigation"
        activeId={subTab}
        onSelect={setSubTab}
        items={[
          { id: "settings", label: "Settings & Payouts" },
          { id: "ledger", label: "Overview & Ledger" },
        ]}
      />
      {subTab === "settings" && (
        <div className="space-y-4">
          <AdminCardErrorBoundary title="Payment Methods">
            <PaymentMethodsCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Creator Revenue Share">
            <CreatorRevenueShareCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Payouts">
            <PayoutsCard />
          </AdminCardErrorBoundary>
        </div>
      )}
      {subTab === "ledger" && (
        <AdminCardErrorBoundary title="Finance Overview & Ledger">
          <FinanceCenterSection />
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

function GrowthSection() {
  const [subTab, setSubTab] = useState<"funnels" | "ads">("funnels");
  return (
    <div className="space-y-4">
      <AdminSubNav
        ariaLabel="Growth & Analytics sub-navigation"
        activeId={subTab}
        onSelect={setSubTab}
        items={[
          { id: "funnels", label: "Funnels" },
          { id: "ads", label: "Ads & Attribution" },
        ]}
      />
      {subTab === "funnels" && (
        <div className="space-y-4">
          <AdminCardErrorBoundary title="Drop-off Funnel">
            <DropoffFunnelCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Onboarding Funnel">
            <OnboardingFunnelCard />
          </AdminCardErrorBoundary>
        </div>
      )}
      {subTab === "ads" && (
        <AdminCardErrorBoundary title="Ads & Attribution">
          <AdsAnalyticsSection />
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

function CommunitySection() {
  const [subTab, setSubTab] = useState<"moderation" | "reports" | "roi">("moderation");
  return (
    <div className="space-y-4">
      <AdminSubNav
        ariaLabel="Community sub-navigation"
        activeId={subTab}
        onSelect={setSubTab}
        items={[
          { id: "moderation", label: "Moderation & Links" },
          { id: "reports", label: "Message Reports" },
          { id: "roi", label: "ROI Integrity" },
        ]}
      />
      {subTab === "moderation" && (
        <div className="space-y-4">
          <AdminCardErrorBoundary title="Trades">
            <TradesTab />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Unresolved Trades">
            <UnresolvedTradesCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Community Links">
            <CommunityLinksCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Follow & Earn Links">
            <div className="space-y-2">
              <div className="px-1 text-xs font-bold uppercase tracking-widest text-muted-foreground">
                Follow &amp; Earn links
              </div>
              <SocialLinksCard />
            </div>
          </AdminCardErrorBoundary>
        </div>
      )}
      {subTab === "reports" && (
        <AdminCardErrorBoundary title="Message Reports">
          <MessageReportsCard />
        </AdminCardErrorBoundary>
      )}
      {subTab === "roi" && (
        <AdminCardErrorBoundary title="Community ROI Integrity">
          <CommunityRoiIntegrityCard />
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

function SystemHealthSection() {
  const [subTab, setSubTab] = useState<"storage" | "services">("storage");
  return (
    <div className="space-y-4">
      <AdminSubNav
        ariaLabel="System Health sub-navigation"
        activeId={subTab}
        onSelect={setSubTab}
        items={[
          { id: "storage", label: "Storage" },
          { id: "services", label: "Services & Scanner" },
        ]}
      />
      {subTab === "storage" && (
        <AdminCardErrorBoundary title="Chart Storage">
          <StorageUsageCard />
        </AdminCardErrorBoundary>
      )}
      {subTab === "services" && (
        <AdminCardErrorBoundary title="System Health Center">
          <SystemHealthCenterSection />
        </AdminCardErrorBoundary>
      )}
    </div>
  );
}

export function AdminSectionContent({ section }: { section: AdminSectionId }) {
  return (
    <>
      {section === "overview" && (
        <AdminCardErrorBoundary title="Overview">
          <Metrics />
        </AdminCardErrorBoundary>
      )}
      {section === "customers" && <CustomersSection />}
      {section === "finance" && <FinanceSection />}
      {section === "growth" && <GrowthSection />}
      {section === "ai-trading" && (
        <div className="space-y-4">
          <AdminCardErrorBoundary title="Scan Stats">
            <ScanStatsPanel />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Scan Audit">
            <ScanAuditPanel />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Minimum Stop">
            <MinStopCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Field Map">
            <FieldMapCard />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="AI Prompts">
            <AiTab />
          </AdminCardErrorBoundary>
        </div>
      )}
      {section === "community" && <CommunitySection />}
      {section === "academy" && (
        <AdminCardErrorBoundary title="Academy">
          <VideoLibraryCard />
        </AdminCardErrorBoundary>
      )}
      {section === "monetization" && (
        <AdminCardErrorBoundary title="Monetization">
          <MonetizationCard />
        </AdminCardErrorBoundary>
      )}
      {section === "engagement" && (
        <AdminCardErrorBoundary title="Engagement">
          <EngagementCenterSection />
        </AdminCardErrorBoundary>
      )}
      {section === "referrals" && (
        <AdminCardErrorBoundary title="Referrals & Affiliates">
          <ReferralAffiliateSection />
        </AdminCardErrorBoundary>
      )}
      {section === "integrations" && (
        <AdminCardErrorBoundary title="Integrations">
          <IntegrationsSection />
        </AdminCardErrorBoundary>
      )}
      {section === "system-health" && <SystemHealthSection />}
      {section === "security" && (
        <div className="space-y-4">
          <AdminCardErrorBoundary title="Security & Settings">
            <SecuritySettingsSection />
          </AdminCardErrorBoundary>
          <AdminCardErrorBoundary title="Account Deletion & Recovery">
            <AccountDeletionAdminCard />
          </AdminCardErrorBoundary>
        </div>
      )}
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
  const { token, handleStepUpError } = useAdminStepUp();
  const metricsQ = useQuery({
    queryKey: ["admin", "metrics", token],
    queryFn: async () => {
      try {
        return await getAdminPlatformMetrics({ data: { stepUpToken: token ?? undefined } });
      } catch (err) {
        handleStepUpError(err);
        // Safe non-privileged fallback when step-up has not been unlocked yet
        const [users, tradesAll, tradesShared, top] = await Promise.all([
          supabase.from("profiles").select("id", { count: "exact", head: true }),
          supabase.from("trades").select("id", { count: "exact", head: true }),
          supabase.from("trades").select("id", { count: "exact", head: true }).eq("shared", true),
          supabase.from("profiles").select("id,handle,avatar_url,roi,followers_count,risk_per_trade_pct").order("roi", { ascending: false }).limit(5),
        ]);
        const sharedCount = tradesShared.count ?? 0;
        const rlsTotal = tradesAll.count ?? 0;
        return {
          totalUsers: users.count ?? 0,
          totalTradesAll: rlsTotal,
          sharedCommunityTrades: sharedCount,
          privateTradesCount: Math.max(0, rlsTotal - sharedCount),
          shareRatePct: rlsTotal > 0 ? Math.round((sharedCount / rlsTotal) * 1000) / 10 : null,
          totalScanExecutions: 0,
          legacyCreditTopupsTotalCr: 0,
          topCreators: (top.data ?? []).map((t) => ({
            id: t.id,
            handle: t.handle,
            avatar_url: t.avatar_url,
            roi: t.roi,
            followers_count: t.followers_count,
            risk_per_trade_pct: (t as { risk_per_trade_pct?: number | null }).risk_per_trade_pct ?? null,
          })),
          scopeNote: "RLS-visible sample only — unlock Admin PIN to load full platform trade totals.",
        };
      }
    },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m = metricsQ.data as any;
  const fmt = (n?: number | null) =>
    typeof n === "number" && Number.isFinite(n) ? n.toLocaleString() : "…";
  const totalUsers = m?.totalUsers ?? m?.users;
  const totalScans = m?.totalScanExecutions ?? m?.scans;
  const totalTradesAll = m?.totalTradesAll ?? m?.trades;
  const sharedCommunityTrades = m?.sharedCommunityTrades ?? m?.shared;
  const privateTradesCount =
    m?.privateTradesCount ??
    (typeof totalTradesAll === "number" && typeof sharedCommunityTrades === "number"
      ? Math.max(0, totalTradesAll - sharedCommunityTrades)
      : null);
  const legacyTopupsCr = m?.legacyCreditTopupsTotalCr ?? m?.creditsPurchased;
  const shareRatePct =
    m?.shareRatePct ??
    (typeof totalTradesAll === "number" && totalTradesAll > 0 && typeof sharedCommunityTrades === "number"
      ? Math.round((sharedCommunityTrades / totalTradesAll) * 1000) / 10
      : null);
  const topCreators: Array<{
    id: string;
    handle: string | null;
    avatar_url: string | null;
    roi: number | null;
    risk_per_trade_pct?: number | null;
  }> = m?.topCreators ?? m?.top ?? [];
  const scopeNote = typeof m?.scopeNote === "string" ? m.scopeNote : "";

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <Stat k="Total users" v={m ? fmt(totalUsers) : "…"} />
        <Stat
          k="Scan executions"
          v={m ? fmt(totalScans) : "…"}
          sub={m ? `${fmt(legacyTopupsCr)} legacy CR top-ups` : undefined}
        />
        <Stat
          k="Total trades (all)"
          v={m ? fmt(totalTradesAll) : "…"}
          sub={
            m
              ? `${fmt(privateTradesCount)} private · ${scopeNote.startsWith("Platform") ? "service_role" : "RLS sample"}`
              : undefined
          }
        />
        <Stat
          k="Shared to feed"
          v={m ? fmt(sharedCommunityTrades) : "…"}
          sub={shareRatePct != null ? `${shareRatePct}% of total trades` : undefined}
        />
      </div>
      <div className="rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-sm font-bold">Top creators</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {scopeNote ||
            "Anomalous historical ROI values require investigation (sensitive to legacy risk-per-trade settings); stored profile stats are shown unchanged."}
        </div>
        {!m || topCreators.length === 0 ? (
          <div className="mt-3 text-xs text-muted-foreground">No creators yet.</div>
        ) : (
          <div className="mt-3 space-y-2">
            {topCreators.map((t, i) => {
              const roiVal = Number(t.roi ?? 0);
              const caveat = getLeaderboardRoiCaveat({
                roi: roiVal,
                riskPerTradePct: t.risk_per_trade_pct,
              });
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
                  {caveat.flagged && caveat.badge && (
                    <span
                      title={caveat.reason ?? undefined}
                      className="inline-block rounded-full border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[9px] font-bold text-warning"
                    >
                      {caveat.badge}
                    </span>
                  )}
                </div>
                <div className={cn("text-xs font-bold", caveat.flagged ? "text-warning" : "text-primary")}>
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
  outcome_platform?: string | null;
  outcome_provenance?: string | null;
  settlement_verified?: boolean | null;
  verification_method?: string | null;
  settlement_note?: string | null;
  has_proof?: boolean | null;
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
  nextStatus: "WIN" | "LOSS" | "BE" | "VOID" | "PENDING";
};

const ADMIN_TRADES_PAGE_SIZE = 50;

export function TradesTab() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [filter, setFilter] = useState<AdminTradeFilter>("All");
  const [page, setPage] = useState(0);
  const [pendingOverride, setPendingOverride] = useState<PendingTradeOverride | null>(null);
  const [inspectingProof, setInspectingProof] = useState<{
    tradeId: string;
    pair: string;
    timeframe: string;
    badgeLabel: string;
    platform: ReturnType<typeof normalizeOutcomePlatform>;
    isVerified: boolean;
    didNotTake: boolean;
  } | null>(null);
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
    queryKey: page === 0 ? ["admin", "trades", filter, token] : ["admin", "trades", filter, page, token],
    queryFn: async () => {
      try {
        const data = await adminListTrades({
          data: {
            stepUpToken: token ?? undefined,
            filter,
            limit: ADMIN_TRADES_PAGE_SIZE,
            offset: page * ADMIN_TRADES_PAGE_SIZE,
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
    mutationFn: async (vars: { id: string; status: "WIN" | "LOSS" | "BE" | "VOID" | "PENDING" }) => {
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
  const rows = tradesQ.data ?? [];
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {filters.map((f) => (
            <button
              key={f.k}
              onClick={() => {
                setFilter(f.k);
                setPage(0);
              }}
              className={cn(
                "rounded-full border px-3 py-1 text-[11px] font-semibold",
                filter === f.k ? "border-primary bg-primary text-primary-foreground" : "border-border/60 bg-card text-muted-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={page === 0 || tradesQ.isFetching}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="h-7 px-2 text-[11px]"
          >
            Prev
          </Button>
          <span className="tabular-nums">Page {page + 1}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={rows.length < ADMIN_TRADES_PAGE_SIZE || tradesQ.isFetching}
            onClick={() => setPage((p) => p + 1)}
            className="h-7 px-2 text-[11px]"
          >
            Next
          </Button>
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {tradesQ.isLoading && <div className="text-xs text-muted-foreground">Loading trades…</div>}
        {tradesQ.data && tradesQ.data.length === 0 && <div className="text-xs text-muted-foreground">No trades in this filter.</div>}
        {rows.map((t) => {
          const needsSettling =
            !t.settled_at && Date.now() >= expiresAt(t.created_at, t.trade_type, t.timeframe);
          const display = resolveTradeOutcomeDisplay(t);
          const executionLabel = t.execution_state ?? display.executionState;
          const platform = normalizeOutcomePlatform(t.outcome_platform);
          const badgeDisplay = display.didNotTake
            ? "Didn't take trade (Void)"
            : display.badgeKey === "VOID"
              ? "VOID (Cancelled/Closed)"
              : display.badgeLabel;
          return (
          <div key={t.id} className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border bg-card p-3",
            needsSettling ? "border-warning/60 bg-warning/5" : "border-border/60",
          )}>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-bold">{t.pair} · {t.timeframe}</span>
                <span className="rounded-full border border-border/60 bg-secondary px-1.5 py-0.5 text-[9px] font-bold uppercase text-foreground">
                  {badgeDisplay}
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
                      ? "Creator-reported (Unverified)"
                      : "Unsettled"}
                </span>
                <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                  Execution: {executionLabel}
                </span>
                {t.user_outcome && (
                  <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                    Reported: {display.didNotTake ? "Didn't take (VOID)" : t.user_outcome}
                  </span>
                )}
                {display.outcomeTarget && (
                  <span className="rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-semibold text-primary">
                    Target: {display.outcomeTarget}
                  </span>
                )}
                {platform && (
                  <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                    {OUTCOME_PLATFORM_LABELS[platform]}
                  </span>
                )}
                {t.outcome_provenance && (
                  <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                    Provenance: {t.outcome_provenance}
                  </span>
                )}
                {t.has_proof && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setInspectingProof({
                        tradeId: t.id,
                        pair: t.pair,
                        timeframe: t.timeframe,
                        badgeLabel: badgeDisplay,
                        platform,
                        isVerified: display.isVerified,
                        didNotTake: display.didNotTake,
                      })
                    }
                    className="h-6 gap-1 rounded-full border-primary/40 bg-primary/10 px-2 text-[10px] font-bold text-primary hover:bg-primary/20"
                  >
                    <Camera className="h-3 w-3" />
                    View proof
                  </Button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-1">
              <button title="Win" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "WIN" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-success/15 text-success"><Check className="h-4 w-4" /></button>
              <button title="Loss" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "LOSS" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-destructive/15 text-destructive"><X className="h-4 w-4" /></button>
              <button title="Break-even" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "BE" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-warning/15 text-warning text-[10px] font-black">BE</button>
              <button title="Void" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "VOID" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-muted text-muted-foreground"><RotateCw className="h-4 w-4" /></button>
              <button title="Pending" disabled={setStatus.isPending} onClick={() => !setStatus.isPending && setPendingOverride({ id: t.id, pair: t.pair, timeframe: t.timeframe, currentStatus: t.status, nextStatus: "PENDING" })}
                className="grid h-8 w-8 place-items-center rounded-full bg-secondary text-secondary-foreground text-[10px] font-black">P</button>
            </div>
          </div>
          );
        })}
      </div>
      {inspectingProof && (
        <TradeEvidenceViewer
          tradeId={inspectingProof.tradeId}
          pair={inspectingProof.pair}
          timeframe={inspectingProof.timeframe}
          badgeLabel={inspectingProof.badgeLabel}
          platform={inspectingProof.platform}
          isVerified={inspectingProof.isVerified}
          didNotTake={inspectingProof.didNotTake}
          fetchEvidenceUrl={async (tradeId) => {
            const { adminGetTradeEvidenceUrl } = await import("@/lib/admin-security.functions");
            return adminGetTradeEvidenceUrl({
              data: { stepUpToken: token ?? undefined, tradeId },
            });
          }}
          open={true}
          onOpenChange={(open) => {
            if (!open) setInspectingProof(null);
          }}
        />
      )}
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
