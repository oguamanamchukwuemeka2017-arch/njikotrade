import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, LogOut, Loader2, Lock } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { disclaimer } from "@/lib/mock";
import { useMyProfile, useSession } from "@/lib/session";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { usePushNotifications, pushEnvironment } from "@/lib/push";
import {
  describeTestPushOutcome,
  PUSH_UNAVAILABLE_CONFLICT_MESSAGE,
} from "@/lib/push-health";
import { sendTestPush } from "@/lib/push.functions";
import { ShareReferralButton } from "@/components/ShareReferralButton";
import { CommunitySection } from "@/components/CommunityLinks";
import { referralLinkFor, REFERRED_REWARD, REFERRER_REWARD } from "@/lib/referral";
import { RISK_PROFILES, type RiskProfile } from "@/lib/scan-shared";
import { SUPPORTED_ACCOUNT_CURRENCIES, currencyPrefix } from "@/lib/currency-support";
import {
  buildRiskAcknowledgementSpec,
  hasMatchingRiskAcknowledgement,
  loadRiskAcknowledgement,
  saveRiskAcknowledgement,
} from "@/lib/scan-profile-context";
import { useMarketingConsent } from "@/lib/meta-pixel";
import {
  getMyMarketingPreferences,
  updateMyMarketingPreferences,
} from "@/lib/marketing-preferences.functions";
import { updateMyTradingProfile } from "@/lib/profile.functions";
import { formatTradingProfileSaveError } from "@/lib/profile-schemas";
import { changeAdminPin, getAdminStepUpStatus, revokeAdminStepUp } from "@/lib/admin-security.functions";
import {
  deactivateCurrentNativePushDevice,
  enableNativePushFromSettings,
  getNativePushReadiness,
  syncNativePushPreferences,
} from "@/lib/native-push";
import { purgeOfflineUserCaches } from "@/lib/offline-shell";
import { DmPrivacySettingsCard } from "@/components/DmPrivacySettingsCard";
import { AccountDeletionCard } from "@/components/AccountDeletionCard";
import { clearPendingDeletionOAuthReauth } from "@/lib/account-deletion-reauth";
import {
  useDmBlockedUsers,
  useDmFeatureEnabled,
  useDmMutations,
  useDmPrivacySettings,
} from "@/lib/dm-client";

export const Route = createFileRoute("/settings")({
  head: () => ({
    meta: [
      { title: "Settings · NjikoTrade" },
      { name: "description", content: "Account, preferences, legal and compliance settings for NjikoTrade." },
      { property: "og:title", content: "Settings · NjikoTrade" },
      { property: "og:description", content: "Account, preferences, legal and compliance settings for NjikoTrade." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SettingsPage,
});

function Row({ label, hint, right, soon }: { label: string; hint?: string; right?: ReactNode; soon?: boolean }) {
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3", soon && "opacity-60")}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <div className="truncate text-sm font-semibold">{label}</div>
          {soon && (
            <span className="rounded-full border border-border/60 bg-background px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
              Soon
            </span>
          )}
        </div>
        {hint && <div className="truncate text-[11px] text-muted-foreground">{hint}</div>}
      </div>
      {right ?? <ChevronRight className="h-4 w-4 text-muted-foreground" />}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h2 className="mb-2 px-1 text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{title}</h2>
      <div className="divide-y divide-border/60 rounded-2xl border border-border/60 bg-card">{children}</div>
    </section>
  );
}

/** Personal invite link — copy or share sheet. */
function ReferralSection() {
  const { data: profile } = useMyProfile();
  if (!profile) return null;
  return (
    <Section title="Referrals">
      <div className="px-4 py-3">
        <div className="text-sm font-semibold">Invite traders</div>
        <div className="mt-0.5 break-all text-[11px] text-muted-foreground">
          {referralLinkFor(profile.handle)}
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          You get {REFERRER_REWARD} CR and they get {REFERRED_REWARD} CR once they complete their first scan.
        </div>
        <ShareReferralButton handle={profile.handle} className="mt-3 w-full" />
      </div>
    </Section>
  );
}

/** Master preference for user-activated Check Back & Setup Expiry push reminders. */
function AutoRemindersRow() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const on = (profile as any)?.auto_scan_reminders !== false;
  const toggle = async (v: boolean) => {
    if (!session?.user.id) return;
    setSaving(true);
    const { error } = await supabase
      .from("profiles")
      .update({ auto_scan_reminders: v } as any)
      .eq("id", session.user.id);
    setSaving(false);
    if (error) {
      toast.error("Couldn't save that setting");
      return;
    }
    void syncNativePushPreferences({
      notificationsEnabled: v,
      marketingPushEnabled: Boolean((profile as any)?.marketing_push_opt_in) && !(profile as any)?.marketing_opt_out,
    });
    qc.invalidateQueries({ queryKey: ["profile", "me"] });
  };
  return (
    <Row
      label="Scan reminder notifications"
      hint="Allow Check Back and Setup Expiry reminders when you tap Notify me on a scan"
      right={<Switch checked={on} disabled={saving || !profile} onCheckedChange={toggle} aria-label="Toggle scan reminder notifications" />}
    />
  );
}

/** Creator opt-in/out preference for automated Community trade outcome reminders. */
function CommunityOutcomeRemindersRow() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const on = (profile as any)?.community_outcome_reminders !== false;
  const toggle = async (v: boolean) => {
    if (!session?.user.id) return;
    setSaving(true);
    const { error } = await supabase
      .from("profiles")
      .update({ community_outcome_reminders: v } as any)
      .eq("id", session.user.id);
    setSaving(false);
    if (error) {
      toast.error("Couldn't save that setting");
      return;
    }
    void syncNativePushPreferences({
      notificationsEnabled: v,
      marketingPushEnabled: Boolean((profile as any)?.marketing_push_opt_in) && !(profile as any)?.marketing_opt_out,
    });
    qc.invalidateQueries({ queryKey: ["profile", "me"] });
  };
  return (
    <Row
      label="Trade outcome reminders"
      hint="Remind you on your shared Community posts while a trade outcome is still open"
      right={<Switch checked={on} disabled={saving || !profile} onCheckedChange={toggle} aria-label="Toggle trade outcome reminders" />}
    />
  );
}

/** Opt-in/out preference for subscription activation, expiration warning, and expiry notices. */
function SubscriptionNotificationsRow() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const on = (profile as any)?.subscription_notifications !== false;
  const toggle = async (v: boolean) => {
    if (!session?.user.id) return;
    setSaving(true);
    const { error } = await supabase
      .from("profiles")
      .update({ subscription_notifications: v } as any)
      .eq("id", session.user.id);
    setSaving(false);
    if (error) {
      toast.error("Couldn't save that setting");
      return;
    }
    void syncNativePushPreferences({
      notificationsEnabled: v,
      marketingPushEnabled: Boolean((profile as any)?.marketing_push_opt_in) && !(profile as any)?.marketing_opt_out,
    });
    qc.invalidateQueries({ queryKey: ["profile", "me"] });
  };
  return (
    <Row
      label="Subscription alerts"
      hint="Notify on plan activation, approaching expiration, or expiry"
      right={<Switch checked={on} disabled={saving || !profile} onCheckedChange={toggle} aria-label="Toggle subscription notifications" />}
    />
  );
}

