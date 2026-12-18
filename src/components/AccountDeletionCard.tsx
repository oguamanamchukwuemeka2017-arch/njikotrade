import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, Loader2, Lock, Mail, RefreshCw, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";
import {
  clearPendingDeletionOAuthReauth,
  loadPendingDeletionOAuthReauth,
  savePendingDeletionOAuthReauth,
  buildGoogleOAuthReauthOptions,
} from "@/lib/account-deletion-reauth";
import {
  confirmAccountDeletionReauthChallenge,
  getAccountDeletionPreview,
  issueAccountDeletionReauthChallenge,
  requestAccountDeletion,
} from "@/lib/account-deletion.functions";
import type { AccountDeletionPreview } from "@/lib/account-deletion.server";
import { signInWithGoogleNative } from "@/lib/native-oauth";
import { deactivateCurrentNativePushDevice } from "@/lib/native-push";
import { purgeOfflineUserCaches } from "@/lib/offline-shell";
import { useSession } from "@/lib/session";

const CONFIRMATION_PHRASE = "DELETE MY ACCOUNT";

type ReauthMethod = "password" | "email_otp" | "google_oauth";

function formatMoneyNgn(v?: number | null): string {
  const n = Number(v ?? 0);
  return `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
}

function formatMoneyUsd(v?: number | null): string {
  const n = Number(v ?? 0);
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function hasOutstandingObligations(preview: AccountDeletionPreview): boolean {
  return (
    Number(preview.cash_ngn ?? 0) > 0 ||
    Number(preview.wallet_usd ?? 0) > 0 ||
    Number(preview.creator_earnings_ngn ?? 0) > 0 ||
    Number(preview.pending_creator_payouts_ngn ?? 0) > 0 ||
    Number(preview.pending_affiliate_commissions_ngn ?? 0) > 0 ||
    Number(preview.purchased_credits ?? 0) > 0 ||
    Boolean(preview.subscription_active)
  );
}

export function AccountDeletionCard({
  initialDeletionReauth,
}: {
  initialDeletionReauth?: string | null;
}) {
  const session = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const userId = session?.user?.id ?? null;
  const userEmail = session?.user?.email ?? "";

  const [expanded, setExpanded] = useState(() => initialDeletionReauth === "google");
  const [method, setMethod] = useState<ReauthMethod>(() =>
    initialDeletionReauth === "google" ? "google_oauth" : "password",
  );
  const [password, setPassword] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpToken, setOtpToken] = useState("");
  const [otpChallenge, setOtpChallenge] = useState<{
    challengeId: string;
    challengeNonce: string;
  } | null>(null);
  const [verifiedChallenge, setVerifiedChallenge] = useState<{
    challengeId: string;
    challengeNonce: string;
    authMethod: ReauthMethod;
  } | null>(null);
  const [confirmationText, setConfirmationText] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const autoConfirmRef = useRef<string | null>(null);

  const previewQ = useQuery({
    queryKey: ["account-deletion-preview", userId],
    enabled: Boolean(userId && expanded),
    queryFn: async () => getAccountDeletionPreview({ data: {} }),
  });

  const previewRes = previewQ.data;
  const preview = previewRes && previewRes.ok ? previewRes.preview : null;
  const selfServiceEnabled = Boolean(preview?.deletion_enabled);

  // Resume interactive Google OAuth verification after Web/iPhone `/auth/callback`
  // or Android `/auth/native-callback` -> deep-link return to `/settings?deletion_reauth=google`.
  useEffect(() => {
    if (!userId || !expanded) return;
    if (!selfServiceEnabled) return;
    const pending = loadPendingDeletionOAuthReauth(userId);
    if (!pending) return;
    if (autoConfirmRef.current === pending.challengeId) return;
    autoConfirmRef.current = pending.challengeId;

    setMethod("google_oauth");
    setBusy(true);
    setErrorMsg(null);
    void confirmAccountDeletionReauthChallenge({
      data: {
        challengeId: pending.challengeId,
        challengeNonce: pending.challengeNonce,
        authMethod: "google_oauth",
      },
    })
      .then((res) => {
        clearPendingDeletionOAuthReauth();
        if (!res.ok) {
          setVerifiedChallenge(null);
          const msg =
            res.reason ||
            "Fresh Google sign-in required. Selecting an account alone cannot verify deletion.";
          setErrorMsg(msg);
          toast.error(msg);
          return;
        }
        setVerifiedChallenge({
          challengeId: pending.challengeId,
          challengeNonce: pending.challengeNonce,
          authMethod: "google_oauth",
        });
        toast.success("Fresh Google sign-in verified for deletion.");
      })
      .catch((err) => {
        clearPendingDeletionOAuthReauth();
        const msg = err instanceof Error ? err.message : "Could not verify Google reauthentication.";
        setErrorMsg(msg);
        toast.error(msg);
      })
      .finally(() => {
        setBusy(false);
      });
  }, [userId, expanded, selfServiceEnabled]);

  if (!userId) return null;

  const verifyWithPassword = async () => {
    if (!selfServiceEnabled) return;
    if (!password.trim()) {
      setErrorMsg("Enter your current password to verify your identity.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const issued = await issueAccountDeletionReauthChallenge({
        data: { authMethod: "password" },
      });
      if (!issued.ok) {
        setErrorMsg(issued.reason);
        return;
      }
      const confirmed = await confirmAccountDeletionReauthChallenge({
        data: {
          challengeId: issued.challenge.challenge_id,
          challengeNonce: issued.challenge.challenge_nonce,
          authMethod: "password",
          password,
        },
      });
      if (!confirmed.ok) {
        setErrorMsg(confirmed.reason);
        return;
      }
      setPassword("");
      setVerifiedChallenge({
        challengeId: issued.challenge.challenge_id,
        challengeNonce: issued.challenge.challenge_nonce,
        authMethod: "password",
      });
      toast.success("Password verified");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Password verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const sendEmailOtpForDeletion = async () => {
    if (!selfServiceEnabled) return;
    if (!userEmail) {
      setErrorMsg("Account email address is unavailable for OTP verification.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const issued = await issueAccountDeletionReauthChallenge({
        data: { authMethod: "email_otp" },
      });
      if (!issued.ok) {
        setErrorMsg(issued.reason);
        return;
      }
      const { error } = await supabase.auth.signInWithOtp({
        email: userEmail,
        options: { shouldCreateUser: false },
      });
      if (error) {
        setErrorMsg(error.message || "Could not send verification email code.");
        return;
      }
      setOtpChallenge({
        challengeId: issued.challenge.challenge_id,
        challengeNonce: issued.challenge.challenge_nonce,
      });
      setOtpSent(true);
      toast.success("Verification code sent to your email.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to send email verification code.");
    } finally {
      setBusy(false);
    }
  };

  const verifyEmailOtp = async () => {
    if (!selfServiceEnabled || !otpChallenge) return;
    if (otpToken.trim().length < 4) {
      setErrorMsg("Enter the verification code sent to your email.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const confirmed = await confirmAccountDeletionReauthChallenge({
        data: {
          challengeId: otpChallenge.challengeId,
          challengeNonce: otpChallenge.challengeNonce,
          authMethod: "email_otp",
          emailOtpToken: otpToken.trim(),
        },
      });
      if (!confirmed.ok) {
        setErrorMsg(confirmed.reason);
        return;
      }
      setOtpToken("");
      setVerifiedChallenge({
        challengeId: otpChallenge.challengeId,
        challengeNonce: otpChallenge.challengeNonce,
        authMethod: "email_otp",
      });
      toast.success("Email code verified");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Email verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const startGoogleOAuthReauth = async () => {
    if (!selfServiceEnabled || !userId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const issued = await issueAccountDeletionReauthChallenge({
        data: { authMethod: "google_oauth" },
      });
      if (!issued.ok) {
        setErrorMsg(issued.reason);
        setBusy(false);
        return;
      }
      savePendingDeletionOAuthReauth({
        challengeId: issued.challenge.challenge_id,
        challengeNonce: issued.challenge.challenge_nonce,
        actorUserId: userId,
        expiresAt: issued.challenge.expires_at,
      });

      if (isNativeApp()) {
        const { error } = await signInWithGoogleNative({ reauthPrompt: true });
        if (error) {
          clearPendingDeletionOAuthReauth();
          setErrorMsg(error.message || "Google sign-in could not start.");
          setBusy(false);
        }
        return;
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: buildGoogleOAuthReauthOptions(`${window.location.origin}/auth/callback`),
      });
      if (error) {
        clearPendingDeletionOAuthReauth();
        setErrorMsg(error.message || "Google sign-in could not start.");
        setBusy(false);
      }
    } catch (err) {
      clearPendingDeletionOAuthReauth();
      setErrorMsg(err instanceof Error ? err.message : "Google reauthentication failed.");
      setBusy(false);
    }
  };

  const executeDeletion = async () => {
    if (!selfServiceEnabled || !verifiedChallenge) return;
    if (confirmationText.trim().toUpperCase() !== CONFIRMATION_PHRASE) {
      setErrorMsg(`Type "${CONFIRMATION_PHRASE}" to confirm permanent deletion.`);
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await requestAccountDeletion({
        data: {
          confirmationText: confirmationText.trim(),
          challengeId: verifiedChallenge.challengeId,
          challengeNonce: verifiedChallenge.challengeNonce,
        },
      });
      if (!res.ok) {
        setErrorMsg(res.reason);
        toast.error(res.reason);
        return;
      }
      clearPendingDeletionOAuthReauth();
      await deactivateCurrentNativePushDevice().catch(() => {});
      await purgeOfflineUserCaches().catch(() => {});
      qc.removeQueries();
      await supabase.auth.signOut().catch(() => {});
      toast.success("Account deletion completed cleanly.");
      void navigate({ to: "/auth", replace: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not complete account deletion.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-4 py-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-destructive">Delete account &amp; data</div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Review your subscription, credit, balance, and obligation summary before requesting account deletion.
          </p>
        </div>
        <Button
          type="button"
          variant={expanded ? "outline" : "destructive"}
          size="sm"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Hide Deletion Summary" : "Review Deletion Impact"}
        </Button>
      </div>

      {expanded && (
        <div className="space-y-3 rounded-xl border border-destructive/30 bg-background/60 p-3 text-xs">
          {previewQ.isLoading && (
            <div className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading account deletion summary…
            </div>
          )}

          {previewQ.isError && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-destructive">
              Could not load deletion preview. Refresh or sign in again before retrying.
            </div>
          )}

          {previewRes && !previewRes.ok && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-destructive">
              {previewRes.reason}
            </div>
          )}

          {preview && (
            <>
              <div
                className={
                  selfServiceEnabled
                    ? "rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-[11px]"
                    : "rounded-lg border border-border/60 bg-muted/40 p-2.5 text-[11px]"
                }
              >
                <div className="flex items-center justify-between gap-2 font-bold">
                  <span className="flex items-center gap-1.5">
                    {selfServiceEnabled ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-warning" />
                    ) : (
                      <Lock className="h-3.5 w-3.5 text-muted-foreground" />
                    )}
                    {selfServiceEnabled
                      ? "Self-service deletion enabled (irreversible after confirmation)"
                      : "Self-service deletion disabled"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void previewQ.refetch()}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                  >
                    <RefreshCw className="h-3 w-3" /> Refresh
                  </button>
                </div>
                {!selfServiceEnabled && (
                  <p className="mt-1 text-muted-foreground">
                    Automated in-app deletion is currently disabled pending final retention policy approval.
                    Send verified manual requests to{" "}
                    <a
                      href="mailto:support@njikotrade.com?subject=Account%20Deletion%20Request"
                      className="font-semibold text-primary underline underline-offset-2"
                    >
                      support@njikotrade.com
                    </a>{" "}
                    from your registered email address.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg border border-border/50 bg-card/60 p-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Subscription</div>
                  <div className="mt-0.5 font-bold">
                    {preview.subscription_active
                      ? `${preview.subscription_plan ?? "Active plan"} (Active)`
                      : preview.subscription_plan ?? "None"}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    Sub credits: {preview.subscription_credits}
                    {preview.subscription_expires_at
                      ? ` · Ends ${new Date(preview.subscription_expires_at).toLocaleDateString()}`
                      : ""}
                  </div>
                </div>

                <div className="rounded-lg border border-border/50 bg-card/60 p-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Scan Credits</div>
                  <div className="mt-0.5 font-bold tabular-nums">
                    {preview.purchased_credits + preview.wallet_credits} total
                  </div>
                  <div className="text-[10px] text-muted-foreground tabular-nums">
                    Purchased: {preview.purchased_credits} · Wallet: {preview.wallet_credits}
                  </div>
                </div>

                <div className="rounded-lg border border-border/50 bg-card/60 p-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Balances</div>
                  <div className="mt-0.5 font-bold tabular-nums">
                    {formatMoneyNgn(preview.cash_ngn)} · {formatMoneyUsd(preview.wallet_usd)}
                  </div>
                  <div className="text-[10px] text-muted-foreground tabular-nums">
                    Creator balance: {formatMoneyNgn(preview.creator_earnings_ngn)}
                  </div>
                </div>

                <div className="rounded-lg border border-border/50 bg-card/60 p-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Outstanding Obligations
                  </div>
                  <div className="mt-0.5 font-bold tabular-nums">
                    {formatMoneyNgn(
                      Number(preview.pending_creator_payouts_ngn ?? 0) +
                        Number(preview.pending_affiliate_commissions_ngn ?? 0),
                    )}
                  </div>
                  <div className="text-[10px] text-muted-foreground tabular-nums">
                    Payouts: {formatMoneyNgn(preview.pending_creator_payouts_ngn)} · Aff.:{" "}
                    {formatMoneyNgn(preview.pending_affiliate_commissions_ngn)}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border/50 bg-card/40 p-2.5 text-[11px] space-y-1">
                <div className="font-semibold">What happens upon verified deletion:</div>
                <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
                  <li>
                    Erased permanently: profile details, active sessions, push tokens,{" "}
                    <strong className="text-foreground">{preview.private_trades_to_delete}</strong> private scans, and{" "}
                    <strong className="text-foreground">{preview.pending_reminders_to_cancel}</strong> pending reminders.
                  </li>
                  <li>
                    Anonymized &amp; retained:{" "}
                    <strong className="text-foreground">{preview.shared_trades_to_anonymize}</strong> shared community
                    trades (personal notes stripped),{" "}
                    <strong className="text-foreground">{preview.financial_records_preserved}</strong> payment/accounting
                    records, <strong className="text-foreground">{preview.moderation_reports_preserved}</strong>{" "}
                    moderation/abuse reports, and remaining participants&apos; DM conversation history (your sender
                    identity shown as Deleted Trader).
                  </li>
                  <li>
                    Retention windows: Accounting{" "}
                    <strong className="text-foreground">
                      {preview.accounting_retention_days
                        ? `${preview.accounting_retention_days} days`
                        : "Pending final policy approval"}
                    </strong>{" "}
                    · Resolved abuse evidence{" "}
                    <strong className="text-foreground">
                      {preview.abuse_evidence_retention_days
                        ? `${preview.abuse_evidence_retention_days} days`
                        : "Pending final policy approval"}
                    </strong>
                    .
                  </li>
                </ul>
                {hasOutstandingObligations(preview) && (
                  <p className="mt-1.5 flex items-start gap-1.5 rounded-md border border-warning/30 bg-warning/10 p-2 text-warning-foreground">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-warning" />
                    <span>
                      You currently have active entitlements, balances, or pending payout/affiliate obligations. Ledger
                      and unsettled obligation records are preserved under an anonymized reference rather than silently
                      discarded.
                    </span>
                  </p>
                )}
              </div>

              <div className="space-y-2 rounded-lg border border-border/60 p-2.5">
                <div className="text-[11px] font-bold">
                  Step 1 · Recent identity verification (Password, Email OTP, or fresh Google OAuth)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "password", label: "Password" },
                      { id: "email_otp", label: "Email OTP" },
                      { id: "google_oauth", label: "Google OAuth" },
                    ] as const
                  ).map((m) => (
                    <Button
                      key={m.id}
                      type="button"
                      size="sm"
                      variant={method === m.id ? "default" : "outline"}
                      disabled={!selfServiceEnabled || busy}
                      onClick={() => {
                        setMethod(m.id);
                        setErrorMsg(null);
                      }}
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>

                {verifiedChallenge ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-success/40 bg-success/10 p-2 text-[11px] text-success">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Identity verified ({verifiedChallenge.authMethod})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setVerifiedChallenge(null);
                        setConfirmationText("");
                      }}
                      className="underline text-[10px]"
                    >
                      Reset
                    </button>
                  </div>
                ) : (
                  <>
                    {method === "password" && (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <Input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Current account password"
                          disabled={!selfServiceEnabled || busy}
                          aria-label="Current password for deletion verification"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={!selfServiceEnabled || busy}
                          onClick={() => void verifyWithPassword()}
                        >
                          Verify Password
                        </Button>
                      </div>
                    )}

                    {method === "email_otp" && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Mail className="h-3 w-3" /> Code destination: {userEmail || "unavailable"}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!selfServiceEnabled || busy || !userEmail}
                            onClick={() => void sendEmailOtpForDeletion()}
                          >
                            {otpSent ? "Resend Code" : "Send Code"}
                          </Button>
                        </div>
                        {otpSent && (
                          <div className="flex flex-col sm:flex-row gap-2">
                            <Input
                              type="text"
                              value={otpToken}
                              onChange={(e) => setOtpToken(e.target.value)}
                              placeholder="Enter email OTP code"
                              disabled={!selfServiceEnabled || busy}
                              aria-label="Email OTP verification code"
                            />
                            <Button
                              type="button"
                              size="sm"
                              disabled={!selfServiceEnabled || busy}
                              onClick={() => void verifyEmailOtp()}
                            >
                              Verify Code
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {method === "google_oauth" && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] text-muted-foreground">
                          Requires completing a brand-new interactive Google sign-in and returning to this screen.
                          Passively selecting an already signed-in account does not satisfy verification.
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!selfServiceEnabled || busy}
                          onClick={() => void startGoogleOAuthReauth()}
                        >
                          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                          Reauthenticate with Google
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="space-y-2 rounded-lg border border-destructive/30 p-2.5">
                <div className="text-[11px] font-bold">
                  Step 2 · Type <span className="font-mono">{CONFIRMATION_PHRASE}</span> to confirm
                </div>
                <Input
                  type="text"
                  value={confirmationText}
                  onChange={(e) => setConfirmationText(e.target.value)}
                  placeholder={CONFIRMATION_PHRASE}
                  disabled={!selfServiceEnabled || !verifiedChallenge || busy}
                  aria-label="Deletion confirmation phrase"
                />
                {errorMsg && <div className="text-[11px] text-destructive">{errorMsg}</div>}
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="w-full"
                  disabled={
                    !selfServiceEnabled ||
                    !verifiedChallenge ||
                    busy ||
                    confirmationText.trim().toUpperCase() !== CONFIRMATION_PHRASE
                  }
                  onClick={() => void executeDeletion()}
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                  {selfServiceEnabled ? "Permanently Delete My Account" : "Self-Service Deletion Locked"}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
