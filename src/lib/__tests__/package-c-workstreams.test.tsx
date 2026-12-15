import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  computeFinancialOverview,
  parseExplicitLegacyCreditTxEvidence,
  previewHistoricalPaymentReconciliation,
  resolveFinanceDateRange,
  type AdminExpenseRecord,
  type AdminOtherIncomeRecord,
  type FinanceCreditTxInput,
  type FinancePaymentIntentInput,
} from "@/lib/admin-finance.server";
import {
  bucketScanTrends,
  categorizeScanFailure,
  isScanJobSuccessStatus,
  summarizeServiceHealth,
  type ServiceHealthItem,
} from "@/lib/admin-health-roi.server";
import {
  buildUtmCampaignUrl,
  checkDeliveryEligibility,
  classifyCampaignDeliveryFailure,
  planBoundedCampaignBatch,
} from "@/lib/admin-retention.server";
import {
  getBackupDrInventory,
} from "@/lib/backup-dr.server";
import {
  getNativePushReadiness,
} from "@/lib/native-push";
import {
  getFcmServerReadiness,
  selectPreferredPushChannels,
} from "@/lib/native-push.server";
import {
  isCacheableStaticAssetPath,
  isForbiddenOfflineApiUrl,
} from "@/lib/offline-shell";
import {
  ensureDedicatedPushWorkerRegistration,
  ensurePushWorkerRegistration,
  inspectDevicePushState,
  PUSH_DEDICATED_SCOPE,
  type ServiceWorkerContainerLike,
} from "@/lib/push";
import { assessAdMobSsvReadiness } from "@/lib/rewarded-ads.server";
import {
  getLeaderboardRoiCaveat,
  isExtremeRoiValue,
  isMalformedRiskPerTradePct,
  previewAdjustableRoiCalculation,
} from "@/lib/roi-integrity";
import {
  classifyScanExecutionFailure,
  computeScanLeaseExpiryIso,
  estimateCloudflareQueuesCostUsd,
  isScanLeaseExpired,
  shouldSuppressRefundBecauseResultPersisted,
} from "@/lib/scan-durability.server";
import {
  evaluateStorageCleanupCandidates,
  getStorageTargetReadiness,
  planChartMigrationManifest,
} from "@/lib/storage-lifecycle.server";

