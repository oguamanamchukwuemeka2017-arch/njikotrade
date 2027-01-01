import { useState } from "react";
import { Heart, MessageCircle, MessageSquare, Lock, PlayCircle, Download, Loader2, Share2, Timer, TimerOff, ArrowUpRight, ArrowDownRight, Hourglass, ShieldCheck, ShieldAlert, PenLine, Camera, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { StatusBadge, ConfidenceRing } from "@/components/AppShell";
import { supabase } from "@/integrations/supabase/client";
import { useMyProfile, useSession } from "@/lib/session";
import { avatarFor } from "@/lib/mock";
import type { Creator, FeedTrade } from "@/lib/feed";
import { useMyLikes } from "@/lib/feed";
import { openTopUpSheet } from "@/lib/topup-sheet";
import { cn } from "@/lib/utils";
import { useFollowMutation } from "@/lib/follow";
import { CommentsSheet } from "@/components/CommentsSheet";
import { CreatorLink } from "@/components/CreatorLink";
import { useLikeMutation } from "@/lib/social";
import { ShareSheet } from "@/components/ShareSheet";
import { useEntryWindow, pendingWindowMinutes } from "@/lib/expiry";
import { formatReminderLocalTime, resolveIanaTimeZone } from "@/lib/dynamic-scan-reminders";
import { pendingValidUntil } from "@/lib/scan-timers";
import { MarkTriggeredControls } from "@/components/MarkTriggeredControls";
import { SettleTradeControls } from "@/components/SettleTradeControls";
import { TradeEvidenceViewer } from "@/components/TradeEvidenceViewer";
import { UnpublishPostButton } from "@/components/UnpublishPostButton";
import { renderSignalCard } from "@/lib/signal-card";
import { computeLotSize } from "@/lib/lot-size";
import { formatAccountMoney } from "@/lib/currency-support";
import { latestEntryLine } from "@/lib/latest-entry";
import { hasResultValue, resultValue, resultRewardRatio, resolveDisplayScore, showPendingResult } from "@/lib/result-display";
import { OUTCOME_PLATFORM_LABELS, resolveTradeOutcomeDisplay } from "@/lib/trade-outcomes";
import type { TraderAccountabilitySummary } from "@/lib/trader-accountability";
import { AccountabilityBadgePill } from "@/components/AccountabilityBadgePill";
import { useAdNetworks, usePostAdUnlockStatus, useClaimPostAdUnlock, playRewardedAd } from "@/lib/ads";
import { useDmFeatureEnabled } from "@/lib/dm-client";

async function downloadTrade(trade: FeedTrade, handle?: string, lot?: number | null) {
  try {
    const blob = await renderSignalCard(trade, { handle, lot });
    if (!blob) {
      toast.error("Download failed");
      return;
    }
    triggerDownload(
      URL.createObjectURL(blob),
      `njikotrade-${trade.pair.replace(/\W+/g, "-")}-${trade.timeframe}-signal.png`,
    );
  } catch {
    toast.error("Download failed");
  }
}

function triggerDownload(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function timeAgo(iso: string) {
  const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

const marketTag = (m: string) => {
  const u = m.toUpperCase();
  if (u.startsWith("FOREX") || u === "FX") return "FX";
  if (u.startsWith("CRYPTO")) return "CRYPTO";
  if (u.startsWith("STOCK")) return "STOCKS";
  if (u.startsWith("INDIC")) return "INDICES";
  return u;
};

export function TradeCard({
  trade,
  creator,
  accountability,
  isUnlocked,
  showDownload,
  isFollowing,
  isShared,
  highlighted,
}: {
  trade: FeedTrade;
  creator?: Creator;
  accountability?: TraderAccountabilitySummary;
  isUnlocked: boolean;
  showDownload?: boolean;
  isFollowing?: boolean;
  isShared?: boolean;
  highlighted?: boolean;
}) {
  const session = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { enabled: dmFeatureEnabled } = useDmFeatureEnabled();
  const isMine = !!session?.user.id && !!trade.user_id && session.user.id === trade.user_id;
  const unlockedBase = isUnlocked || isMine;
  const confidence = resolveDisplayScore(trade);
  const isDeletedCreator = !trade.user_id;
  const handle = isDeletedCreator
    ? "Deleted Trader"
    : creator?.handle
      ? `@${creator.handle}`
      : "@trader";
  const avatar = avatarFor(creator?.handle || trade.user_id || trade.id);
  const followMut = useFollowMutation();
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  // Radix keeps `pointer-events: none` on <body> during a sheet's close animation.
  // A tap landing in that window is swallowed, which made Share feel unreliable.
  const releasePointerLock = () => {
    if (typeof document !== "undefined") document.body.style.pointerEvents = "";
  };
  const openShare = () => {
    releasePointerLock();
    setCommentsOpen(false);
    setEvidenceOpen(false);
    setShareOpen(true);
  };
  const openComments = () => {
    releasePointerLock();
    setShareOpen(false);
    setEvidenceOpen(false);
    setCommentsOpen(true);
  };
  const openEvidence = () => {
    releasePointerLock();
    setShareOpen(false);
    setCommentsOpen(false);
    setEvidenceOpen(true);
  };
  const outcomeDisplay = resolveTradeOutcomeDisplay(trade);
  const isSettled = outcomeDisplay.isFinal;
  // Pending setups (resting Buy/Sell Limit/Stop orders) carry their canonical
  // trigger levels in the pending_* columns until the order triggers.
  const usesPendingLevels =
    trade.is_pending_setup != null
      ? Boolean(trade.is_pending_setup)
      : showPendingResult(trade.direction) &&
        !!trade.pending_order_type &&
        (trade.pending_entry != null || trade.entry == null);
  const isPending = !isSettled && usesPendingLevels;
  const isManual = trade.source === "manual";
  const levels = usesPendingLevels
    ? { entry: trade.pending_entry ?? null, sl: trade.pending_sl ?? null, tp: trade.pending_tp ?? null }
    : { entry: trade.entry, sl: trade.sl, tp: trade.tp };
  const cardTrade: FeedTrade = usesPendingLevels ? { ...trade, ...levels } : trade;
  const hasVisibleLevels = levels.entry != null && levels.sl != null && levels.tp != null;
  const isActionable = trade.has_entry_levels != null ? Boolean(trade.has_entry_levels) : hasVisibleLevels;
  // Pending orders use the code-computed cancel-by tables (limit/stop ×
  // timeframe), anchored to the scan time so result and feed show one clock.
  const pendingUntil = usesPendingLevels
    ? pendingValidUntil({
        scannedAt: trade.scanned_at ?? trade.created_at,
        timeframe: trade.timeframe,
        orderType: trade.pending_order_type ?? trade.pending_order_kind,
      })
    : null;
  const pendingMinutes = pendingUntil
    ? (pendingUntil.getTime() - new Date(trade.scanned_at ?? trade.created_at).getTime()) / 60_000
    : pendingWindowMinutes(
        trade.trade_type,
        trade.timeframe,
        trade.management_next_check,
      );
  // A manual signal carries the creator's own chosen entry window (2–15 min).
  const chosenWindow =
    typeof trade.entry_window_minutes === "number" && trade.entry_window_minutes > 0
      ? trade.entry_window_minutes
      : undefined;
  const entryWindow = useEntryWindow({
    createdAt: trade.scanned_at ?? trade.created_at,
    tradeType: trade.trade_type,
    timeframe: trade.timeframe,
    enabled: isActionable,
    windowMinutes: chosenWindow ?? (usesPendingLevels ? pendingMinutes : undefined),
  });
  // Preserve timeframe-based entry expiry for both settled and unsettled trades.
  const expired = isActionable && entryWindow.expired;
  // An expired pending setup is historical record, not a sellable signal.
  const pendingExpired = usesPendingLevels && expired;
  // Expired pending cards are historical record: viewable without paying.
  const unlocked = unlockedBase || pendingExpired;
  const profileQ = useMyProfile();
  const userTimeZone = resolveIanaTimeZone((profileQ.data as any)?.timezone) ?? "Africa/Lagos";
  const pendingClock = isPending && pendingUntil ? formatReminderLocalTime(pendingUntil, userTimeZone) : null;
  const dirRaw = (trade.direction || "").trim().toUpperCase();
  // Older rows saved before direction was persisted fall back to the level
  // geometry (TP beyond entry = BUY) so the card never renders a blank side.
  const geomLabel =
    levels.entry != null && levels.tp != null
      ? levels.tp < levels.entry
        ? "SELL"
        : "BUY"
      : levels.entry != null && levels.sl != null
        ? levels.sl > levels.entry
          ? "SELL"
          : "BUY"
        : null;
  const dirLabel =
    dirRaw.startsWith("B") || dirRaw.startsWith("L")
      ? geomLabel ?? "BUY"
      : dirRaw.startsWith("S")
        ? geomLabel ?? "SELL"
        : geomLabel;
  // Shared sizing function — same balance priority (`current_balance ?? account_size`) as scan results.
  const lotResult = computeLotSize({
    pair: trade.pair,
    market: trade.market,
    entry: levels.entry,
    stopLoss: levels.sl,
    isSell: dirLabel === "SELL",
    // Fall back to a 1,000 unit account at 1% risk when viewer hasn't configured balance yet.
    balance: profileQ.data?.current_balance ?? profileQ.data?.account_size ?? 1000,
    riskPct: profileQ.data?.risk_per_trade_pct ?? 1,
    riskProfile: (profileQ.data as any)?.risk_profile ?? "Balanced",
    isPropFirm: (profileQ.data as any)?.account_type === "prop_firm",
    accountCurrency: (profileQ.data as any)?.account_currency ?? "USD",
    accountLeverage: (profileQ.data as any)?.account_leverage ?? null,
  });
  const lot = lotResult.lot;
  const cardCashRisk = lotResult.actualPlannedCashRisk;
  const cardRr =
    levels.entry != null &&
    levels.sl != null &&
    levels.tp != null &&
    Math.abs(levels.entry - levels.sl) > 0
      ? Math.abs(levels.tp - levels.entry) / Math.abs(levels.entry - levels.sl)
      : null;
  const cardCashReward =
    cardCashRisk != null && cardRr != null
      ? Math.round(cardCashRisk * cardRr * 100) / 100
      : null;
  const latestEntry = latestEntryLine({ bias: dirLabel, pending: usesPendingLevels || isManual,
    scannedAt: trade.scanned_at ?? trade.created_at, entry: levels.entry, stop: levels.sl, tp2: levels.tp });
  const lotBelowMin = lotResult.belowMinimum;
  const lotWithheldExplanation = lotResult.lot == null && !lotBelowMin ? lotResult.explanation : null;
  const likesQ = useMyLikes();
  const liked = likesQ.data?.has(trade.id) ?? false;
  const likeMut = useLikeMutation();

  // Rewarded-ad unlocks for already-graded posts: 10 on the first calendar day
  // after signup, then 3 per local day. No AI cost — nothing new is scanned.
  const { data: adUnlockStatus } = usePostAdUnlockStatus(!!session);
  const { data: adNetworks = [] } = useAdNetworks();
  const adUnlock = useClaimPostAdUnlock();
  const [watchingAd, setWatchingAd] = useState(false);
  const adUnlocksLeft = adUnlockStatus?.remaining ?? 0;
  // Premium supply stays behind credits: high-grade setups (70+) and proven
  // creators (80%+ verified win rate) can never be bypassed with an ad.
  const creatorWinRate = Number(creator?.win_rate ?? 0);
  const creditsOnly =
    (trade.score ?? 0) >= 70 || (creatorWinRate >= 80 && (creator as any)?.settled_trades !== 0);
  // Ads only unlock posts whose entry window has closed; live posts stay credits-only.
  const canWatchAd = expired && adUnlocksLeft > 0 && !isMine && !creditsOnly;

  const watchAdToUnlock = async () => {
    setWatchingAd(true);
    try {
      const rewarded = await playRewardedAd(adNetworks.find((n) => n.enabled), {
        rewardLabel: "Claim & Unlock",
        note: "View sponsor offer for 15s to unlock this setup.",
      });
      if (!rewarded) throw new Error("no_reward");
      await adUnlock.mutateAsync(trade.id);
      toast.success("🎉 Setup unlocked with an ad!");
      qc.invalidateQueries({ queryKey: ["feed"] });
      qc.invalidateQueries({ queryKey: ["publicProfile", "trades"] });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "ad_unlock_limit") toast.error("Daily free unlock limit reached (3/3). Use CR credits or upgrade to Premium.");
      else if (msg === "credits_only")
        toast.error("Premium setup — unlock with credits", {
          description: "High-grade setups and top verified creators can't be unlocked with ads.",
        });
      else toast.error("Ad didn't complete — please try again");
    } finally {
      setWatchingAd(false);
    }
  };

  const unlockMut = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("unlock_trade", { _trade_id: trade.id });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Setup unlocked");
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
      qc.invalidateQueries({ queryKey: ["feed"] });
      qc.invalidateQueries({ queryKey: ["publicProfile", "trades"] });
      qc.invalidateQueries({ queryKey: ["credit_transactions"] });
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Unlock failed";
      if (/insufficient_credits/.test(msg)) {
        toast.error("Not enough credits");
        openTopUpSheet({ reason: "Recharge to unlock this setup." });
      }
      else if (/not_authenticated/.test(msg)) {
        toast.error("Sign in to unlock setups.");
        navigate({ to: "/auth" });
      } else toast.error(msg);
    },
  });

  const safeAvatar = creator?.avatar_url || avatar;
  return (
    <article
      id={`trade-${trade.id}`}
      data-trade-id={trade.id}
      className={cn(
        "rounded-2xl border border-border/60 bg-card p-4 shadow-[var(--shadow-card)]",
        expired && "opacity-70",
        highlighted && "ring-2 ring-primary/70 ring-offset-2 ring-offset-background",
      )}
    >
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {isDeletedCreator ? (
            <img src={safeAvatar} alt="" className="h-10 w-10 shrink-0 rounded-full border border-border/60" />
          ) : (
            <CreatorLink handle={creator?.handle}>
              <img src={safeAvatar} alt="" className="h-10 w-10 shrink-0 rounded-full border border-border/60" />
            </CreatorLink>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {isDeletedCreator ? (
                <span className="truncate text-sm font-bold text-muted-foreground">{handle}</span>
              ) : (
                <CreatorLink handle={creator?.handle} className="truncate text-sm font-bold">
                  {handle}
                </CreatorLink>
              )}
              <AccountabilityBadgePill
                badge={accountability?.badge}
                reportingPct={accountability?.reportingPct}
                compact
              />
              {!isMine && !!trade.user_id && (
                <button
                  onClick={() => {
                    if (!session) { navigate({ to: "/auth" }); return; }
                    if (trade.user_id) followMut.mutate({ targetId: trade.user_id, follow: !isFollowing });
                  }}
                  disabled={followMut.isPending}
                  className={cn(
                    "ml-1 rounded-full border px-2 py-0.5 text-[10px] font-bold transition",
                    isFollowing
                      ? "border-border/60 bg-secondary text-secondary-foreground"
                      : "border-primary/60 bg-primary/10 text-primary",
                  )}
                >
                  {isFollowing ? "Following" : "Follow"}
                </button>
              )}
            </div>
            <div className="truncate text-[11px] text-muted-foreground">
              {(creator?.followers_count ?? 0).toLocaleString()} followers · {Number(creator?.win_rate ?? 0).toFixed(0)}% win · {timeAgo(trade.created_at)}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {isManual ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-accent-foreground">
              <PenLine className="h-3 w-3" />
              Creator call
            </span>
          ) : (
            <span
              title="Automatically generated setup — does not confirm the creator took this trade"
              className="rounded-full border border-border/60 bg-background/70 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground"
            >
              Auto AI setup
            </span>
          )}
          {!outcomeDisplay.isFinal && outcomeDisplay.badgeKey === "IN_TRADE" && (
            <span
              title="User-reported execution — not independently verified"
              className="rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary"
            >
              User-reported in trade
            </span>
          )}
          {outcomeDisplay.isScreenshotVerified && outcomeDisplay.badgeKey === "WIN" && (
            <span
              title="Independently screenshot-verified outcome"
              className="rounded-full border border-success/40 bg-success/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-success"
            >
              Verified
            </span>
          )}
          {outcomeDisplay.isLegacyEligible && (
            <span
              title="Unverified historical admin-review outcome — excluded from verified leaderboard statistics"
              className="rounded-full border border-border/70 bg-secondary/70 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-secondary-foreground"
            >
              Legacy unverified (admin)
            </span>
          )}
          {outcomeDisplay.isAdminReviewed && (
            <span
              title="Admin-reviewed outcome — excluded from verified screenshot performance"
              className="rounded-full border border-border/70 bg-secondary px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-secondary-foreground"
            >
              Admin reviewed
            </span>
          )}
          {outcomeDisplay.isUserReported && (
            <span
              title="User-reported outcome — does not modify verified leaderboard stats"
              className="rounded-full border border-border/70 bg-muted/70 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-muted-foreground"
            >
              User-reported
            </span>
          )}
          {outcomeDisplay.didNotTake && (
            <span className="rounded-full border border-border/70 bg-muted/50 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
              Didn&apos;t take trade
            </span>
          )}
          {trade.unresolved && !outcomeDisplay.isFinal && (
            <span className="rounded-full border border-warning/50 bg-warning/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-warning">
              Unresolved
            </span>
          )}
          <StatusBadge status={outcomeDisplay.badgeKey} label={outcomeDisplay.badgeLabel} />
        </div>
      </header>

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[10px] font-bold text-secondary-foreground">
              {marketTag(trade.market)}
            </span>
            <span className="truncate text-lg font-black tracking-tight">{trade.pair}</span>
            <span className="text-[11px] text-muted-foreground">{trade.timeframe}</span>
          </div>
          {isPending && (
            <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-warning/50 bg-warning/10 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-warning">
              <Hourglass className="h-3.5 w-3.5" />
              Pending setup — not live yet
              {unlocked && trade.pending_order_type ? (
                <span className="ml-auto font-bold normal-case tracking-normal">{trade.pending_order_type}</span>
              ) : null}
            </div>
          )}
          {trade.is_additional_entry && (
            <div
              title="Generated while evaluating an additional setup alongside existing exposure"
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/70 px-2.5 py-1 text-[10px] font-semibold text-muted-foreground"
            >
              Evaluated as additional entry
            </div>
          )}
          {isManual && (
            <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-accent/50 bg-accent/10 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-accent-foreground">
              <PenLine className="h-3.5 w-3.5" />
              Manual signal — creator call
            </div>
          )}
          {unlocked ? (
            dirLabel && (
            <div
              className={cn(
                "mt-2 inline-flex items-center gap-2 rounded-lg border px-2.5 py-1",
                dirLabel === "BUY"
                  ? "border-success/50 bg-success/10 text-success"
                  : "border-destructive/50 bg-destructive/10 text-destructive",
              )}
            >
              {dirLabel === "BUY" ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />}
              <span className="text-2xl font-black leading-none tracking-tight">{dirLabel}</span>
            </div>
            )
          ) : (
            <div className="mt-2 inline-flex items-center gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1 text-muted-foreground">
              <Lock className="h-4 w-4" />
              <span className="text-2xl font-black leading-none tracking-tight">•••</span>
            </div>
          )}
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {[
              { k: usesPendingLevels ? "Order price" : "Entry", v: levels.entry, present: trade.has_entry_levels ?? hasResultValue(levels.entry), tone: "text-foreground" },
              { k: "SL", v: levels.sl, present: trade.has_sl_level ?? hasResultValue(levels.sl), tone: "text-destructive" },
              { k: "TP", v: levels.tp, present: trade.has_tp_level ?? hasResultValue(levels.tp), tone: "text-success" },
            ].filter(row => unlocked ? hasResultValue(row.v) : Boolean(row.present)).map((row) => (
              <div
                key={row.k}
                className={cn(
                  "rounded-lg border border-border/60 bg-background/60 px-2 py-1.5",
                  !unlocked && "relative overflow-hidden",
                )}
              >
                <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{row.k}</div>
                <div className={cn("flex items-center gap-1 text-xs font-bold tabular-nums", row.tone)}>
                  {unlocked ? resultValue(row.v) : <><Lock className="h-3 w-3" />•••</>}
                </div>
              </div>
            ))}
          </div>
          {(unlocked ? (hasResultValue(lot) || lotBelowMin || Boolean(lotWithheldExplanation)) : isActionable) && <div className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2 py-1.5">
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Lot size</div>
            <div className="text-xs font-bold tabular-nums">
              {unlocked ? (lot != null ? lot.toFixed(2) : lotBelowMin ? "N/A (stop too wide for this account)" : lotWithheldExplanation ? "Manual sizing" : "—") : <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" />•••</span>}
            </div>
            <span className="ml-auto truncate text-[9px] text-muted-foreground">
              {unlocked && lotWithheldExplanation
                ? lotWithheldExplanation
                : unlocked && cardCashRisk != null
                  ? `Risk ${formatAccountMoney(cardCashRisk, lotResult.accountCurrency)}${cardCashReward != null ? ` / TP ${formatAccountMoney(cardCashReward, lotResult.accountCurrency)}` : ""}`
                  : "adjust for your account"}
            </span>
          </div>}
          {unlocked && latestEntry && <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{latestEntry}</p>}
        </div>
        <ConfidenceRing value={confidence} />
      </div>

      {isActionable && (
        pendingExpired && !isSettled ? (
          <div className="mt-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-[11px] font-bold text-destructive">
            <div className="flex items-center gap-2">
              <TimerOff className="h-3.5 w-3.5" />
              EXPIRED - cancel this order on your platform and scan again
              <span className="ml-auto font-semibold text-muted-foreground">free to view</span>
            </div>
          </div>
        ) : expired ? (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] font-bold text-destructive">
            <TimerOff className="h-3.5 w-3.5" />
            Entry window closed — do not enter
            {pendingExpired && (
              <span className="ml-auto font-semibold text-muted-foreground">free to view</span>
            )}
          </div>
        ) : !isSettled ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-[11px] font-bold text-success">
            <Timer className="h-3.5 w-3.5" />
            <span>
              {isPending ? "Order valid" : "Entry open"} · <span className="tabular-nums">{entryWindow.longLabel}</span>
              {pendingClock ? ` · until ${pendingClock}` : ""}
            </span>
            <span className="ml-auto font-semibold text-muted-foreground capitalize">
              {chosenWindow ? `${chosenWindow} min` : isPending ? "pending" : trade.trade_type} window
            </span>
          </div>
        ) : null
      )}

      {isPending && isMine && !pendingExpired && <MarkTriggeredControls trade={trade} />}

      {/* A manual call publishes its independent NjikoAI read up front, even to
          viewers who haven't unlocked the levels. */}
      {isManual && (
        <div className="mt-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2 text-[11px] text-muted-foreground">
          <span className="font-bold text-foreground">Creator's own call — not an AI-originated setup.</span> NjikoAI grade:{" "}
          <span className="font-bold tabular-nums">{trade.gates_passed ?? 0}/5 gates</span>
          {trade.risk_reward_ratio != null && (
            <> · R:R <span className="font-bold tabular-nums">{resultRewardRatio(trade.risk_reward_ratio)}</span></>
          )}
          {confidence > 0 && <> · confidence {confidence}%</>}
          {trade.manual_note && <div className="mt-1 italic">“{trade.manual_note}”</div>}
        </div>
      )}

      {/* A card that came from a pending setup says how its "now live" claim was
          established, so viewers who paid can judge it. */}
      {!usesPendingLevels && trade.triggered_at && (
        <div
          className={cn(
            "mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] font-bold",
            trade.trigger_verified
              ? "border-success/40 bg-success/10 text-success"
              : "border-warning/50 bg-warning/10 text-warning",
          )}
        >
          {trade.trigger_verified ? (
            <><ShieldCheck className="h-3.5 w-3.5" /> Fill verified from a platform screenshot</>
          ) : (
            <><ShieldAlert className="h-3.5 w-3.5" /> Trigger self-reported by creator — not independently confirmed</>
          )}
        </div>
      )}

      {!unlocked ? (
        <div className="mt-4 space-y-2">
          {canWatchAd && (
            <Button
              variant="outline"
              className="w-full"
              disabled={watchingAd || adUnlock.isPending}
              onClick={() => {
                if (!session) { navigate({ to: "/auth" }); return; }
                void watchAdToUnlock();
              }}
            >
              {watchingAd || adUnlock.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlayCircle className="h-3.5 w-3.5" />
              )}
              Watch ad to unlock · {adUnlocksLeft}/{adUnlockStatus?.limit ?? 3} left today
            </Button>
          )}
          {session && expired && adUnlockStatus && adUnlocksLeft <= 0 && !isMine && !creditsOnly && (
            <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-center text-[11px] text-muted-foreground">
              Daily free unlock limit reached ({adUnlockStatus.used}/{adUnlockStatus.limit}). Use CR credits or upgrade to Premium.
            </div>
          )}
          <Button
            variant={expired ? "secondary" : "hero"}
            className="w-full"
            disabled={unlockMut.isPending}
            onClick={() => {
              if (!session) { navigate({ to: "/auth" }); return; }
              unlockMut.mutate();
            }}
          >
            {unlockMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
            {expired ? "Unlock expired setup" : "Unlock full setup"} · {trade.unlock_cost} CR
          </Button>
          {creditsOnly && !isMine && (
            <p className="text-center text-[10px] text-muted-foreground">
              Premium setup — credits only, no ad unlock
            </p>
          )}
        </div>
      ) : (
        <div
          className={cn(
            "mt-4 rounded-lg border px-3 py-2 text-[11px] font-semibold",
            expired
              ? "border-border/60 bg-muted/40 text-muted-foreground"
              : "border-primary/30 bg-primary/5 text-primary",
          )}
        >
          {isMine
            ? "Your setup"
            : pendingExpired && !unlockedBase
              ? isSettled
                ? "Historical setup — free to view"
                : "Expired setup — free to view"
              : "Unlocked"}{" "}
          · NjikoAI grade {confidence}/100
          {expired && (!pendingExpired || isSettled) && " · entry window closed"}
        </div>
      )}

      <footer className="mt-3 flex items-center gap-1 text-xs text-muted-foreground">
        <button
          type="button"
          aria-label={liked ? "Unlike" : "Like"}
          disabled={likeMut.isPending}
          onClick={() => {
            if (!session) { toast.error("Sign in to like setups."); navigate({ to: "/auth" }); return; }
            likeMut.mutate({ tradeId: trade.id, like: !liked });
          }}
          className={cn(
            "-ml-2 flex min-h-11 touch-manipulation items-center gap-1 rounded-lg px-2 transition hover:text-foreground",
            liked && "text-destructive",
          )}
        >
          <Heart className={cn("h-4 w-4", liked && "fill-current")} /> {trade.likes_count}
        </button>
        <button
          type="button"
          aria-label="Comments"
          onPointerDown={openComments}
          onClick={openComments}
          className="flex min-h-11 touch-manipulation items-center gap-1 rounded-lg px-2 hover:text-foreground"
        >
          <MessageCircle className="h-4 w-4" /> {trade.comments_count}
        </button>
        <button
          type="button"
          aria-label="Share"
          onPointerDown={openShare}
          onClick={openShare}
          className="flex min-h-11 touch-manipulation items-center gap-1 rounded-lg px-2 hover:text-foreground"
        >
          <Share2 className="h-4 w-4" />
        </button>
        {dmFeatureEnabled && !isMine && !!trade.user_id && (
          <button
            type="button"
            aria-label="Message trader"
            onClick={() => {
              if (!session) {
                toast.error("Sign in to message traders.");
                navigate({ to: "/auth" });
                return;
              }
              if (!trade.user_id) return;
              navigate({
                to: "/messages/$threadId",
                params: { threadId: "new" },
                search: {
                  to: trade.user_id,
                  ...(isShared ? { trade: trade.id } : {}),
                },
              });
            }}
            className="flex min-h-11 touch-manipulation items-center gap-1 rounded-lg px-2 hover:text-foreground"
          >
            <MessageSquare className="h-4 w-4" />
            <span className="hidden sm:inline">Message</span>
          </button>
        )}
        <span className="ml-auto rounded-md bg-secondary px-1.5 py-0.5 text-[10px] font-bold uppercase text-secondary-foreground">
          {trade.trade_type}
        </span>
        {showDownload && (
          <button
            type="button"
            aria-label="Download"
            onClick={() => void downloadTrade(cardTrade, handle, lot)}
            className="-mr-2 flex min-h-11 touch-manipulation items-center px-2 text-primary hover:text-primary/80"
          >
            <Download className="h-4 w-4" />
          </button>
        )}
        {/* Visibility-only action: creators can unpublish their own post. */}
        {!!session && isMine && isShared && <UnpublishPostButton tradeId={trade.id} />}
      </footer>

      {outcomeDisplay.isFinal && outcomeDisplay.isUserReported && trade.settlement_note && (
        <p className="mt-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <span className="font-semibold text-foreground">Creator note:</span> {trade.settlement_note}
        </p>
      )}

      {outcomeDisplay.isFinal && (trade.has_settlement_proof || trade.settlement_proof_path) && (
        <div className="mt-2.5 flex items-center justify-between gap-2.5 rounded-xl border border-border/60 bg-background/60 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-border/60 bg-muted/50 text-primary">
              <Camera className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-foreground">
                  Trade evidence attached
                </span>
                {outcomeDisplay.outcomePlatform && (
                  <span className="rounded-full border border-border/60 bg-secondary px-1.5 py-0.5 text-[9px] font-semibold text-secondary-foreground">
                    {OUTCOME_PLATFORM_LABELS[outcomeDisplay.outcomePlatform]}
                  </span>
                )}
              </div>
              <p className="truncate text-[10px] text-muted-foreground">
                {outcomeDisplay.isScreenshotVerified
                  ? "Verified outcome screenshot"
                  : outcomeDisplay.isLegacyEligible
                    ? "Historical admin-review record (unverified)"
                    : outcomeDisplay.isAdminReviewed
                      ? "Admin-reviewed evidence"
                      : "User-reported evidence"}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={openEvidence}
            className="h-8 shrink-0 gap-1 rounded-lg px-2.5 text-[11px] font-bold"
          >
            <ExternalLink className="h-3 w-3" />
            View Trade Evidence
          </Button>
        </div>
      )}

      {/* Settlement is creator-only: never render these controls for other users. */}
      {!!session && isMine && !outcomeDisplay.isFinal && <SettleTradeControls trade={trade} />}

      <CommentsSheet
        tradeId={trade.id}
        pair={trade.pair}
        open={commentsOpen}
        onOpenChange={(v) => {
          setCommentsOpen(v);
          if (!v) setTimeout(releasePointerLock, 0);
        }}
      />
      <ShareSheet
        trade={cardTrade}
        handle={handle}
        open={shareOpen}
        onOpenChange={(v) => {
          setShareOpen(v);
          if (!v) setTimeout(releasePointerLock, 0);
        }}
      />
      {outcomeDisplay.isFinal && (trade.has_settlement_proof || trade.settlement_proof_path) && (
        <TradeEvidenceViewer
          tradeId={trade.id}
          pair={trade.pair}
          timeframe={trade.timeframe}
          badgeLabel={outcomeDisplay.badgeLabel}
          platform={outcomeDisplay.outcomePlatform}
          isVerified={outcomeDisplay.isScreenshotVerified}
          open={evidenceOpen}
          onOpenChange={(v) => {
            setEvidenceOpen(v);
            if (!v) setTimeout(releasePointerLock, 0);
          }}
        />
      )}
    </article>
  );
}