/** Real device push toggle & per-device reconnection — preserves other devices cleanly. */
function PushRow() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const autoScanReminders = (profile as any)?.auto_scan_reminders !== false;
  const {
    supported,
    permission,
    subscribed,
    status,
    reconnectNeeded,
    swScopeConflict,
    busy,
    enable,
    reconnect,
    disable,
    refreshHealth,
  } = usePushNotifications(Boolean(session), autoScanReminders);
  const [env, setEnv] = useState({ supported: false, iosNeedsInstall: false });
  const [nativeInfo, setNativeInfo] = useState(() => getNativePushReadiness());
  const [nativeBusy, setNativeBusy] = useState(false);
  const [nativeStatus, setNativeStatus] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);
  useEffect(() => {
    setEnv(pushEnvironment());
    setNativeInfo(getNativePushReadiness());
  }, []);

  if (nativeInfo.isNativePlatform) {
    return (
      <>
        <Row
          label="Android push notifications (FCM)"
          hint={
            !session
              ? "Sign in to register this Android device for alerts"
              : !autoScanReminders
                ? "Paused — scan reminder alerts are turned off below"
                : "Native Firebase Cloud Messaging delivers Check Back, Setup Expiry, Community & Subscription alerts even when NjikoTrade is closed."
          }
          right={
            <Button
              size="sm"
              variant="outline"
              className="h-8 rounded-full text-[11px]"
              disabled={!session || nativeBusy || !autoScanReminders}
              onClick={async () => {
                if (!session?.user?.id || nativeBusy) return;
                setNativeBusy(true);
                setNativeStatus(null);
                try {
                  const outcome = await enableNativePushFromSettings({
                    userId: session.user.id,
                    notificationsEnabled: autoScanReminders,
                    marketingPushEnabled:
                      Boolean((profile as any)?.marketing_push_opt_in) && !(profile as any)?.marketing_opt_out,
                  });
                  setNativeStatus({
                    kind: outcome.ok ? "success" : "error",
                    message: outcome.message,
                  });
                  if (outcome.ok) {
                    toast.success(outcome.message);
                  } else {
                    toast.error(outcome.message);
                  }
                } catch (err) {
                  const msg =
                    err instanceof Error && err.message
                      ? err.message
                      : "Could not enable Android notifications";
                  setNativeStatus({ kind: "error", message: msg });
                  toast.error(msg);
                } finally {
                  setNativeBusy(false);
                }
              }}
            >
              {nativeBusy ? "Activating…" : "Enable / Refresh"}
            </Button>
          }
        />
        {nativeStatus && (
          <p
            role="status"
            className={`px-4 pb-1 text-[11px] ${
              nativeStatus.kind === "success" ? "text-emerald-400" : "text-destructive"
            }`}
          >
            {nativeStatus.message}
          </p>
        )}
        {session && autoScanReminders && (
          <div className="px-4 py-2">
            <Button
              size="sm"
              variant="outline"
              className="h-8 rounded-full text-[11px]"
              disabled={nativeBusy}
              onClick={() =>
                sendTestPush({ data: undefined })
                  .then((r) => {
                    if (r.sent > 0) toast.success(`Test sent to ${r.sent} device(s)`);
                    else toast.error(r.configError || "No active native/web push token registered yet");
                  })
                  .catch(() => toast.error("Could not send test notification"))
              }
            >
              Send test notification
            </Button>
          </div>
        )}
      </>
    );
  }

  const hint = env.iosNeedsInstall
    ? "iPhone: tap Share → Add to Home Screen, then open the app icon"
    : !session
      ? "Sign in to enable device alerts"
      : !supported
        ? "Not supported on this browser"
        : !autoScanReminders
          ? "Paused — scan reminders are turned off below"
          : permission === "denied"
            ? "Blocked in browser settings"
            : status === "server_not_configured"
              ? "Server push configuration unavailable"
              : swScopeConflict || status === "sw_conflict"
                ? PUSH_UNAVAILABLE_CONFLICT_MESSAGE
                : reconnectNeeded
                  ? "This device's subscription expired or is missing — tap Reconnect notifications"
                  : subscribed
                    ? "On — alerts reach your lock screen using OS default notification sound"
                    : "Off — alerts chime only while NjikoTrade is open";

  return (
    <>
      <Row
        label="Push notifications"
        hint={hint}
        right={
          <Switch
            checked={subscribed && !reconnectNeeded && !swScopeConflict}
            disabled={
              !supported ||
              busy ||
              permission === "denied" ||
              !session ||
              !autoScanReminders ||
              swScopeConflict
            }
            aria-label="Toggle push notifications"
            onCheckedChange={(v) =>
              (v ? (reconnectNeeded ? reconnect() : enable()) : disable())
                .then(() =>
                  toast.success(
                    v ? "Push notifications enabled on this device" : "Push notifications disabled",
                  ),
                )
                .catch((err) =>
                  toast.error(err instanceof Error ? err.message : "Could not update notifications"),
                )
            }
          />
        }
      />
      {(subscribed || (supported && permission === "granted")) && autoScanReminders && !swScopeConflict && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          {reconnectNeeded && (
            <Button
              size="sm"
              variant="neon"
              className="h-8 rounded-full text-[11px]"
              disabled={busy}
              onClick={() =>
                reconnect()
                  .then(() => toast.success("Notifications reconnected on this device"))
                  .catch((err) =>
                    toast.error(
                      err instanceof Error ? err.message : "Could not reconnect notifications",
                    ),
                  )
              }
            >
              {busy ? "Reconnecting…" : "Reconnect notifications"}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-8 rounded-full text-[11px]"
            disabled={busy}
            onClick={() =>
              sendTestPush({ data: undefined })
                .then((r) => {
                  const outcome = describeTestPushOutcome({ ...r, swScopeConflict });
                  if (outcome.ok) toast.success(outcome.message);
                  else toast.error(outcome.message);
                  void refreshHealth();
                })
                .catch(() => toast.error("Could not send test notification"))
            }
          >
            Send test notification
          </Button>
        </div>
      )}
    </>
  );
}

