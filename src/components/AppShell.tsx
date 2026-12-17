import { Link, useRouterState } from "@tanstack/react-router";
import { Bell, Home, LineChart, Trophy, Wallet, PlayCircle, User, Zap, Settings, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ActiveWatches, useActiveWatches, useWatchDueChime } from "@/components/ActiveWatches";
import { cn } from "@/lib/utils";
import { claimChimeKey, playWatchChime, primeAlertSound, vibrateAlert } from "@/lib/alert-sound";
import { useMyProfile, useSession } from "@/lib/session";
import { useDmFeatureEnabled, useDmUnreadSummary } from "@/lib/dm-client";
import { PushPrompt } from "@/components/PushPrompt";
import { OnboardingTour } from "@/components/OnboardingTour";
import {
  collectFreshReminderNotifications,
  isSubscriptionNotificationType,
  useNotifications,
  useMarkNotificationsRead,
} from "@/lib/notifications";
import { parseNotificationDestination } from "@/lib/notification-links";
import { useSignupBonusClaim } from "@/lib/bonus";
import { useReferralAttach } from "@/lib/referral";
import { FreeTrialPill, FreeTrialBanner } from "@/components/FreeTrialBanner";
import { useUnreadVideoCount } from "@/lib/tutorials";
import { registerSafeOfflineShellWorker, useOnlineStatus } from "@/lib/offline-shell";
import { shouldSuppressWebPushForNative } from "@/lib/native-push";

export type BottomTab = {
  to: "/" | "/scan" | "/leaderboard" | "/wallet" | "/videos" | "/profile";
  label: string;
  icon: typeof Home;
  exact?: boolean;
  matchPaths?: readonly string[];
};

export const BOTTOM_TABS: readonly BottomTab[] = [
  { to: "/", label: "Feed", icon: Home, exact: true },
  { to: "/scan", label: "Scan", icon: LineChart },
  { to: "/leaderboard", label: "Ranks", icon: Trophy },
  { to: "/wallet", label: "Wallet", icon: Wallet },
  { to: "/videos", label: "Videos", icon: PlayCircle, matchPaths: ["/videos", "/learn"] },
  { to: "/profile", label: "Profile", icon: User },
];

export function isBottomTabActive(pathname: string, tab: BottomTab): boolean {
  if (tab.matchPaths?.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return true;
  }
  return tab.exact ? pathname === tab.to : pathname === tab.to || pathname.startsWith(`${tab.to}/`);
}

