import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  PlayCircle,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { updateMyTradingProfile } from "@/lib/profile.functions";
import { formatTradingProfileSaveError } from "@/lib/profile-schemas";
import {
  SCREENSHOT_CHECKLIST,
  VERDICT_GUIDE,
  useGuidedOnboarding,
} from "@/lib/onboarding";
import { trackOnce } from "@/lib/track";
import { cn } from "@/lib/utils";
import {
  SUPPORTED_ACCOUNT_CURRENCIES,
  currencyPrefix,
  normalizeAccountCurrency,
} from "@/lib/currency-support";

function defaultTimezoneGuess(): string {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    if (/Lagos|Africa\/Lagos|Accra/i.test(z)) return "WAT";
    if (/London/i.test(z)) return "GMT";
    if (/Paris|Berlin|Madrid/i.test(z)) return "CET";
    if (/New_York|Toronto/i.test(z)) return "EST";
    if (/Chicago/i.test(z)) return "CST";
    if (/Los_Angeles|Vancouver/i.test(z)) return "PST";
  } catch {
    /* ignore */
  }
  return "WAT";
}

/**
 * Calm, inline Guided First-Scan onboarding card for zero-scan accounts.
 * Never blocks upload, never auto-executes a paid/free AI scan, and lets the user skip & resume anytime.
 */