function MessagingPrivacySection() {
  const session = useSession();
  const { enabled: dmEnabled } = useDmFeatureEnabled();
  const privacyQ = useDmPrivacySettings(dmEnabled);
  const blockedQ = useDmBlockedUsers(dmEnabled);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const { updatePrivacy, unblockUser } = useDmMutations();

  if (!dmEnabled || !session) return null;
  const settings = privacyQ.data?.ok ? privacyQ.data.settings : null;
  const errorReason =
    (privacyQ.error instanceof Error ? privacyQ.error.message : null) ||
    (privacyQ.data && !privacyQ.data.ok ? privacyQ.data.reason : null);

  return (
    <Section title="Messaging & Safety">
      <div className="p-3">
        <DmPrivacySettingsCard
          allowMessagesFrom={settings?.allow_messages_from ?? "everyone"}
          readReceiptsEnabled={settings?.read_receipts_enabled ?? true}
          messageNotificationsEnabled={settings?.message_notifications_enabled ?? true}
          officialAnnouncementsMuted={settings?.official_announcements_muted ?? false}
          blockedUsers={blockedQ.data?.ok ? blockedQ.data.blocked : []}
          isBlockedLoading={blockedQ.isLoading}
          unblockingUserId={unblockingId}
          isLoading={privacyQ.isLoading}
          isSaving={updatePrivacy.isPending}
          errorReason={errorReason}
          onChangeMode={(mode) => {
            void updatePrivacy.mutateAsync({ allow_messages_from: mode }).then((res) => {
              if (!res.ok) toast.error(res.reason || "Could not update privacy setting");
              else toast.success("Messaging privacy updated");
            });
          }}
          onToggleReadReceipts={(next) => {
            void updatePrivacy.mutateAsync({ read_receipts_enabled: next }).then((res) => {
              if (!res.ok) toast.error(res.reason || "Could not update read receipts");
              else toast.success(next ? "Read receipts enabled" : "Read receipts disabled");
            });
          }}
          onToggleMessageNotifications={(next) => {
            void updatePrivacy.mutateAsync({ message_notifications_enabled: next }).then((res) => {
              if (!res.ok) toast.error(res.reason || "Could not update message notifications");
              else {
                toast.success(
                  next ? "Private message alerts enabled" : "Private message alerts paused",
                );
              }
            });
          }}
          onToggleOfficialMuted={(next) => {
            void updatePrivacy.mutateAsync({ official_announcements_muted: next }).then((res) => {
              if (!res.ok) toast.error(res.reason || "Could not update official announcement setting");
              else {
                toast.success(
                  next
                    ? "Promotional updates from NjikoTrade Official muted"
                    : "Promotional updates from NjikoTrade Official enabled",
                );
              }
            });
          }}
          onUnblockUser={(targetId) => {
            setUnblockingId(targetId);
            void unblockUser
              .mutateAsync(targetId)
              .then((res) => {
                if (!res.ok) toast.error(res.reason || "Could not unblock user");
                else toast.success("Account unblocked");
              })
              .finally(() => setUnblockingId(null));
          }}
        />
      </div>
    </Section>
  );
}