export function AppShell({
  children,
  title,
  subtitle,
  hideHeader,
  wide,
  unreadVideosOverride,
}: {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  hideHeader?: boolean;
  wide?: boolean;
  unreadVideosOverride?: number;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const session = useSession();
  const { data: profile } = useMyProfile();
  const { enabled: dmFeatureEnabled } = useDmFeatureEnabled();
  const dmUnreadQ = useDmUnreadSummary(dmFeatureEnabled);
  const dmUnreadCount = dmFeatureEnabled && dmUnreadQ.data?.ok ? dmUnreadQ.data.totalUnread : 0;
  const { data: watches = [] } = useActiveWatches();
  const { data: notifications = [], isLoading: notificationsLoading } = useNotifications();
  const markRead = useMarkNotificationsRead();
  useWatchDueChime();
  useSignupBonusClaim();
  useReferralAttach();
  const unreadVideosHook = useUnreadVideoCount();
  const unreadVideos = unreadVideosOverride ?? unreadVideosHook;
  const online = useOnlineStatus();
  const suppressWebPush = shouldSuppressWebPushForNative();
  useEffect(() => {
    void registerSafeOfflineShellWorker();
  }, []);
  const unread = notifications.filter((n) => !n.read_at).length;
  const subActive =
    !!(profile as any)?.subscription_expires_at &&
    new Date((profile as any).subscription_expires_at) > new Date();
  const subCredits = subActive ? Number((profile as any)?.subscription_credits ?? 0) : 0;
  const credits = (profile?.credits ?? 0) + subCredits;
  const watchCount = watches.length + unread;
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const notifSnapshotReadyRef = useRef(false);
  useEffect(() => {
    if (!notifOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!notifRef.current?.contains(e.target as Node)) setNotifOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [notifOpen]);

  // Chime + toast once when a new unread reminder notification arrives while active.
  useEffect(() => {
    if (notificationsLoading) return;
    const isInitial = !notifSnapshotReadyRef.current;
    notifSnapshotReadyRef.current = true;
    if (!notifications.length) return;
    const fresh = collectFreshReminderNotifications(
      notifications,
      seenNotifIdsRef.current,
      isInitial,
      claimChimeKey,
      {
        autoScanReminders: (profile as any)?.auto_scan_reminders !== false,
        communityOutcomeReminders:
          (profile as any)?.community_outcome_reminders !== false &&
          (profile as any)?.auto_scan_reminders !== false,
        subscriptionNotifications: (profile as any)?.subscription_notifications !== false,
      },
    );
    if (!fresh.length) return;
    void playWatchChime();
    vibrateAlert();
    const first = fresh[0];
    toast(
      fresh.length > 1 ? `${fresh.length} new reminders` : first.title,
      { description: first.body, duration: 10_000 },
    );
  }, [notifications, notificationsLoading, profile]);

  // Browsers block programmatic audio until a user gesture; keep resume alive after background wake.
  useEffect(() => {
    const prime = () => primeAlertSound();
    document.addEventListener("pointerdown", prime, { passive: true });
    document.addEventListener("touchstart", prime, { passive: true });
    document.addEventListener("keydown", prime, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", prime);
      document.removeEventListener("touchstart", prime);
      document.removeEventListener("keydown", prime);
    };
  }, []);
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div
        className={cn(
          "mx-auto flex min-h-screen w-full flex-col pb-24",
          wide ? "max-w-md md:max-w-2xl lg:max-w-3xl" : "max-w-md",
        )}
      >
        {!hideHeader && (
          <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-border/60 bg-background/85 px-4 py-3 backdrop-blur">
            <Link to="/" className="flex items-center gap-2">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[image:var(--gradient-primary)] text-primary-foreground shadow-[var(--shadow-neon)]">
                <span className="text-sm font-black">N</span>
              </div>
              <div className="min-w-0 leading-tight">
                <div className="truncate text-sm font-bold tracking-tight">NjikoTrade</div>
                <div className="truncate text-[10px] uppercase tracking-widest text-muted-foreground">AI trade journal</div>
              </div>
            </Link>
            <div className="ml-auto flex items-center gap-2">
              <FreeTrialPill />
              {profile ? (
                <Link
                  to="/wallet"
                  className="flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary"
                >
                  <Zap className="h-3.5 w-3.5 fill-primary" />
                  {credits.toLocaleString()} CR
                </Link>
              ) : (
                <Link
                  to="/auth"
                  className="rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary"
                >
                  Sign in
                </Link>
              )}
              {dmFeatureEnabled && !!session && (
                <Link
                  to="/messages"
                  aria-label={
                    dmUnreadCount > 0
                      ? `Messages (${dmUnreadCount} unread)`
                      : "Messages"
                  }
                  className={cn(
                    "relative grid h-9 w-9 place-items-center rounded-full border border-border/60 bg-card text-muted-foreground hover:text-foreground",
                    pathname.startsWith("/messages") && "border-primary/50 text-primary",
                  )}
                >
                  <MessageSquare className="h-4 w-4" />
                  {dmUnreadCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[9px] font-black text-primary-foreground">
                      {dmUnreadCount > 9 ? "9+" : dmUnreadCount}
                    </span>
                  )}
                </Link>
              )}
              <div className="relative" ref={notifRef}>
                <button
                  onClick={() => {
                    setNotifOpen((o) => !o);
                    if (!notifOpen && unread > 0) markRead.mutate();
                  }}
                  aria-label="Notifications"
                  className="relative grid h-9 w-9 place-items-center rounded-full border border-border/60 bg-card text-muted-foreground hover:text-foreground"
                >
                  <Bell className="h-4 w-4" />
                  {watchCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[9px] font-black text-primary-foreground">
                      {watchCount > 9 ? "9+" : watchCount}
                    </span>
                  )}
                </button>
                {notifOpen && (
                  <div className="absolute right-0 top-11 z-50 w-72 overflow-hidden rounded-2xl border border-border/60 bg-card shadow-xl">
                    <div className="border-b border-border/60 px-4 py-3">
                      <div className="text-sm font-bold">Notifications</div>
                      <div className="text-[11px] text-muted-foreground">Likes, comments and active watches</div>
                    </div>
                    {notifications.length > 0 && (
                      <div className="max-h-64 divide-y divide-border/60 overflow-y-auto">
                        {notifications.map((n) => {
                          const dest = parseNotificationDestination(n.url);
                          const isSubNotif = isSubscriptionNotificationType(n.type);
                          return (
                            <Link
                              key={n.id}
                              to={dest.to as any}
                              search={dest.search as any}
                              hash={dest.hash}
                              onClick={() => setNotifOpen(false)}
                              className={cn("block px-4 py-2.5", !n.read_at && "bg-primary/5")}
                            >
                              <div className="truncate text-[12px] font-semibold">{n.title}</div>
                              <div className={cn("text-[11px] text-muted-foreground", isSubNotif ? "line-clamp-2" : "truncate")}>
                                {n.body}
                              </div>
                              {isSubNotif && (
                                <div className="mt-1 text-[10px] font-bold text-primary">
                                  {n.type === "subscription_activated" ? "View subscription →" : "Renew plan →"}
                                </div>
                              )}
                            </Link>
                          );
                        })}
                      </div>
                    )}
                    <ActiveWatches compact className="rounded-none border-0" />
                  </div>
                )}
              </div>
              <Link
                to="/settings"
                className="grid h-9 w-9 place-items-center rounded-full border border-border/60 bg-card text-muted-foreground hover:text-foreground"
              >
                <Settings className="h-4 w-4" />
              </Link>
            </div>
          </header>
        )}
        <FreeTrialBanner />
        {!online && (
          <div
            role="status"
            className="mx-4 mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] font-medium text-amber-200"
          >
            Offline mode — viewing cached shell only. Live AI scans, wallet balances, subscriptions and payments require a connection.
          </div>
        )}
        {!suppressWebPush && <PushPrompt />}
        <OnboardingTour />
        {(title || subtitle) && (
          <div className="px-4 pt-5">
            {title && <h1 className="text-2xl font-black tracking-tight">{title}</h1>}
            {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
          </div>
        )}
        <main className="flex-1 px-4 pt-4">{children}</main>
        <footer className="mt-8 px-4 pb-4 text-center text-[11px] leading-relaxed text-muted-foreground">
          © 2026 NjikoTrade by Joshua Oguamanam (Njiko Technologies Limited). All rights reserved.
        </footer>
      </div>

      <nav
        aria-label="Primary navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border/60 bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
      >
        <div className={cn("mx-auto grid grid-cols-6", wide ? "max-w-md md:max-w-2xl lg:max-w-3xl" : "max-w-md")}>
          {BOTTOM_TABS.map((t) => {
            const active = isBottomTabActive(pathname, t);
            const Icon = t.icon;
            const badgeCount = t.to === "/videos" && !active ? unreadVideos : 0;
            return (
              <Link
                key={t.to}
                to={t.to}
                aria-label={badgeCount > 0 ? `${t.label} (${badgeCount} new)` : t.label}
                className={cn(
                  "flex min-w-0 flex-col items-center gap-0.5 px-0.5 py-2.5 text-[10px] font-medium sm:gap-1 sm:py-3",
                  active ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <div
                  className={cn(
                    "relative grid h-8 w-8 place-items-center rounded-xl transition sm:h-9 sm:w-9",
                    active && "bg-primary/15 shadow-[var(--shadow-neon)]",
                  )}
                >
                  <Icon className={cn("h-4 w-4 sm:h-5 sm:w-5", active && "text-primary")} />
                  {badgeCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[9px] font-black leading-none text-primary-foreground"
                    >
                      {badgeCount > 9 ? "9+" : badgeCount}
                    </span>
                  )}
                </div>
                <span className="max-w-full truncate">{t.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const map: Record<string, string> = {
    WIN: "bg-success/15 text-success border-success/40",
    LOSS: "bg-destructive/15 text-destructive border-destructive/40",
    IN_TRADE: "bg-primary/15 text-primary border-primary/40",
    STILL_OPEN: "bg-secondary text-secondary-foreground border-border/60",
    OPEN: "bg-secondary text-secondary-foreground border-border/60",
    PENDING: "bg-warning/15 text-warning border-warning/40",
    BE: "bg-muted text-muted-foreground border-border",
    VOID: "bg-warning/15 text-warning border-warning/40",
  };
  const labelMap: Record<string, string> = {
    BE: "BREAK-EVEN",
    IN_TRADE: "RUNNING",
    STILL_OPEN: "STILL OPEN",
    OPEN: "STILL OPEN",
  };
  return (
    <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider", map[status] ?? map.PENDING)}>
      {label ?? labelMap[status] ?? status}
    </span>
  );
}

export function ConfidenceRing({ value }: { value: number }) {
  const size = 44;
  const stroke = 4;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c - (value / 100) * c;
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--border)" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="var(--primary)"
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      <span className="absolute text-[11px] font-bold text-foreground">{value}</span>
    </div>
  );
}