describe("Package C — C01 Financial Reporting & Historical Reconciliation", () => {
  it("extracts explicit ₦/NGN monetary evidence from legacy credit_transactions without inventing values from credits", () => {
    const sub = parseExplicitLegacyCreditTxEvidence({
      type: "subscription",
      description: "Weekly Pro subscription ₦3950",
      reference: "ntsub_abc123",
    });
    expect(sub.hasExplicitEvidence).toBe(true);
    expect(sub.grossAmountNgn).toBe(3950);
    expect(sub.planId).toBe("weekly");
    expect(sub.provider).toBe("korapay");

    const topup = parseExplicitLegacyCreditTxEvidence({
      type: "topup",
      description: "Paystack top-up ₦6,500",
      reference: "pay_123",
    });
    expect(topup.hasExplicitEvidence).toBe(true);
    expect(topup.grossAmountNgn).toBe(6500);
    expect(topup.provider).toBe("paystack");

    const missing = parseExplicitLegacyCreditTxEvidence({
      type: "topup",
      description: "Manual grant 500 credits",
      reference: "legacy-no-amount",
    });
    expect(missing.hasExplicitEvidence).toBe(false);
    expect(missing.grossAmountNgn).toBeNull();
  });

  it("includes explicit legacy descriptions in Confirmed Cash Receipts & Source Breakdown while keeping un-priced rows incomplete", () => {
    const range = resolveFinanceDateRange("custom", "2026-10-01", "2026-10-31");
    const creditTxs: FinanceCreditTxInput[] = [
      {
        id: "tx-1",
        user_id: "u1",
        amount: 0,
        type: "subscription",
        credit_source_type: "subscription_credits",
        reference: "ntsub_1",
        description: "Weekly Pro subscription ₦3950",
        created_at: "2026-10-12T12:00:00.000Z",
      },
      {
        id: "tx-2",
        user_id: "u2",
        amount: 100,
        type: "topup",
        credit_source_type: "purchased",
        reference: "nt_2",
        description: "Korapay top-up ₦1000",
        created_at: "2026-10-08T09:00:00.000Z",
      },
      {
        id: "tx-missing",
        user_id: "u3",
        amount: 250,
        type: "topup",
        credit_source_type: "purchased",
        reference: "no-price-ref",
        description: "Granted credits without price",
        created_at: "2026-10-09T09:00:00.000Z",
      },
    ];

    const overview = computeFinancialOverview({
      paymentIntents: [],
      creditTransactions: creditTxs,
      expenses: [] as AdminExpenseRecord[],
      otherIncome: [] as AdminOtherIncomeRecord[],
      creatorPayouts: [],
      dateRange: range,
    });

    expect(overview.subscriptionCashReceipts.weeklyNgn).toBe(3950);
    expect(overview.creditTopupCashReceiptsNgn).toBe(1000);
    expect(overview.grossCashReceiptsNgn).toBe(4950);
    expect(overview.receiptsSourceBreakdown?.legacyDescriptionNgn).toBe(4950);
    expect(overview.receiptsSourceBreakdown?.legacyDescriptionCount).toBe(2);
    expect(overview.dataQualityWarnings.legacyIncompleteCount).toBe(1);
    expect(overview.dataQualityWarnings.legacyIncompleteRefs).toEqual(["no-price-ref"]);
    expect(overview.paymentProcessingFeesNgn).toBeNull();
  });

  it("supports Africa/Lagos (WAT UTC+1) date boundary shift without affecting UTC default", () => {
    const fixedNow = new Date("2026-12-15T23:30:00.000Z"); // Already 2026-12-16 00:30 WAT!
    const utcRange = resolveFinanceDateRange("today", null, null, fixedNow, "UTC");
    const watRange = resolveFinanceDateRange("today", null, null, fixedNow, "Africa/Lagos");
    expect(utcRange.startDate).toBe("2026-12-15");
    expect(watRange.startDate).toBe("2026-12-16");
    expect(watRange.startIso).toBe("2026-12-15T23:00:00.000Z");
  });

  it("builds non-destructive historical reconciliation preview excluding payment_intent-matched refs", () => {
    const items = previewHistoricalPaymentReconciliation({
      paymentIntents: [
        {
          id: "pi-1",
          reference: "nt_already",
          user_id: "u1",
          provider: "korapay",
          kind: "topup",
          plan_id: null,
          amount: 1000,
          currency: "NGN",
          fx_rate_ngn_per_usd: null,
          ngn_equivalent: null,
          provider_fee: 15,
          credits: 100,
          status: "confirmed",
          provider_status: "success",
          reconciliation_status: "matched",
          reconciliation_note: null,
          reconciled_at: null,
          reconciled_by: null,
          confirmed_at: "2026-12-11T10:00:00.000Z",
          created_at: "2026-12-11T10:00:00.000Z",
        } as FinancePaymentIntentInput,
      ],
      creditTransactions: [
        {
          id: "tx-matched",
          user_id: "u1",
          amount: 100,
          type: "topup",
          credit_source_type: "purchased",
          reference: "nt_already",
          description: "Korapay top-up ₦1000",
          created_at: "2026-12-11T10:00:00.000Z",
        },
        {
          id: "tx-hist",
          user_id: "u2",
          amount: 0,
          type: "subscription",
          credit_source_type: "subscription_credits",
          reference: "ntsub_legacy",
          description: "Monthly Pro subscription ₦9950",
          created_at: "2026-11-15T10:00:00.000Z",
        },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.sourceRecordId).toBe("tx-hist");
    expect(items[0]?.explicitGrossNgn).toBe(9950);
  });
});

describe("Package C — C02 & C03 Scanner Monitoring & Service Health Rollup", () => {
  it("recognizes done/succeeded/completed scan jobs and excludes stale >15m outliers from daily avg", () => {
    expect(isScanJobSuccessStatus("done")).toBe(true);
    expect(isScanJobSuccessStatus("succeeded")).toBe(true);
    expect(isScanJobSuccessStatus("completed")).toBe(true);
    expect(isScanJobSuccessStatus("error")).toBe(false);

    expect(categorizeScanFailure("ai_overloaded")).toBe("ai_rate_limit");
    expect(categorizeScanFailure("analysis_failed")).toBe("ai_provider_error");
    expect(categorizeScanFailure("timeout")).toBe("timeout");

    const trends = bucketScanTrends(
      [
        { status: "done", error_code: null, created_at: "2026-12-14T10:00:00.000Z", duration_ms: 8200 },
        { status: "done", error_code: null, created_at: "2026-12-14T11:00:00.000Z", duration_ms: 43_217_660 },
        { status: "error", error_code: "timeout", created_at: "2026-12-14T12:00:00.000Z", duration_ms: 60_000 },
      ],
      Date.parse("2026-12-14T15:00:00.000Z"),
    );

    expect(trends).toHaveLength(1);
    expect(trends[0]?.succeeded).toBe(2);
    expect(trends[0]?.timedOut).toBe(1);
    expect(trends[0]?.avgDurationMs).toBe(8200);
  });

  it("propagates critical and warning threshold breaches into overall system status", () => {
    const healthyServices: ServiceHealthItem[] = [
      {
        id: "db",
        name: "Database",
        category: "database",
        status: "healthy",
        reason: "ok",
        last_checked: "2026-12-15T12:00:00.000Z",
        latencyMs: 12,
        probeType: "live_check",
      },
    ];
    expect(summarizeServiceHealth(healthyServices).overall).toBe("healthy");
    const degraded = summarizeServiceHealth(healthyServices, [
      { label: "Scan Failure Rate", status: "critical" },
    ]);
    expect(degraded.overall).toBe("degraded");
    expect(degraded.reason).toContain("Scan Failure Rate");
  });
});

describe("Package C — C05 Rewarded Ads & C06 ROI Integrity", () => {
  it("assesses AdMob SSV readiness without forging cryptographic verification", () => {
    const ssv = assessAdMobSsvReadiness({});
    expect(ssv.verified).toBe(false);
    expect(ssv.missingDependencies).toContain("transaction_id");
    expect(ssv.verifierKeysUrl).toContain("gstatic.com/admob/reward/verifier-keys.json");
  });

  it("flags malformed risk % and supports adjustable ROI preview without policy lock-in", () => {
    expect(isMalformedRiskPerTradePct(15000)).toBe(true);
    expect(isMalformedRiskPerTradePct(0)).toBe(true);
    expect(isMalformedRiskPerTradePct(1.5)).toBe(false);
    expect(isExtremeRoiValue(147900)).toBe(true);

    const caveat = getLeaderboardRoiCaveat({ roi: 147900, riskPerTradePct: 50 });
    expect(caveat.flagged).toBe(true);
    expect(caveat.badge).toBe("Risk % review");

    const preview2Pct = previewAdjustableRoiCalculation({
      trades: [
        { status: "WIN", result_r: 2, risk_reward_ratio: 2, settlement_verified: true, closed_at: "2026-12-01" },
        { status: "WIN", result_r: 3, risk_reward_ratio: 3, settlement_verified: false, closed_at: "2026-12-02" },
      ],
      riskPerTradePct: 2,
      verifiedOnly: true,
    });
    expect(preview2Pct.sampleCount).toBe(1);
    expect(preview2Pct.roiPct).toBe(4);
  });
});

describe("Package C — C08 Engagement Eligibility, Batching & Retries", () => {
  it("enforces channel unsubscribe, suppression lists, batching, and retry classification", () => {
    const unsubEmail = checkDeliveryEligibility({
      isTransactional: false,
      channel: "email",
      marketingOptOut: false,
      marketingEmailUnsubscribed: true,
      hasExplicitEmailOptIn: true,
      notificationsEnabled: true,
      lastDeliveredAtMs: null,
      frequencyCapHours: 72,
      quietHoursStart: 22,
      quietHoursEnd: 7,
      userLocalHour: 12,
      existingIdempotencyKeys: new Set(),
      idempotencyKey: "k1",
    });
    expect(unsubEmail).toEqual({ eligible: false, skipReason: "email_unsubscribed" });

    const suppressed = checkDeliveryEligibility({
      isTransactional: false,
      channel: "email",
      suppressedRecipient: true,
      marketingOptOut: false,
      hasExplicitEmailOptIn: true,
      notificationsEnabled: true,
      lastDeliveredAtMs: null,
      frequencyCapHours: 72,
      quietHoursStart: 22,
      quietHoursEnd: 7,
      userLocalHour: 12,
      existingIdempotencyKeys: new Set(),
      idempotencyKey: "k2",
    });
    expect(suppressed).toEqual({ eligible: false, skipReason: "suppressed_recipient" });

    expect(planBoundedCampaignBatch(["a", "b", "c", "d", "e"], 2)).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e"],
    ]);

    const transient = classifyCampaignDeliveryFailure({
      errorMessage: "429 rate limit exceeded",
      attemptCount: 0,
      maxRetries: 2,
      nowMs: 1_000_000,
    });
    expect(transient.retryable).toBe(true);
    expect(transient.suppressRecipient).toBe(false);

    const bounced = classifyCampaignDeliveryFailure({
      errorMessage: "550 permanent bounce",
      attemptCount: 0,
    });
    expect(bounced.retryable).toBe(false);
    expect(bounced.suppressRecipient).toBe(true);

    expect(
      buildUtmCampaignUrl({
        baseUrl: "https://njikotrade.com/wallet",
        utmSource: "resend",
        utmMedium: "email",
        utmCampaign: "dec_renewal",
      }),
    ).toBe("https://njikotrade.com/wallet?utm_source=resend&utm_medium=email&utm_campaign=dec_renewal");
  });
});