function SettingsPage() {
  const initialDeletionReauth =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("deletion_reauth")
      : null;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    if (typeof window === "undefined") return "dark";
    return (localStorage.getItem("njiko:theme") as "dark" | "light") || "dark";
  });
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("light", theme === "light");
    try { localStorage.setItem("njiko:theme", theme); } catch {}
  }, [theme]);
  const [signingOut, setSigningOut] = useState(false);
  const signOut = async () => {
    setSigningOut(true);
    await revokeAdminStepUp({ data: {} }).catch(() => {});
    await deactivateCurrentNativePushDevice().catch(() => {});
    await purgeOfflineUserCaches().catch(() => {});
    clearPendingDeletionOAuthReauth();
    qc.removeQueries({ queryKey: ["dm"] });
    await supabase.auth.signOut();
    setSigningOut(false);
    navigate({ to: "/auth" });
  };
  return (
    <AppShell title="Settings">
      <Section title="Account">
        <Row label="Profile details" hint="Handle, avatar, bio" soon />
        <Row label="Email" hint="you@domain.com" soon />
        <Row label="Password" hint="Change password" soon />
      </Section>

      <TradingProfileSection />

      <ReferralSection />

      <Section title="Preferences">
        <Row
          label="Theme"
          hint={theme === "dark" ? "Dark mode" : "Light mode"}
          right={
            <Switch
              checked={theme === "dark"}
              onCheckedChange={(v) => setTheme(v ? "dark" : "light")}
              aria-label="Toggle dark mode"
            />
          }
        />
        <PushRow />
        <AutoRemindersRow />
        <CommunityOutcomeRemindersRow />
        <SubscriptionNotificationsRow />
        <MarketingChannelPreferencesRow />
        <MarketingConsentRow />
        <Row label="Language" hint="English" soon />
      </Section>

      <CommunitySection />

      <MessagingPrivacySection />

      <Section title="Legal & compliance">
        <Link to="/terms">
          <Row label="Terms of Service" hint="Read the terms that govern your use of NjikoTrade" />
        </Link>
        <Link to="/privacy">
          <Row label="Privacy Policy" hint="How we collect, use, and protect your data" />
        </Link>
        <a href="mailto:support@njikotrade.com" className="block">
          <Row label="Customer support" hint="Email support@njikotrade.com for account & billing help" />
        </a>
        <Row label="Trading & analytics disclaimer" hint="Educational use only — see note below" />
      </Section>

      <div className="mt-3 rounded-2xl border border-border/60 bg-card/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
        {disclaimer}
      </div>

      <Section title="Admin">
        <Link to="/admin">
          <Row label="Open admin panel" hint="Metrics, users, provider, AI, settings" />
        </Link>
        <AdminPinRow />
      </Section>

      <Section title="Danger zone">
        <AccountDeletionCard initialDeletionReauth={initialDeletionReauth} />
      </Section>

      <Button variant="ghost" className="mt-4 w-full text-muted-foreground" onClick={signOut} disabled={signingOut}>
        {signingOut ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />} Sign out
      </Button>
    </AppShell>
  );
}

