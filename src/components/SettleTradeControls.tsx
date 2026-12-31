import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Camera,
  CheckCircle2,
  Clock,
  Loader2,
  Minus,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  TrendingDown,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  deleteAbandonedTradeEvidence,
  getTradeOutcomeStatus,
  reportTradeOutcome,
  uploadTradeOutcomeEvidence,
} from "@/lib/settlement.functions";
import {
  submitTradeOutcomeWithRetry,
  type CachedUploadedProof,
} from "@/lib/outcome-submission";
import {
  prepareOutcomeEvidenceFile,
  type PreparedClientEvidence,
} from "@/lib/outcome-evidence";
import {
  DID_NOT_TAKE_NOTE,
  OUTCOME_PLATFORMS,
  OUTCOME_PLATFORM_LABELS,
  OUTCOME_TARGET_BADGE_LABELS,
  getAvailableTradeTargets,
  isEligibleEntryForSettlement,
  isPendingSetupConfirmed,
  resolveTradeOutcomeDisplay,
  type FinalUserOutcome,
  type OutcomePlatform,
  type OutcomeReportAction,
  type OutcomeTarget,
} from "@/lib/trade-outcomes";
import type { FeedTrade } from "@/lib/feed";
import { cn } from "@/lib/utils";

const ACTION_LABEL: Record<OutcomeReportAction, string> = {
  OPEN: "Still running",
  IN_TRADE: "I'm already on the trade",
  WIN: "Win",
  LOSS: "Loss",
  BE: "Break-even",
  VOID: "Void / Cancelled",
};

/**
 * Creator-only outcome reporting controls rendered on unsettled trade posts.
 * Uses the authenticated `reportTradeOutcome` server function and preserves
 * verified leaderboard statistics isolation.
 */