describe("Package C — C09, C10, C11 SW Separation, FCM & Offline Safety", () => {
  it("preserves foreign /sw.js untouched while registering /push-sw.js under dedicated /push/ scope", async () => {
    const registeredCalls: Array<{ url: string; scope?: string }> = [];
    const foreignRootReg = { active: { scriptURL: "https://njikotrade.com/sw.js" } };
    const scopedPushReg = {
      active: { scriptURL: "https://njikotrade.com/push-sw.js" },
      pushManager: {
        getSubscription: vi.fn(async () => null),
        subscribe: vi.fn(),
      },
    };

    const swContainer: ServiceWorkerContainerLike = {
      getRegistration: vi.fn(async (scope?: string) =>
        scope === "/" ? foreignRootReg : undefined,
      ),
      register: vi.fn(async (url: string, opts?: RegistrationOptions) => {
        registeredCalls.push({ url, scope: opts?.scope });
        return scopedPushReg;
      }),
      ready: Promise.resolve(foreignRootReg),
    };

    // Strict root-only check still sees Monetag conflict and never overwrites `/`
    const strict = await ensurePushWorkerRegistration(swContainer);
    expect(strict.conflict).toBe(true);
    expect(registeredCalls).toHaveLength(0);

    // Scoped fallback cleanly isolates `/push/` without modifying `/`
    const fallback = await ensureDedicatedPushWorkerRegistration(swContainer);
    expect(fallback.conflict).toBe(false);
    expect(fallback.status).toBe("ready");
    expect(registeredCalls).toEqual([{ url: "/push-sw.js", scope: PUSH_DEDICATED_SCOPE }]);

    const snap = await inspectDevicePushState({
      swContainer,
      enabled: false,
      allowScopedFallback: true,
    });
    expect(snap.swScopeConflict).toBe(false);

    // Verify Monetag public/sw.js file stays intact and untouched
    const swPath = path.resolve(process.cwd(), "public/sw.js");
    expect(fs.existsSync(swPath)).toBe(true);
    expect(fs.readFileSync(swPath, "utf8")).toContain("3nbf4.com");
  });

  it("reports FCM readiness honestly and deduplicates Android web targets against active native FCM tokens", () => {
    const clientReadiness = getNativePushReadiness();
    expect(clientReadiness.pluginAvailable).toBe(false);
    const serverReadiness = getFcmServerReadiness();
    expect(serverReadiness.fcmConfigured).toBe(false);

    const dedup = selectPreferredPushChannels({
      nativeDevices: [{ id: "nat-1", platform: "android", notifications_enabled: true }],
      webSubscriptions: [
        { id: "web-android", user_agent: "Mozilla/5.0 (Linux; Android 14; wv)" },
        { id: "web-desktop", user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
      ],
    });
    expect(dedup.nativeTargets).toHaveLength(1);
    expect(dedup.suppressedMobileWebCount).toBe(1);
    expect(dedup.webTargets.map((w) => w.id)).toEqual(["web-desktop"]);
  });

  it("excludes authenticated APIs, balances, subscriptions, and scan endpoints from offline caching", () => {
    expect(isCacheableStaticAssetPath("/offline.html")).toBe(true);
    expect(isCacheableStaticAssetPath("/assets/app.js")).toBe(true);
    expect(isForbiddenOfflineApiUrl("https://xyz.supabase.co/auth/v1/token")).toBe(true);
    expect(isForbiddenOfflineApiUrl("https://njikotrade.com/api/wallet/balance")).toBe(true);
    expect(isForbiddenOfflineApiUrl("https://njikotrade.com/_serverFn/scan")).toBe(true);
    expect(isForbiddenOfflineApiUrl("https://njikotrade.com/assets/logo.png")).toBe(false);
  });
});

describe("Package C — C12, C13, C14, C17 Storage, Durability & DR", () => {
  it("plans deduped chart migration manifest & strictly protects referenced, shared, proof, and active-job objects", () => {
    const manifest = planChartMigrationManifest({
      trades: [
        { id: "t1", image_url: "u1/chart.png", settlement_proof_path: "u1/proof.png", shared: true },
        { id: "t2", image_url: "https://legacy.lovable.app/img.png", settlement_proof_path: null, shared: false },
      ],
    });
    expect(manifest.deduplicatedRefsCount).toBe(3);
    expect(manifest.externalLegacyCount).toBe(1);
    expect(manifest.relativePathCount).toBe(2);

    const cleanup = evaluateStorageCleanupCandidates({
      objects: [
        { bucket: "chart-uploads", path: "u1/chart.png", sizeBytes: 1000, createdAt: "2026-09-01T00:00:00Z" },
        { bucket: "trade-proofs", path: "u1/proof.png", sizeBytes: 2000, createdAt: "2026-09-01T00:00:00Z" },
        { bucket: "chart-uploads", path: "u1/active.png", sizeBytes: 1500, createdAt: "2026-09-01T00:00:00Z" },
        { bucket: "chart-uploads", path: "u1/orphan-old.png", sizeBytes: 3000, createdAt: "2026-09-01T00:00:00Z" },
      ],
      referencedImagePaths: new Set(["u1/chart.png"]),
      referencedProofPaths: new Set(["u1/proof.png"]),
      sharedTradeImagePaths: new Set(["u1/chart.png"]),
      activeScanJobPaths: new Set(["u1/active.png"]),
      cutoffDays: 30,
      nowMs: Date.parse("2026-12-15T00:00:00Z"),
    });

    expect(cleanup.protectedObjects.map((o) => o.path)).toEqual([
      "u1/chart.png",
      "u1/proof.png",
      "u1/active.png",
    ]);
    expect(cleanup.candidates.map((o) => o.path)).toEqual(["u1/orphan-old.png"]);
    expect(cleanup.totalCandidateBytes).toBe(3000);
    expect(getStorageTargetReadiness().recommendedRetentionPolicy.length).toBeGreaterThanOrEqual(3);
  });

  it("enforces scan lease expiration, saved-result precedence over refund, and Cloudflare Queues cost estimate", () => {
    const expiry = computeScanLeaseExpiryIso(1_000_000, 90_000);
    expect(isScanLeaseExpired(expiry, 1_100_000)).toBe(true);
    expect(isScanLeaseExpired(expiry, 1_050_000)).toBe(false);

    expect(shouldSuppressRefundBecauseResultPersisted({ status: "done", trade_id: "t1" })).toBe(true);
    expect(shouldSuppressRefundBecauseResultPersisted({ status: "error", trade_id: "t1" })).toBe(true);
    expect(shouldSuppressRefundBecauseResultPersisted({ status: "error", trade_id: null })).toBe(false);

    const err = classifyScanExecutionFailure({ errorCode: "ai_overloaded", attemptCount: 1, maxAttempts: 3 });
    expect(err.retryable).toBe(true);
    expect(err.nextRetryAt).not.toBeNull();

    const est = estimateCloudflareQueuesCostUsd(500);
    expect(est.workersPaidBaseUsd).toBe(5);
    expect(est.totalEstimatedUsd).toBe(5);
    expect(getBackupDrInventory().length).toBeGreaterThanOrEqual(4);
  });
});

describe("Package C — Migration 0029 PGlite Schema, RLS & flag_unresolved_trades() Fix", () => {
  let db: PGlite;
  const PACKAGE_C_TABLES = [
    "admin_historical_payment_reconciliation",
    "rewarded_ad_events",
    "native_push_devices",
    "storage_migration_checkpoints",
    "storage_cleanup_runs",
  ];

  beforeAll(async () => {
    db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        unresolved_trades integer NOT NULL DEFAULT 0,
        marketing_opt_out boolean NOT NULL DEFAULT false,
        marketing_opt_out_at timestamptz NULL,
        marketing_email_opt_in_at timestamptz NULL
      );
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        unresolved boolean NOT NULL DEFAULT false,
        unresolved_at timestamptz NULL,
        settled_at timestamptz NULL,
        resolution_deadline_at timestamptz NULL
      );
      CREATE TABLE public.admin_campaigns (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE public.admin_campaign_deliveries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text);
      CREATE TABLE public.scan_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text);
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    `);
    const sqlPath = path.resolve(process.cwd(), "drizzle/migrations/0029_package_c_foundation.sql");
    await db.exec(fs.readFileSync(sqlPath, "utf8"));
  }, 45_000);

  afterAll(async () => {
    await db.close();
  });

  it("creates all Package C tables, scan_jobs durability columns, and denies anon/authenticated access", async () => {
    for (const tbl of PACKAGE_C_TABLES) {
      const rls = await db.query<{ relrowsecurity: boolean }>(
        `SELECT relrowsecurity FROM pg_class WHERE relname = $1`,
        [tbl],
      );
      expect(rls.rows[0]?.relrowsecurity).toBe(true);

      await expect(
        db.exec(`SET LOCAL ROLE anon; SELECT count(*) FROM public.${tbl};`),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.exec(`SET LOCAL ROLE authenticated; SELECT count(*) FROM public.${tbl};`),
      ).rejects.toThrow(/permission denied/i);
    }

    const colCheck = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='scan_jobs' AND column_name = 'lease_expires_at'`,
    );
    expect(colCheck.rows).toHaveLength(1);
  });

  it("fixes flag_unresolved_trades() with explicit WHERE clause and accurately updates profile counts", async () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    await db.query(`INSERT INTO auth.users (id) VALUES ($1)`, [uid]);
    await db.query(`INSERT INTO public.profiles (id, unresolved_trades) VALUES ($1, 0)`, [uid]);
    await db.query(
      `INSERT INTO public.trades (user_id, unresolved, settled_at, resolution_deadline_at) VALUES ($1, false, NULL, now() - interval '2 hours')`,
      [uid],
    );

    const defRes = await db.query<{ def: string }>(
      `SELECT pg_get_functiondef(oid) AS def FROM pg_proc WHERE proname = 'flag_unresolved_trades'`,
    );
    expect(defRes.rows[0]?.def).toContain("WHERE p.id IS NOT NULL");

    const res = await db.query<{ cnt: number }>(`SELECT public.flag_unresolved_trades() AS cnt`);
    expect(res.rows[0]?.cnt).toBe(1);

    const profRes = await db.query<{ unresolved_trades: number }>(
      `SELECT unresolved_trades FROM public.profiles WHERE id = $1`,
      [uid],
    );
    expect(profRes.rows[0]?.unresolved_trades).toBe(1);
  });
});
