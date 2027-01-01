import { createFileRoute } from "@tanstack/react-router";
import { Crown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Upload,
  Sparkles,
  Zap,
  X,
  ArrowLeft,
  CheckCircle2,
  XCircle,
  ChevronDown,
  AlertTriangle,
  Share2,
  Loader2,
  Info,
  ShieldCheck,
  PlayCircle,
  Activity,
  Lock,
  TrendingUp,
  Copy,
  Clock3,
} from "lucide-react";
import { TutorialHint } from "@/components/TutorialHint";
import { AppShell } from "@/components/AppShell";
import { ActiveWatches, activeWatchesQueryKey } from "@/components/ActiveWatches";
import { WhatsAppChannelCard } from "@/components/CommunityLinks";
import { ScanProgress } from "@/components/ScanProgress";
import { Button } from "@/components/ui/button";
import { NotifyMeAlert } from "@/components/NotifyMeAlert";
import { AI_NAME, disclaimer } from "@/lib/mock";
import { cn } from "@/lib/utils";
import { useFreeTrial } from "@/lib/free-trial";
import { FreeScanProgressBanner, FreeTrialPill } from "@/components/FreeTrialBanner";
import { GuidedFirstScanCard } from "@/components/GuidedFirstScanCard";
import { SubscriptionPaywallCard, SubscriptionPaywallSheet } from "@/components/SubscriptionPaywall";
import { evaluateScanEntitlement } from "@/lib/scan-entitlement";
import { classifyScanFailureCategory, useGuidedOnboarding } from "@/lib/onboarding";
import { track, trackOnce } from "@/lib/track";
import { ensureOnboardingAllowance } from "@/lib/bonus";
import { useMyProfile, useSession } from "@/lib/session";
import { supabase } from "@/integrations/supabase/client";
import { SAMPLE_SCAN } from "@/lib/demo-scan";
import sampleChart from "@/assets/sample-chart.jpg";
import {
  analyzeChart,
  checkManagementContinuationEligibility,
  detectChartMeta,
  shareTradeToFeed,
  enqueueScan,
  runScanJob,
  getScanJob,
  getPriorCallForPair,
  recordPriorOutcome,
} from "@/lib/scan.functions";
import { openTopUpSheet } from "@/lib/topup-sheet";
import { prepareChartImage } from "@/lib/image-prep";
import { latestEntryLine } from "@/lib/latest-entry";
import { binaryClock, hasOtcFlag, pendingValidUntil } from "@/lib/scan-timers";
import { BinaryClockCard, CheckBackCard, OtcFeedBanner, PendingValidUntilCard } from "@/components/ScanTimingCards";
import {
  evaluateCheckBackEligibility,
  evaluateSetupExpiryEligibility,
  parseCheckBackReminder,
  parseDynamicScanReminders,
  resolveAuthoritativeSetupExpiry,
} from "@/lib/dynamic-scan-reminders";
import { resolveScanReminderState, useScanReminderController } from "@/lib/scan-reminder-client";
import { getSavedScanForView } from "@/lib/scan-reminders.functions";
import {
  clearActiveScanJob,
  clearPendingScanRequest,
  formatScanErrorMessage,
  loadActiveScanJob,
  loadOrCreatePendingScanRequest,
  runQueuedScanLoop,
  saveActiveScanJob,
  savePendingScanRequest,
  type ScanPhase,
} from "@/lib/scan-lifecycle";
import {
  buildCustomerAccountAutomationSummary,
  cleanResultString,
  hasResultValue,
  reconcilePendingExpiryCopy,
  resolveActualStopDistance,
  resolveDisplayRewardRatio,
  resolveDisplayScore,
  resolveExecutionPresentationSummary,
  resolveRiskAssessmentText,
  resultNumber,
  resultRewardRatio,
  resultValue,
  sanitizeAdvisoryCopy,
  sanitizeMisleadingStopFloorCopy,
  sanitizeSafetyUserMessage,
  showPendingResult,
} from "@/lib/result-display";
import { uploadChartImage } from "@/lib/chart-storage";
import { DynamicScanFields } from "@/components/DynamicScanFields";
import {
  TRADE_TYPE_COSTS,
  isActionableBias,
  formatPartialWaitRefundBanner,
  MANAGEMENT_CONTINUATION_FEE,
  MANAGEMENT_SCAN_FEE,
  BINARY_MAX_INVEST_PCT,
  BINARY_RISK_NOTE,
  binaryExpiryLabel,
  normalizeBinaryExpiryLabel,
  RISK_PROFILES,
  type RiskProfile,
} from "@/lib/scan-shared";
import {
  buildRiskAcknowledgementSpec,
  hasMatchingRiskAcknowledgement,
  loadRiskAcknowledgement,
  saveRiskAcknowledgement,
} from "@/lib/scan-profile-context";
import { formatAccountMoney } from "@/lib/currency-support";
import {
  computeCombinedExposureMetrics,
  isOpenPositionAdvisoryResult,
  toPrefilledPositionDraft,
  type ChartPositionDetectionResult,
  type CombinedExposureMetrics,
} from "@/lib/open-position-detection";