export function SettleTradeControls({ trade }: { trade: FeedTrade }) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inFlightRef = useRef(false);
  const uploadedProofRef = useRef<CachedUploadedProof | null>(null);
  const [confirm, setConfirm] = useState<FinalUserOutcome | null>(null);
  const [confirmPreset, setConfirmPreset] = useState<"did_not_take" | null>(null);
  const [outcomeTarget, setOutcomeTarget] = useState<OutcomeTarget | null>(null);
  const [outcomePlatform, setOutcomePlatform] = useState<OutcomePlatform | null>(null);
  const [evidence, setEvidence] = useState<PreparedClientEvidence | null>(null);
  const [preparingImage, setPreparingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const display = resolveTradeOutcomeDisplay(trade);
  const availableTargets = getAvailableTradeTargets(trade);

  const cleanupAbandonedProof = (proofPath?: string | null) => {
    const candidate = proofPath ?? uploadedProofRef.current?.proofPath;
    if (!candidate) return;
    if (uploadedProofRef.current?.proofPath === candidate) {
      uploadedProofRef.current = null;
    }
    void deleteAbandonedTradeEvidence({
      data: { tradeId: trade.id, proof_path: candidate },
    }).catch(() => undefined);
  };

  const clearEvidence = (cleanServerUpload = true) => {
    if (cleanServerUpload) {
      cleanupAbandonedProof();
    } else {
      uploadedProofRef.current = null;
    }
    if (evidence?.previewUrl?.startsWith("blob:") && typeof URL !== "undefined") {
      URL.revokeObjectURL(evidence.previewUrl);
    }
    setEvidence(null);
    setImageError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const resetDialogState = (cleanServerUpload = true) => {
    setConfirm(null);
    setConfirmPreset(null);
    setOutcomeTarget(null);
    setOutcomePlatform(null);
    setNote("");
    clearEvidence(cleanServerUpload);
  };

  const openOutcomeDialog = (outcome: FinalUserOutcome, preset: "did_not_take" | null = null) => {
    setConfirm(outcome);
    setConfirmPreset(preset);
    setNote(preset === "did_not_take" ? DID_NOT_TAKE_NOTE : "");
  };

  useEffect(() => {
    return () => {
      if (evidence?.previewUrl?.startsWith("blob:") && typeof URL !== "undefined") {
        URL.revokeObjectURL(evidence.previewUrl);
      }
    };
  }, [evidence]);

  const handleSelectEvidenceFile = async (file: File | null | undefined) => {
    if (!file) return;
    setPreparingImage(true);
    setImageError(null);
    try {
      const prepared = await prepareOutcomeEvidenceFile(file);
      // Replacing a screenshot after a failed report attempt discards any previous uncommitted upload safely.
      cleanupAbandonedProof();
      if (evidence?.previewUrl?.startsWith("blob:") && typeof URL !== "undefined") {
        URL.revokeObjectURL(evidence.previewUrl);
      }
      setEvidence(prepared);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not process screenshot.";
      setImageError(message);
    } finally {
      setPreparingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const mut = useMutation({
    mutationFn: async ({
      action,
      outcomeNote,
      selectedTarget,
      selectedPlatform,
      attachedEvidence,
    }: {
      action: OutcomeReportAction;
      outcomeNote?: string;
      selectedTarget?: OutcomeTarget | null;
      selectedPlatform?: OutcomePlatform | null;
      attachedEvidence?: PreparedClientEvidence | null;
    }) => {
      const outcome = await submitTradeOutcomeWithRetry(
        {
          tradeId: trade.id,
          action,
          note: outcomeNote,
          outcomeTarget: selectedTarget,
          outcomePlatform: selectedPlatform,
          evidence: attachedEvidence
            ? { base64: attachedEvidence.base64, mime: attachedEvidence.mime }
            : null,
          cachedProof: uploadedProofRef.current,
          onUploadedProof: (cached) => {
            uploadedProofRef.current = cached;
          },
        },
        {
          uploadEvidence: (args) => uploadTradeOutcomeEvidence({ data: args }),
          reportOutcome: (args) => reportTradeOutcome({ data: args }),
          checkOutcomeStatus: (tradeId) => getTradeOutcomeStatus({ data: { tradeId } }),
          deleteAbandonedProof: (args) => deleteAbandonedTradeEvidence({ data: args }),
        },
      );
      if (!outcome.ok) {
        uploadedProofRef.current = outcome.uploadedProof;
        throw new Error(outcome.reason);
      }
      return outcome.result;
    },
    onSuccess: async (res) => {
      // Outcome is committed on the server: never clean up the committed screenshot.
      uploadedProofRef.current = null;
      resetDialogState(false);
      const label = res.user_outcome
        ? res.user_outcome === "WIN" && res.outcome_target
          ? OUTCOME_TARGET_BADGE_LABELS[res.outcome_target]
          : ACTION_LABEL[res.user_outcome]
        : ACTION_LABEL[res.execution_state];
      toast.success(
        res.user_outcome
          ? `Outcome recorded as ${label} (User-reported).`
          : res.execution_state === "IN_TRADE"
            ? "Marked as running — you're on this trade."
            : "Marked as still open — not entered yet.",
      );
      await Promise.all(
        [
          ["feed"],
          ["profile", "myTrades"],
          ["profile", "unreportedSetups"],
          ["publicProfile", "trades"],
          ["profile", "me"],
        ].map((key) => qc.invalidateQueries({ queryKey: key, refetchType: "all" })),
      );
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Could not update trade outcome";
      toast.error(msg);
    },
    onSettled: () => {
      inFlightRef.current = false;
    },
  });

  const submitOutcome = (vars: Parameters<typeof mut.mutate>[0]) => {
    if (inFlightRef.current || mut.isPending) return;
    inFlightRef.current = true;
    mut.mutate(vars);
  };

  if (display.isFinal) return null;

  const busy = mut.isPending;
  const isInTrade = display.executionState === "IN_TRADE";
  const isStillOpen = display.executionState === "OPEN";
  const isEligibleEntry = isEligibleEntryForSettlement(trade);
  const isPendingConfirmed = isPendingSetupConfirmed(trade);
  const canRecordFinalResult = isEligibleEntry && isPendingConfirmed;

  return (
    <div className="mt-3 rounded-xl border border-border/60 bg-background/50 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          Update trade outcome
        </span>
        <span className="text-[10px] font-semibold text-muted-foreground">
          {!isEligibleEntry
            ? "Non-entry scan · settlement locked"
            : !isPendingConfirmed
              ? "Pending order · confirm fill before WIN/LOSS"
              : isInTrade
                ? "Status: Running (entered)"
                : "Status: Still open (not entered)"}
        </span>
      </div>

      {/* Execution-state controls: OPEN vs IN_TRADE */}
      {isEligibleEntry ? (
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          <button
            type="button"
            disabled={busy || isInTrade}
            onClick={() => submitOutcome({ action: "OPEN" })}
            className={cn(
              "flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition disabled:opacity-50",
              isStillOpen
                ? "border-primary/50 bg-primary/10 text-primary"
                : "border-border/60 bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>STILL RUNNING</span>
            <span className="text-[9px] font-medium opacity-80">· not entered</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => submitOutcome({ action: "IN_TRADE" })}
            className={cn(
              "flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition disabled:opacity-50",
              isInTrade
                ? "border-primary bg-primary/15 text-primary"
                : "border-primary/40 bg-card text-foreground hover:border-primary/70",
            )}
          >
            <Play className="h-3.5 w-3.5 shrink-0" />
            <span>{trade.pending_order_type && !isPendingConfirmed ? "MARK ORDER FILLED" : "I'M ALREADY ON THE TRADE"}</span>
            <span className="text-[9px] font-medium opacity-80">· Still Running</span>
          </button>
        </div>
      ) : (
        <p className="rounded-lg border border-border/60 bg-card/60 px-2.5 py-2 text-[11px] text-muted-foreground">
          Non-entry scan (WAIT, management, invalidated, or missing levels) cannot be settled as an executed WIN, LOSS, or BREAK-EVEN trade.
        </p>
      )}

      {/* Final user-reported outcome choices */}
      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
        <OutcomeButton
          label="WIN"
          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
          tone="border-success/50 bg-success/10 text-success"
          disabled={busy || !canRecordFinalResult}
          onClick={() => openOutcomeDialog("WIN")}
        />
        <OutcomeButton
          label="LOSS"
          icon={<TrendingDown className="h-3.5 w-3.5" />}
          tone="border-destructive/50 bg-destructive/10 text-destructive"
          disabled={busy || !canRecordFinalResult}
          onClick={() => openOutcomeDialog("LOSS")}
        />
        <OutcomeButton
          label="BREAK-EVEN"
          icon={<Minus className="h-3.5 w-3.5" />}
          tone="border-border bg-secondary text-secondary-foreground"
          disabled={busy || !canRecordFinalResult}
          onClick={() => openOutcomeDialog("BE")}
        />
        <OutcomeButton
          label="Didn't take trade"
          icon={<XCircle className="h-3.5 w-3.5" />}
          tone="border-border/80 bg-muted/60 text-foreground"
          disabled={busy || isInTrade}
          onClick={() => openOutcomeDialog("VOID", "did_not_take")}
        />
        <OutcomeButton
          label="VOID / CANCELLED"
          icon={<XCircle className="h-3.5 w-3.5" />}
          tone="border-warning/50 bg-warning/10 text-warning"
          disabled={busy}
          onClick={() => openOutcomeDialog("VOID")}
        />
      </div>
      <p className="mt-2 text-[10px] text-muted-foreground">
        {!isPendingConfirmed && isEligibleEntry
          ? "Pending order setup: confirm fill (Mark Order Filled) before recording WIN, LOSS, or BREAK-EVEN, or dismiss as VOID if unfilled."
          : "Optional — shown as User-reported without altering verified stats. Unfilled or skipped setups are never classified as losses."}
      </p>

      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !busy && !preparingImage) {
            resetDialogState();
          }
        }}
      >
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {confirmPreset === "did_not_take"
                ? "Mark as Didn't take the trade?"
                : `Report as ${confirm ? ACTION_LABEL[confirm] : ""}?`}
            </DialogTitle>
            <DialogDescription>
              {confirmPreset === "did_not_take"
                ? `${trade.pair} ${trade.timeframe} · records VOID (unexecuted, not a loss) as User-reported.`
                : `${trade.pair} ${trade.timeframe} · shown on this post as User-reported. Final outcomes cannot be overwritten afterward.`}
            </DialogDescription>
          </DialogHeader>

          {confirm === "WIN" && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Which target was reached?
              </p>
              <div className="grid grid-cols-1 gap-1.5">
                {availableTargets.options.map((opt) => {
                  const selected = outcomeTarget === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setOutcomeTarget(opt.key)}
                      className={cn(
                        "flex min-h-10 items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-semibold transition",
                        selected
                          ? "border-success bg-success/15 text-foreground"
                          : "border-border/60 bg-background/70 text-muted-foreground hover:border-border hover:text-foreground",
                      )}
                    >
                      <span>{opt.label}</span>
                      {opt.price !== null && (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {opt.price}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Optional transparency screenshot & platform selector (no scan credit charge) */}
          <div className="space-y-2 rounded-xl border border-border/60 bg-background/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Trade evidence (optional)
              </span>
              <span className="text-[10px] text-muted-foreground">JPG, PNG, WebP</span>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-[10px] text-warning-foreground">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
              <span className="text-foreground/85">
                Privacy reminder: Hide or crop account numbers, balances, and personal details before uploading.
              </span>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
              className="hidden"
              onChange={(e) => void handleSelectEvidenceFile(e.target.files?.[0])}
            />

            {preparingImage ? (
              <div className="flex h-20 items-center justify-center gap-2 rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Optimizing screenshot…
              </div>
            ) : evidence ? (
              <div className="space-y-2">
                <img
                  src={evidence.previewUrl}
                  alt="Selected trade evidence preview"
                  className="max-h-40 w-full rounded-lg border border-border/60 bg-muted/40 object-contain"
                />
                <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span>
                    {evidence.width}×{evidence.height}px · {(evidence.sizeBytes / 1024).toFixed(0)} KB
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                      className="h-7 gap-1 px-2 text-[10px]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Replace
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => clearEvidence(true)}
                      className="h-7 gap-1 px-2 text-[10px] text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-3 w-3" />
                      Remove
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="w-full justify-center gap-2 text-xs"
              >
                <Camera className="h-3.5 w-3.5" />
                Add outcome screenshot (optional)
              </Button>
            )}

            {imageError && (
              <p className="text-[11px] font-medium text-destructive">{imageError}</p>
            )}

            <div className="space-y-1 pt-1">
              <span className="text-[10px] font-semibold text-muted-foreground">
                Platform (optional)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {OUTCOME_PLATFORMS.map((platform) => {
                  const active = outcomePlatform === platform;
                  return (
                    <button
                      key={platform}
                      type="button"
                      disabled={busy}
                      onClick={() => setOutcomePlatform(active ? null : platform)}
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-[10px] font-semibold transition",
                        active
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border/60 bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {OUTCOME_PLATFORM_LABELS[platform]}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note (e.g. closed after structure shift)"
            maxLength={300}
            className="h-10 rounded-xl border-border/60 bg-background text-xs"
          />
          <Button
            variant="hero"
            className="w-full"
            disabled={busy || preparingImage || (confirm === "WIN" && !outcomeTarget)}
            onClick={() =>
              confirm &&
              submitOutcome({
                action: confirm,
                outcomeNote:
                  note.trim() || (confirmPreset === "did_not_take" ? DID_NOT_TAKE_NOTE : undefined),
                selectedTarget: outcomeTarget,
                selectedPlatform: outcomePlatform,
                attachedEvidence: evidence,
              })
            }
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {confirmPreset === "did_not_take"
              ? "Confirm Didn't take trade"
              : `Confirm ${confirm ? ACTION_LABEL[confirm] : ""}`}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OutcomeButton({
  label,
  icon,
  tone,
  disabled,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  tone: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex min-h-10 items-center justify-center gap-1 rounded-lg border px-2 text-[10px] font-bold transition disabled:opacity-50",
        tone,
      )}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