export function GuidedFirstScanCard({
  surface,
  autoExpand = false,
  onFocusUpload,
  onOpenSample,
  className,
}: {
  surface: "feed" | "scan";
  autoExpand?: boolean;
  onFocusUpload?: () => void;
  onOpenSample?: () => void;
  className?: string;
}) {
  const { userId, profile, state, visible, skipped, skip, resume } = useGuidedOnboarding();
  const qc = useQueryClient();

  const [openSection, setOpenSection] = useState<"profile" | "guide" | null>(
    autoExpand ? "guide" : null,
  );
  const [accountType, setAccountType] = useState<"personal" | "prop_firm" | "binary">(() =>
    profile?.account_type === "prop_firm"
      ? "prop_firm"
      : profile?.account_type === "binary"
        ? "binary"
        : "personal",
  );
  const [accountCurrency, setAccountCurrency] = useState<string>(() =>
    normalizeAccountCurrency((profile as any)?.account_currency),
  );
  const [balanceInput, setBalanceInput] = useState<string>(() => {
    const bal = profile?.current_balance ?? profile?.account_size;
    return bal != null && Number.isFinite(Number(bal)) ? String(bal) : "";
  });
  const [riskPct, setRiskPct] = useState<string>(() =>
    profile?.risk_per_trade_pct != null ? String(profile.risk_per_trade_pct) : "1",
  );
  const [tz, setTz] = useState<string>(() => profile?.timezone || "WAT");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const savingProfileRef = useRef(false);

  useEffect(() => {
    if (!profile) return;
    setAccountType(
      profile.account_type === "prop_firm"
        ? "prop_firm"
        : profile.account_type === "binary"
          ? "binary"
          : "personal",
    );
    setAccountCurrency(normalizeAccountCurrency((profile as any).account_currency));
    const bal = profile.current_balance ?? profile.account_size;
    setBalanceInput(bal != null && Number.isFinite(Number(bal)) ? String(bal) : "");
    setRiskPct(
      profile.risk_per_trade_pct != null ? String(profile.risk_per_trade_pct) : "1",
    );
    setTz(profile.timezone || defaultTimezoneGuess());
  }, [profile]);

  useEffect(() => {
    if (!visible || skipped || !userId) return;
    trackOnce(userId, "onboarding_started", "v1", {
      surface,
      entitlement_kind: state.entitlementKind,
    });
  }, [visible, skipped, userId, surface, state.entitlementKind]);

  if (!visible) return null;

  if (skipped) {
    return (
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/60 bg-card/70 px-3.5 py-2 text-xs text-muted-foreground",
          className,
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate font-medium text-foreground">
            {state.entitlementKind === "eligible_free"
              ? `First-scan guide paused · ${state.freeRemaining} free scan${state.freeRemaining === 1 ? "" : "s"} waiting`
              : "First-scan guide paused"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-primary" onClick={resume}>
            Resume guide
          </Button>
          {surface === "feed" && state.canStartScan && (
            <Button asChild size="sm" variant="neon" className="h-7 rounded-full px-3 text-[11px]">
              <Link to="/scan" search={{ onboarding: "1" }}>
                Scan chart
              </Link>
            </Button>
          )}
        </div>
      </div>
    );
  }

  const isBlocked =
    state.entitlementKind === "device_claimed_blocked" ||
    state.entitlementKind === "trial_exhausted_no_scan";

  const saveQuickProfile = async () => {
    if (!userId || savingProfileRef.current || savingProfile) return;
    setProfileErr(null);
    const parsedRisk = riskPct.trim() ? Number(riskPct) : 1;
    if (!Number.isFinite(parsedRisk) || parsedRisk < 0.1 || parsedRisk > 10) {
      setProfileErr("Risk / trade % must be between 0.1% and 10%.");
      return;
    }
    const parsedBalance = balanceInput.trim() ? Number(balanceInput) : null;
    if (parsedBalance !== null && (!Number.isFinite(parsedBalance) || parsedBalance <= 0)) {
      setProfileErr("Account balance must be a positive amount.");
      return;
    }
    const normalizedCcy = normalizeAccountCurrency(accountCurrency);
    savingProfileRef.current = true;
    setSavingProfile(true);
    setProfileSaved(false);
    try {
      const savedProfile = await updateMyTradingProfile({
        data: {
          account_type: accountType,
          account_currency: normalizedCcy,
          ...(parsedBalance !== null
            ? {
                current_balance: parsedBalance,
                ...(profile?.account_size == null ? { account_size: parsedBalance } : {}),
              }
            : {}),
          risk_per_trade_pct: parsedRisk,
          timezone: tz || "WAT",
        },
      });
      qc.setQueryData(["profile", "me", userId], savedProfile);
      await qc.invalidateQueries({ queryKey: ["profile", "me"] });
      setProfileSaved(true);
      trackOnce(userId, "trading_profile_configured", `${accountType}:${parsedRisk}`, {
        account_type: accountType,
        source: surface,
      });
      toast.success("Trading profile updated for sizing");
    } catch (e) {
      setProfileSaved(false);
      setProfileErr(formatTradingProfileSaveError(e));
    } finally {
      savingProfileRef.current = false;
      setSavingProfile(false);
    }
  };

  return (
    <section
      aria-label="First-scan onboarding guide"
      className={cn(
        "rounded-2xl border border-primary/40 bg-card p-4 text-foreground shadow-sm",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
            {isBlocked ? <AlertCircle className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-bold uppercase tracking-widest text-primary">
                Guided first scan
              </span>
              {state.entitlementKind === "eligible_free" && (
                <span className="rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                  {state.freeRemaining} / {state.freeLimit} free left
                </span>
              )}
            </div>
            <h2 className="mt-0.5 text-sm font-bold leading-snug text-foreground">
              {state.headline}
            </h2>
          </div>
        </div>
        <button
          type="button"
          onClick={skip}
          className="shrink-0 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
        >
          Skip for later
        </button>
      </div>

      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{state.explanation}</p>

      <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-border/60 bg-background/50 px-2.5 py-2 text-[11px] text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        <span>
          NjikoTrade grades market structure, 5 confirmation gates, and lot sizing in seconds —
          educational review only; AI analysis never guarantees trading profits.
        </span>
      </div>

      {/* Collapsible quick-setup & chart/verdict guide */}
      <div className="mt-3 space-y-2">
        <div className="rounded-xl border border-border/60 bg-background/40">
          <button
            type="button"
            onClick={() => setOpenSection((cur) => (cur === "profile" ? null : "profile"))}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold"
          >
            <span className="flex items-center gap-2">
              <SlidersHorizontal className="h-3.5 w-3.5 text-primary" />
              1. Essential trading setup (optional · {accountType === "prop_firm" ? "Prop firm" : accountType === "binary" ? "Binary" : "Personal"} · {accountCurrency}, {riskPct || "1"}% risk)
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              {profileSaved && <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
              {openSection === "profile" ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </span>
          </button>
          {openSection === "profile" && (
            <div className="space-y-2.5 border-t border-border/60 px-3 py-2.5 text-xs">
              <div className="grid grid-cols-3 gap-1.5">
                {(["personal", "prop_firm", "binary"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setAccountType(t)}
                    className={cn(
                      "rounded-lg border px-2 py-1.5 text-[11px] font-semibold",
                      accountType === t
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border/60 bg-card text-muted-foreground",
                    )}
                  >
                    {t === "personal" ? "Personal" : t === "prop_firm" ? "Prop firm" : "Binary"}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Account currency
                  </label>
                  <select
                    value={accountCurrency}
                    onChange={(e) => setAccountCurrency(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs outline-none focus:border-primary"
                  >
                    {SUPPORTED_ACCOUNT_CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Balance ({currencyPrefix(accountCurrency).trim()})
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    inputMode="decimal"
                    placeholder="10000"
                    value={balanceInput}
                    onChange={(e) => setBalanceInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Risk / trade % (0.1–10)
                  </label>
                  <input
                    type="number"
                    min="0.1"
                    max="10"
                    step="0.1"
                    inputMode="decimal"
                    value={riskPct}
                    onChange={(e) => setRiskPct(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Timezone
                  </label>
                  <select
                    value={tz}
                    onChange={(e) => setTz(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs outline-none focus:border-primary"
                  >
                    {["WAT", "GMT", "BST", "CET", "EET", "EST", "CST", "PST", "JST", "AEST", "IST"].map((z) => (
                      <option key={z}>{z}</option>
                    ))}
                  </select>
                </div>
              </div>
              {profileErr && <p className="text-[11px] text-destructive">{profileErr}</p>}
              <div className="flex items-center justify-between gap-2">
                <Link to="/settings" className="text-[11px] text-muted-foreground underline">
                  Full settings
                </Link>
                <Button type="button" size="sm" variant="outline" disabled={savingProfile} onClick={saveQuickProfile}>
                  {savingProfile ? "Saving…" : profileSaved ? "Saved ✓" : "Save trading profile"}
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border/60 bg-background/40">
          <button
            type="button"
            onClick={() => setOpenSection((cur) => (cur === "guide" ? null : "guide"))}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold"
          >
            <span className="flex items-center gap-2">
              <Camera className="h-3.5 w-3.5 text-primary" />
              2. How to capture your chart &amp; read verdicts (BUY · SELL · PENDING · CONDITIONAL · WAIT)
            </span>
            {openSection === "guide" ? (
              <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            )}
          </button>
          {openSection === "guide" && (
            <div className="space-y-3 border-t border-border/60 px-3 py-2.5 text-[11px]">
              <ul className="space-y-1 text-muted-foreground">
                {SCREENSHOT_CHECKLIST.map((item) => (
                  <li key={item} className="flex items-start gap-1.5">
                    <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-primary" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {VERDICT_GUIDE.map((v) => (
                  <div
                    key={v.code}
                    className="rounded-lg border border-border/60 bg-card/70 px-2.5 py-1.5"
                  >
                    <div className="font-bold text-foreground">{v.title}</div>
                    <div className="text-[10px] leading-snug text-muted-foreground">{v.summary}</div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
                <Link to="/videos" className="font-semibold text-primary underline">
                  Watch short tutorial videos →
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Primary explicit CTAs */}
      <div className="mt-3 flex flex-wrap gap-2">
        {surface === "feed" ? (
          state.canStartScan ? (
            <Button asChild variant="hero" size="sm" className="flex-1 rounded-full">
              <Link to="/scan" search={{ onboarding: "1" }}>
                <Upload className="h-3.5 w-3.5" /> Start first chart upload
              </Link>
            </Button>
          ) : (
            <Button asChild variant="hero" size="sm" className="flex-1 rounded-full">
              <Link to="/wallet">
                <Wallet className="h-3.5 w-3.5" /> View subscription plans
              </Link>
            </Button>
          )
        ) : state.canStartScan && onFocusUpload ? (
          <Button type="button" variant="hero" size="sm" className="flex-1 rounded-full" onClick={onFocusUpload}>
            <Upload className="h-3.5 w-3.5" /> Choose chart screenshot below
          </Button>
        ) : (
          <Button asChild variant="hero" size="sm" className="flex-1 rounded-full">
            <Link to="/wallet">
              <Wallet className="h-3.5 w-3.5" /> Unlock scans in Wallet
            </Link>
          </Button>
        )}

        {onOpenSample ? (
          <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onOpenSample}>
            <PlayCircle className="h-3.5 w-3.5" /> 0-CR sample
          </Button>
        ) : (
          <Button asChild variant="outline" size="sm" className="rounded-full">
            <Link to="/scan" search={{ sample: "1" }}>
              <PlayCircle className="h-3.5 w-3.5" /> 0-CR sample
            </Link>
          </Button>
        )}
      </div>
    </section>
  );
}