export const Route = createFileRoute("/scan")({
  validateSearch: (search: Record<string, unknown>): {
    trade?: string;
    job?: string;
    onboarding?: string;
    sample?: string;
  } => ({
    trade: typeof search.trade === "string" && search.trade.trim() ? search.trade.trim() : undefined,
    job: typeof search.job === "string" && search.job.trim() ? search.job.trim() : undefined,
    onboarding: search.onboarding === "1" || search.onboarding === 1 ? "1" : undefined,
    sample: search.sample === "1" || search.sample === 1 ? "1" : undefined,
  }),
  head: () => ({
    meta: [
      { title: "AI Trade Review · NjikoTrade" },
      { name: "description", content: "Upload a chart and get an AI-graded trade review." },
      { property: "og:title", content: "AI Trade Review · NjikoTrade" },
      { property: "og:description", content: "Upload a chart and get an AI-graded trade review." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Scan,
});

const marketsSel = ["Forex", "Gold", "Crypto", "Stocks", "Indices", "Auto-Detect"];

const OUTCOME_CHOICES = ["Win", "Loss", "Breakeven", "Didn't take it"] as const;
type PriorOutcome = (typeof OUTCOME_CHOICES)[number];
const tradeTypes = [
  { k: "Single" as const, cost: 100 },
  { k: "Scalp" as const, cost: 60 },
  { k: "Swing" as const, cost: 140 },
  { k: "Position" as const, cost: 200 },
  { k: "Binary" as const, cost: 60 },
];

type AnalyzeResult = Awaited<ReturnType<typeof analyzeChart>>["result"];

type PosForm = {
  id: string;
  dir: "Buy" | "Sell";
  entry: string;
  sl: string;
  originalSl: string;
  tp: string;
  lot: string;
};

const emptyPos = (): PosForm => ({
  id: Math.random().toString(36).slice(2),
  dir: "Buy",
  entry: "",
  sl: "",
  originalSl: "",
  tp: "",
  lot: "",
});

function Scan() {
  const session = useSession();
  const { trade: urlTradeId, job: urlJobId, onboarding: urlOnboarding, sample: urlSample } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data: profile } = useMyProfile();
  const guidedOnboarding = useGuidedOnboarding();
  const [market, setMarket] = useState("Auto-Detect");
  const [type, setType] = useState<"Single" | "Scalp" | "Swing" | "Position" | "Binary">("Single");
  const [scanMode, setScanMode] = useState<"entry" | "management">("entry");
  const [requestContext, setRequestContext] = useState<"new_entry" | "additional_entry">("new_entry");
  const [positions, setPositions] = useState<PosForm[]>([emptyPos()]);
  const [currentPrice, setCurrentPrice] = useState("");
  const [pair, setPair] = useState("");
  const [timeframe, setTimeframe] = useState("H1");
  const [sessionCtx, setSessionCtx] = useState<"London" | "New York" | "Asian" | "Other">("London");
  const [strategy, setStrategy] = useState<"SMC" | "Price Action" | "Retail" | "Other">("SMC");
  const [riskProfile, setRiskProfile] = useState<RiskProfile>("Balanced");
  const [confirmHigherRisk, setConfirmHigherRisk] = useState(false);
  const savedRiskProfile = (profile as any)?.risk_profile as string | undefined;
  const scanRiskAckSpec = buildRiskAcknowledgementSpec({
    accountType: (profile as any)?.account_type,
    riskPerTradePct: (profile as any)?.risk_per_trade_pct,
    riskProfile,
  });
  const scanRiskAlreadyAcknowledged =
    type === "Binary" ||
    !scanRiskAckSpec.required ||
    hasMatchingRiskAcknowledgement(loadRiskAcknowledgement(session?.user?.id), scanRiskAckSpec);
  // Seed from the saved Trading Profile setting; the pills stay a per-scan override.
  useEffect(() => {
    if (savedRiskProfile && (RISK_PROFILES as readonly string[]).includes(savedRiskProfile)) {
      setRiskProfile(savedRiskProfile as RiskProfile);
    }
  }, [savedRiskProfile]);
  useEffect(() => {
    if (type === "Binary" || !scanRiskAckSpec.required) {
      setConfirmHigherRisk(false);
      return;
    }
    setConfirmHigherRisk(
      hasMatchingRiskAcknowledgement(loadRiskAcknowledgement(session?.user?.id), scanRiskAckSpec),
    );
  }, [session?.user?.id, type, scanRiskAckSpec.fingerprint, scanRiskAckSpec.required]);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState(false);
  const [binaryTimer, setBinaryTimer] = useState<string | null>(null);
  const [platform, setPlatform] = useState<string | null>(null);
  const [chartPositionDetection, setChartPositionDetection] = useState<ChartPositionDetectionResult | null>(null);
  const [chartPositionDetectionToken, setChartPositionDetectionToken] = useState<string | null>(null);
  const latestDetectionRef = useRef<{
    detection: ChartPositionDetectionResult | null;
    token: string | null;
  }>({ detection: null, token: null });
  const detectSeqRef = useRef(0);
  const detectPromiseRef = useRef<Promise<void> | null>(null);
  const [manualPosExpanded, setManualPosExpanded] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [lotInput, setLotInput] = useState<string>("");
  const [fileData, setFileData] = useState<{ base64: string; mime: string; name: string; size: number } | null>(null);
  const uploadRef = useRef<Promise<string | null> | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    id: string;
    scanJobId?: string | null;
    data: AnalyzeResult;
    scannedAt?: string;
  } | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const [tipDismissed, setTipDismissed] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const uploadSectionRef = useRef<HTMLDivElement>(null);
  const analyzeFn = useServerFn(analyzeChart);
  const detectFn = useServerFn(detectChartMeta);
  const enqueueFn = useServerFn(enqueueScan);
  const runJobFn = useServerFn(runScanJob);
  const jobStatusFn = useServerFn(getScanJob);
  const savedScanFn = useServerFn(getSavedScanForView);
  const contCheckFn = useServerFn(checkManagementContinuationEligibility);
  const [continuationOffer, setContinuationOffer] = useState<{
    eligible: boolean;
    fee: number;
    creditApplied: number;
    combinedTotalFee: number;
    expiresAt: string | null;
  } | null>(null);
  const dismissedUrlTradeRef = useRef<string | null>(null);
  const [queued, setQueued] = useState(false);
  const [scanPhase, setScanPhase] = useState<ScanPhase>("analyzing");
  const [resumingJob, setResumingJob] = useState(false);
  const resumeAttemptedRef = useRef<string | null>(null);
  const pendingClientRequestIdRef = useRef<string | null>(null);
  const [recoveredNotice, setRecoveredNotice] = useState(false);
  const priorCallFn = useServerFn(getPriorCallForPair);
  const recordOutcomeFn = useServerFn(recordPriorOutcome);
  const [outcomeAsk, setOutcomeAsk] = useState<{ trade_id: string; pair: string } | null>(null);
  const outcomeCheckedFor = useRef<string | null>(null);
  const priorOutcomeRef = useRef<PriorOutcome | null>(null);

  const isManagement = scanMode === "management";
  const isAdditionalEntry = !isManagement && type !== "Binary" && requestContext === "additional_entry";
  const trial = useFreeTrial();
  const freeScans = trial.remaining;
  const isFreeScan = trial.active;
  const cost = isManagement
    ? continuationOffer?.eligible
      ? continuationOffer.fee
      : MANAGEMENT_SCAN_FEE
    : TRADE_TYPE_COSTS[type];
  const subActive = !!(profile as any)?.subscription_expires_at && new Date((profile as any).subscription_expires_at) > new Date();
  const credits = (profile?.credits ?? 0) + (subActive ? Number((profile as any)?.subscription_credits ?? 0) : 0);
  const entitlement = evaluateScanEntitlement(profile, cost);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [onboardingCheckError, setOnboardingCheckError] = useState(false);
  const [retryingEligibility, setRetryingEligibility] = useState(false);
  const qc = useQueryClient();
  const lotMode: "manual" | "automatic" =
    profile?.lot_sizing_mode === "automatic" ? "automatic" : "manual";

  useEffect(() => {
    if (!session || !profile || profile.signup_bonus_claimed) {
      setOnboardingCheckError(false);
      return;
    }
    let cancelled = false;
    setOnboardingCheckError(false);
    void ensureOnboardingAllowance(profile.id, qc).catch(() => {
      if (!cancelled) setOnboardingCheckError(true);
    });
    return () => {
      cancelled = true;
    };
  }, [session, profile, qc]);

  const retryEligibilityCheck = async () => {
    if (!profile || retryingEligibility) return;
    setRetryingEligibility(true);
    setOnboardingCheckError(false);
    try {
      await ensureOnboardingAllowance(profile.id, qc);
    } catch {
      setOnboardingCheckError(true);
    } finally {
      setRetryingEligibility(false);
    }
  };

  useEffect(() => {
    setContinuationOffer(null);
    if (!isManagement || isFreeScan || !session || !fileData || !pair.trim() || !timeframe) {
      return;
    }
    let cancelled = false;
    const timerIds: number[] = [];
    void (async () => {
      try {
        const imagePath = uploadRef.current ? ((await uploadRef.current.catch(() => null)) ?? null) : null;
        if (cancelled) return;
        const res = await contCheckFn({
          data: {
            pair: pair.trim().toUpperCase(),
            timeframe,
            ...(imagePath ? { image_path: imagePath } : { image_base64: fileData.base64 }),
          },
        });
        if (cancelled) return;
        if (res?.eligible) {
          setContinuationOffer({
            eligible: true,
            fee: Number(res.fee ?? MANAGEMENT_CONTINUATION_FEE),
            creditApplied: Number(res.credit_applied ?? MANAGEMENT_SCAN_FEE - MANAGEMENT_CONTINUATION_FEE),
            combinedTotalFee: Number(res.combined_total_fee ?? MANAGEMENT_SCAN_FEE),
            expiresAt: res.expires_at ?? null,
          });
          if (res.expires_at) {
            const msRemaining = new Date(res.expires_at).getTime() - Date.now();
            if (msRemaining > 0 && msRemaining < 31 * 60_000) {
              const id = window.setTimeout(() => {
                if (!cancelled) setContinuationOffer(null);
              }, msRemaining + 500);
              timerIds.push(id);
            }
          }
        } else {
          setContinuationOffer(null);
        }
      } catch {
        if (!cancelled) setContinuationOffer(null);
      }
    })();
    return () => {
      cancelled = true;
      for (const id of timerIds) window.clearTimeout(id);
    };
  }, [isManagement, isFreeScan, session?.user?.id, fileData, pair, timeframe, contCheckFn]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setTipDismissed(window.localStorage.getItem("njiko_scan_tip_dismissed") === "1");
  }, []);

  // Restore a saved scan when reloading /scan?trade=...&job=... or opening from Active Watches.
  useEffect(() => {
    if (!urlTradeId) {
      dismissedUrlTradeRef.current = null;
      return;
    }
    if (!session || dismissedUrlTradeRef.current === urlTradeId) return;
    if (
      result &&
      result.id === urlTradeId &&
      (urlJobId ?? null) === (result.scanJobId ?? null)
    ) {
      return;
    }
    let cancelled = false;
    void savedScanFn({
      data: { trade_id: urlTradeId, scan_job_id: urlJobId ?? null },
    })
      .then((saved) => {
        if (cancelled || !saved) return;
        setPair(saved.pair);
        if (saved.timeframe) setTimeframe(saved.timeframe);
        if (
          saved.trade_type === "Single" ||
          saved.trade_type === "Scalp" ||
          saved.trade_type === "Swing" ||
          saved.trade_type === "Position" ||
          saved.trade_type === "Binary"
        ) {
          setType(saved.trade_type);
        }
        setScanMode(saved.scan_mode === "management" ? "management" : "entry");
        setRequestContext(
          (saved.result as any)?.request_context === "additional_entry"
            ? "additional_entry"
            : "new_entry",
        );
        setChartPositionDetection(null);
        setChartPositionDetectionToken(null);
        latestDetectionRef.current = { detection: null, token: null };
        setPositions([emptyPos()]);
        setCurrentPrice("");
        setManualPosExpanded(false);
        setResult({
          id: saved.trade_id,
          scanJobId: saved.scan_job_id ?? null,
          data: saved.result as AnalyzeResult,
          scannedAt: saved.scanned_at ?? undefined,
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [session, urlTradeId, urlJobId, result, savedScanFn]);

  // Open Sample Scan only when explicitly requested via ?sample=1 or user CTA — never hijack chart upload.
  useEffect(() => {
    if (urlSample === "1" && !urlTradeId && !urlJobId) {
      setDemoOpen(true);
      track("demo_scan", { source: "url_sample" });
    }
  }, [urlSample, urlTradeId, urlJobId]);

  useEffect(() => {
    if (!session?.user?.id || !guidedOnboarding.visible) return;
    trackOnce(session.user.id, "scan_page_reached", "v1", {
      from_onboarding: urlOnboarding === "1",
      entitlement_kind: guidedOnboarding.state.entitlementKind,
    });
  }, [session?.user?.id, guidedOnboarding.visible, guidedOnboarding.state.entitlementKind, urlOnboarding]);

  // Binary account / instrument users land straight on the Binary trade type,
  // and switching back to Personal/Prop firm clears a leftover Binary default.
  useEffect(() => {
    if (!profile) return;
    if (profile.account_type === "binary" || (profile as any)?.instrument_type === "Binary") {
      setType("Binary");
    } else {
      setType((prev) => (prev === "Binary" ? "Single" : prev));
    }
  }, [profile, profile?.account_type, (profile as any)?.instrument_type]);

  const closeDemo = async () => {
    setDemoOpen(false);
    try {
      await supabase.rpc("mark_demo_scan_seen");
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
    } catch {
      /* non-blocking */
    }
  };

  // Onboarding 3 free scans & paid entitlements are enforced server-side.

  const analyze = useMutation({
    mutationFn: async () => {
      if (!fileData) throw new Error("Please choose a chart screenshot first");
      if (!pair.trim()) throw new Error("Enter the pair (e.g. EURUSD)");
      // Wait briefly if chart position detection is nearly done so the server
      // immediately receives the signed pre-scan detection without blocking long.
      if (detectPromiseRef.current && !latestDetectionRef.current.token) {
        await Promise.race([
          detectPromiseRef.current.catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, 1500)),
        ]);
      }
      const userLot = lotMode === "manual" && lotInput ? Number(lotInput) : undefined;
      const openPositions =
        isManagement || isAdditionalEntry
          ? positions
              .map((p) => ({ p, entryNum: Number(p.entry) }))
              .filter(({ entryNum }) => Number.isFinite(entryNum) && entryNum > 0)
              .map(({ p, entryNum }) => ({
                direction: p.dir,
                entry: entryNum,
                sl: p.sl ? Number(p.sl) : null,
                original_sl: p.originalSl ? Number(p.originalSl) : null,
                tp: p.tp ? Number(p.tp) : null,
                lot_size: p.lot ? Number(p.lot) : null,
              }))
          : [];
      const effectiveRequestContext = isManagement
        ? ("manage_positions" as const)
        : isAdditionalEntry
          ? ("additional_entry" as const)
          : ("new_entry" as const);
      const imagePath = (await uploadRef.current) ?? null;
      const common = {
        image_mime: fileData.mime,
        market: market === "Auto-Detect" ? "Auto-Detect" : market,
        pair: pair.trim().toUpperCase(),
        timeframe,
        trade_type: type,
        scan_mode: scanMode,
        request_context: effectiveRequestContext,
        chart_position_detection: latestDetectionRef.current.detection,
        chart_position_detection_token: latestDetectionRef.current.token,
        binary_timer: type === "Binary" ? binaryTimer : null,
        platform,
        session_context: sessionCtx,
        strategy,
        risk_profile: riskProfile,
        confirm_higher_risk: confirmHigherRisk,
        open_positions: openPositions,
        open_position: openPositions[0] ?? null,
        current_price:
          isManagement && currentPrice && Number(currentPrice) > 0 ? Number(currentPrice) : null,
        prior_trade_outcome: priorOutcomeRef.current,
        pay_with: "credits" as const,
        ...(isFreeScan ? {} : { expected_cost: cost }),
        ...(userLot && userLot > 0 ? { user_lot_size: userLot } : {}),
      };
      const inputSignature = [
        common.market,
        common.pair,
        common.timeframe,
        common.trade_type,
        common.scan_mode,
        common.request_context,
        common.binary_timer ?? "",
        isFreeScan ? "free" : String(cost),
        imagePath ?? "",
        fileData.base64.slice(0, 64),
        String(fileData.base64.length),
      ].join("|");
      const pendingReq = loadOrCreatePendingScanRequest(inputSignature);
      const clientRequestId = pendingReq.clientRequestId;
      pendingClientRequestIdRef.current = clientRequestId;

      // No stored chart (upload failed) → run inline as a fallback with direct idempotency key.
      if (!imagePath) {
        try {
          const inlineRes = await analyzeFn({
            data: { ...common, image_base64: fileData.base64, image_path: null, client_request_id: clientRequestId },
          });
          clearPendingScanRequest(clientRequestId);
          pendingClientRequestIdRef.current = null;
          return { ...inlineRes, scan_job_id: null as string | null };
        } catch (err) {
          clearPendingScanRequest(clientRequestId);
          pendingClientRequestIdRef.current = null;
          throw err;
        }
      }

      // Queued path: grading runs behind a concurrency limit, and the result
      // survives a dropped connection because it's persisted on the job row.
      setScanPhase("submitting");
      let job_id: string;
      try {
        const queued = await enqueueFn({
          data: { ...common, image_path: imagePath, client_request_id: clientRequestId },
        });
        job_id = queued.job_id;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "";
        if (errMsg.includes("idempotency_key_input_mismatch") || !/fetch|network|timeout|abort/i.test(errMsg)) {
          clearPendingScanRequest(clientRequestId);
          pendingClientRequestIdRef.current = null;
        }
        throw err;
      }
      savePendingScanRequest({ ...pendingReq, jobId: job_id, savedAt: Date.now() });
      saveActiveScanJob({
        jobId: job_id,
        pair: common.pair,
        timeframe: common.timeframe,
        tradeType: common.trade_type,
        scanMode: common.scan_mode === "management" ? "management" : "entry",
      });

      try {
        const res = await runQueuedScanLoop({
          jobId: job_id,
          runJob: (id) => runJobFn({ data: { job_id: id } }),
          getJobStatus: (id) => jobStatusFn({ data: { job_id: id } }),
          onPhaseChange: (phase) => {
            setScanPhase(phase);
            setQueued(phase === "queued");
          },
          onChartUnavailable: async () => {
            const inlineRes = await analyzeFn({
              data: {
                ...common,
                image_base64: fileData.base64,
                image_path: null,
                client_request_id: `${clientRequestId}:direct`,
              },
            });
            return { ...inlineRes, scan_job_id: null as string | null };
          },
        });
        setQueued(false);
        clearActiveScanJob(job_id);
        clearPendingScanRequest(clientRequestId);
        pendingClientRequestIdRef.current = null;
        return {
          trade_id: res.trade_id,
          scan_job_id: res.scan_job_id,
          result: res.result as AnalyzeResult,
          scanned_at: res.scanned_at,
          recovered: Boolean(res.recovered),
        };
      } catch (err) {
        setQueued(false);
        const msg = err instanceof Error ? err.message : "";
        if (!msg.includes("connection_interrupted") && !msg.includes("timeout")) {
          clearActiveScanJob(job_id);
          clearPendingScanRequest(clientRequestId);
          pendingClientRequestIdRef.current = null;
        }
        throw err;
      }
    },
  });

  // One scan in flight at a time across pre-checks and submission.
  const scanInFlight = useRef(false);

  // Recover an in-flight or disconnected scan across page refreshes without charging again.
  useEffect(() => {
    if (!session || urlTradeId || result || analyze.isPending || scanInFlight.current) return;
    const stored = loadActiveScanJob();
    const targetJobId = urlJobId ?? stored?.jobId ?? null;
    if (!targetJobId || resumeAttemptedRef.current === targetJobId) return;
    resumeAttemptedRef.current = targetJobId;

    let cancelled = false;
    setResumingJob(true);
    setScanPhase("recovering");
    void runQueuedScanLoop({
      jobId: targetJobId,
      startInPolling: true,
      deadlineMs: 3 * 60_000,
      runJob: (id) => runJobFn({ data: { job_id: id } }),
      getJobStatus: (id) => jobStatusFn({ data: { job_id: id } }),
      onPhaseChange: (phase) => {
        if (cancelled) return;
        setScanPhase(phase);
        setQueued(phase === "queued");
      },
    })
      .then((res) => {
        if (cancelled) return;
        clearActiveScanJob(targetJobId);
        clearPendingScanRequest();
        pendingClientRequestIdRef.current = null;
        if (stored?.pair) setPair(stored.pair);
        if (stored?.timeframe) setTimeframe(stored.timeframe);
        setRecoveredNotice(true);
        setResult({
          id: res.trade_id,
          scanJobId: res.scan_job_id ?? targetJobId,
          data: res.result as AnalyzeResult,
          scannedAt: res.scanned_at,
        });
        void navigate({
          replace: true,
          search: { trade: res.trade_id, job: targetJobId },
        });
        qc.invalidateQueries({ queryKey: ["profile", "me"] });
      })
      .catch((e: any) => {
        if (cancelled) return;
        const msg = String(e?.message || "");
        if (!msg.includes("connection_interrupted")) {
          clearActiveScanJob(targetJobId);
          clearPendingScanRequest();
          pendingClientRequestIdRef.current = null;
        }
        if (msg.includes("continuation_price_changed")) {
          setContinuationOffer(null);
        }
        setError(
          formatScanErrorMessage(msg, cost, {
            refundConfirmed: e?.refundConfirmed,
            refundStatus: e?.refundStatus,
          }),
        );
        qc.invalidateQueries({ queryKey: ["profile", "me"] });
      })
      .finally(() => {
        if (!cancelled) {
          setResumingJob(false);
          setQueued(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [session, urlTradeId, urlJobId, result, analyze.isPending, runJobFn, jobStatusFn, navigate, qc, cost]);

  const runScan = async () => {
    const uid = session?.user?.id;
    const attemptingFirstScan = Boolean(uid && guidedOnboarding.state.needsOnboarding && !guidedOnboarding.state.completedFirstScan);
    if (attemptingFirstScan && uid) {
      trackOnce(uid, "first_scan_requested", "v1", {
        trade_type: type,
        free: isFreeScan,
      });
    }
    try {
      const res = await analyze.mutateAsync();
      const scanJobId = (res as { scan_job_id?: string | null }).scan_job_id ?? null;
      setRecoveredNotice(Boolean((res as { recovered?: boolean }).recovered));
      setResult({ id: res.trade_id, scanJobId, data: res.result, scannedAt: res.scanned_at });
      if (uid) {
        const usedNow = Number((res.result as any)?.free_scans_used ?? 0);
        if (attemptingFirstScan || usedNow === 1) {
          trackOnce(uid, "first_scan_completed", "v1", {
            trade_type: type,
            free: Boolean((res.result as any)?.free_scan),
          });
        }
        if (usedNow === 2) {
          trackOnce(uid, "onboarding_second_scan_completed", "v1", {
            trade_type: type,
            free: true,
          });
        } else if (usedNow >= 3 && Boolean((res.result as any)?.free_scan)) {
          trackOnce(uid, "onboarding_3_scans_completed", "v1", {
            trade_type: type,
            free: true,
          });
        }
        void qc.invalidateQueries({ queryKey: ["onboarding", "has-ai-scan", uid] });
      }
      void navigate({
        replace: true,
        search: {
          trade: res.trade_id,
          ...(scanJobId ? { job: scanJobId } : {}),
        },
      });
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
      qc.invalidateQueries({ queryKey: activeWatchesQueryKey });
    } catch (e: any) {
      const msg = String(e?.message || "");
      if (attemptingFirstScan) {
        track("first_scan_failed", {
          category: classifyScanFailureCategory(msg),
          trade_type: type,
          free: isFreeScan,
        });
      }
      if (msg.includes("continuation_price_changed")) {
        setContinuationOffer(null);
        clearActiveScanJob();
        clearPendingScanRequest();
        pendingClientRequestIdRef.current = null;
        setError(formatScanErrorMessage(msg, cost));
      } else if (msg.includes("subscription_required")) {
        setError(formatScanErrorMessage(msg, cost));
        setPaywallOpen(true);
      } else if (msg.includes("insufficient_credits")) {
        setError(formatScanErrorMessage(msg, cost));
        openTopUpSheet({ needed: cost, reason: `This scan costs ${cost} CR.` });
      } else {
        if (msg.includes("continuation_price_changed")) {
          setContinuationOffer(null);
        }
        setError(
          formatScanErrorMessage(msg, cost, {
            refundConfirmed: e?.refundConfirmed,
            refundStatus: e?.refundStatus,
          }),
        );
      }
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
    }
  };

  const onAnalyze = async () => {
    if (scanInFlight.current) return;
    scanInFlight.current = true;
    try {
    setError(null);
    if (!session) {
      setError("Please sign in to run a scan");
      return;
    }
    if (entitlement.pendingOnboardingCheck && profile) {
      setRetryingEligibility(true);
      setOnboardingCheckError(false);
      try {
        const granted = await ensureOnboardingAllowance(profile.id, qc);
        if (!granted) {
          const freshProfile = qc.getQueryData<typeof profile>(["profile", "me"]) ?? profile;
          const freshEnt = evaluateScanEntitlement(freshProfile, cost);
          if (!freshEnt.canScan) {
            setError(
              freshEnt.ineligibleForFreeScans
                ? "Starter trial already claimed on this device — subscribe to scan."
                : "Free scans unavailable — subscribe to continue scanning.",
            );
            setPaywallOpen(true);
            return;
          }
        }
      } catch {
        setOnboardingCheckError(true);
        setError("Could not check free-trial eligibility. Please try again.");
        return;
      } finally {
        setRetryingEligibility(false);
      }
    } else if (!entitlement.canScan) {
      if (Number((profile as any)?.purchased_credits ?? 0) > 0 || entitlement.hasActiveSubscription) {
        setError("Not enough credits — top up in Wallet");
        openTopUpSheet({ needed: cost, reason: `This scan costs ${cost} CR.` });
      } else {
        setError(
          trial.ineligible
            ? "Starter trial already claimed on this device — subscribe to scan."
            : "All 3 free scans used — subscribe to continue scanning.",
        );
        setPaywallOpen(true);
      }
      return;
    }
    // Re-scanning a pair we already gave a live/pending call on? Ask how that
    // one went first — the answer is fed to the AI as prior_trade_outcome.
    const key = pair.trim().toUpperCase();
    if (key && outcomeCheckedFor.current !== key) {
      outcomeCheckedFor.current = key;
      try {
        const prior = await priorCallFn({ data: { pair: key } });
        if (prior?.trade_id) {
          setOutcomeAsk({ trade_id: prior.trade_id as string, pair: (prior.pair as string) || key });
          return;
        }
      } catch {
        // Never block a scan because the follow-up lookup failed.
      }
    }
    await runScan();
    } finally {
      scanInFlight.current = false;
    }
  };

  const answerOutcome = async (outcome: PriorOutcome) => {
    if (scanInFlight.current) return;
    scanInFlight.current = true;
    try {
      const ask = outcomeAsk;
      setOutcomeAsk(null);
      priorOutcomeRef.current = outcome;
      if (ask) {
        try {
          await recordOutcomeFn({ data: { trade_id: ask.trade_id, outcome } });
        } catch {
          // Recording is best-effort; the scan still runs with the answer.
        }
      }
      await runScan();
    } finally {
      scanInFlight.current = false;
    }
  };

  const reset = () => {
    clearActiveScanJob();
    clearPendingScanRequest();
    pendingClientRequestIdRef.current = null;
    detectSeqRef.current += 1;
    detectPromiseRef.current = null;
    setRecoveredNotice(false);
    setScanMode("entry");
    setRequestContext("new_entry");
    setChartPositionDetection(null);
    setChartPositionDetectionToken(null);
    latestDetectionRef.current = { detection: null, token: null };
    setPositions([emptyPos()]);
    setCurrentPrice("");
    setManualPosExpanded(false);
    dismissedUrlTradeRef.current = urlTradeId ?? result?.id ?? null;
    setResult(null);
    void navigate({ replace: true, search: {} });
    setFileData(null);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(null);
    setError(null);
    setDetected(false);
    setShowManual(false);
  };

  const redirectToModeWithDetectedPosition = (
    target: "management" | "additional_entry",
    detectedPos?: any,
  ) => {
    clearActiveScanJob();
    clearPendingScanRequest();
    pendingClientRequestIdRef.current = null;
    setRecoveredNotice(false);
    setError(null);
    dismissedUrlTradeRef.current = urlTradeId ?? result?.id ?? null;
    const rawList = Array.isArray((result?.data as any)?.detected_positions) &&
      (result?.data as any).detected_positions.length > 0
        ? ((result?.data as any).detected_positions as any[])
        : detectedPos && typeof detectedPos === "object"
          ? [detectedPos]
          : [];
    setResult(null);
    void navigate({ replace: true, search: {} });
    const drafts = rawList
      .map((item) => toPrefilledPositionDraft(item))
      .filter((d) => Boolean(d.entry || d.sl || d.tp || d.lot));
    if (drafts.length > 0) {
      setPositions(
        drafts.map((draft) => ({
          ...emptyPos(),
          dir: draft.direction,
          entry: draft.entry,
          sl: draft.sl,
          tp: draft.tp,
          lot: draft.lot,
        })),
      );
    }
    if (target === "management") {
      setScanMode("management");
      setRequestContext("new_entry");
    } else {
      setScanMode("entry");
      setRequestContext("additional_entry");
    }
  };

  if (outcomeAsk) {
    return (
      <AppShell title="Quick follow-up" subtitle="Before we scan this pair again">
        <div className="mt-4 rounded-2xl border border-border/60 bg-card p-5">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-primary/15 text-primary">
            <Activity className="h-5 w-5" />
          </div>
          <h3 className="mt-3 text-base font-bold">
            What happened with your last {outcomeAsk.pair} call?
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Your answer is saved to your journal and passed to {AI_NAME} so this scan accounts for
            how the last one actually played out.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {OUTCOME_CHOICES.map((o) => (
              <button
                key={o}
                onClick={() => answerOutcome(o)}
                className="rounded-xl border border-border/60 bg-background px-3 py-3 text-sm font-semibold hover:border-primary hover:text-primary"
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      </AppShell>
    );
  }

  if (result) {
    const isMgmt = (result.data as any)?.mode === "trade_management";
    const isBinaryResult = (result.data as any)?.mode === "binary" || type === "Binary";
    return (
      <AppShell
        title={isMgmt ? "Trade management check" : isBinaryResult ? "Binary signal" : "Scan result"}
        subtitle={`${pair.toUpperCase()} · ${timeframe} · ${isMgmt ? "Open position" : type}`}
      >
        <button
          onClick={reset}
          className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to scan
        </button>
        {recoveredNotice && (
          <div className="mt-2 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-[11px] font-medium text-primary">
            Recovered your completed scan result — no extra charge.
          </div>
        )}
        {isMgmt ? (
          <ManagementResultView
            data={result.data as any}
            pair={pair.toUpperCase()}
            timeframe={timeframe}
            tradeId={result.id}
            scanJobId={result.scanJobId ?? null}
            scannedAt={result.scannedAt}
            userTimeZone={(profile as any)?.timezone ?? null}
            autoScanReminders={(profile as any)?.auto_scan_reminders !== false}
            hasPaidEntitlement={entitlement.hasPaidEntitlement}
            onUpgrade={() => setPaywallOpen(true)}
          />
        ) : isBinaryResult ? (
          <BinaryResultView
            tradeId={result.id}
            scanJobId={result.scanJobId ?? null}
            data={result.data as any}
            pair={pair.toUpperCase()}
            timeframe={timeframe}
            scannedAt={result.scannedAt}
            userTimeZone={(profile as any)?.timezone ?? null}
            autoScanReminders={(profile as any)?.auto_scan_reminders !== false}
            balance={Number(profile?.current_balance ?? profile?.account_size ?? 0)}
            accountCurrency={((profile as any)?.account_currency as string) || "USD"}
            hasPaidEntitlement={entitlement.hasPaidEntitlement}
            onUpgrade={() => setPaywallOpen(true)}
          />
        ) : (
        <ScanResultView
          tradeId={result.id}
          scanJobId={result.scanJobId ?? null}
          data={result.data}
          scannedAt={result.scannedAt}
          userTimeZone={(profile as any)?.timezone ?? null}
          autoScanReminders={(profile as any)?.auto_scan_reminders !== false}
          isPropFirm={profile?.account_type === "prop_firm"}
          pair={pair.toUpperCase()}
          timeframe={timeframe}
          hasPaidEntitlement={entitlement.hasPaidEntitlement}
          onUpgrade={() => setPaywallOpen(true)}
          onReviewInManagement={(dp) => redirectToModeWithDetectedPosition("management", dp)}
          canShowContinuationHint={Boolean(
            !isFreeScan &&
              fileData &&
              (result?.data as any)?.management_continuation_eligible &&
              (!(result?.data as any)?.management_continuation_expires_at ||
                Date.now() < new Date((result?.data as any).management_continuation_expires_at).getTime()),
          )}
          onCheckAdditionalEntry={(dp) => redirectToModeWithDetectedPosition("additional_entry", dp)}
        />
        )}
        <SubscriptionPaywallSheet
          open={paywallOpen}
          onOpenChange={setPaywallOpen}
          ineligible={trial.ineligible}
        />
      </AppShell>
    );
  }


  if (demoOpen) {
    return (
      <AppShell
        title="Sample scan"
        subtitle={`${SAMPLE_SCAN.pair} · ${SAMPLE_SCAN.timeframe} · ${SAMPLE_SCAN.trade_type}`}
      >
        <div className="mt-3 rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <div className="text-[10px] font-bold uppercase tracking-widest text-primary">
            Sample Scan — Historical Example
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            This is a pre-loaded, verified historical chart — not a live trade call. It costs 0
            credits and shows exactly what {AI_NAME} returns when a setup does qualify.
          </p>
          <img
            src={sampleChart}
            alt="Sample XAUUSD H1 chart used for the demo scan"
            width={1280}
            height={768}
            loading="lazy"
            className="mt-3 w-full rounded-xl"
          />
        </div>
        <ScanResultView
          tradeId="sample"
          data={SAMPLE_SCAN.result as unknown as AnalyzeResult}
          isPropFirm={false}
          pair={SAMPLE_SCAN.pair}
          timeframe={SAMPLE_SCAN.timeframe}
          sample
        />
        <Button variant="hero" size="lg" className="mt-4 w-full" onClick={closeDemo}>
          <Sparkles className="h-4 w-4" /> Now try it on your own chart
        </Button>
      </AppShell>
    );
  }

  return (
    <AppShell title="AI Trade Review Studio" subtitle={`Get any setup graded by ${AI_NAME}.`}>
      <GuidedFirstScanCard
        surface="scan"
        autoExpand={urlOnboarding === "1"}
        onFocusUpload={() => {
          uploadSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
          fileRef.current?.click();
        }}
        onOpenSample={() => {
          setDemoOpen(true);
          track("demo_scan", { source: "onboarding_card" });
        }}
        className="mt-4"
      />
      {trial.active && (
        <div className="mt-4 space-y-2.5">
          <div className="flex justify-center">
            <FreeTrialPill />
          </div>
          <FreeScanProgressBanner
            remaining={trial.remaining}
            used={trial.used}
            limit={trial.total}
          />
        </div>
      )}
      {entitlement.pendingOnboardingCheck && (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            {onboardingCheckError && !retryingEligibility ? (
              <span>Could not verify free-trial eligibility.</span>
            ) : (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Checking free-trial eligibility…</span>
              </>
            )}
          </div>
          {onboardingCheckError && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={retryEligibilityCheck}
              disabled={retryingEligibility}
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {entitlement.paywallRequired && (
        <SubscriptionPaywallCard
          className="mt-4"
          ineligible={trial.ineligible}
          headline={
            trial.ineligible
              ? "Starter trial already used on this device"
              : trial.used === 0
                ? "No free scans remaining"
                : "All 3 free scans used"
          }
          description={
            trial.ineligible
              ? "Free onboarding scans are limited to one eligible account per device. Subscribe or top up credits to scan."
              : trial.used === 0
                ? "This account has no remaining free onboarding scans. Choose a subscription plan or fund your wallet to scan."
                : "You have completed your 3 free onboarding scans. Choose a subscription plan or fund your wallet to unlock scan #4."
          }
        />
      )}
      {!tipDismissed && freeScans > 0 && (

        <div className="mt-4 flex items-start gap-2 rounded-2xl border border-border/60 bg-card p-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            For the clearest setups, scan during high-volume windows: 12:45–1:30 PM WAT or
            10:15–11:00 AM WAT. Also, look for pullbacks rather than charts where price has already
            moved a long way — entries chasing an extended move are far less likely to grade well.
          </p>
          <button
            onClick={() => {
              setTipDismissed(true);
              try {
                window.localStorage.setItem("njiko_scan_tip_dismissed", "1");
              } catch {
                /* ignore */
              }
            }}
            className="shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="Dismiss tip"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <ActiveWatches className="mt-4" limit={3} showEmpty={false} />

      <div className="mt-4">
        <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
          What are we checking?
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {[
            { k: "entry" as const, label: "New setup", sub: "Full 5-gate grade" },
            {
              k: "management" as const,
              label: "I'm already in a trade",
              sub:
                continuationOffer?.eligible && !isFreeScan
                  ? `${continuationOffer.fee} CR continuation`
                  : `Flat ${MANAGEMENT_SCAN_FEE} CR`,
            },
          ].map((m) => (
            <button
              key={m.k}
              onClick={() => {
                setScanMode(m.k);
                setRequestContext("new_entry");
              }}
              className={cn(
                "rounded-xl border p-3 text-left",
                scanMode === m.k ? "border-primary bg-primary/10" : "border-border/60 bg-card",
              )}
            >
              <div className="text-sm font-bold">{m.label}</div>
              <div className="mt-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                {m.sub}
              </div>
            </button>
          ))}
        </div>
        {!isManagement && type !== "Binary" && (
          <label className="mt-2.5 flex cursor-pointer items-start gap-2 rounded-xl border border-border/60 bg-card/70 p-2.5 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={requestContext === "additional_entry"}
              onChange={(e) => setRequestContext(e.target.checked ? "additional_entry" : "new_entry")}
              className="mt-0.5 shrink-0 accent-primary"
            />
            <span>
              Already holding an open position on this pair and explicitly checking for an{" "}
              <strong className="text-foreground">additional entry</strong>? Enable to include
              verified position exposure context.
            </span>
          </label>
        )}
      </div>

      {(isManagement || isAdditionalEntry) && (
        <div className="mt-4 rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            {isAdditionalEntry
              ? "Existing open position context (Additional Entry)"
              : chartPositionDetection?.status === "confirmed"
                ? "Auto-detected open positions"
                : "Your open positions"}
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            {isAdditionalEntry
              ? chartPositionDetection?.status === "confirmed"
                ? `Chart positions were detected automatically (${chartPositionDetection.positions.length}). Review or refine them below so ${AI_NAME} checks combined stacking and drawdown exposure.`
                : `Add or confirm your live position details below so ${AI_NAME} checks combined stacking and drawdown exposure alongside the new setup.`
              : chartPositionDetection?.status === "confirmed"
                ? `${AI_NAME} extracted ${chartPositionDetection.positions.length} open position(s) from your screenshot automatically. Expand below only if you need to adjust a number.`
                : `${AI_NAME} reads visible open positions off your chart automatically. You can also type or edit fields below if any label is cropped or obscured.`}
          </p>
          {isManagement && chartPositionDetection?.status === "confirmed" && chartPositionDetection.positions.length > 0 && (
            <div className="mt-2.5 space-y-1.5 rounded-xl border border-primary/35 bg-primary/5 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-widest text-primary">
                  Detected from screenshot
                </span>
                <button
                  type="button"
                  onClick={() => setManualPosExpanded((v) => !v)}
                  className="text-[11px] font-semibold text-primary underline underline-offset-2"
                >
                  {manualPosExpanded ? "Hide editor" : "Edit manually"}
                </button>
              </div>
              {chartPositionDetection.positions.map((dp, idx) => (
                <div key={idx} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-full border border-primary/40 bg-background px-2 py-0.5 font-semibold">
                      {dp.direction ?? "Position"}
                    </span>
                    {dp.lot_size != null && (
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 font-semibold">
                        {dp.lot_size} lots
                      </span>
                    )}
                    {dp.entry != null && (
                      <span
                        className={cn(
                          "rounded-full border bg-background px-2 py-0.5",
                          dp.numeric_verification?.uncertain_fields?.includes("entry")
                            ? "border-warning font-semibold text-warning"
                            : "border-border/60",
                        )}
                      >
                        Entry {dp.entry}
                        {dp.numeric_verification?.uncertain_fields?.includes("entry") ? " (?)" : ""}
                      </span>
                    )}
                    {dp.sl != null && (
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                        SL {dp.sl}
                      </span>
                    )}
                    {dp.tp != null && (
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                        TP {dp.tp}
                      </span>
                    )}
                    {dp.floating_pnl != null && (
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                        {dp.floating_pnl >= 0 ? "+" : ""}{dp.floating_pnl} {dp.floating_pnl_currency ?? "USD"}
                      </span>
                    )}
                  </div>
                  {dp.numeric_verification && dp.numeric_verification.status !== "verified" && dp.numeric_verification.message && (
                    <div
                      className={cn(
                        "rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug",
                        dp.numeric_verification.status === "inconsistent"
                          ? "border-warning/50 bg-warning/10 text-warning"
                          : "border-border/60 bg-background text-muted-foreground",
                      )}
                    >
                      {dp.numeric_verification.message}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {isManagement && (
          <div className="mt-3 rounded-xl border border-primary/40 bg-primary/5 p-3">
            <label className="text-[10px] font-bold uppercase tracking-widest text-primary">
              Current price on the chart
            </label>
            <input
              type="number"
              step="any"
              inputMode="decimal"
              value={currentPrice}
              onChange={(e) => setCurrentPrice(e.target.value)}
              placeholder="1.95903"
              className="mt-1 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Used to verify whether each position is actually in profit or loss before any
              breakeven / trail advice is given. Leave blank and {AI_NAME} will read it off the
              chart instead.
            </p>
          </div>
          )}
          {(!isManagement || manualPosExpanded || chartPositionDetection?.status !== "confirmed") && (
          <>
          <div className="mt-3 space-y-3">
            {positions.map((p, idx) => {
              const set = (patch: Partial<PosForm>) =>
                setPositions((prev) => prev.map((q) => (q.id === p.id ? { ...q, ...patch } : q)));
              return (
                <div key={p.id} className="rounded-xl border border-border/60 bg-background/60 p-3">
                  <div className="flex items-center gap-2">
                    <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                      Position {idx + 1}
                    </div>
                    {positions.length > 1 && (
                      <button
                        onClick={() => setPositions((prev) => prev.filter((q) => q.id !== p.id))}
                        className="ml-auto rounded-full border border-border/60 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <div className="col-span-2 flex gap-2">
                      {(["Buy", "Sell"] as const).map((d) => (
                        <button
                          key={d}
                          onClick={() => set({ dir: d })}
                          className={cn(
                            "flex-1 rounded-xl border py-2 text-sm font-semibold",
                            p.dir === d
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border/60 bg-background text-muted-foreground",
                          )}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                    {([
                      { label: "Entry price", k: "entry" as const, ph: "1.0850", fieldKey: "entry" as const },
                      { label: "Current SL", k: "sl" as const, ph: "1.0820", fieldKey: null },
                      { label: "Original SL (if moved)", k: "originalSl" as const, ph: "1.0800 (optional)", fieldKey: null },
                      { label: "Current TP", k: "tp" as const, ph: "1.0920", fieldKey: null },
                      { label: "Lot size", k: "lot" as const, ph: "0.10", fieldKey: "lot_size" as const },
                    ]).map((f) => {
                      const flaggedFields = chartPositionDetection?.positions?.[idx]?.numeric_verification?.uncertain_fields ?? [];
                      const isFlagged = Boolean(f.fieldKey && flaggedFields.includes(f.fieldKey));
                      return (
                      <div key={f.k}>
                        <label
                          className={cn(
                            "text-[10px] font-bold uppercase tracking-widest",
                            isFlagged ? "text-warning" : "text-muted-foreground",
                          )}
                        >
                          {f.label}{isFlagged ? " (Confirm)" : ""}
                        </label>
                        <input
                          type="number"
                          step="any"
                          inputMode="decimal"
                          value={p[f.k]}
                          onChange={(e) => set({ [f.k]: e.target.value } as Partial<PosForm>)}
                          placeholder={f.ph}
                          className={cn(
                            "mt-1 w-full rounded-xl border bg-background px-3 py-2 text-sm outline-none focus:border-primary",
                            isFlagged ? "border-warning/70" : "border-border/60",
                          )}
                        />
                      </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          {positions.length < 10 && (
            <button
              onClick={() => setPositions((prev) => [...prev, emptyPos()])}
              className="mt-3 w-full rounded-xl border border-dashed border-primary/50 py-2 text-xs font-bold uppercase tracking-widest text-primary"
            >
              + Add another position
            </button>
          )}
          </>
          )}
        </div>
      )}

      <div className="mt-4">
        <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Market</div>
        <div className="mt-2 flex flex-wrap gap-2">
          {marketsSel.map((m) => (
            <button
              key={m}
              onClick={() => setMarket(m)}
              className={cn(
                "rounded-full border px-3 py-1.5 text-xs font-semibold",
                market === m
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/60 bg-card text-muted-foreground",
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
          Quick context
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          Two taps — it sharpens how {AI_NAME} grades your chart.
        </p>
        <div className="mt-3">
          <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Session</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {(["London", "New York", "Asian", "Other"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setSessionCtx(s)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs font-semibold",
                  sessionCtx === s
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3">
          <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Strategy</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {(["SMC", "Price Action", "Retail", "Other"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setStrategy(s)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs font-semibold",
                  strategy === s
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3">
          <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
            Risk profile
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {RISK_PROFILES.map((r) => (
              <button
                key={r}
                onClick={() => {
                  setRiskProfile(r);
                }}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs font-semibold",
                  riskProfile === r
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {r}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Position sizing only (Safe 0.5x · Balanced 1x · Aggressive 1.5x of baseline risk:
            Personal uses Risk/trade %, Prop firm uses up to 0.5% baseline, halved if throttled) —
            never changes grade, confidence, or levels.
          </p>
          {(() => {
            if (type !== "Binary" && scanRiskAckSpec.required && scanRiskAckSpec.effectiveRiskPct != null) {
              if (scanRiskAlreadyAcknowledged && confirmHigherRisk) {
                return (
                  <p className="mt-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-2 text-[11px] text-muted-foreground">
                    Elevated effective risk{" "}
                    <strong className="text-foreground">
                      {Number(scanRiskAckSpec.effectiveRiskPct.toFixed(2))}%
                    </strong>{" "}
                    (above your {scanRiskAckSpec.riskPerTradePct}% baseline) acknowledged. You
                    won&apos;t be asked again unless your risk settings change.
                  </p>
                );
              }
              return (
                <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 p-2.5 text-[11px] text-warning">
                  <input
                    type="checkbox"
                    checked={confirmHigherRisk}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setConfirmHigherRisk(next);
                      if (next) {
                        saveRiskAcknowledgement(session?.user?.id, scanRiskAckSpec);
                      }
                    }}
                    className="mt-0.5 shrink-0 accent-primary"
                  />
                  <span>
                    Aggressive (1.5x) increases effective risk to{" "}
                    <strong>{Number(scanRiskAckSpec.effectiveRiskPct.toFixed(2))}%</strong>, above
                    your configured <strong>{scanRiskAckSpec.riskPerTradePct}%</strong> baseline.
                    Tick once to confirm and remember for this risk setting.
                  </span>
                </label>
              );
            }
            return null;
          })()}
        </div>
      </div>

      <div
        ref={uploadSectionRef}
        onClick={() => fileRef.current?.click()}
        className="mt-5 cursor-pointer rounded-2xl border border-dashed border-primary/40 bg-primary/5 p-6 text-center"
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            if (f.size > 8 * 1024 * 1024) {
              setError("Image too large (max 8MB)");
              return;
            }
            setError(null);
            setReading(true);
            try {
              // Read file bytes immediately — mobile browsers (esp. iOS Safari)
              // may invalidate the File reference if we defer reading until Analyze.
              // Downscale before upload — big phone/MT4 screenshots are the single
              // biggest contributor to slow detection + grading round-trips.
              const { base64, mime } = await prepareChartImage(f);
              setFileData({ base64, mime, name: f.name, size: f.size });
              if (session?.user?.id && !guidedOnboarding.state.completedFirstScan) {
                trackOnce(session.user.id, "chart_uploaded", String(f.name || "chart"), {
                  mime,
                });
              }
              // Persist the screenshot to storage in the background so the
              // graded trade keeps a durable, CDN-cacheable chart reference.
              uploadRef.current = session?.user.id
                ? uploadChartImage(session.user.id, base64, mime)
                : Promise.resolve(null);
              if (preview) URL.revokeObjectURL(preview);
              // Build preview from the base64 we already have, not from the
              // (possibly stale) File blob URL.
              setPreview(`data:${mime};base64,${base64}`);
              setReading(false);
              // Try to read pair + timeframe + open positions straight off the chart.
              const seq = ++detectSeqRef.current;
              setDetected(false);
              setShowManual(false);
              setChartPositionDetection(null);
              setChartPositionDetectionToken(null);
              latestDetectionRef.current = { detection: null, token: null };
              setRequestContext("new_entry");
              setPositions([emptyPos()]);
              setCurrentPrice("");
              setManualPosExpanded(false);
              setDetecting(true);
              // Detection runs in the background so the rest of the form is
              // usable (and Analyze can fire) without waiting on the vision pass.
              detectPromiseRef.current = (async () => {
                try {
                  const meta = await detectFn({ data: { image_base64: base64, image_mime: mime } });
                  if (detectSeqRef.current !== seq) return;
                  setBinaryTimer(meta?.binary_timer ?? null);
                  setPlatform(meta?.platform ?? null);
                  // Binary platform screenshots always grade as a Binary contract.
                  if (meta?.is_binary_platform) setType("Binary");
                  if (meta?.pair && meta?.timeframe && (meta.confidence ?? 0) >= 0.7) {
                    setPair(meta.pair);
                    setTimeframe(meta.timeframe);
                    setDetected(true);
                    if (meta.market && market === "Auto-Detect") setMarket(meta.market);
                  } else {
                    if (meta?.pair) setPair(meta.pair);
                    if (meta?.timeframe) setTimeframe(meta.timeframe);
                    setShowManual(true);
                  }
                  const posDet = (meta as any)?.position_detection as ChartPositionDetectionResult | undefined;
                  const posTok = typeof (meta as any)?.position_detection_token === "string"
                    ? ((meta as any).position_detection_token as string)
                    : null;
                  if (posDet) {
                    setChartPositionDetection(posDet);
                    setChartPositionDetectionToken(posTok);
                    latestDetectionRef.current = { detection: posDet, token: posTok };
                    if (posDet.status === "confirmed" && posDet.positions.length > 0) {
                      const drafts = posDet.positions.map((item) => toPrefilledPositionDraft(item));
                      setPositions(
                        drafts.map((draft) => ({
                          ...emptyPos(),
                          dir: draft.direction,
                          entry: draft.entry,
                          sl: draft.sl,
                          tp: draft.tp,
                          lot: draft.lot,
                        })),
                      );
                      const hasNumericIssue = posDet.positions.some(
                        (item) =>
                          item.numeric_verification?.status === "inconsistent" ||
                          item.numeric_verification?.status === "unverified_missing_fields",
                      );
                      if (hasNumericIssue) {
                        setManualPosExpanded(true);
                      }
                    }
                    if (
                      typeof posDet.current_price === "number" &&
                      Number.isFinite(posDet.current_price)
                    ) {
                      setCurrentPrice(String(posDet.current_price));
                    }
                  }
                } catch {
                  if (detectSeqRef.current !== seq) return;
                  setShowManual(true);
                } finally {
                  if (detectSeqRef.current === seq) {
                    setDetecting(false);
                  }
                }
              })();
            } catch (err: any) {
              setError("Couldn't read that image — please choose it again");
              setFileData(null);
              setShowManual(true);
            } finally {
              setReading(false);
              // Reset the input so re-selecting the same file still fires change
              if (fileRef.current) fileRef.current.value = "";
            }
          }}
        />
        {reading ? (
          <div className="flex flex-col items-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            Reading image…
          </div>
        ) : preview ? (
          <div className="relative">
            <img src={preview} alt="chart preview" className="mx-auto max-h-56 rounded-xl" />
            <button
              onClick={(e) => {
                e.stopPropagation();
                detectSeqRef.current += 1;
                detectPromiseRef.current = null;
                setChartPositionDetection(null);
                setChartPositionDetectionToken(null);
                latestDetectionRef.current = { detection: null, token: null };
                setRequestContext("new_entry");
                setPositions([emptyPos()]);
                setCurrentPrice("");
                setManualPosExpanded(false);
                setFileData(null);
                setPreview(null);
              }}
              className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full bg-background/80 text-muted-foreground"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="mt-2 text-[11px] text-muted-foreground">{fileData?.name}</div>
          </div>
        ) : (
          <>
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-primary/15 text-primary">
              <Upload className="h-5 w-5" />
            </div>
            <div className="mt-3 text-sm font-semibold">Drop chart screenshot or trade journal entry</div>
            <div className="mt-1 text-[11px] text-muted-foreground">PNG, JPG, WEBP · max 8MB</div>
            <Button variant="neon" size="sm" className="mt-4 rounded-full" type="button">
              Choose file
            </Button>
          </>
        )}
      </div>

      {detecting && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-border/60 bg-card px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading pair &amp; timeframe from the chart…
        </div>
      )}

      {!detecting && fileData && !isManagement && type !== "Binary" &&
        (chartPositionDetection?.status === "confirmed" || chartPositionDetection?.status === "suspected") && (
          <div className="mt-3 rounded-xl border border-warning/50 bg-warning/10 px-3 py-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {chartPositionDetection.status === "confirmed"
                ? `Open position detected on chart (${chartPositionDetection.positions.length})`
                : "Possible open position markers spotted on chart"}
            </div>
            {chartPositionDetection.positions.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                {chartPositionDetection.positions.map((dp, idx) => (
                  <div key={idx} className="space-y-1">
                    <span className="inline-block rounded-full border border-warning/40 bg-background px-2 py-0.5 font-semibold">
                      {[
                        dp.direction ?? "Position",
                        dp.lot_size != null ? `${dp.lot_size} lots` : null,
                        dp.entry != null ? `@ ${dp.entry}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {dp.numeric_verification && dp.numeric_verification.status !== "verified" && dp.numeric_verification.message && (
                      <div className="text-[11px] leading-snug text-warning">
                        {dp.numeric_verification.message}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              &quot;New setup&quot; grades the market but withholds conflicting live/pending orders while a position is open. Switch to &quot;I&apos;m already in a trade&quot; to manage it, or enable &quot;Additional entry&quot; above.
            </p>
          </div>
      )}

      {!detecting && fileData && detected && !showManual && (
        <div className="mt-3 flex items-center justify-between rounded-xl border border-primary/40 bg-primary/5 px-3 py-2">
          <div>
            <div className="text-sm font-bold">
              {pair} · {timeframe}
            </div>
            <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
              Detected from chart
            </div>
          </div>
          <button
            onClick={() => setShowManual(true)}
            className="rounded-full border border-border/60 px-3 py-1 text-[11px] font-semibold text-muted-foreground"
          >
            Change
          </button>
        </div>
      )}

      {!detecting && (showManual || (fileData && !detected)) && (
        <div className="mt-3">
          {!detected && fileData && (
            <div className="mb-2 text-[11px] text-red-400">
              Couldn&apos;t read the pair/timeframe off this chart — please enter them.
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Pair</label>
              <input
                value={pair}
                onChange={(e) => {
                  setPair(e.target.value);
                  setDetected(false);
                }}
                placeholder="EURUSD"
                className={cn(
                  "mt-1 w-full rounded-xl border bg-card px-3 py-2 text-sm outline-none focus:border-primary",
                  pair.trim() ? "border-border/60" : "border-red-500/60",
                )}
              />
            </div>
            <div>
              <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                Timeframe
              </label>
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="mt-1 w-full rounded-xl border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-primary"
              >
                {["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {!isManagement && (
      <div className="mt-5">
        <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Trade type</div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {tradeTypes.map((t) => (
            <button
              key={t.k}
              onClick={() => setType(t.k)}
              className={cn(
                "flex items-center justify-between rounded-xl border p-3 text-left",
                type === t.k ? "border-primary bg-primary/10" : "border-border/60 bg-card",
              )}
            >
              <div>
                <div className="text-sm font-bold">{t.k}</div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  {t.k === "Binary" ? "UP / DOWN call" : "Review"}
                </div>
              </div>
              <div className="flex items-center gap-1 text-xs font-bold text-primary">
                <Zap className="h-3.5 w-3.5" /> {t.cost}
              </div>
            </button>
          ))}
        </div>
        {type === "Binary" && (
          <p className="mt-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-[11px] leading-relaxed text-warning">
            Binary mode — for Quotex, IQ Option, Expert Option and Pocket Option. You&apos;ll get a
            UP / DOWN call with an expiry time and stake guidance instead of entry, stop loss and
            take profit. {BINARY_RISK_NOTE}.
          </p>
        )}
      </div>
      )}

      {lotMode === "manual" && !isManagement && type !== "Binary" && (
        <div className="mt-4">
          <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Your lot size</label>
          <input
            type="number"
            step="0.01"
            inputMode="decimal"
            value={lotInput}
            onChange={(e) => setLotInput(e.target.value)}
            placeholder="0.10"
            className="mt-1 w-full rounded-xl border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-primary"
          />
          <div className="mt-1 text-[11px] text-muted-foreground">
            Manual mode — this is shown alongside the graded result, no calculation applied.
          </div>
        </div>
      )}

      {error && (
        <div className="mt-4 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {(analyze.isPending || resumingJob) && <ScanProgress queued={queued} phase={scanPhase} />}

      {entitlement.paywallRequired ? (
        <Button variant="hero" size="lg" className="mt-6 w-full" onClick={() => setPaywallOpen(true)}>
          <Crown className="h-4 w-4" />
          {trial.ineligible ? "Subscribe to unlock scanning" : "Free scans used — Subscribe to continue"}
        </Button>
      ) : (
      <Button
        variant="hero"
        size="lg"
        className="mt-6 w-full"
        onClick={onAnalyze}
        disabled={analyze.isPending || resumingJob || (entitlement.pendingOnboardingCheck && !onboardingCheckError)}
      >
        {analyze.isPending || resumingJob ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />{" "}
            {queued
              ? "Queued — waiting for a slot…"
              : resumingJob
                ? "Recovering scan…"
                : scanPhase === "reconnecting"
                  ? "Reconnecting…"
                  : "Analyzing…"}
          </>
        ) : entitlement.pendingOnboardingCheck ? (
          onboardingCheckError && !retryingEligibility ? (
            <>
              <Sparkles className="h-4 w-4" /> Check eligibility & analyze
            </>
          ) : (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Checking eligibility…
            </>
          )
        ) : (
          <>
            <Sparkles className="h-4 w-4" />{" "}
            {isManagement ? `Check my open trade with ${AI_NAME}` : `Analyze trade with ${AI_NAME}`} ·{" "}
            {isFreeScan ? `FREE (${freeScans} left)` : `${cost} CR`}
          </>
        )}
      </Button>
      )}
      {isManagement && !isFreeScan && continuationOffer?.eligible && (
        <div className="mt-2 rounded-xl border border-primary/35 bg-primary/10 px-3 py-2 text-[11px] font-medium text-primary">
          {continuationOffer.creditApplied} CR review fee from this chart&apos;s existing-position
          advisory applied — {continuationOffer.fee} CR continuation ({continuationOffer.combinedTotalFee} CR
          combined, valid within 30 minutes).
        </div>
      )}
      <SubscriptionPaywallSheet
        open={paywallOpen}
        onOpenChange={setPaywallOpen}
        ineligible={trial.ineligible}
      />


      <button
        onClick={() => {
          setDemoOpen(true);
          track("demo_scan", { source: "scan_page" });
        }}
        className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-border/60 bg-card py-2.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
      >
        <PlayCircle className="h-4 w-4" /> See how this works first — sample scan, 0 CR
      </button>

      <p className="mt-4 rounded-xl border border-border/60 bg-card/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
        {disclaimer}
      </p>
    </AppShell>
  );
}

function FreeScanResultSection({
  data,
  hasPaidEntitlement,
  onUpgrade,
}: {
  data: any;
  hasPaidEntitlement?: boolean;
  onUpgrade?: () => void;
}) {
  if (!data?.free_scan) return null;
  const remaining = Number(data.free_scans_remaining ?? 0);
  const used = data.free_scans_used != null ? Number(data.free_scans_used) : undefined;
  const limit = data.free_scans_limit != null ? Number(data.free_scans_limit) : 3;
  return (
    <div className="space-y-3">
      <FreeScanProgressBanner
        remaining={remaining}
        used={used}
        limit={limit}
        onUpgrade={!hasPaidEntitlement ? onUpgrade : undefined}
      />
      {remaining <= 0 && !hasPaidEntitlement && (
        <SubscriptionPaywallCard
          headline="Subscribe to unlock your next scan"
          description="You've completed all 3 free onboarding scans. Choose a subscription plan below or buy credits in Wallet to keep scanning."
        />
      )}
    </div>
  );
}

export function ScanResultView({
  tradeId,
  scanJobId = null,
  data,
  isPropFirm,
  pair,
  timeframe,
  sample = false,
  scannedAt,
  userTimeZone = null,
  autoScanReminders = true,
  hasPaidEntitlement = false,
  onUpgrade,
  onReviewInManagement,
  canShowContinuationHint = false,
  onCheckAdditionalEntry,
}: {
  tradeId: string;
  scanJobId?: string | null;
  data: AnalyzeResult;
  isPropFirm: boolean;
  pair: string;
  timeframe?: string | null;
  sample?: boolean;
  scannedAt?: string;
  userTimeZone?: string | null;
  autoScanReminders?: boolean;
  hasPaidEntitlement?: boolean;
  onUpgrade?: () => void;
  onReviewInManagement?: (detected?: any) => void;
  canShowContinuationHint?: boolean;
  onCheckAdditionalEntry?: (detected?: any) => void;
}) {
  const [gatesOpen, setGatesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [unlockCost, setUnlockCost] = useState(50);
  const [shared, setShared] = useState(false);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const shareFn = useServerFn(shareTradeToFeed);
  const share = useMutation({
    mutationFn: () => shareFn({ data: { trade_id: tradeId, unlock_cost: unlockCost } }),
    onSuccess: () => {
      setShared(true);
      setShareOpen(false);
    },
    onError: (e: any) => setShareErr(e?.message || "Failed to share"),
  });

  const score = resolveDisplayScore(data);
  const gates = data?.gates || {};
  // Only real gate rows count — v24 nests a numeric `gates_passed` inside the
  // gates object, which used to be counted as an extra (always-failing) gate.
  const gateEntries = Object.entries(gates).filter(
    ([, v]) => v && typeof v === "object" && !Array.isArray(v),
  ) as [string, any][];
  const gatesTotal =
    gateEntries.length ||
    (typeof (data as any)?.gates_total === "number" ? (data as any).gates_total : 5);
  const gatesPassedComputed = gateEntries.filter(
    ([, v]) => (v as any)?.pass === true || (v as any)?.passed === true,
  ).length;
  const gatesPassed = gateEntries.length
    ? gatesPassedComputed
    : typeof data?.gates_passed === "number"
      ? data.gates_passed
      : null;
  const zoneLow = resultNumber(data?.entry_zone_low) ?? NaN;
  const zoneHigh = resultNumber(data?.entry_zone_high) ?? NaN;
  const hasZone = Number.isFinite(zoneLow) || Number.isFinite(zoneHigh);
  const tps = [
    { k: "TP1", label: "conservative", v: Number((data as any)?.tp1) },
    { k: "TP2", label: "primary", v: Number((data as any)?.tp2) },
    { k: "TP3", label: "extended", v: Number((data as any)?.tp3) },
  ].filter((t) => Number.isFinite(t.v) && t.v > 0);
  const counter = (data as any)?.counter_trade as
    | { explanation?: string | null; entry?: number | null; stop_loss?: number | null; take_profit?: number | null }
    | null
    | undefined;
  const hasCounter =
    !!counter &&
    ((counter.entry != null && Number.isFinite(Number(counter.entry))) ||
      (typeof counter.explanation === "string" && counter.explanation.trim().length > 0));
  const aiSummary =
    typeof (data as any)?.ai_summary === "string" && (data as any).ai_summary.trim()
      ? ((data as any).ai_summary as string).trim()
      : null;
  const reasoningBlocks = [
    { icon: "📊", label: "Signal reasoning", v: (data as any)?.signal_reasoning },
    { icon: "🌍", label: "Market context", v: (data as any)?.market_context },
    { icon: "🕯️", label: "Candlestick patterns", v: (data as any)?.candlestick_patterns },
  ].filter((b) => typeof b.v === "string" && b.v.trim());
  const actionable =
    isActionableBias(data?.trade_bias) &&
    typeof data?.entry === "number" &&
    typeof data?.stop_loss === "number" &&
    typeof data?.take_profit === "number";
  const refundBanner = formatPartialWaitRefundBanner(data as any);
  const isWait = !isActionableBias(data?.trade_bias);
  const openPosAdvisory = !sample && isOpenPositionAdvisoryResult(data as any);
  const detectedPos =
    (data as any)?.detected_position && typeof (data as any).detected_position === "object"
      ? ((data as any).detected_position as Record<string, any>)
      : null;
  const detectedPositionsList: Record<string, any>[] =
    Array.isArray((data as any)?.detected_positions) && (data as any).detected_positions.length > 0
      ? ((data as any).detected_positions as Record<string, any>[])
      : detectedPos && (detectedPos.status === "confirmed" || detectedPos.status === "suspected")
        ? [detectedPos]
        : [];
  const marketOpp =
    (data as any)?.market_opportunity && typeof (data as any).market_opportunity === "object"
      ? ((data as any).market_opportunity as Record<string, any>)
      : null;
  const chartDetectionStatus = (data as any)?.chart_detection_status as
    | "confirmed"
    | "suspected"
    | "none"
    | "unknown"
    | undefined;
  const executionStatus = String((data as any)?.execution_status ?? "");
  const additionalEntryContext =
    (data as any)?.additional_entry_context &&
    typeof (data as any).additional_entry_context === "object"
      ? ((data as any).additional_entry_context as Record<string, any>)
      : null;
  const noEntryReason = sanitizeAdvisoryCopy(
    sanitizeSafetyUserMessage((data as any)?.no_entry_reason),
  );
  const sanitizedDetectedAdvisory = sanitizeAdvisoryCopy(detectedPos?.advisory_message);
  const oppBias = cleanResultString(marketOpp?.bias);
  const oppOrderType = cleanResultString(marketOpp?.order_type);
  const oppAlignment = cleanResultString(marketOpp?.alignment);
  const oppExplanation = sanitizeAdvisoryCopy(cleanResultString(marketOpp?.alignment_explanation));
  const pendingType = showPendingResult(data?.trade_bias) &&
    typeof data?.pending_order_type === "string" && hasResultValue(data.pending_order_type)
      ? data.pending_order_type.trim() : null;
  const hasLevels = [data?.entry, data?.stop_loss, data?.take_profit,
    data?.entry_zone_low, data?.entry_zone_high, data?.tp1, data?.tp2, data?.tp3].some(hasResultValue);
  const hasPendingLevels = !!pendingType && [data?.pending_entry, data?.pending_stop_loss,
    data?.pending_take_profit, data?.pending_lot_size].some(hasResultValue);
  const hasLiveLevels = !pendingType && hasLevels;
  const latestEntry = sample ? null : latestEntryLine({ bias: data.trade_bias, pending: !!pendingType,
    scannedAt, entry: data.entry, stop: data.stop_loss, tp2: data.tp2 ?? data.take_profit });
  const isSafetyHold = typeof data?.invalidation_reason === "string" && data.invalidation_reason.startsWith("Safety check:");
  const sanitizedInvalidationReason = sanitizeSafetyUserMessage(data?.invalidation_reason);
  const effectivePair = cleanResultString((data as any)?.detected_pair) ?? pair;
  // Code-computed clocks (never AI text): detected timeframe wins over the selected one.
  const detectedTf = (data as any)?.detected_timeframe ?? timeframe;
  const [pendingExpired, setPendingExpired] = useState(false);
  const pendingUntil = !sample && pendingType && scannedAt
    ? pendingValidUntil({ scannedAt, timeframe: detectedTf, orderType: pendingType })
    : null;
  const stopDistanceInfo = resolveActualStopDistance({
    pair: effectivePair,
    entry: data?.entry,
    stopLoss: data?.stop_loss,
    entryZoneLow: data?.entry_zone_low,
    entryZoneHigh: data?.entry_zone_high,
    pendingType,
    pendingEntry: (data as any)?.pending_entry,
    pendingStopLoss: (data as any)?.pending_stop_loss,
  });
  const sanitizedReasoningBlocks = reasoningBlocks.map((b) => ({
    ...b,
    v: sanitizeMisleadingStopFloorCopy(b.v, stopDistanceInfo) ?? String(b.v),
  }));
  const riskAssessment = sanitizeMisleadingStopFloorCopy(
    resolveRiskAssessmentText(data?.risk_assessment),
    stopDistanceInfo,
  );
  const reconciledPendingNote = reconcilePendingExpiryCopy(
    sanitizeMisleadingStopFloorCopy((data as any)?.pending_note, stopDistanceInfo),
    {
      timeframe: detectedTf,
      orderType: pendingType,
      scannedAt,
      validUntil: pendingUntil,
    },
  );
  const sanitizedOverallRationale = sanitizeMisleadingStopFloorCopy(
    data?.overall_rationale,
    stopDistanceInfo,
  );
  const sanitizedConditionalEntry = sanitizeAdvisoryCopy(
    sanitizeMisleadingStopFloorCopy((data as any)?.conditional_entry, stopDistanceInfo),
  );
  const sanitizedPropFirmNotes = sanitizeMisleadingStopFloorCopy(
    data?.prop_firm_notes,
    stopDistanceInfo,
  );
  const sanitizedWhatWouldFlip = sanitizeMisleadingStopFloorCopy(
    (data as any)?.what_would_flip_it,
    stopDistanceInfo,
  );
  const execPresentation = resolveExecutionPresentationSummary(data as any, {
    openPosAdvisory,
    actionable,
    hasPending: Boolean(hasPendingLevels && pendingType),
  });
  const session = useSession();
  const riskBreakdown = ((data as any)?.risk_breakdown ?? null) as Record<string, any> | null;
  const accountSummary = buildCustomerAccountAutomationSummary(data as any);
  const combinedExposure: CombinedExposureMetrics | null = (() => {
    if (!additionalEntryContext) return null;
    const savedCombined = additionalEntryContext.combined_exposure as
      | CombinedExposureMetrics
      | null
      | undefined;
    if (savedCombined && typeof savedCombined === "object" && "contract_spec_source" in savedCombined) {
      return savedCombined;
    }
    if (!detectedPositionsList.length && !detectedPos) return null;
    const biasBlob = String(pendingType ?? oppBias ?? data?.trade_bias ?? "").toLowerCase();
    const propDir: "Buy" | "Sell" | null = /\b(?:sell|short|bear)\b/.test(biasBlob)
      ? "Sell"
      : /\b(?:buy|long|bull)\b/.test(biasBlob)
        ? "Buy"
        : null;
    const propEntry = hasPendingLevels
      ? resultNumber((data as any)?.pending_entry)
      : (resultNumber(data?.entry) ??
        (Number.isFinite(zoneLow) && Number.isFinite(zoneHigh) ? (zoneLow + zoneHigh) / 2 : null));
    const propSl = hasPendingLevels
      ? resultNumber((data as any)?.pending_stop_loss)
      : resultNumber(data?.stop_loss);
    const propLot =
      (hasPendingLevels ? resultNumber((data as any)?.pending_lot_size) : null) ??
      resultNumber(data?.suggested_lot_size) ??
      resultNumber(data?.user_lot_size);
    const rawAutoBal = (data as any)?.account_automation?.balance;
    const parsedBal =
      typeof rawAutoBal === "number"
        ? rawAutoBal
        : typeof rawAutoBal === "string"
          ? Number(rawAutoBal.replace(/[^0-9.]/g, ""))
          : NaN;
    const acctCcy =
      cleanResultString(riskBreakdown?.account_currency) ??
      (typeof rawAutoBal === "string" && rawAutoBal.trim().startsWith("$")
        ? "USD"
        : typeof rawAutoBal === "string"
          ? rawAutoBal.match(/\b([A-Z]{3})\b/)?.[1] ?? null
          : null);
    return computeCombinedExposureMetrics({
      pair: effectivePair,
      chartPositions: detectedPositionsList as any,
      hasVerifiedPositionContext: Boolean(additionalEntryContext.has_verified_position_context),
      proposedDirection: propDir,
      proposedOrderType: pendingType ?? (data as any)?.entry_order_type ?? null,
      proposedEntry: propEntry,
      proposedSl: propSl,
      proposedLotSize: propLot,
      proposedPlannedCashRisk:
        typeof riskBreakdown?.actual_planned_cash_risk === "number"
          ? riskBreakdown.actual_planned_cash_risk
          : null,
      accountBalance: Number.isFinite(parsedBal) && parsedBal > 0 ? parsedBal : null,
      accountCurrency: acctCcy,
      configuredRiskPerTradePct:
        typeof riskBreakdown?.effective_risk_pct === "number"
          ? riskBreakdown.effective_risk_pct
          : typeof riskBreakdown?.configured_baseline_risk_pct === "number"
            ? riskBreakdown.configured_baseline_risk_pct
            : null,
    });
  })();
  const resultRiskAckSpec =
    riskBreakdown?.requires_elevated_risk_ack || riskBreakdown?.exceeds_configured_baseline
      ? buildRiskAcknowledgementSpec({
          accountType: riskBreakdown?.account_type,
          riskPerTradePct: riskBreakdown?.configured_baseline_risk_pct,
          riskProfile: riskBreakdown?.selected_risk_profile,
        })
      : null;
  const [elevatedRiskConfirmed, setElevatedRiskConfirmed] = useState(
    () =>
      Boolean((data as any)?.elevated_risk_confirmed) ||
      Boolean(
        resultRiskAckSpec &&
          hasMatchingRiskAcknowledgement(loadRiskAcknowledgement(session?.user?.id), resultRiskAckSpec),
      ),
  );
  const resolvedAutoLot = hasResultValue(data?.suggested_lot_size)
    ? Number(data?.suggested_lot_size)
    : hasPendingLevels && hasResultValue((data as any)?.pending_lot_size)
      ? Number((data as any).pending_lot_size)
      : hasResultValue(riskBreakdown?.suggested_lot_size)
        ? Number(riskBreakdown?.suggested_lot_size)
        : null;
  const requiresElevatedRiskConfirm = Boolean(
    (riskBreakdown?.requires_elevated_risk_ack || riskBreakdown?.exceeds_configured_baseline) &&
      !elevatedRiskConfirmed,
  );
  const isConditional = /CONDITIONAL/i.test(String(data?.trade_bias ?? ""));
  const marketLive = actionable && !pendingType;
  const extractedReminders =
    !sample && scannedAt
      ? parseDynamicScanReminders(data as any, { scannedAt, userTimeZone })
      : null;
  const parsedCheckBack = extractedReminders?.check_back ?? null;
  const checkBackQualitative =
    [
      typeof data?.next_scan_suggestion === "string" ? data.next_scan_suggestion : null,
      typeof (data as any)?.next_check_trigger === "string"
        ? (data as any).next_check_trigger
        : null,
      typeof (data as any)?.alerts?.next_check === "string"
        ? (data as any).alerts.next_check
        : null,
    ].find((s) => typeof s === "string" && s.trim().length > 0) ?? null;
  const invalidationBlocked = Boolean(
    data?.invalidation_triggered || (data as any)?.hard_block_triggered,
  );
  const checkBackEligibility = evaluateCheckBackEligibility({
    result: data as any,
    tradeInvalidated: Boolean(data?.invalidation_triggered),
    tradeInvalidationReason: data?.invalidation_reason ?? null,
    safetyDowngraded: Boolean((data as any)?.safety_downgraded),
  });
  const checkBackBlocked = !checkBackEligibility.eligible;
  const reminderCtrl = useScanReminderController({
    tradeId,
    scanJobId,
    enabled: !sample && Boolean(tradeId) && tradeId !== "sample",
  });
  const checkBackControl = resolveScanReminderState({
    serverRow: reminderCtrl.getRow("check_back"),
    parsedReminder: parsedCheckBack,
    invalidationBlocked: checkBackBlocked,
    invalidationReason:
      sanitizedInvalidationReason || "Setup invalidated — check-back reminder unavailable.",
    sample,
    masterEnabled: autoScanReminders,
    permission: reminderCtrl.permission,
    busy: reminderCtrl.isBusy("check_back"),
    localDenied: reminderCtrl.localDenied,
    localError: reminderCtrl.getError("check_back"),
  });
  const setupExpiryEligibility = evaluateSetupExpiryEligibility({
    result: data as any,
    tradeScanMode: (data as any)?.scan_mode ?? "entry",
    tradeTriggeredAt: (data as any)?.triggered_at ?? null,
    tradeInvalidated: Boolean(data?.invalidation_triggered),
    tradeInvalidationReason: data?.invalidation_reason ?? null,
    tradePendingOrderType: data?.pending_order_type ?? null,
    tradeBias: data?.trade_bias ?? null,
    tradeEntry: typeof data?.entry === "number" ? data.entry : null,
    tradePendingEntry: (data as any)?.pending_entry,
    tradePendingSl: (data as any)?.pending_stop_loss ?? (data as any)?.pending_sl,
    tradePendingTp: (data as any)?.pending_take_profit ?? (data as any)?.pending_tp,
    safetyDowngraded: Boolean((data as any)?.safety_downgraded),
  });
  const parsedSetupExpiry =
    !sample && scannedAt && setupExpiryEligibility.eligible
      ? resolveAuthoritativeSetupExpiry({
          isBinary: setupExpiryEligibility.kind === "binary",
          scannedAt,
          timeframe: detectedTf,
          orderType: setupExpiryEligibility.pendingOrderType,
          userTimeZone,
        })
      : null;
  const isNonActionableForExpiry = !setupExpiryEligibility.eligible;
  const allowSetupExpiryCard = Boolean(
    !sample &&
      ((setupExpiryEligibility.eligible && (parsedSetupExpiry || pendingUntil)) ||
        (hasPendingLevels && pendingType && pendingUntil)),
  );
  const setupExpiryControl = resolveScanReminderState({
    serverRow: reminderCtrl.getRow("setup_expiry"),
    parsedReminder: parsedSetupExpiry,
    invalidationBlocked: invalidationBlocked || pendingExpired || isNonActionableForExpiry,
    invalidationReason: pendingExpired
      ? "Setup has expired — reassess the chart before acting."
      : invalidationBlocked
        ? sanitizedInvalidationReason || "Setup invalidated — reminder unavailable."
        : !setupExpiryEligibility.eligible
          ? setupExpiryEligibility.reason
          : "Setup expiry reminders apply only to valid pending or binary setups.",
    sample,
    masterEnabled: autoScanReminders,
    permission: reminderCtrl.permission,
    busy: reminderCtrl.isBusy("setup_expiry"),
    localDenied: reminderCtrl.localDenied,
    localError: reminderCtrl.getError("setup_expiry"),
  });
  const showCheckBackCard =
    !sample &&
    Boolean(
      parsedCheckBack ||
        checkBackQualitative ||
        (!marketLive && !pendingType && (checkBackEligibility.eligible || isSafetyHold)),
    );
  const watchZones: string[] = (() => {
    const raw = (data as any)?.key_levels_watch;
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === "string"
        ? raw.split(/[,;]/)
        : [];
    return list
      .map((z: any) => String(z).trim())
      .filter(Boolean)
      .slice(0, 3);
  })();

  return (
    <div className="mt-4 space-y-4">
      {showCheckBackCard && (
        <CheckBackCard
          parsedReminder={parsedCheckBack}
          qualitativeNote={checkBackQualitative}
          reminderControl={checkBackControl}
          showControls={!sample}
          onActivate={() => reminderCtrl.activate("check_back")}
          onCancel={() => reminderCtrl.cancel("check_back")}
        />
      )}
      <div className="rounded-2xl border border-border/60 bg-card p-5 text-center">
        <BigScoreRing value={score} />
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {execPresentation.isWithheldByPosition ? (
            <>
              <span className="rounded-full border border-warning/50 bg-warning/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-warning">
                {execPresentation.topBadgeLabel}
              </span>
              {execPresentation.marketDirection && (
                <span className="rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-primary">
                  Market bias: {execPresentation.marketDirection}
                </span>
              )}
              {execPresentation.restrictionLabel && (
                <span className="rounded-full border border-border/60 bg-background px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                  {execPresentation.restrictionLabel}
                </span>
              )}
            </>
          ) : (
            data?.trade_bias && (
              <span className="rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-primary">
                {data.trade_bias}
              </span>
            )
          )}
          {typeof data?.confidence_pct === "number" && (
            <span className="rounded-full border border-border/60 bg-background px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
              {Math.round(data.confidence_pct)}% confidence
            </span>
          )}
          {gatesPassed !== null && (
            <span className="rounded-full border border-border/60 bg-background px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
              {gatesPassed}/{gatesTotal} gates
            </span>
          )}
        </div>
        {execPresentation.isWithheldByPosition && (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Execution withheld due to existing-position safeguards — distinct from a neutral-market WAIT.
          </p>
        )}
      </div>

      {data?.invalidation_triggered && (
        <div className="flex items-start gap-2 rounded-2xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-bold">{isSafetyHold ? "Safety hold triggered" : "Invalidation triggered"}</div>
            <div className="mt-0.5 opacity-90">{sanitizedInvalidationReason || "Setup invalidated."}</div>
          </div>
        </div>
      )}

      {refundBanner.show && (
        <div
          className={
            refundBanner.tone === "warning"
              ? "rounded-2xl border border-warning/40 bg-warning/10 p-3 text-xs font-semibold text-warning"
              : "rounded-2xl border border-primary/40 bg-primary/5 p-3 text-xs font-semibold text-primary"
          }
        >
          {refundBanner.message}
        </div>
      )}

      <FreeScanResultSection
        data={data}
        hasPaidEntitlement={hasPaidEntitlement}
        onUpgrade={onUpgrade}
      />

      {executionStatus === "standard_entry_unverified_broker" && !openPosAdvisory && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-3.5 text-xs">
          <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-warning">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Broker exposure unverified (OCR unavailable)
          </div>
          <p className="mt-1 leading-relaxed text-muted-foreground">
            Automatic position detection could not verify open trades from this screenshot. Review
            any active broker positions or switch to &quot;I&apos;m already in a trade&quot; before
            placing this setup.
          </p>
        </div>
      )}

      {!openPosAdvisory &&
        executionStatus === "existing_position_with_new_setup" &&
        detectedPositionsList.length > 0 && (
          <div className="rounded-2xl border border-primary/40 bg-primary/5 p-3.5 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-primary">
                <Info className="h-4 w-4 shrink-0" />
                {detectedPositionsList.length > 1
                  ? `${detectedPositionsList.length} open positions visible alongside new setup`
                  : "Existing open position visible alongside new setup"}
              </div>
              {onReviewInManagement && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onReviewInManagement(detectedPos ?? detectedPositionsList[0])}
                >
                  Review open trade
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {detectedPositionsList.map((posItem, idx) => (
                <span key={idx} className="rounded-full border border-border/60 bg-background px-2 py-0.5 font-medium">
                  {String(posItem.direction ?? "Trade")}
                  {posItem.lot_size != null ? ` ${posItem.lot_size} lots` : ""}
                  {posItem.entry != null ? ` @ ${posItem.entry}` : ""}
                  {posItem.sl != null ? ` · SL ${posItem.sl}` : ""}
                  {posItem.floating_pnl != null
                    ? ` · ${Number(posItem.floating_pnl) >= 0 ? "+" : ""}${posItem.floating_pnl} ${posItem.floating_pnl_currency ?? "USD"}`
                    : ""}
                </span>
              ))}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Manage your open position separately or inspect combined exposure below before placing
              this setup.
            </p>
          </div>
        )}

      {openPosAdvisory && (
        <div className="space-y-3">
          <div className="rounded-2xl border border-warning/50 bg-warning/10 p-4">
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-warning">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {chartDetectionStatus === "unknown"
                ? "Could not verify open broker exposure"
                : executionStatus === "additional_entry_unverified_exposure"
                  ? "Existing position details needed for additional entry"
                  : detectedPos?.status === "suspected"
                    ? "Possible open trade requires clarification"
                    : detectedPositionsList.length > 1
                      ? `${detectedPositionsList.length} existing open positions detected on chart`
                      : "Existing open position detected on chart"}
            </div>
            {detectedPositionsList.length > 0 && (
              <div className="mt-2 space-y-2">
                {detectedPositionsList.map((posItem, idx) => {
                  const nv =
                    posItem.numeric_verification && typeof posItem.numeric_verification === "object"
                      ? (posItem.numeric_verification as Record<string, any>)
                      : null;
                  const entryUncertain = Boolean(
                    Array.isArray(nv?.uncertain_fields) && nv.uncertain_fields.includes("entry"),
                  );
                  return (
                  <div key={idx} className="space-y-1">
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      {posItem.direction && (
                        <span className="rounded-full border border-warning/40 bg-background px-2 py-0.5 font-semibold">
                          {String(posItem.direction)}
                        </span>
                      )}
                      {posItem.lot_size != null && (
                        <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 font-semibold">
                          {String(posItem.lot_size)} lots
                        </span>
                      )}
                      {posItem.entry != null && (
                        <span
                          className={cn(
                            "rounded-full border bg-background px-2 py-0.5",
                            entryUncertain ? "border-warning font-semibold text-warning" : "border-border/60",
                          )}
                        >
                          Entry {String(posItem.entry)}
                          {entryUncertain ? " (needs confirmation)" : ""}
                        </span>
                      )}
                      {posItem.sl != null && (
                        <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                          SL {String(posItem.sl)}
                        </span>
                      )}
                      {posItem.tp != null && (
                        <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                          TP {String(posItem.tp)}
                        </span>
                      )}
                      {posItem.floating_pnl != null && (
                        <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                          {Number(posItem.floating_pnl) >= 0 ? "+" : ""}
                          {String(posItem.floating_pnl)} {String(posItem.floating_pnl_currency ?? "USD")}
                        </span>
                      )}
                    </div>
                    {nv && nv.status !== "verified" && typeof nv.message === "string" && (
                      <div className="rounded-lg border border-warning/40 bg-background/80 px-2.5 py-1.5 text-[11px] leading-snug text-warning">
                        {nv.message}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
            <p className="mt-2 text-xs leading-relaxed text-foreground">
              {noEntryReason ||
                sanitizedDetectedAdvisory ||
                "Execution instructions are withheld until position exposure is verified."}
            </p>
            {(onReviewInManagement || onCheckAdditionalEntry) && (
              <div className="mt-3 flex flex-wrap gap-2">
                {onReviewInManagement && (
                  <Button
                    type="button"
                    size="sm"
                    variant="hero"
                    onClick={() => onReviewInManagement(detectedPos ?? detectedPositionsList[0])}
                  >
                    Review in &quot;I&apos;m already in a trade&quot;
                    {canShowContinuationHint ? ` · ${MANAGEMENT_CONTINUATION_FEE} CR continuation` : ""}
                  </Button>
                )}
                {onCheckAdditionalEntry && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onCheckAdditionalEntry(detectedPos ?? detectedPositionsList[0])}
                  >
                    Check explicit additional entry
                  </Button>
                )}
              </div>
            )}
          </div>

          {marketOpp && (oppBias || oppExplanation) && (
            <div className="rounded-2xl border border-border/60 bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                  Market opportunity assessment
                </span>
                <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-warning">
                  {execPresentation.executionAuthorizationLabel}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                {oppBias && (
                  <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 font-bold text-primary">
                    Bias: {oppBias}
                  </span>
                )}
                {oppOrderType && (
                  <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 font-semibold">
                    {oppOrderType}
                  </span>
                )}
                {oppAlignment && (
                  <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 capitalize">
                    {oppAlignment}
                  </span>
                )}
                {marketOpp.gates_passed != null && marketOpp.gates_total != null && (
                  <span className="rounded-full border border-border/60 bg-background px-2 py-0.5">
                    {String(marketOpp.gates_passed)}/{String(marketOpp.gates_total)} gates
                  </span>
                )}
                {execPresentation.restrictionLabel && (
                  <span className="rounded-full border border-warning/40 bg-warning/5 px-2 py-0.5 text-warning">
                    {execPresentation.restrictionLabel}
                  </span>
                )}
              </div>
              {oppExplanation && (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  {oppExplanation}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {additionalEntryContext && (
        <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-bold uppercase tracking-widest text-primary">
              Additional-entry exposure check
            </div>
            {combinedExposure && (
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
                  combinedExposure.timing_classification === "sequential_after_stop"
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : combinedExposure.timing_classification === "opposing_direction"
                      ? "border-warning/50 bg-warning/10 text-warning"
                      : combinedExposure.timing_classification === "simultaneous_same_direction"
                        ? "border-warning/50 bg-warning/10 text-warning"
                        : "border-border/60 bg-background text-muted-foreground",
                )}
              >
                {combinedExposure.timing_classification === "sequential_after_stop"
                  ? "Potentially sequential (orderly fill)"
                  : combinedExposure.timing_classification === "opposing_direction"
                    ? "Opposing direction"
                    : combinedExposure.timing_classification === "simultaneous_same_direction"
                      ? "Simultaneous stacking risk"
                      : "Incomplete exposure"}
              </span>
            )}
          </div>
          <p className="text-xs leading-relaxed text-foreground">
            {String(additionalEntryContext.exposure_summary ?? "")}
          </p>
          {combinedExposure && (
            <div className="space-y-2.5 border-t border-primary/20 pt-2.5">
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl border border-border/60 bg-background/70 px-2.5 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Existing nominal risk
                  </dt>
                  <dd className="mt-0.5 font-semibold">
                    {combinedExposure.existing_nominal_risk != null && combinedExposure.risk_currency
                      ? `${formatAccountMoney(combinedExposure.existing_nominal_risk, combinedExposure.risk_currency)}${combinedExposure.existing_nominal_risk_pct != null ? ` (${combinedExposure.existing_nominal_risk_pct}%)` : ""}`
                      : combinedExposure.positions.some((p) => !p.has_stop_loss)
                        ? "Unknown (SL missing)"
                        : "Unknown"}
                  </dd>
                </div>
                <div className="rounded-xl border border-border/60 bg-background/70 px-2.5 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Current floating P/L
                  </dt>
                  <dd className="mt-0.5 font-semibold">
                    {combinedExposure.existing_floating_pnl != null && combinedExposure.risk_currency
                      ? `${combinedExposure.existing_floating_pnl >= 0 ? "+" : "-"}${formatAccountMoney(Math.abs(combinedExposure.existing_floating_pnl), combinedExposure.risk_currency)}`
                      : "Unavailable"}
                  </dd>
                </div>
                <div className="rounded-xl border border-border/60 bg-background/70 px-2.5 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Remaining adverse risk to SL
                  </dt>
                  <dd className="mt-0.5 font-semibold">
                    {combinedExposure.remaining_adverse_risk != null && combinedExposure.risk_currency
                      ? formatAccountMoney(combinedExposure.remaining_adverse_risk, combinedExposure.risk_currency)
                      : "Unknown"}
                  </dd>
                </div>
                <div className="rounded-xl border border-border/60 bg-background/70 px-2.5 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Additional planned risk
                  </dt>
                  <dd className="mt-0.5 font-semibold">
                    {combinedExposure.additional_planned_risk != null && combinedExposure.risk_currency
                      ? `${formatAccountMoney(combinedExposure.additional_planned_risk, combinedExposure.risk_currency)}${combinedExposure.additional_planned_risk_pct != null ? ` (${combinedExposure.additional_planned_risk_pct}%)` : ""}`
                      : "Unknown"}
                  </dd>
                </div>
                <div className="col-span-2 rounded-xl border border-border/60 bg-background/70 px-2.5 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Potential cumulative loss (existing + proposed)
                  </dt>
                  <dd className="mt-0.5 font-semibold">
                    {combinedExposure.potential_cumulative_loss != null && combinedExposure.risk_currency
                      ? `${formatAccountMoney(combinedExposure.potential_cumulative_loss, combinedExposure.risk_currency)}${combinedExposure.potential_cumulative_risk_pct != null && combinedExposure.account_balance != null ? ` (~${combinedExposure.potential_cumulative_risk_pct}% of ${formatAccountMoney(combinedExposure.account_balance, combinedExposure.account_currency ?? combinedExposure.risk_currency)})` : ""}`
                      : "Incomplete — existing stop risk or contract size is unverified"}
                  </dd>
                </div>
              </dl>
              {(combinedExposure.prop_daily_dd_remaining_pct != null ||
                combinedExposure.prop_overall_dd_remaining_pct != null) && (
                <div className="flex flex-wrap gap-2 text-[11px]">
                  {combinedExposure.prop_daily_dd_remaining_pct != null && (
                    <span className="rounded-lg border border-border/60 bg-background/70 px-2 py-1">
                      Prop daily DD remaining:{" "}
                      <strong>{combinedExposure.prop_daily_dd_remaining_pct.toFixed(2)}%</strong>
                    </span>
                  )}
                  {combinedExposure.prop_overall_dd_remaining_pct != null && (
                    <span className="rounded-lg border border-border/60 bg-background/70 px-2 py-1">
                      Prop overall DD remaining:{" "}
                      <strong>{combinedExposure.prop_overall_dd_remaining_pct.toFixed(2)}%</strong>
                    </span>
                  )}
                </div>
              )}
              {combinedExposure.combined_risk_exceeds_prop_dd && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] font-semibold text-destructive">
                  Combined simultaneous exposure exceeds your remaining Prop Firm drawdown budget.
                </div>
              )}
              {combinedExposure.positions.length > 1 && (
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  <div className="font-semibold text-foreground">Open positions breakdown</div>
                  {combinedExposure.positions.map((pos, idx) => (
                    <div key={idx} className="rounded-lg border border-border/50 bg-background/50 px-2.5 py-1.5">
                      {pos.direction} {pos.lot_size ?? "?"} lots
                      {pos.entry != null ? ` @ ${pos.entry}` : ""} ·{" "}
                      {pos.has_stop_loss && pos.nominal_entry_risk != null && combinedExposure.risk_currency
                        ? `Nominal ${formatAccountMoney(pos.nominal_entry_risk, combinedExposure.risk_currency)}${pos.remaining_adverse_risk != null ? `, Remaining ${formatAccountMoney(pos.remaining_adverse_risk, combinedExposure.risk_currency)}` : ""}`
                        : "Stop risk unknown"}
                    </div>
                  ))}
                </div>
              )}
              {combinedExposure.hedging_netting_note && (
                <p className="text-[11px] leading-relaxed text-foreground">
                  {combinedExposure.hedging_netting_note}
                </p>
              )}
              {combinedExposure.correlated_exposure_note && (
                <p className="text-[11px] leading-relaxed text-warning">
                  {combinedExposure.correlated_exposure_note}
                </p>
              )}
              {combinedExposure.margin_note && (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {combinedExposure.margin_note}
                </p>
              )}
              {combinedExposure.sequential_condition_note && (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {combinedExposure.sequential_condition_note}
                </p>
              )}
              {combinedExposure.calculations_unavailable_reasons.map((reason, idx) => (
                <p key={idx} className="text-[11px] leading-relaxed text-warning">
                  {reason}
                </p>
              ))}
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {combinedExposure.contract_assumption_note} {combinedExposure.risk_scope_distinction_note}
              </p>
            </div>
          )}
        </div>
      )}

      {isConditional && !openPosAdvisory && (
        <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-primary">
              <ShieldCheck className="h-3 w-3" /> Conditional Setup — Awaiting Trigger
            </span>
            {oppBias && !/WAIT/i.test(oppBias) && (
              <span className="text-xs font-bold text-primary">
                Directional bias: {oppBias}
              </span>
            )}
          </div>
          {sanitizedConditionalEntry ? (
            <p className="mt-2 text-sm leading-relaxed">{sanitizedConditionalEntry}</p>
          ) : (
            <p className="mt-2 text-sm leading-relaxed">
              Structure is aligned, but confirmation at the planned level has not printed yet.
              Wait for the trigger condition before placing an order.
            </p>
          )}
          {sanitizedWhatWouldFlip && (
            <p className="mt-2 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">What invalidates or flips:</span>{" "}
              {sanitizedWhatWouldFlip}
            </p>
          )}
        </div>
      )}

      {isWait && !isConditional && !openPosAdvisory && (
        <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-primary">
            <ShieldCheck className="h-3 w-3" /> Disciplined Verdict
          </span>
          <p className="mt-2 text-sm leading-relaxed">
            {AI_NAME} doesn&apos;t force a trade that isn&apos;t there. This is the same discipline a
            funded prop trader uses to protect their account — a forced entry now often costs more
            than the setup would ever pay back.
          </p>
        </div>
      )}

      <div className={cn("grid gap-2", riskAssessment ? "grid-cols-2" : "grid-cols-1")}>
        <StatCard label="Risk : Reward" preserveEmpty value={resultRewardRatio(resolveDisplayRewardRatio(data))} />
        {riskAssessment && <StatCard label="Risk assessment" value={riskAssessment} />}
      </div>

      {!(hasLevels || (hasPendingLevels && pendingType)) &&
        (isConditional || Boolean(riskBreakdown)) && (
          <div className="rounded-2xl border border-border/60 bg-card p-4">
            <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              Execution &amp; risk status
            </div>
            <div className="mt-2 space-y-1 text-xs leading-relaxed">
              <div>
                <span className="font-semibold">Execution status:</span>{" "}
                {isConditional
                  ? "Awaiting confirmation — no order placed"
                  : "No valid setup — no order placed"}
              </div>
              <div>
                <span className="font-semibold">Actual planned trade risk:</span> Not applicable (no
                executable entry or lot size)
              </div>
              {riskBreakdown?.effective_risk_pct != null && (
                <div className="text-muted-foreground">
                  <span className="font-semibold text-foreground">
                    Configured account risk budget:
                  </span>{" "}
                  {Number(Number(riskBreakdown.effective_risk_pct).toFixed(2))}% per trade (
                  {riskBreakdown.selected_risk_profile ?? "Balanced"}{" "}
                  {riskBreakdown.risk_multiplier ?? 1}x on{" "}
                  {riskBreakdown.configured_baseline_risk_pct ?? "—"}% baseline
                  {riskBreakdown.prop_firm_baseline_capped ? "; prop baseline capped at 0.5%" : ""})
                </div>
              )}
            </div>
          </div>
        )}

      {hasLiveLevels ? (
        hasZone || tps.length > 1 ? (
          <div className="space-y-2">
            {(hasZone || hasResultValue(data?.entry)) && <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-bold uppercase tracking-widest text-primary">
                  Entry zone
                </div>
                {typeof (data as any)?.entry_order_type === "string" &&
                  (data as any).entry_order_type.trim() && (
                    <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                      {(data as any).entry_order_type}
                    </span>
                  )}
              </div>
              <div className="mt-1 text-2xl font-black">
                {Number.isFinite(zoneLow) && Number.isFinite(zoneHigh)
                  ? `${zoneLow} – ${zoneHigh}`
                  : hasZone ? [resultValue(data?.entry_zone_low), resultValue(data?.entry_zone_high)].join(" – ") : resultValue(data?.entry)}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Fill anywhere in this zone. Shared card and journal use the midpoint{" "}
                {resultValue(data?.entry)}.
              </div>
              {latestEntry && <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{latestEntry}</p>}
            </div>}
            <div className="grid grid-cols-2 gap-2">
              <CopyStat label="Entry (mid)" value={String(data?.entry)} />
              <CopyStat label="Stop loss" value={String(data?.stop_loss)} />
            </div>
            <div
              className={cn(
                "grid gap-2",
                tps.length === 3 ? "grid-cols-3" : tps.length === 2 ? "grid-cols-2" : "grid-cols-1",
              )}
            >
              {(tps.length
                ? tps
                : [{ k: "TP", label: "target", v: Number(data?.take_profit) }]
              ).map((t) => (
                <CopyStat key={t.k} label={`${t.k} · ${t.label}`} value={String(t.v)} />
              ))}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            <CopyStat label="Entry" value={String(data?.entry)} />
            <CopyStat label="Stop loss" value={String(data?.stop_loss)} />
            <CopyStat label="Take profit" value={String(data?.take_profit)} />
          </div>
        )
      ) : pendingType ? null : noEntryReason ? (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            No valid entry location
          </div>
          <p className="mt-2 text-sm leading-relaxed">{noEntryReason}</p>
        </div>
      ) : null}

      {hasLiveLevels && !hasZone && tps.length <= 1 && latestEntry && <p className="text-[11px] leading-relaxed text-muted-foreground">{latestEntry}</p>}

      {allowSetupExpiryCard && (
        <PendingValidUntilCard
          until={pendingUntil}
          parsedReminder={parsedSetupExpiry}
          userTimeZone={userTimeZone}
          onExpiredChange={setPendingExpired}
          reminderControl={setupExpiryControl}
          showControls={!sample}
          onActivate={() => reminderCtrl.activate("setup_expiry")}
          onCancel={() => reminderCtrl.cancel("setup_expiry")}
        />
      )}
      {hasPendingLevels && pendingType && (
        <div className={cn("rounded-2xl border border-warning/50 bg-warning/5 p-4", pendingExpired && "opacity-50 grayscale")}>
          <div className="flex items-center gap-2">
            <Clock3 className="h-4 w-4 text-warning" />
            <span className="text-[11px] font-bold uppercase tracking-widest text-warning">
              Pending setup — not live yet
            </span>
          </div>
          <div className="mt-2 text-lg font-black">{pendingType}</div>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            Price has not reached this level. Place it as a {pendingType.toLowerCase()} order on your
            platform — do not enter at market.
          </p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <CopyStat label="Entry" value={String((data as any).pending_entry ?? "—")} />
            <CopyStat label="Stop loss" value={String((data as any).pending_stop_loss ?? "—")} />
            <CopyStat label="Take profit" value={String((data as any).pending_take_profit ?? "—")} />
          </div>
          {tps.length > 1 && (
            <div
              className={cn(
                "mt-2 grid gap-2",
                tps.length === 3 ? "grid-cols-3" : tps.length === 2 ? "grid-cols-2" : "grid-cols-1",
              )}
            >
              {tps.map((t) => (
                <CopyStat key={t.k} label={`${t.k} · ${t.label}`} value={String(t.v)} />
              ))}
            </div>
          )}
          {(data as any).poi_zone_low != null && (data as any).poi_zone_high != null && (
            <div className="mt-2 rounded-xl border border-border/60 bg-background/70 px-3 py-2 text-[11px] text-muted-foreground">
              POI reference zone:{" "}
              <strong className="text-foreground">
                {(data as any).poi_zone_low} – {(data as any).poi_zone_high}
              </strong>
              {(data as any).poi_zone_midpoint != null
                ? ` (midpoint ${(data as any).poi_zone_midpoint})`
                : ""}{" "}
              — order execution uses pending entry {(data as any).pending_entry}.
            </div>
          )}
          {stopDistanceInfo && (
            <div className="mt-2">
              <StatCard label="Stop distance" value={stopDistanceInfo.label} />
            </div>
          )}
          {typeof (data as any).pending_lot_size === "number" &&
            data?.lot_sizing_mode !== "automatic" && (
            <div className="mt-2">
              <CopyStat label="Lot size" value={String((data as any).pending_lot_size)} />
            </div>
          )}
          {reconciledPendingNote && (
            <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
              {reconciledPendingNote}
            </p>
          )}
        </div>
      )}

      {aiSummary && (
        <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary">
            <Sparkles className="h-3.5 w-3.5" /> What {AI_NAME} would do
          </div>
          <p className="mt-2 text-sm leading-relaxed">{aiSummary}</p>
          <p className="mt-2 text-[11px] text-muted-foreground">
            A preference based on gate strength — not a guarantee.
          </p>
        </div>
      )}

      {hasCounter && (
        <div className="rounded-2xl border border-warning/50 bg-warning/5 p-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-warning" />
            <span className="text-[11px] font-bold uppercase tracking-widest text-warning">
              Counter-trade · high risk scenario
            </span>
          </div>
          {typeof counter?.explanation === "string" && counter.explanation.trim() && (
            <p className="mt-2 text-sm leading-relaxed">{counter.explanation}</p>
          )}
          {counter?.entry != null && Number.isFinite(Number(counter.entry)) && (
            <div className="mt-3 grid grid-cols-3 gap-2">
              <CopyStat label="Entry" value={String(counter?.entry)} />
              <CopyStat label="Stop loss" value={String(counter?.stop_loss ?? "—")} />
              <CopyStat label="Take profit" value={String(counter?.take_profit ?? "—")} />
            </div>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
            This is what triggers if the primary thesis fails — it is not a second recommendation.
          </p>
        </div>
      )}

      {hasLiveLevels && !(hasPendingLevels && pendingType) && stopDistanceInfo && (
        <StatCard label="Stop distance" value={stopDistanceInfo.label} />
      )}

      {sanitizedReasoningBlocks.length > 0 && (
        <div className="rounded-2xl border border-border/60 bg-card divide-y divide-border/60">
          {sanitizedReasoningBlocks.map((b) => (
            <div key={b.label} className="p-4">
              <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                <span className="mr-1">{b.icon}</span>
                {b.label}
              </div>
              <p className="mt-2 text-sm leading-relaxed">{String(b.v)}</p>
            </div>
          ))}
        </div>
      )}

      {!(hasPendingLevels && pendingType) &&
        !marketLive &&
        !(isConditional && !openPosAdvisory) &&
        sanitizedConditionalEntry && (
          <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
            <div className="text-[11px] font-bold uppercase tracking-widest text-primary">
              Armed plan — not live
            </div>
            <p className="mt-2 text-sm leading-relaxed">{sanitizedConditionalEntry}</p>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Price has not reached this level. Re-scan once it does — don&apos;t place it as a live trade now.
            </p>
          </div>
        )}

      {typeof (data as any)?.active_model === "string" && (data as any).active_model.trim() && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            {actionable ? "Execution model" : "Analysis model"}
            <TutorialHint topic="Reading Signals" />
          </div>

          <p className="mt-2 text-sm font-semibold">{(data as any).active_model}</p>
          {!actionable && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {openPosAdvisory
                ? "Execution is withheld due to existing-position safeguards — this is the lens the AI used to assess the market structure, not an active entry instruction."
                : "No live entry on a WAIT verdict — this is the lens the AI used to read the chart, not a playbook you execute now."}
            </p>
          )}
        </div>
      )}


      {data?.lot_sizing_mode === "automatic" &&
      ((hasLevels || hasPendingLevels) &&
        (resolvedAutoLot != null ||
          Boolean((data as any)?.lot_sizing_note) ||
          Boolean((data as any)?.suggested_lot_below_min))) ? (
        <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
          <div className="text-[10px] font-bold uppercase tracking-widest text-primary">Suggested Lot Size (Automatic)</div>
          {requiresElevatedRiskConfirm && resolvedAutoLot != null ? (
            <div className="mt-2 space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs">
              <div className="font-semibold text-warning">
                Confirmation required before displaying elevated lot size
              </div>
              <p className="leading-relaxed text-muted-foreground">
                {resultRiskAckSpec?.reason === "aggressive_multiplier" ? (
                  <>
                    Aggressive (1.5x) scales effective risk to{" "}
                    <strong>
                      {Number(Number(riskBreakdown?.effective_risk_pct ?? 0).toFixed(2))}%
                    </strong>
                    , above your configured{" "}
                    <strong>{riskBreakdown?.configured_baseline_risk_pct ?? "—"}%</strong>{" "}
                    baseline.
                  </>
                ) : (
                  <>
                    Your configured Personal risk of{" "}
                    <strong>
                      {Number(Number(riskBreakdown?.effective_risk_pct ?? 0).toFixed(2))}%
                    </strong>{" "}
                    exceeds the 2.0% conservative threshold.
                  </>
                )}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setElevatedRiskConfirmed(true);
                  if (resultRiskAckSpec) {
                    saveRiskAcknowledgement(session?.user?.id, resultRiskAckSpec);
                  }
                }}
              >
                Confirm {Number(Number(riskBreakdown?.effective_risk_pct ?? 0).toFixed(2))}% risk sizing
              </Button>
            </div>
          ) : (
            <>
              <div className="mt-1 text-2xl font-black">
                {resolvedAutoLot != null && (hasLevels || hasPendingLevels)
                  ? resolvedAutoLot.toFixed(2)
                  : (data as any)?.suggested_lot_below_min
                    ? "0.01 min exceeds budget"
                    : (data as any)?.lot_sizing_note
                      ? "Withheld (see Risk Receipt)"
                      : "—"}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                {!(hasLevels || hasPendingLevels)
                  ? "Not applicable — no valid entry location."
                  : resolvedAutoLot != null
                  ? "Floored down to 0.01 lot step so actual risk never exceeds your effective budget."
                  : (data as any)?.suggested_lot_below_min
                    ? "0.01 minimum lot risk exceeds your effective cash risk budget — do not size up silently."
                    : (data as any)?.lot_sizing_note
                      ? String((data as any).lot_sizing_note)
                      : "Not enough data (stop-loss distance missing) to compute a lot size."}
              </div>
              {riskBreakdown && (
                <div className="mt-3 rounded-xl border border-border/60 bg-background/80 p-3 text-[11px] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                      Risk Receipt
                    </span>
                    <span className="rounded-full border border-border/60 bg-card px-2 py-0.5 text-[10px] font-semibold">
                      {riskBreakdown.account_currency ?? "USD"} ·{" "}
                      {riskBreakdown.account_type === "prop_firm" ? "Prop Firm" : "Personal"}
                    </span>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                    <div>
                      <dt className="text-[10px] text-muted-foreground">Current balance</dt>
                      <dd className="font-semibold text-foreground">
                        {riskBreakdown.current_balance != null
                          ? formatAccountMoney(
                              Number(riskBreakdown.current_balance),
                              riskBreakdown.account_currency ?? "USD",
                            )
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-muted-foreground">Requested risk</dt>
                      <dd className="font-semibold text-foreground">
                        {riskBreakdown.configured_baseline_risk_pct ?? "—"}%
                        {riskBreakdown.requested_cash_risk != null
                          ? ` (${formatAccountMoney(Number(riskBreakdown.requested_cash_risk), riskBreakdown.account_currency ?? "USD")})`
                          : ""}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-muted-foreground">Risk mode</dt>
                      <dd className="font-semibold text-foreground">
                        {riskBreakdown.selected_risk_profile ?? "Balanced"} (
                        {riskBreakdown.risk_multiplier ?? 1}x)
                        {riskBreakdown.throttle_halved ? " · Throttle 0.5x" : ""}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-muted-foreground">Effective risk budget</dt>
                      <dd className="font-semibold text-foreground">
                        {riskBreakdown.effective_risk_pct != null
                          ? `${Number(Number(riskBreakdown.effective_risk_pct).toFixed(2))}%`
                          : "—"}
                        {riskBreakdown.effective_cash_risk != null
                          ? ` (${formatAccountMoney(Number(riskBreakdown.effective_cash_risk), riskBreakdown.account_currency ?? "USD")})`
                          : ""}
                      </dd>
                    </div>
                    {riskBreakdown.actual_planned_cash_risk != null && (
                      <div>
                        <dt className="text-[10px] text-muted-foreground">Actual risk at lot</dt>
                        <dd className="font-semibold text-foreground">
                          {formatAccountMoney(
                            Number(riskBreakdown.actual_planned_cash_risk),
                            riskBreakdown.account_currency ?? "USD",
                          )}
                        </dd>
                      </div>
                    )}
                    {riskBreakdown.actual_planned_cash_reward != null && (
                      <div>
                        <dt className="text-[10px] text-muted-foreground">Planned reward at TP</dt>
                        <dd className="font-semibold text-success">
                          {formatAccountMoney(
                            Number(riskBreakdown.actual_planned_cash_reward),
                            riskBreakdown.account_currency ?? "USD",
                          )}
                        </dd>
                      </div>
                    )}
                    {riskBreakdown.min_lot_cash_risk != null && (
                      <div>
                        <dt className="text-[10px] text-muted-foreground">0.01 min-lot risk</dt>
                        <dd className="font-semibold text-foreground">
                          {formatAccountMoney(
                            Number(riskBreakdown.min_lot_cash_risk),
                            riskBreakdown.account_currency ?? "USD",
                          )}
                          {riskBreakdown.min_lot_risk_pct != null
                            ? ` (${Number(riskBreakdown.min_lot_risk_pct).toFixed(2)}%)`
                            : ""}
                        </dd>
                      </div>
                    )}
                  </dl>
                  {(riskBreakdown.prop_daily_dd_remaining_pct != null ||
                    riskBreakdown.prop_overall_dd_remaining_pct != null) && (
                    <div className="border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground">
                      Prop DD remaining: Daily{" "}
                      <strong>
                        {riskBreakdown.prop_daily_dd_remaining_pct != null
                          ? `${Number(riskBreakdown.prop_daily_dd_remaining_pct).toFixed(2)}%`
                          : "N/A"}
                      </strong>{" "}
                      · Overall{" "}
                      <strong>
                        {riskBreakdown.prop_overall_dd_remaining_pct != null
                          ? `${Number(riskBreakdown.prop_overall_dd_remaining_pct).toFixed(2)}%`
                          : "N/A"}
                      </strong>
                      {riskBreakdown.prop_drawdown_capped ? " (Capped by DD headroom)" : ""}
                    </div>
                  )}
                  {Array.isArray(riskBreakdown.adjustment_reasons) &&
                    riskBreakdown.adjustment_reasons.length > 0 && (
                      <div className="border-t border-border/50 pt-1.5 space-y-0.5 text-[11px] text-warning">
                        {riskBreakdown.adjustment_reasons.map((r: string, i: number) => (
                          <div key={i}>• {r}</div>
                        ))}
                      </div>
                    )}
                  {riskBreakdown.fx_conversion && (
                    <div className="border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground">
                      {(() => {
                        const fxFrom =
                          riskBreakdown.fx_conversion.profitCurrency ??
                          riskBreakdown.fx_conversion.from ??
                          "USD";
                        const fxTo =
                          riskBreakdown.fx_conversion.accountCurrency ??
                          riskBreakdown.fx_conversion.to ??
                          riskBreakdown.account_currency ??
                          "USD";
                        const fxSrc =
                          riskBreakdown.fx_conversion.source ??
                          riskBreakdown.fx_conversion.provider ??
                          "verified-fx";
                        const fxTs =
                          riskBreakdown.fx_conversion.fetchedAt ??
                          riskBreakdown.fx_conversion.rate_timestamp_iso;
                        return (
                          <>
                            FX conversion:{" "}
                            <strong>
                              1 {fxFrom} = {Number(riskBreakdown.fx_conversion.rate).toFixed(4)}{" "}
                              {fxTo}
                            </strong>{" "}
                            ({fxSrc}
                            {fxTs ? ` · ${new Date(fxTs).toUTCString()}` : ""}
                            {riskBreakdown.fx_conversion.stale ? " · STALE" : ""})
                            {fxSrc === "open.er-api" && (
                              <>
                                {" "}
                                ·{" "}
                                <a
                                  href="https://www.exchangerate-api.com"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="underline hover:text-foreground"
                                >
                                  Rates By Exchange Rate API
                                </a>
                              </>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  )}
                  {riskBreakdown.fx_status_message && (
                    <div className="text-[11px] text-warning">
                      {riskBreakdown.fx_status_message}
                    </div>
                  )}
                  {riskBreakdown.broker_spec_status && (
                    <div className="text-[11px] text-muted-foreground">
                      Broker contract spec: {riskBreakdown.broker_spec_status}
                    </div>
                  )}
                  {riskBreakdown.margin_assessment?.note && (
                    <div
                      className={cn(
                        "text-[11px]",
                        riskBreakdown.margin_assessment.sufficient === false
                          ? "font-semibold text-warning"
                          : "text-muted-foreground",
                      )}
                    >
                      Margin: {riskBreakdown.margin_assessment.note}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          {(data as any)?.risk_profile_applied && (
            <div className="mt-2 text-[11px] font-semibold text-muted-foreground">
              Risk profile applied: {(data as any).risk_profile_applied}
            </div>
          )}
          {(data as any)?.risk_profile_note && (
            <div className="mt-1 text-[11px] text-warning">{(data as any).risk_profile_note}</div>
          )}
        </div>
      ) : typeof data?.user_lot_size === "number" && data.user_lot_size > 0 ? (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Your Lot Size (Manual)</div>
          <div className="mt-1 text-2xl font-black">{data.user_lot_size}</div>
        </div>
      ) : null}

      {gateEntries.length > 0 && (
        <div className="rounded-2xl border border-border/60 bg-card">
          <div className="flex items-center px-4">
            <button
              onClick={() => setGatesOpen((v) => !v)}
              className="flex flex-1 items-center justify-between py-3 text-sm font-semibold"
            >
              View full gate breakdown
              <ChevronDown className={cn("h-4 w-4 transition", gatesOpen && "rotate-180")} />
            </button>
            <TutorialHint topic="Understanding Gates" className="ml-2" />
          </div>

          {gatesOpen && (
            <div className="divide-y divide-border/60 border-t border-border/60">
              {gateEntries.map(([k, v]) => (
                <div key={k} className="flex items-start gap-3 px-4 py-3">
                  {v?.pass || (v as any)?.passed ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-semibold capitalize">{k.replace(/_/g, " ")}</div>
                    {k === "gate_3_trigger" && Boolean(pendingType) && !(v?.pass || (v as any)?.passed) && (
                      <div className="mt-0.5 text-[11px] font-medium text-warning">
                        Pending order awaiting price trigger — resting setup remains valid until entry is reached or expires.
                      </div>
                    )}
                    {v?.detail && (
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {sanitizeMisleadingStopFloorCopy(
                          sanitizeSafetyUserMessage(v.detail) ?? v.detail,
                          stopDistanceInfo,
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {sanitizedOverallRationale && sanitizedOverallRationale !== sanitizedReasoningBlocks.find((b) => b.label === "Signal reasoning")?.v && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Overall rationale</div>
          <p className="mt-2 text-sm leading-relaxed">{sanitizedOverallRationale}</p>
        </div>
      )}

      {sanitizedWhatWouldFlip && (
          <div className="rounded-2xl border border-border/60 bg-card p-4">
            <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
              What would flip it
            </div>
            <p className="mt-2 text-sm leading-relaxed">{sanitizedWhatWouldFlip}</p>
          </div>
        )}

      {isPropFirm && sanitizedPropFirmNotes && (
        <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-primary">Prop firm notes</div>
          <p className="mt-2 text-sm leading-relaxed">{sanitizedPropFirmNotes}</p>
        </div>
      )}

      {accountSummary && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Account &amp; risk context
          </div>
          {accountSummary.items.length > 0 && (
            <dl className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {accountSummary.items.map((item) => (
                <div key={item.label} className="rounded-xl border border-border/50 bg-background/60 px-3 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    {item.label}
                  </dt>
                  <dd className="mt-0.5 text-xs font-semibold text-foreground">{item.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {accountSummary.note && (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{accountSummary.note}</p>
          )}
        </div>
      )}

      {data?.next_scan_suggestion && !showCheckBackCard && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            When to check again
          </div>
          <p className="mt-2 text-sm leading-relaxed">{data.next_scan_suggestion}</p>
        </div>
      )}

      {watchZones.length > 0 && (
        <NotifyMeAlert
          pair={pair}
          timeframe={timeframe}
          tradeId={tradeId}
          zones={watchZones}
          note={data?.next_scan_suggestion ?? null}
          disabled={sample}
        />
      )}

      {sample ? null : openPosAdvisory ? (
        <div className="rounded-2xl border border-border/60 bg-card p-3 text-center text-xs text-muted-foreground">
          Position-detection advisories stay private and cannot be published to the community feed.
        </div>
      ) : (data as any)?.auto_posted ? (
        <div className="rounded-2xl border border-success/40 bg-success/10 p-3 text-center text-xs font-semibold text-success">
          ✓ Auto-posted to your profile and the community feed ({(data as any).auto_post_unlock_cost ?? 50} CR
          to unlock). You can turn auto-posting off in Settings.
        </div>
      ) : !actionable ? (
        <div className="rounded-2xl border border-border/60 bg-card p-3 text-center text-xs text-muted-foreground">
          {isActionableBias(data?.trade_bias) && !hasLevels
            ? "Sharing is available for setups with an entry, stop and target — this scan has no valid entry location to unlock."
            : "Sharing is available for actionable setups only — a WAIT verdict has no entry, stop or target to unlock."}
        </div>
      ) : shared ? (
        <div className="rounded-2xl border border-success/40 bg-success/10 p-3 text-center text-xs font-semibold text-success">
          ✓ Shared to community feed
        </div>
      ) : (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">Share this setup to the community feed</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                Off by default — turn it on to publish this graded setup.
              </div>
            </div>
            <button
              role="switch"
              aria-checked={shareOpen}
              aria-label="Share this setup to the community feed"
              onClick={() => {
                setShareErr(null);
                setShareOpen((v) => !v);
              }}
              className={cn(
                "ml-auto mt-0.5 h-6 w-11 shrink-0 rounded-full border transition",
                shareOpen ? "border-primary bg-primary" : "border-border/60 bg-background",
              )}
            >
              <span
                className={cn(
                  "block h-4 w-4 rounded-full bg-background shadow transition",
                  shareOpen ? "ml-6 bg-primary-foreground" : "ml-1 bg-muted-foreground",
                )}
              />
            </button>
          </div>
          {shareOpen && (
          <div className="mt-4 border-t border-border/60 pt-3">
          <div className="text-sm font-semibold">Set unlock cost</div>
          <div className="mt-1 text-[11px] text-muted-foreground">Followers pay this many credits to unlock your full setup. You keep the creator revenue share set by the platform.</div>
          <div className="mt-3 flex items-center gap-2">
            <input
              type="number"
              min={0}
              max={10000}
              value={unlockCost}
              onChange={(e) => setUnlockCost(Math.max(0, Math.min(10000, Number(e.target.value) || 0)))}
              className="w-24 rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
            <span className="text-xs text-muted-foreground">CR</span>
            <Button
              size="sm"
              variant="hero"
              className="ml-auto"
              disabled={share.isPending}
              onClick={() => share.mutate()}
            >
              {share.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <>
                  <Share2 className="h-3.5 w-3.5" /> Confirm &amp; share
                </>
              )}
            </Button>
          </div>
          {shareErr && <div className="mt-2 text-xs text-destructive">{shareErr}</div>}
          </div>
          )}
        </div>
      )}

      {/* Anything a custom master prompt returns that the polished blocks above
          don't already show. Renders nothing for standard v23 output. */}
      <DynamicScanFields
        data={data}
        skip={["poi_zone_low", "poi_zone_high", "poi_zone_midpoint"]}
      />

      <WhatsAppChannelCard className="mt-4" />
    </div>

  );
}

function StatCard({ label, value, preserveEmpty = false }: { label: string; value: string; preserveEmpty?: boolean }) {
  if (!preserveEmpty && !hasResultValue(value)) return null;
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-3">
      <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="mt-1 text-sm font-semibold">{resultValue(value)}</div>
    </div>
  );
}

/** Tap-to-copy price level — used for both live and pending setups. */
function CopyStat({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const display = resultValue(value);
  if (!hasResultValue(value)) return null;
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(display);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        } catch {
          /* clipboard unavailable */
        }
      }}
      className="rounded-2xl border border-border/60 bg-card p-3 text-left transition hover:border-primary"
    >
      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
        {label}
        <Copy className="h-2.5 w-2.5" />
      </div>
      <div className="mt-1 text-sm font-semibold">{copied ? "Copied!" : display}</div>
    </button>
  );
}

/**
 * Binary-options result. No entry/SL/TP — binary platforms don't have them.
 * Direction, expiry window, confidence and a capped stake suggestion instead.
 */
function BinaryResultView({
  tradeId,
  scanJobId = null,
  data,
  pair,
  timeframe,
  scannedAt,
  userTimeZone = null,
  autoScanReminders = true,
  balance,
  accountCurrency = "USD",
  hasPaidEntitlement = false,
  onUpgrade,
}: {
  tradeId: string;
  scanJobId?: string | null;
  data: any;
  pair: string;
  timeframe?: string | null;
  scannedAt?: string;
  userTimeZone?: string | null;
  autoScanReminders?: boolean;
  balance?: number;
  accountCurrency?: string;
  hasPaidEntitlement?: boolean;
  onUpgrade?: () => void;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const [unlockCost, setUnlockCost] = useState(50);
  const [shared, setShared] = useState(false);
  const [shareErr, setShareErr] = useState<string | null>(null);
  const shareFn = useServerFn(shareTradeToFeed);
  const share = useMutation({
    mutationFn: () => shareFn({ data: { trade_id: tradeId, unlock_cost: unlockCost } }),
    onSuccess: () => {
      setShared(true);
      setShareOpen(false);
    },
    onError: (e: any) => setShareErr(e?.message || "Failed to share"),
  });

  const dir: "UP" | "DOWN" | null =
    data?.binary_direction === "UP" ? "UP" : data?.binary_direction === "DOWN" ? "DOWN" : null;
  const confidence = Math.max(0, Math.min(100, Math.round(Number(data?.confidence_pct ?? data?.score ?? 0))));
  const expiry: string = normalizeBinaryExpiryLabel(data?.binary_expiry, timeframe);
  const investPct = Math.min(
    BINARY_MAX_INVEST_PCT,
    Math.max(0.5, Number(data?.binary_invest_pct) || 1),
  );
  const stake = balance && balance > 0 ? (balance * investPct) / 100 : null;
  const binaryRefundBanner = formatPartialWaitRefundBanner(data as any);
  // Code-computed binary clock: next candle open after the scan, per-timeframe expiry.
  const clock = scannedAt
    ? binaryClock({ scannedAt, timeframe: data?.detected_timeframe ?? timeframe })
    : null;
  const otc = hasOtcFlag(data?.flags);
  const parsedBinaryExpiry =
    scannedAt && dir
      ? resolveAuthoritativeSetupExpiry({
          isBinary: true,
          scannedAt,
          timeframe: data?.detected_timeframe ?? timeframe,
          userTimeZone,
        })
      : null;
  const binaryReminderCtrl = useScanReminderController({
    tradeId,
    scanJobId,
    enabled: Boolean(tradeId) && tradeId !== "sample" && Boolean(parsedBinaryExpiry && dir),
  });
  const binaryExpiryControl = resolveScanReminderState({
    serverRow: binaryReminderCtrl.getRow("setup_expiry"),
    parsedReminder: parsedBinaryExpiry,
    invalidationBlocked: Boolean(data?.invalidation_triggered || data?.hard_block_triggered),
    masterEnabled: autoScanReminders,
    permission: binaryReminderCtrl.permission,
    busy: binaryReminderCtrl.isBusy("setup_expiry"),
    localDenied: binaryReminderCtrl.localDenied,
    localError: binaryReminderCtrl.getError("setup_expiry"),
  });

  return (
    <div className="mt-4 space-y-4">
      {otc && <OtcFeedBanner />}
      {clock && dir && <BinaryClockCard placeAt={clock.placeAt} expiresAt={clock.expiresAt} />}
      {parsedBinaryExpiry && dir && (
        <PendingValidUntilCard
          parsedReminder={parsedBinaryExpiry}
          userTimeZone={userTimeZone}
          reminderControl={binaryExpiryControl}
          showControls
          onActivate={() => binaryReminderCtrl.activate("setup_expiry")}
          onCancel={() => binaryReminderCtrl.cancel("setup_expiry")}
        />
      )}
      <div className="rounded-2xl border border-border/60 bg-card p-6 text-center">
        <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          {pair} · {timeframe} · Binary
        </div>
        <div
          className={cn(
            "mt-2 text-6xl font-black tracking-tight",
            dir === "UP" ? "text-success" : dir === "DOWN" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {dir ?? "NO TRADE"}
        </div>
        <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background px-3 py-1 text-[11px] font-semibold text-muted-foreground">
          <TrendingUp className="h-3.5 w-3.5" /> {confidence}% confidence
        </div>
      </div>

      {binaryRefundBanner.show && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-3 text-xs font-semibold text-warning">
          {binaryRefundBanner.message}
        </div>
      )}

      <FreeScanResultSection
        data={data}
        hasPaidEntitlement={hasPaidEntitlement}
        onUpgrade={onUpgrade}
      />

      <div className="grid grid-cols-2 gap-2">
        <StatCard label="Recommended expiry" value={expiry} />
        <StatCard label="Confidence" value={`${confidence}/100`} />
      </div>

      <div className="rounded-2xl border border-primary/40 bg-primary/5 p-4">
        <div className="text-[11px] font-bold uppercase tracking-widest text-primary">
          Suggested investment
        </div>
        <div className="mt-1 text-2xl font-black">
          {investPct.toFixed(1)}% of balance
          {stake != null && (
            <span className="ml-2 text-sm font-semibold text-muted-foreground">
              ≈ {formatAccountMoney(stake, accountCurrency)}
            </span>
          )}
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          Capped at {BINARY_MAX_INVEST_PCT}% of your balance per trade.
        </p>
        {(data as any)?.risk_profile_applied && (
          <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
            Risk profile applied: {(data as any).risk_profile_applied}
          </p>
        )}
        {(data as any)?.risk_profile_note && (
          <p className="mt-1 text-[11px] text-warning">{(data as any).risk_profile_note}</p>
        )}
      </div>

      <div className="flex items-start gap-2 rounded-2xl border border-destructive/40 bg-destructive/10 p-3 text-xs font-semibold text-destructive">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{data?.binary_note || BINARY_RISK_NOTE}</span>
      </div>

      {data?.overall_rationale && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Why this direction
          </div>
          <p className="mt-2 text-sm leading-relaxed">{data.overall_rationale}</p>
        </div>
      )}

      {typeof data?.what_would_flip_it === "string" && data.what_would_flip_it.trim() && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            What would flip it
          </div>
          <p className="mt-2 text-sm leading-relaxed">{data.what_would_flip_it}</p>
        </div>
      )}

      {!dir ? (
        <div className="rounded-2xl border border-border/60 bg-card p-3 text-center text-xs text-muted-foreground">
          {data?.no_entry_reason || "No readable directional edge on this chart — sharing is off."}
        </div>
      ) : shared ? (
        <div className="rounded-2xl border border-success/40 bg-success/10 p-3 text-center text-xs font-semibold text-success">
          ✓ Shared to community feed
        </div>
      ) : (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">Share this signal to the community feed</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                Off by default — turn it on to publish this binary call.
              </div>
            </div>
            <button
              role="switch"
              aria-checked={shareOpen}
              aria-label="Share this signal to the community feed"
              onClick={() => {
                setShareErr(null);
                setShareOpen((v) => !v);
              }}
              className={cn(
                "ml-auto mt-0.5 h-6 w-11 shrink-0 rounded-full border transition",
                shareOpen ? "border-primary bg-primary" : "border-border/60 bg-background",
              )}
            >
              <span
                className={cn(
                  "block h-4 w-4 rounded-full shadow transition",
                  shareOpen ? "ml-6 bg-primary-foreground" : "ml-1 bg-muted-foreground",
                )}
              />
            </button>
          </div>
          {shareOpen && (
            <div className="mt-4 border-t border-border/60 pt-3">
              <div className="text-sm font-semibold">Set unlock cost</div>
              <div className="mt-3 flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={unlockCost}
                  onChange={(e) =>
                    setUnlockCost(Math.max(0, Math.min(10000, Number(e.target.value) || 0)))
                  }
                  className="w-24 rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                />
                <span className="text-xs text-muted-foreground">CR</span>
                <Button
                  size="sm"
                  variant="hero"
                  className="ml-auto"
                  disabled={share.isPending}
                  onClick={() => share.mutate()}
                >
                  {share.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <>
                      <Share2 className="h-3.5 w-3.5" /> Confirm &amp; share
                    </>
                  )}
                </Button>
              </div>
              {shareErr && <div className="mt-2 text-xs text-destructive">{shareErr}</div>}
            </div>
          )}
        </div>
      )}

      <DynamicScanFields
        data={data}
        skip={["poi_zone_low", "poi_zone_high", "poi_zone_midpoint"]}
      />
    </div>

  );
}

const ACTION_STYLES: Record<string, string> = {
  HOLD: "border-primary/50 bg-primary/10 text-primary",
  "MOVE SL TO BREAKEVEN": "border-success/50 bg-success/10 text-success",
  "TRAIL SL": "border-success/50 bg-success/10 text-success",
  "PARTIAL CLOSE": "border-amber-500/50 bg-amber-500/10 text-amber-400",
  "CLOSE NOW": "border-destructive/50 bg-destructive/10 text-destructive",
};

function PositionResultCard({
  p,
  index,
  pair,
  timeframe,
}: {
  p: any;
  index: number;
  pair: string;
  timeframe?: string | null;
}) {
  const action = String(p?.recommended_action || "HOLD").toUpperCase();
  const style = ACTION_STYLES[action] ?? ACTION_STYLES.HOLD;
  const noPosition = !hasResultValue(p?.entry);
  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex items-center gap-2">
        <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
          {p?.label || `Position ${index + 1}`}
        </div>
        <span className="ml-auto rounded-full border border-border/60 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
          {p?.source === "chart_detected"
            ? "Detected from chart"
            : p?.source === "user_input"
              ? "You entered this"
              : "Not found"}
        </span>
      </div>

      <div className={cn("mt-3 rounded-xl border p-4 text-center", style)}>
        <div className="text-[10px] font-bold uppercase tracking-widest opacity-80">
          Recommended action (advisory)
        </div>
        <div className="mt-1 text-xl font-black leading-tight">{action}</div>
        {typeof p?.confidence_pct === "number" && (
          <div className="mt-1 text-[11px] font-semibold opacity-80">
            {Math.round(p.confidence_pct)}% confidence
          </div>
        )}
        {action === "HOLD" && p?.hold_strength && (
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-current/40 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest">
            Hold strength · {p.hold_strength}
          </div>
        )}
        <div className="mt-1.5 text-[11px] opacity-80">
          You stay in complete control — hold, close, move to breakeven, or trail only if you agree.
        </div>
      </div>

      {p?.guardrail_note && (
        <div className="mt-3 rounded-xl border border-destructive/40 bg-destructive/10 p-3">
          <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-destructive">
            <AlertTriangle className="h-3.5 w-3.5" /> Safety override
          </div>
          <p className="mt-1 text-sm leading-relaxed">{p.guardrail_note}</p>
        </div>
      )}

      {p?.part10_note && (
        <div className="mt-3 rounded-xl border border-primary/40 bg-primary/5 p-3 text-xs leading-relaxed text-muted-foreground">
          {p.part10_note}
        </div>
      )}

      {noPosition ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No open position could be read from the chart — add your entry, SL and TP on the scan
          screen for a precise management call.
        </p>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          <StatCard label="Pair" value={`${pair}${timeframe ? ` · ${timeframe}` : ""}`} />
          <StatCard label="Direction" value={String(p.direction ?? "—")} />
          <StatCard label="Entry" value={p.entry != null ? String(p.entry) : "—"} />
          <StatCard label="Current price" value={p.current_price != null ? String(p.current_price) : "—"} />
          <StatCard
            label="Floating"
            value={
              p.floating_status && p.floating_status !== "unknown"
                ? [
                    `${Number(p.floating_pips ?? 0) >= 0 ? "+" : "−"}${Math.abs(Number(p.floating_pips ?? 0))} pips`,
                    p.floating_cash_est != null
                      ? `${p.floating_cash_converted ? "≈ " : ""}${p.floating_cash_est < 0 ? "−" : "+"}${Math.abs(Number(p.floating_cash_est)).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${p.floating_cash_currency ?? ""} est.`.trim()
                      : null,
                    p.floating_status === "flat" ? "≈ breakeven" : p.floating_status,
                  ]
                    .filter(Boolean)
                    .join(" / ")
                : "Unknown"
            }
          />
          <StatCard
            label="TP progress"
            value={typeof p?.progress_to_tp_pct === "number" ? `${p.progress_to_tp_pct}%` : "—"}
          />
          <StatCard
            label="Unrealized R"
            value={
              typeof p?.unrealized_r === "number"
                ? `${p.unrealized_r >= 0 ? "+" : "−"}${Math.abs(p.unrealized_r).toFixed(2)}R`
                : "Unverified"
            }
          />
          <StatCard label="Current SL" value={p.sl != null ? String(p.sl) : "No stop"} />
          <StatCard
            label="Original SL"
            value={
              p?.original_sl != null
                ? String(p.original_sl)
                : p?.protection_status === "protected_breakeven" || p?.protection_status === "protected_trailing"
                  ? "Unverified (moved)"
                  : "—"
            }
          />
          <StatCard label="Current TP" value={p.tp != null ? String(p.tp) : "—"} />
          <StatCard label="Lot size" value={p.lot_size != null ? String(p.lot_size) : "—"} />
          <StatCard
            label="Protection"
            value={
              p?.protection_status === "protected_trailing"
                ? "Trailing SL"
                : p?.protection_status === "protected_breakeven"
                  ? "At breakeven"
                  : p?.protection_status === "no_stop"
                    ? "No stop set"
                    : "Initial stop"
            }
          />
        </div>
      )}

      {p?.cost_note && (
        <div
          className={cn(
            "mt-3 rounded-xl border p-3 text-[11px] leading-relaxed",
            p.within_cost_band
              ? "border-warning/40 bg-warning/10"
              : "border-border bg-muted/40 text-muted-foreground",
          )}
        >
          {p.cost_note}
        </div>
      )}

      {hasResultValue(p?.new_sl) && (
        <div className="mt-3 rounded-xl border border-success/40 bg-success/10 p-3">
          <div className="text-[10px] font-bold uppercase tracking-widest text-success">
            Suggested new stop loss
          </div>
          <div className="mt-1 text-xl font-black">{resultValue(p.new_sl)}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            Move your stop only if you agree with the reasoning — you stay in control of the trade.
          </div>
        </div>
      )}

      {p?.position_pnl_note && (
        <div className="mt-3 flex gap-2 text-sm leading-relaxed">
          <TrendingUp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span>{p.position_pnl_note}</span>
        </div>
      )}

      {p?.management_reasoning && (
        <div className="mt-3">
          <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
            Reasoning
          </div>
          <p className="mt-1 text-sm leading-relaxed">{p.management_reasoning}</p>
        </div>
      )}

      {p?.invalidation_level && (
        <div className="mt-3 rounded-xl border border-destructive/40 bg-destructive/10 p-3">
          <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-destructive">
            <AlertTriangle className="h-3.5 w-3.5" /> What changes this recommendation
          </div>
          <p className="mt-1 text-sm leading-relaxed">{p.invalidation_level}</p>
        </div>
      )}

      {p?.next_check_trigger && (
        <div className="mt-3">
          <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
            Next check trigger
          </div>
          <p className="mt-1 text-sm leading-relaxed">{p.next_check_trigger}</p>
        </div>
      )}
    </div>
  );
}

export function ManagementResultView({
  data,
  pair,
  timeframe,
  tradeId,
  scanJobId = null,
  scannedAt,
  userTimeZone = null,
  autoScanReminders = true,
  hasPaidEntitlement = false,
  onUpgrade,
}: {
  data: any;
  pair: string;
  timeframe?: string | null;
  tradeId: string;
  scanJobId?: string | null;
  scannedAt?: string;
  userTimeZone?: string | null;
  autoScanReminders?: boolean;
  hasPaidEntitlement?: boolean;
  onUpgrade?: () => void;
}) {
  const pos = data?.open_position ?? {};
  const list: any[] =
    Array.isArray(data?.positions) && data.positions.length
      ? data.positions
      : [
          {
            ...pos,
            label: "Position 1",
            recommended_action: data?.recommended_action,
            new_sl: data?.new_sl,
            management_reasoning: data?.management_reasoning,
            invalidation_level: data?.invalidation_level,
            next_check_trigger: data?.next_check_trigger,
            position_pnl_note: data?.position_pnl_note,
            confidence_pct: data?.confidence_pct,
          },
        ];
  const exposure: string | null = data?.exposure_warning ?? null;
  const prev: { action: string; at: string }[] = Array.isArray(data?.previous_actions)
    ? data.previous_actions
    : [];
  const watchZones: string[] = (() => {
    const raw = data?.key_levels_watch;
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,;]/) : [];
    return list.map((z: any) => String(z).trim()).filter(Boolean).slice(0, 3);
  })();
  // Dynamic management Check Back reminders strictly use AI-parsed future schedules.
  const parsedMgmtCheckBack = scannedAt
    ? parseCheckBackReminder(data as any, { scannedAt, userTimeZone })
    : null;
  const mgmtQualitative =
    typeof data?.next_check_trigger === "string" && data.next_check_trigger.trim()
      ? data.next_check_trigger.trim()
      : null;
  const mgmtReminderCtrl = useScanReminderController({
    tradeId,
    scanJobId,
    enabled: Boolean(tradeId) && tradeId !== "sample",
  });
  const mgmtCheckBackControl = resolveScanReminderState({
    serverRow: mgmtReminderCtrl.getRow("check_back"),
    parsedReminder: parsedMgmtCheckBack,
    invalidationBlocked: Boolean(data?.invalidation_triggered || data?.hard_block_triggered),
    masterEnabled: autoScanReminders,
    permission: mgmtReminderCtrl.permission,
    busy: mgmtReminderCtrl.isBusy("check_back"),
    localDenied: mgmtReminderCtrl.localDenied,
    localError: mgmtReminderCtrl.getError("check_back"),
  });
  return (
    <div className="mt-4 space-y-4">
      {(parsedMgmtCheckBack || mgmtQualitative) && (
        <CheckBackCard
          parsedReminder={parsedMgmtCheckBack}
          qualitativeNote={mgmtQualitative}
          reminderControl={mgmtCheckBackControl}
          showControls
          onActivate={() => mgmtReminderCtrl.activate("check_back")}
          onCancel={() => mgmtReminderCtrl.cancel("check_back")}
        />
      )}
      <FreeScanResultSection
        data={data}
        hasPaidEntitlement={hasPaidEntitlement}
        onUpgrade={onUpgrade}
      />
      {exposure && (
        <div className="rounded-2xl border border-amber-500/50 bg-amber-500/10 p-4">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5" /> Combined exposure warning
          </div>
          <p className="mt-2 text-sm leading-relaxed">{exposure}</p>
        </div>
      )}

      {Array.isArray(data?.coach_notes) && data.coach_notes.length > 0 && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-warning">
            Management & risk notes
          </div>
          <ul className="mt-2 space-y-1 text-xs leading-relaxed text-muted-foreground">
            {data.coach_notes.map((note: string, i: number) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Activity className="h-4 w-4 text-primary" />
        <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
          {list.length} open {list.length === 1 ? "position" : "positions"} · {pair}
          {timeframe ? ` · ${timeframe}` : ""}
        </div>
      </div>

      {list.map((p, i) => (
        <PositionResultCard key={i} p={p} index={i} pair={pair} timeframe={timeframe} />
      ))}

      {prev.length > 0 && (
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            Previous checks on this position
          </div>
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {prev.map((p, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">{p.action}</span>
                <span>{new Date(p.at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {Number(data?.charged_credits ?? 0) > 0 && (
        <div className="rounded-2xl border border-border/60 bg-card/60 p-3 text-[11px] text-muted-foreground">
          {Number((data as any)?.continuation_credit_applied ?? 0) > 0
            ? `Management continuation charged ${data.charged_credits} CR (${(data as any).continuation_credit_applied} CR prior review fee applied — ${Number(data.charged_credits) + Number((data as any).continuation_credit_applied)} CR combined).`
            : `Management check charged ${data.charged_credits} CR — lighter than a full entry scan.`}
        </div>
      )}

      {watchZones.length > 0 && (
        <NotifyMeAlert
          pair={pair}
          timeframe={timeframe}
          tradeId={tradeId}
          zones={watchZones}
          note={data?.next_check_trigger ?? data?.alert_text ?? null}
        />
      )}

      <div className="rounded-2xl border border-border/60 bg-card p-3 text-center text-xs text-muted-foreground">
        <Lock className="mr-1 inline h-3 w-3" /> Management checks stay private — only new setups can
        be shared to the feed.

      <DynamicScanFields
        data={data}
        skip={["poi_zone_low", "poi_zone_high", "poi_zone_midpoint"]}
      />
    </div>

    </div>
  );
}

function BigScoreRing({ value }: { value: number }) {
  const size = 120;
  const stroke = 10;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c - (value / 100) * c;
  return (
    <div className="relative mx-auto grid place-items-center" style={{ width: size, height: size }}>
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
      <div className="absolute flex flex-col items-center">
        <span className="text-3xl font-black">{value}</span>
        <span className="text-[10px] uppercase tracking-widest text-muted-foreground">Score</span>
      </div>
    </div>
  );
}