function MarketingChannelPreferencesRow() {
  const session = useSession();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  const prefsQ = useQuery({
    queryKey: ["my-marketing-preferences", session?.user?.id],
    enabled: Boolean(session?.user?.id),
    queryFn: async () => getMyMarketingPreferences({ data: {} }),
  });

  if (!session?.user?.id) return null;
  const prefs = prefsQ.data;
  const emailActive = Boolean(prefs?.emailOptInAt) && !prefs?.emailUnsubscribed && !prefs?.marketingOptOut;
  const pushActive = Boolean(prefs?.pushOptIn) && !prefs?.pushUnsubscribed && !prefs?.marketingOptOut;

  const updatePref = async (patch: {
    emailOptIn?: boolean;
    pushOptIn?: boolean;
    unsubscribeAll?: boolean;
  }) => {
    setBusy(true);
    try {
      await updateMyMarketingPreferences({ data: patch });
      if (typeof patch.pushOptIn === "boolean" || patch.unsubscribeAll) {
        await syncNativePushPreferences({
          notificationsEnabled: true,
          marketingPushEnabled: patch.unsubscribeAll ? false : Boolean(patch.pushOptIn),
        });
      }
      await qc.invalidateQueries({ queryKey: ["my-marketing-preferences"] });
      toast.success(
        patch.unsubscribeAll
          ? "Unsubscribed from all marketing communications"
          : "Marketing preferences updated",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update marketing preferences");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Row
        label="Product & promotional emails"
        hint={
          emailActive
            ? "Opted in — transactional billing/scan alerts remain active independently"
            : "Off — explicit opt-in required before marketing emails can reach you"
        }
        right={
          <Switch
            checked={emailActive}
            disabled={busy || prefsQ.isLoading}
            aria-label="Toggle promotional email opt-in"
            onCheckedChange={(v) => void updatePref({ emailOptIn: v })}
          />
        }
      />
      <Row
        label="Promotional push updates"
        hint={
          pushActive
            ? "Opted in — subject to quiet hours & frequency caps"
            : "Off — scan/reminder alerts stay separate from marketing push"
        }
        right={
          <Switch
            checked={pushActive}
            disabled={busy || prefsQ.isLoading}
            aria-label="Toggle promotional push opt-in"
            onCheckedChange={(v) => void updatePref({ pushOptIn: v })}
          />
        }
      />
      {(emailActive || pushActive || !prefs?.marketingOptOut) && (
        <div className="px-4 py-2">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            disabled={busy}
            onClick={() => void updatePref({ unsubscribeAll: true })}
          >
            Unsubscribe from all marketing emails &amp; pushes
          </Button>
        </div>
      )}
    </>
  );
}

function MarketingConsentRow() {
  const { consent, setConsent, domainAuthorized } = useMarketingConsent();
  return (
    <Row
      label="Advertising measurement cookies"
      hint={
        !domainAuthorized
          ? "Available on njikotrade.com web only"
          : consent === "granted"
            ? "Enabled — privacy-filtered conversion measurement (no charts or PII)"
            : "Off — Meta tracking disabled and consent revoked"
      }
      right={
        <Switch
          checked={consent === "granted"}
          disabled={!domainAuthorized}
          onCheckedChange={(v) => setConsent(v ? "granted" : "denied")}
          aria-label="Toggle advertising measurement cookies"
        />
      }
    />
  );
}

function AdminPinRow() {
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
  const hasPinQ = useQuery({
    queryKey: ["admin-has-pin", uid],
    enabled: !!uid && !!isAdminQ.data,
    queryFn: () => getAdminStepUpStatus({ data: undefined }),
  });
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!isAdminQ.data) return null;
  const hasPin = !!hasPinQ.data?.hasPin;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (hasPin && !current) { setErr("Enter your current PIN."); return; }
    if (!/^\d{6}$/.test(next)) { setErr("PIN must be 6 digits."); return; }
    if (next !== confirmPin) { setErr("PINs don't match."); return; }
    setBusy(true);
    try {
      const res = await changeAdminPin({
        data: {
          newPin: next,
          currentPin: hasPin ? current : undefined,
        },
      });
      if (!res.ok) {
        if (res.lockedUntil) {
          setErr(`PIN locked until ${new Date(res.lockedUntil).toLocaleTimeString()}.`);
        } else if (res.error === "invalid_current_pin" || res.error === "invalid_pin") {
          setErr("Current PIN is incorrect.");
        } else {
          setErr(res.error || "Could not update PIN.");
        }
        return;
      }
      setCurrent(""); setNext(""); setConfirmPin("");
      setOpen(false);
      toast.success(hasPin ? "Admin PIN updated" : "Admin PIN set");
      qc.invalidateQueries({ queryKey: ["admin-has-pin", uid] });
      // Clear any legacy client-side sessionStorage unlock marker cleanly.
      try { sessionStorage.removeItem(`njiko:admin-pin-verified-at:${uid}`); } catch {}
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not update PIN.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <button className="w-full text-left" onClick={() => setOpen((o) => !o)}>
        <Row
          label={hasPin ? "Change admin PIN" : "Set admin PIN"}
          hint={hasPin ? "6-digit PIN required to open the admin panel" : "Required — set one to protect admin access"}
          right={<Lock className="h-4 w-4 text-muted-foreground" />}
        />
      </button>
      {open && (
        <form onSubmit={submit} className="space-y-3 border-t border-border/60 bg-background/40 p-4">
          {hasPin && (
            <PinField label="Current PIN" value={current} onChange={setCurrent} autoFocus />
          )}
          <PinField label="New PIN" value={next} onChange={setNext} autoFocus={!hasPin} />
          <PinField label="Confirm new PIN" value={confirmPin} onChange={setConfirmPin} />
          {err && <div className="text-xs text-destructive">{err}</div>}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setErr(null); }}>Cancel</Button>
            <Button type="submit" size="sm" variant="hero" disabled={busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (hasPin ? "Update PIN" : "Set PIN")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function PinField({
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
        className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-center text-base font-black tracking-[0.5em] outline-none focus:border-primary"
        placeholder="••••••"
      />
    </label>
  );
}

export function TradingProfileSection() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const [accountType, setAccountType] = useState<"personal" | "prop_firm" | "binary">("personal");
  const [instrumentType, setInstrumentType] = useState("Forex");
  const [autoPost, setAutoPost] = useState(true);
  const [stage, setStage] = useState("Phase 1");
  const [firmName, setFirmName] = useState("");
  const [targetValue, setTargetValue] = useState("");
  const [targetUnit, setTargetUnit] = useState<"percent" | "amount">("percent");
  const [maxDaily, setMaxDaily] = useState("");
  const [maxOverall, setMaxOverall] = useState("");
  const [timeLimitDays, setTimeLimitDays] = useState("");
  const [noTimeLimit, setNoTimeLimit] = useState(false);
  const [minDays, setMinDays] = useState("");
  const [consistencyCap, setConsistencyCap] = useState("");
  const [size, setSize] = useState<string>("");
  const [currentBalance, setCurrentBalance] = useState<string>("");
  const [lotMode, setLotMode] = useState<"manual" | "automatic">("manual");
  const [accountCurrency, setAccountCurrency] = useState("USD");
  const [hedgingMode, setHedgingMode] = useState<"hedging" | "netting">("hedging");
  const [leverage, setLeverage] = useState<string>("");
  const [risk, setRisk] = useState<string>("");
  const [riskProfile, setRiskProfile] = useState<RiskProfile>("Balanced");
  const [tz, setTz] = useState<string>("WAT");
  const [riskAckChecked, setRiskAckChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!profile) return;
    setAccountType(
      profile.account_type === "prop_firm"
        ? "prop_firm"
        : profile.account_type === "binary"
          ? "binary"
          : "personal",
    );
    setStage(profile.prop_firm_stage || "Phase 1");
    const p = profile as any;
    setInstrumentType(p.instrument_type || "Forex");
    setAutoPost(p.auto_post_enabled !== false);
    setFirmName(p.prop_firm_name || "");
    setTargetValue(p.profit_target_value != null ? String(p.profit_target_value) : "");
    setTargetUnit(p.profit_target_unit === "amount" ? "amount" : "percent");
    setMaxDaily(p.max_daily_drawdown_pct != null ? String(p.max_daily_drawdown_pct) : "");
    setMaxOverall(p.max_overall_drawdown_pct != null ? String(p.max_overall_drawdown_pct) : "");
    setTimeLimitDays(p.phase_time_limit_days != null ? String(p.phase_time_limit_days) : "");
    setNoTimeLimit(!!p.no_time_limit);
    setMinDays(p.min_trading_days != null ? String(p.min_trading_days) : "");
    setConsistencyCap(p.consistency_rule_cap_pct != null ? String(p.consistency_rule_cap_pct) : "");
    setSize(profile.account_size != null ? String(profile.account_size) : "");
    setCurrentBalance(profile.current_balance != null ? String(profile.current_balance) : "");
    setLotMode(profile.lot_sizing_mode === "automatic" ? "automatic" : "manual");
    setAccountCurrency((p.account_currency as string) || "USD");
    setHedgingMode(p.account_hedging_mode === "netting" ? "netting" : "hedging");
    setLeverage(p.account_leverage != null ? String(p.account_leverage) : "");
    setRisk(profile.risk_per_trade_pct != null ? String(profile.risk_per_trade_pct) : "");
    setRiskProfile(
      (RISK_PROFILES as readonly string[]).includes(p.risk_profile)
        ? (p.risk_profile as RiskProfile)
        : "Balanced",
    );
    setTz(profile.timezone || guessTz());
  }, [profile]);

  const riskAckSpec = buildRiskAcknowledgementSpec({
    accountType,
    riskPerTradePct: risk,
    riskProfile,
  });

  useEffect(() => {
    const stored = loadRiskAcknowledgement(session?.user?.id);
    setRiskAckChecked(hasMatchingRiskAcknowledgement(stored, riskAckSpec));
  }, [session?.user?.id, riskAckSpec.fingerprint, riskAckSpec.required]);

  if (!session) return null;

  const save = async () => {
    if (savingRef.current || saving) return;
    if (riskAckSpec.required && !riskAckChecked) {
      setErr("Please acknowledge that effective risk exceeds your Risk / trade baseline before saving.");
      return;
    }
    const isProp = accountType === "prop_firm";
    const parsedSize = size.trim() ? Number(size) : null;
    if (parsedSize !== null && (!Number.isFinite(parsedSize) || parsedSize <= 0)) {
      setErr("Starting account balance must be greater than 0.");
      return;
    }
    const parsedCurrentBalance = currentBalance.trim() ? Number(currentBalance) : null;
    if (parsedCurrentBalance !== null && (!Number.isFinite(parsedCurrentBalance) || parsedCurrentBalance <= 0)) {
      setErr("Current account balance must be greater than 0.");
      return;
    }
    const parsedRisk = risk.trim() ? Number(risk) : null;
    if (parsedRisk !== null && (!Number.isFinite(parsedRisk) || parsedRisk < 0.1 || parsedRisk > 10)) {
      setErr("Risk / trade % must be between 0.1% and 10%.");
      return;
    }
    const parsedLeverage = leverage.trim() ? Number(leverage) : null;
    if (parsedLeverage !== null && (!Number.isFinite(parsedLeverage) || parsedLeverage < 1 || parsedLeverage > 2000)) {
      setErr("Account leverage must be between 1 and 2000.");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setErr(null);
    setSaved(false);
    try {
      const savedProfile = await updateMyTradingProfile({
        data: {
          account_type: accountType,
          instrument_type: instrumentType,
          auto_post_enabled: autoPost,
          prop_firm_stage: isProp ? stage : null,
          prop_firm_name: isProp && firmName.trim() ? firmName.trim() : null,
          profit_target_value: isProp && targetValue ? Number(targetValue) : null,
          profit_target_unit: targetUnit,
          max_daily_drawdown_pct: isProp && maxDaily ? Number(maxDaily) : null,
          max_overall_drawdown_pct: isProp && maxOverall ? Number(maxOverall) : null,
          phase_time_limit_days: isProp && !noTimeLimit && timeLimitDays ? Number(timeLimitDays) : null,
          no_time_limit: isProp ? noTimeLimit : false,
          min_trading_days: isProp && minDays ? Number(minDays) : null,
          consistency_rule_cap_pct: isProp && consistencyCap ? Number(consistencyCap) : null,
          account_size: parsedSize,
          current_balance: parsedCurrentBalance,
          lot_sizing_mode: lotMode,
          account_currency: accountCurrency as any,
          account_hedging_mode: hedgingMode,
          account_leverage: parsedLeverage != null ? Math.round(parsedLeverage) : null,
          risk_per_trade_pct: parsedRisk,
          risk_profile: riskProfile,
          timezone: tz || null,
        },
      });
      if (riskAckSpec.required && riskAckChecked) {
        saveRiskAcknowledgement(session.user.id, riskAckSpec);
      }
      qc.setQueryData(["profile", "me", session.user.id], savedProfile);
      await qc.invalidateQueries({ queryKey: ["profile", "me"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setSaved(false);
      setErr(formatTradingProfileSaveError(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <section className="mt-5">
      <h2 className="mb-2 px-1 text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
        Trading profile
      </h2>
      <div className="space-y-4 rounded-2xl border border-border/60 bg-card p-4">
        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Account type</label>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {(["personal", "prop_firm", "binary"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setAccountType(t)}
                className={cn(
                  "rounded-xl border px-3 py-2 text-sm font-semibold",
                  accountType === t ? "border-primary bg-primary/10 text-primary" : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {t === "personal" ? "Personal" : t === "prop_firm" ? "Prop firm" : "Binary"}
              </button>
            ))}
          </div>
          {accountType === "binary" && (
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Binary platforms (Quotex, IQ Option, Expert Option, Pocket Option) don&apos;t use stop
              loss or take profit. Scans run in Binary mode: direction, expiry and stake only.
            </p>
          )}
        </div>

        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Instrument type
          </label>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {["Forex", "Gold", "Crypto", "Indices", "Stocks", "Binary"].map((t) => (
              <button
                key={t}
                onClick={() => setInstrumentType(t)}
                className={cn(
                  "rounded-xl border px-3 py-2 text-sm font-semibold",
                  instrumentType === t
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {t}
              </button>
            ))}
          </div>
          {instrumentType === "Binary" && (
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Scans will default to Binary mode: direction (Higher/Lower) and suggested expiry
              instead of entry, stop loss and take profit — with the risk disclaimer on every result.
            </p>
          )}
        </div>

        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Risk profile
          </label>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {RISK_PROFILES.map((r) => (
              <button
                key={r}
                onClick={() => setRiskProfile(r)}
                className={cn(
                  "rounded-xl border px-3 py-2 text-sm font-semibold",
                  riskProfile === r
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {r}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Position sizing only — Safe (0.5x), Balanced (1x), Custom (1x exact configured %), or
            Aggressive (1.5x) scales your configured Risk / trade % (bounded on Prop firm accounts
            by your daily and overall drawdown limits minus active exposure; halved once under
            drawdown/loss throttle). Never changes grade, confidence, or levels.
          </p>
          {(() => {
            if (riskAckSpec.required && riskAckSpec.effectiveRiskPct != null) {
              return (
                <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-[11px] text-warning">
                  <input
                    type="checkbox"
                    checked={riskAckChecked}
                    onChange={(e) => {
                      setRiskAckChecked(e.target.checked);
                      if (e.target.checked) setErr(null);
                    }}
                    className="mt-0.5 shrink-0 accent-primary"
                  />
                  <span>
                    {riskAckSpec.reason === "aggressive_multiplier" ? (
                      <>
                        Aggressive (1.5x) scales effective risk to{" "}
                        <strong>{Number(riskAckSpec.effectiveRiskPct.toFixed(2))}%</strong> per
                        trade, above your configured{" "}
                        <strong>{riskAckSpec.riskPerTradePct}%</strong> Risk / trade baseline.
                      </>
                    ) : (
                      <>
                        Your configured Risk / trade % is{" "}
                        <strong>{Number(riskAckSpec.effectiveRiskPct.toFixed(2))}%</strong> per
                        trade, above the 2.0% conservative Personal threshold.
                      </>
                    )}{" "}
                    I acknowledge this elevated exposure and want it applied to future automatic
                    sizing (remembered until your risk settings change).
                  </span>
                </label>
              );
            }
            return null;
          })()}
        </div>

        <div className="flex items-start gap-3 rounded-xl border border-border/60 bg-background/40 p-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold">Auto-post strong setups</div>
            <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              Live calls that pass 3 or more gates are shared to your profile and Feed as AI-generated
              setups (separate from user-reported trades and verified outcomes). Unreported setups
              never count as losses; turn this off to keep scans private.
            </div>
          </div>
          <button
            role="switch"
            aria-checked={autoPost}
            aria-label="Auto-post strong setups"
            onClick={() => setAutoPost((v) => !v)}
            className={cn(
              "ml-auto mt-0.5 h-6 w-11 shrink-0 rounded-full border transition",
              autoPost ? "border-primary bg-primary" : "border-border/60 bg-background",
            )}
          >
            <span
              className={cn(
                "block h-4 w-4 rounded-full shadow transition",
                autoPost ? "ml-6 bg-primary-foreground" : "ml-1 bg-muted-foreground",
              )}
            />
          </button>
        </div>

        {accountType === "prop_firm" && (
          <div className="space-y-4 rounded-xl border border-border/60 bg-background/40 p-3">
            <div>
              <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Prop firm stage</label>
              <select
                value={stage}
                onChange={(e) => setStage(e.target.value)}
                className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
              >
                {["Phase 1", "Phase 2", "Funded Master"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Prop firm name (optional)</label>
              <input
                value={firmName}
                onChange={(e) => setFirmName(e.target.value.slice(0, 60))}
                placeholder="FundingPips"
                className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                Profit target for current phase
              </label>
              <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <div className="relative">
                  {targetUnit === "amount" && (
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">
                      {currencyPrefix(accountCurrency)}
                    </span>
                  )}
                  <input
                    type="number"
                    step="0.1"
                    inputMode="decimal"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    placeholder={targetUnit === "percent" ? "10" : "1000"}
                    className={cn(
                      "w-full rounded-xl border border-border/60 bg-background py-2 pr-3 text-sm outline-none focus:border-primary",
                      targetUnit === "amount" ? "pl-8" : "px-3",
                    )}
                  />
                </div>
                <div className="flex overflow-hidden rounded-xl border border-border/60">
                  {(["percent", "amount"] as const).map((u) => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => setTargetUnit(u)}
                      className={cn(
                        "px-3 py-2 text-sm font-bold",
                        targetUnit === u ? "bg-primary/15 text-primary" : "bg-background text-muted-foreground",
                      )}
                    >
                      {u === "percent" ? "%" : accountCurrency}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Max daily DD %</label>
                <input
                  type="number"
                  step="0.1"
                  inputMode="decimal"
                  value={maxDaily}
                  onChange={(e) => setMaxDaily(e.target.value)}
                  placeholder="5"
                  className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Max overall DD %</label>
                <input
                  type="number"
                  step="0.1"
                  inputMode="decimal"
                  value={maxOverall}
                  onChange={(e) => setMaxOverall(e.target.value)}
                  placeholder="10"
                  className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-3">
                <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Time limit for phase (days)</label>
                <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  No time limit
                  <Switch checked={noTimeLimit} onCheckedChange={setNoTimeLimit} aria-label="No time limit" />
                </label>
              </div>
              <input
                type="number"
                inputMode="numeric"
                value={noTimeLimit ? "" : timeLimitDays}
                disabled={noTimeLimit}
                onChange={(e) => setTimeLimitDays(e.target.value)}
                placeholder={noTimeLimit ? "Unlimited" : "30"}
                className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary disabled:opacity-50"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Min trading days</label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={minDays}
                  onChange={(e) => setMinDays(e.target.value)}
                  placeholder="None"
                  className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Consistency cap %</label>
                <input
                  type="number"
                  step="0.1"
                  inputMode="decimal"
                  value={consistencyCap}
                  onChange={(e) => setConsistencyCap(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                />
              </div>
            </div>
            <div className="text-[11px] text-muted-foreground">
              Leave a field blank if your firm doesn't enforce that rule.
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
              Starting balance ({accountCurrency})
            </label>
            <div className="relative mt-1">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">
                {currencyPrefix(accountCurrency)}
              </span>
              <input
                type="number"
                inputMode="decimal"
                value={size}
                onChange={(e) => setSize(e.target.value)}
                placeholder="10000"
                className="w-full rounded-xl border border-border/60 bg-background py-2 pl-8 pr-3 text-sm outline-none focus:border-primary"
              />
            </div>
          </div>
          <div>
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Risk / trade %</label>
            <input
              type="number"
              min="0.1"
              max="10"
              step="0.1"
              inputMode="decimal"
              value={risk}
              onChange={(e) => setRisk(e.target.value)}
              placeholder="1.0"
              className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
            <div className="mt-1 text-[10px] text-muted-foreground">Allowed range: 0.1% – 10%.</div>
          </div>
        </div>

        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Current account balance ({accountCurrency})
          </label>
          <div className="relative mt-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">
              {currencyPrefix(accountCurrency)}
            </span>
            <input
              type="number"
              inputMode="decimal"
              value={currentBalance}
              onChange={(e) => setCurrentBalance(e.target.value)}
              placeholder="10000"
              className="w-full rounded-xl border border-border/60 bg-background py-2 pl-8 pr-3 text-sm outline-none focus:border-primary"
            />
          </div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            Update this as your balance changes — used for live risk calculations in {accountCurrency}.
          </div>
        </div>

        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Lot sizing mode</label>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {(["manual", "automatic"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setLotMode(m)}
                className={cn(
                  "rounded-xl border px-3 py-2 text-sm font-semibold capitalize",
                  lotMode === m ? "border-primary bg-primary/10 text-primary" : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            {lotMode === "automatic"
              ? "Scan results will show a suggested lot size based on your balance and risk %."
              : "You'll enter your own lot size on each scan."}
          </div>
        </div>

        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Account currency
          </label>
          <select
            value={accountCurrency}
            onChange={(e) => setAccountCurrency(e.target.value)}
            className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
          >
            {SUPPORTED_ACCOUNT_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <div className="mt-1 text-[11px] text-muted-foreground">
            The currency your broker account is denominated in — balances, lot sizing, and floating
            P&amp;L use {accountCurrency}, not assumed to be USD.
          </div>
          {((profile as any)?.account_currency || "USD") !== accountCurrency && (
            <div className="mt-1.5 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
              Currency changed from <strong>{(profile as any)?.account_currency || "USD"}</strong> to{" "}
              <strong>{accountCurrency}</strong>. Historical logged balances stay in their original
              saved amounts — update Starting and Current balance above if converting.
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
              Position accounting
            </label>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {(["hedging", "netting"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setHedgingMode(m)}
                  className={cn(
                    "rounded-xl border px-2 py-2 text-xs font-semibold capitalize",
                    hedgingMode === m
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border/60 bg-background text-muted-foreground",
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
              Broker leverage (optional)
            </label>
            <input
              type="number"
              min="1"
              max="2000"
              step="1"
              inputMode="numeric"
              value={leverage}
              onChange={(e) => setLeverage(e.target.value)}
              placeholder="100 (1:100)"
              className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
          </div>
        </div>

        <div>
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Timezone</label>
          <select
            value={tz}
            onChange={(e) => setTz(e.target.value)}
            className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
          >
            {["WAT", "GMT", "BST", "CET", "EET", "EST", "CST", "PST", "JST", "AEST", "IST"].map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </div>

        {err && <div className="text-xs text-destructive">{err}</div>}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted-foreground">
            {saved ? "Saved ✓" : "Used by the AI to tailor risk & prop-firm rules."}
          </span>
          <Button size="sm" variant="hero" onClick={save} disabled={saving}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
          </Button>
        </div>
      </div>
    </section>
  );
}

function guessTz(): string {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    if (/Lagos|Africa\/Lagos|Accra/i.test(z)) return "WAT";
    if (/London/i.test(z)) return "GMT";
    if (/Paris|Berlin|Madrid/i.test(z)) return "CET";
    if (/New_York|Toronto/i.test(z)) return "EST";
    if (/Chicago/i.test(z)) return "CST";
    if (/Los_Angeles|Vancouver/i.test(z)) return "PST";
    if (/Tokyo/i.test(z)) return "JST";
    if (/Sydney|Melbourne/i.test(z)) return "AEST";
    if (/Kolkata|Calcutta/i.test(z)) return "IST";
  } catch {}
  return "WAT";
}