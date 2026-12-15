import {
  defaultAdminSecurityDeps,
  recordAdminAuditServer,
  requireAdminStepUp,
  sanitizeAuditMetadata,
} from "@/lib/admin-security.server";
import {
  INTERNAL_TO_META_EVENT_MAP,
  META_PIXEL_INTEGRATION_STATUS,
  type InternalPixelSourceEvent,
} from "@/lib/meta-pixel-mapping";

export const AD_PLATFORMS = [
  "Facebook",
  "Instagram",
  "Combined Meta",
  "Google",
  "YouTube",
  "TikTok",
  "Influencers",
  "Affiliate",
  "Organic",
  "Other",
] as const;

export type AdPlatform = (typeof AD_PLATFORMS)[number];

export const AD_CAMPAIGN_STATUSES = [
  "draft",
  "active",
  "paused",
  "completed",
  "archived",
] as const;

export type AdCampaignStatus = (typeof AD_CAMPAIGN_STATUSES)[number];

export type AdsReportingPeriod = "7d" | "30d" | "90d" | "all";

export type AdCampaignRecord = {
  id: string;
  name: string;
  platform: AdPlatform | string;
  start_date: string | null;
  end_date: string | null;
  budget_ngn: number;
  actual_spend_ngn: number;
  impressions: number;
  reach: number;
  clicks: number;
  status: AdCampaignStatus;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type AdCampaignInput = {
  name: string;
  platform: AdPlatform;
  startDate?: string | null;
  endDate?: string | null;
  budgetNgn: number;
  actualSpendNgn: number;
  impressions: number;
  reach: number;
  clicks: number;
  status: AdCampaignStatus;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  notes?: string | null;
};

export type AttributionRow = {
  user_id: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content?: string | null;
  landing_path: string | null;
  account_created_at: string | null;
  is_new_registration: boolean;
  attributed_at: string;
};

export type AppEventRow = {
  user_id: string | null;
  event: string;
  meta: Record<string, unknown> | null;
  created_at: string;
};

export type TradeRow = {
  id: string;
  user_id: string;
  source: string | null;
  created_at: string;
};

export type ProfileOnboardingRow = {
  id: string;
  created_at: string;
  onboarding_free_scans_granted: number | null;
  onboarding_free_scans_used: number | null;
};

export type PaymentIntentRow = {
  id: string;
  user_id: string;
  reference: string;
  kind: string;
  status: string;
  amount: number;
  currency: string;
  ngn_equivalent: number | null;
  confirmed_at: string | null;
  updated_at: string | null;
  created_at: string;
};

/**
 * Platform-reported metrics are manually entered / verified from external ad managers.
 * They are strictly separated from internally measured NjikoTrade events and revenue.
 */
export type CampaignPlatformMetrics = {
  budgetNgn: number;
  actualSpendNgn: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctrPct: number | null;
  cpcNgn: number | null;
};

/**
 * Internally measured metrics come from first-touch UTM attribution, app_events,
 * trades, profiles, and confirmed payment_intents.
 * Historical event counts are independent observations and NOT a guaranteed sequential funnel.
 */
export type CampaignInternalMetrics = {
  attributedUsers: number;
  landingPageVisits: number;
  registrations: number;
  firstSuccessfulScans: number;
  freeScanCompletions: number;
  pricingVisits: number;
  checkoutInitiations: number;
  firstTimePayingCustomers: number;
  repeatBuyers: number;
  totalPayingCustomers: number;
  confirmedRevenueNgn: number;
  unpricedNonNgnPaymentsCount: number;
  costPerRegistrationNgn: number | null;
  costPerFirstScanNgn: number | null;
  cacNgn: number | null;
  roas: number | null;
};

export type CampaignPerformanceRow = {
  campaign: AdCampaignRecord;
  hasUtmTags: boolean;
  platformReported: CampaignPlatformMetrics;
  internallyMeasured: CampaignInternalMetrics;
};

export type AdsPerformanceSummary = {
  platformReportedTotals: CampaignPlatformMetrics;
  internallyMeasuredTotals: CampaignInternalMetrics;
  unattributedInternal: Omit<
    CampaignInternalMetrics,
    "costPerRegistrationNgn" | "costPerFirstScanNgn" | "cacNgn" | "roas"
  >;
};

export type MetaEventMappingSummary = {
  sourceEvent: InternalPixelSourceEvent;
  metaEvent: string;
  standard: boolean;
  metaPermitted: boolean;
  complianceNote: string;
  description: string;
};

export type MetaConnectionStatus = {
  marketingApiConnected: boolean;
  pixelId: string;
  pixelConfigured: boolean;
  consentRequired: boolean;
  autoConfigDisabled: boolean;
  advancedMatchingDisabled: boolean;
  conversionsApiEnabled: boolean;
  statusMessage: string;
  checkedEnvKeys: string[];
  eventMappings: MetaEventMappingSummary[];
};

export type AdsFinanceReconciliationHint = {
  campaignAttributionSpendNgn: number;
  financePaidAdExpensesNgn: number;
  differenceNgn: number | null;
  bothSourcesPresent: boolean;
  note: string;
};

export type AdsDashboardData = {
  period: AdsReportingPeriod;
  periodStartIso: string | null;
  campaigns: AdCampaignRecord[];
  performanceRows: CampaignPerformanceRow[];
  summary: AdsPerformanceSummary;
  metaStatus: MetaConnectionStatus;
  financeSpendReconciliation: AdsFinanceReconciliationHint;
};

export type StepUpContext = {
  stepUpToken?: string | null;
  authSessionId?: string | null;
};

// ---------------------------------------------------------------------------
// Pure deterministic attribution & ROAS helpers (exported for unit testing)
// ---------------------------------------------------------------------------

export const ADS_SPEND_SEPARATION_NOTE =
  "admin_ad_campaigns.actual_spend_ngn is campaign-attribution spend only and is NEVER added to Finance operating expenses (which come strictly from admin_expenses).";

export function computeAdsFinanceSpendReconciliation(input: {
  campaignAttributionSpendNgn: number;
  financePaidAdExpensesNgn: number;
}): AdsFinanceReconciliationHint {
  const campaignSpend = Math.round(Math.max(0, Number(input.campaignAttributionSpendNgn ?? 0) || 0) * 100) / 100;
  const financeSpend = Math.round(Math.max(0, Number(input.financePaidAdExpensesNgn ?? 0) || 0) * 100) / 100;
  const bothSourcesPresent = campaignSpend > 0 && financeSpend > 0;
  const differenceNgn = bothSourcesPresent
    ? Math.round((campaignSpend - financeSpend) * 100) / 100
    : null;
  const note =
    bothSourcesPresent && differenceNgn !== null
      ? `${ADS_SPEND_SEPARATION_NOTE} Reconciliation hint: campaign attribution spend (₦${campaignSpend.toLocaleString()}) minus Finance meta_ads/google_youtube_ads paid expenses (₦${financeSpend.toLocaleString()}) = ₦${differenceNgn.toLocaleString()} (never summed).`
      : ADS_SPEND_SEPARATION_NOTE;
  return {
    campaignAttributionSpendNgn: campaignSpend,
    financePaidAdExpensesNgn: financeSpend,
    differenceNgn,
    bothSourcesPresent,
    note,
  };
}

/** Normalizes a UTM tag for case-insensitive exact comparison. */
export function normalizeUtmTag(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** Safe division returning null when denominator is zero or non-finite. */
export function safeDivide(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return numerator / denominator;
}

/**
 * Deterministically matches a user attribution record against a campaign's UTM tags.
 * Requires the campaign to define at least one UTM tag, and every non-empty tag on
 * the campaign must match the attribution record.
 */
export function matchesCampaignAttribution(
  campaign: Pick<
    AdCampaignRecord,
    "utm_source" | "utm_medium" | "utm_campaign" | "utm_content"
  >,
  attribution: Pick<
    AttributionRow,
    "utm_source" | "utm_medium" | "utm_campaign" | "utm_content"
  >,
): boolean {
  const cSource = normalizeUtmTag(campaign.utm_source);
  const cMedium = normalizeUtmTag(campaign.utm_medium);
  const cCampaign = normalizeUtmTag(campaign.utm_campaign);
  const cContent = normalizeUtmTag(campaign.utm_content);

  if (!cSource && !cMedium && !cCampaign && !cContent) {
    return false;
  }

  if (cSource && normalizeUtmTag(attribution.utm_source) !== cSource) return false;
  if (cMedium && normalizeUtmTag(attribution.utm_medium) !== cMedium) return false;
  if (cCampaign && normalizeUtmTag(attribution.utm_campaign) !== cCampaign) return false;
  if (cContent && normalizeUtmTag(attribution.utm_content) !== cContent) return false;

  return true;
}

/** Computes platform and internal unit economics from aggregated counts and spend/revenue. */
export function computeCampaignUnitEconomics(input: {
  actualSpendNgn: number;
  impressions: number;
  clicks: number;
  registrations: number;
  firstSuccessfulScans: number;
  payingCustomers: number;
  confirmedRevenueNgn: number;
}): {
  ctrPct: number | null;
  cpcNgn: number | null;
  costPerRegistrationNgn: number | null;
  costPerFirstScanNgn: number | null;
  cacNgn: number | null;
  roas: number | null;
} {
  const ctrRatio = safeDivide(input.clicks, input.impressions);
  return {
    ctrPct: ctrRatio === null ? null : ctrRatio * 100,
    cpcNgn: safeDivide(input.actualSpendNgn, input.clicks),
    costPerRegistrationNgn: safeDivide(input.actualSpendNgn, input.registrations),
    costPerFirstScanNgn: safeDivide(input.actualSpendNgn, input.firstSuccessfulScans),
    cacNgn: safeDivide(input.actualSpendNgn, input.payingCustomers),
    roas: safeDivide(input.confirmedRevenueNgn, input.actualSpendNgn),
  };
}

function isWithinPeriod(iso: string | null | undefined, startMs: number | null, endMs: number | null): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  if (startMs !== null && ts < startMs) return false;
  if (endMs !== null && ts > endMs) return false;
  return true;
}

function isQualifyingPaymentIntent(pi: PaymentIntentRow): boolean {
  if (pi.status !== "confirmed") return false;
  if (pi.kind !== "subscription" && pi.kind !== "topup") return false;
  const ref = (pi.reference ?? "").trim();
  if (!ref) return false;
  if (/^(admin|refill|free|test|manual|comp)/i.test(ref)) return false;
  return true;
}

function resolvePaymentNgnAmount(pi: PaymentIntentRow): { ngn: number; unpricedNonNgn: boolean } {
  const equiv = typeof pi.ngn_equivalent === "number" ? pi.ngn_equivalent : Number(pi.ngn_equivalent);
  if (Number.isFinite(equiv) && equiv > 0) {
    return { ngn: equiv, unpricedNonNgn: false };
  }
  const curr = (pi.currency ?? "").trim().toUpperCase();
  const amt = typeof pi.amount === "number" ? pi.amount : Number(pi.amount);
  if (curr === "NGN" && Number.isFinite(amt) && amt >= 0) {
    return { ngn: amt, unpricedNonNgn: false };
  }
  return { ngn: 0, unpricedNonNgn: true };
}

/**
 * Pure deterministic aggregator for campaign performance.
 * Keeps platform-reported metrics strictly separate from internally measured metrics,
 * and computes mutually exclusive first-time vs repeat buyer counts.
 */
export function aggregateCampaignPerformance(input: {
  campaigns: AdCampaignRecord[];
  attributions: AttributionRow[];
  events: AppEventRow[];
  trades: TradeRow[];
  profiles: ProfileOnboardingRow[];
  paymentIntents: PaymentIntentRow[];
  periodStartIso?: string | null;
  periodEndIso?: string | null;
}): {
  performanceRows: CampaignPerformanceRow[];
  summary: AdsPerformanceSummary;
} {
  const startMs = input.periodStartIso ? Date.parse(input.periodStartIso) : null;
  const endMs = input.periodEndIso ? Date.parse(input.periodEndIso) : null;
  const hasStart = startMs !== null && Number.isFinite(startMs);
  const hasEnd = endMs !== null && Number.isFinite(endMs);
  const effStart = hasStart ? startMs : null;
  const effEnd = hasEnd ? endMs : null;

  const attributionByUser = new Map<string, AttributionRow>();
  for (const row of input.attributions) {
    if (row.user_id) {
      attributionByUser.set(row.user_id, row);
    }
  }

  const profileByUser = new Map<string, ProfileOnboardingRow>();
  for (const prof of input.profiles) {
    if (prof.id) {
      profileByUser.set(prof.id, prof);
    }
  }

  // Earliest AI scan timestamp per user (excluding manual trades)
  const firstAiScanAtByUser = new Map<string, string>();
  for (const t of input.trades) {
    if (!t.user_id || t.source === "manual") continue;
    const prev = firstAiScanAtByUser.get(t.user_id);
    if (!prev || Date.parse(t.created_at) < Date.parse(prev)) {
      firstAiScanAtByUser.set(t.user_id, t.created_at);
    }
  }

  // Event sets per user within reporting period
  const landingUsers = new Set<string>();
  const registrationEventUsers = new Set<string>();
  const firstScanEventUsers = new Set<string>();
  const freeCompleteEventUsers = new Set<string>();
  const pricingUsers = new Set<string>();
  const checkoutUsers = new Set<string>();

  for (const ev of input.events) {
    if (!ev.user_id) continue;
    if ((effStart !== null || effEnd !== null) && !isWithinPeriod(ev.created_at, effStart, effEnd)) {
      continue;
    }
    switch (ev.event) {
      case "page_view":
      case "landing_view":
        landingUsers.add(ev.user_id);
        break;
      case "registration_completed":
        registrationEventUsers.add(ev.user_id);
        break;
      case "first_scan_completed":
        firstScanEventUsers.add(ev.user_id);
        break;
      case "onboarding_3_scans_completed":
        freeCompleteEventUsers.add(ev.user_id);
        break;
      case "view_pricing":
        pricingUsers.add(ev.user_id);
        break;
      case "checkout_initiated":
        checkoutUsers.add(ev.user_id);
        break;
      default:
        break;
    }
  }

  // Qualifying confirmed payments: compute lifetime order count per user + period revenue
  const lifetimeOrdersByUser = new Map<string, number>();
  const periodRevenueByUser = new Map<string, { ngn: number; unpriced: number; hasPeriodOrder: boolean }>();

  for (const pi of input.paymentIntents) {
    if (!isQualifyingPaymentIntent(pi)) continue;
    lifetimeOrdersByUser.set(pi.user_id, (lifetimeOrdersByUser.get(pi.user_id) ?? 0) + 1);

    const paidAt = pi.confirmed_at ?? pi.updated_at ?? pi.created_at;
    if ((effStart !== null || effEnd !== null) && !isWithinPeriod(paidAt, effStart, effEnd)) {
      continue;
    }
    const resolved = resolvePaymentNgnAmount(pi);
    const cur = periodRevenueByUser.get(pi.user_id) ?? { ngn: 0, unpriced: 0, hasPeriodOrder: false };
    cur.ngn += resolved.ngn;
    if (resolved.unpricedNonNgn) cur.unpriced += 1;
    cur.hasPeriodOrder = true;
    periodRevenueByUser.set(pi.user_id, cur);
  }

  // Helper to compute internal metrics for an arbitrary set of user IDs
  const computeInternalForUserSet = (userIds: Iterable<string>) => {
    let attributedUsers = 0;
    let landingPageVisits = 0;
    let registrations = 0;
    let firstSuccessfulScans = 0;
    let freeScanCompletions = 0;
    let pricingVisits = 0;
    let checkoutInitiations = 0;
    let firstTimePayingCustomers = 0;
    let repeatBuyers = 0;
    let confirmedRevenueNgn = 0;
    let unpricedNonNgnPaymentsCount = 0;

    for (const uid of userIds) {
      attributedUsers += 1;
      const attr = attributionByUser.get(uid);
      const prof = profileByUser.get(uid);

      // Landing page visit: explicit page_view/landing_view event or captured landing_path in period
      const attrInPeriod =
        attr && (effStart === null && effEnd === null ? true : isWithinPeriod(attr.attributed_at, effStart, effEnd));
      if (landingUsers.has(uid) || (attrInPeriod && Boolean(attr?.landing_path))) {
        landingPageVisits += 1;
      }

      // Registrations: new registration attribution or registration_completed event
      const regTs = attr?.account_created_at ?? prof?.created_at ?? attr?.attributed_at;
      const regInPeriod =
        effStart === null && effEnd === null ? true : isWithinPeriod(regTs, effStart, effEnd);
      if ((attr?.is_new_registration && regInPeriod) || registrationEventUsers.has(uid)) {
        registrations += 1;
      }

      // First successful AI scan
      const firstScanAt = firstAiScanAtByUser.get(uid);
      const scanInPeriod =
        firstScanAt &&
        (effStart === null && effEnd === null ? true : isWithinPeriod(firstScanAt, effStart, effEnd));
      if (scanInPeriod || firstScanEventUsers.has(uid)) {
        firstSuccessfulScans += 1;
      }

      // Free-scan onboarding completion
      const granted = prof?.onboarding_free_scans_granted ?? 0;
      const used = prof?.onboarding_free_scans_used ?? 0;
      const completedFreeAllTime = granted > 0 && used >= granted;
      if (freeCompleteEventUsers.has(uid) || (effStart === null && effEnd === null && completedFreeAllTime)) {
        freeScanCompletions += 1;
      }

      if (pricingUsers.has(uid)) pricingVisits += 1;
      if (checkoutUsers.has(uid)) checkoutInitiations += 1;

      const pay = periodRevenueByUser.get(uid);
      if (pay?.hasPeriodOrder) {
        confirmedRevenueNgn += pay.ngn;
        unpricedNonNgnPaymentsCount += pay.unpriced;
        const lifetime = lifetimeOrdersByUser.get(uid) ?? 1;
        if (lifetime >= 2) {
          repeatBuyers += 1;
        } else {
          firstTimePayingCustomers += 1;
        }
      }
    }

    return {
      attributedUsers,
      landingPageVisits,
      registrations,
      firstSuccessfulScans,
      freeScanCompletions,
      pricingVisits,
      checkoutInitiations,
      firstTimePayingCustomers,
      repeatBuyers,
      totalPayingCustomers: firstTimePayingCustomers + repeatBuyers,
      confirmedRevenueNgn,
      unpricedNonNgnPaymentsCount,
    };
  };

  const matchedUserIdsGlobal = new Set<string>();
  const performanceRows: CampaignPerformanceRow[] = [];

  let totalBudgetNgn = 0;
  let totalActualSpendNgn = 0;
  let totalImpressions = 0;
  let totalReach = 0;
  let totalClicks = 0;

  for (const campaign of input.campaigns) {
    const hasUtmTags = Boolean(
      normalizeUtmTag(campaign.utm_source) ||
        normalizeUtmTag(campaign.utm_medium) ||
        normalizeUtmTag(campaign.utm_campaign) ||
        normalizeUtmTag(campaign.utm_content),
    );

    const matchedUsers = new Set<string>();
    if (hasUtmTags) {
      for (const attr of input.attributions) {
        if (matchesCampaignAttribution(campaign, attr)) {
          matchedUsers.add(attr.user_id);
          matchedUserIdsGlobal.add(attr.user_id);
        }
      }
    }

    const internalCounts = computeInternalForUserSet(matchedUsers);
    const econ = computeCampaignUnitEconomics({
      actualSpendNgn: campaign.actual_spend_ngn,
      impressions: campaign.impressions,
      clicks: campaign.clicks,
      registrations: internalCounts.registrations,
      firstSuccessfulScans: internalCounts.firstSuccessfulScans,
      payingCustomers: internalCounts.totalPayingCustomers,
      confirmedRevenueNgn: internalCounts.confirmedRevenueNgn,
    });

    totalBudgetNgn += campaign.budget_ngn;
    totalActualSpendNgn += campaign.actual_spend_ngn;
    totalImpressions += campaign.impressions;
    totalReach += campaign.reach;
    totalClicks += campaign.clicks;

    performanceRows.push({
      campaign,
      hasUtmTags,
      platformReported: {
        budgetNgn: campaign.budget_ngn,
        actualSpendNgn: campaign.actual_spend_ngn,
        impressions: campaign.impressions,
        reach: campaign.reach,
        clicks: campaign.clicks,
        ctrPct: econ.ctrPct,
        cpcNgn: econ.cpcNgn,
      },
      internallyMeasured: {
        ...internalCounts,
        costPerRegistrationNgn: econ.costPerRegistrationNgn,
        costPerFirstScanNgn: econ.costPerFirstScanNgn,
        cacNgn: econ.cacNgn,
        roas: econ.roas,
      },
    });
  }

  // Totals across all matched campaign users (deduplicated across overlapping UTM tags)
  const matchedTotals = computeInternalForUserSet(matchedUserIdsGlobal);
  const totalEcon = computeCampaignUnitEconomics({
    actualSpendNgn: totalActualSpendNgn,
    impressions: totalImpressions,
    clicks: totalClicks,
    registrations: matchedTotals.registrations,
    firstSuccessfulScans: matchedTotals.firstSuccessfulScans,
    payingCustomers: matchedTotals.totalPayingCustomers,
    confirmedRevenueNgn: matchedTotals.confirmedRevenueNgn,
  });

  // Unattributed users: all users present in profiles/attributions/events/payments not matched by any campaign
  const allKnownUsers = new Set<string>();
  for (const uid of attributionByUser.keys()) allKnownUsers.add(uid);
  for (const uid of profileByUser.keys()) allKnownUsers.add(uid);
  for (const uid of landingUsers) allKnownUsers.add(uid);
  for (const uid of pricingUsers) allKnownUsers.add(uid);
  for (const uid of checkoutUsers) allKnownUsers.add(uid);
  for (const uid of periodRevenueByUser.keys()) allKnownUsers.add(uid);

  const unattributedUsers = new Set<string>();
  for (const uid of allKnownUsers) {
    if (!matchedUserIdsGlobal.has(uid)) {
      unattributedUsers.add(uid);
    }
  }
  const unattributedInternal = computeInternalForUserSet(unattributedUsers);

  return {
    performanceRows,
    summary: {
      platformReportedTotals: {
        budgetNgn: totalBudgetNgn,
        actualSpendNgn: totalActualSpendNgn,
        impressions: totalImpressions,
        reach: totalReach,
        clicks: totalClicks,
        ctrPct: totalEcon.ctrPct,
        cpcNgn: totalEcon.cpcNgn,
      },
      internallyMeasuredTotals: {
        ...matchedTotals,
        costPerRegistrationNgn: totalEcon.costPerRegistrationNgn,
        costPerFirstScanNgn: totalEcon.costPerFirstScanNgn,
        cacNgn: totalEcon.cacNgn,
        roas: totalEcon.roas,
      },
      unattributedInternal,
    },
  };
}

// ---------------------------------------------------------------------------
// B3: External Advertising Integration Inspection
// ---------------------------------------------------------------------------

/**
 * Inspects server environment for any Meta Marketing API token and returns
 * an honest connection status without fabricating data or enabling CAPI.
 */
export function inspectMetaIntegrationStatusServer(): MetaConnectionStatus {
  const checkedEnvKeys = [
    "META_MARKETING_API_TOKEN",
    "META_ADS_ACCESS_TOKEN",
    "FACEBOOK_ACCESS_TOKEN",
  ];
  const hasToken = checkedEnvKeys.some((k) => {
    const val = process.env[k];
    return typeof val === "string" && val.trim().length > 0;
  });

  const eventMappings: MetaEventMappingSummary[] = (
    Object.entries(INTERNAL_TO_META_EVENT_MAP) as Array<
      [InternalPixelSourceEvent, (typeof INTERNAL_TO_META_EVENT_MAP)[InternalPixelSourceEvent]]
    >
  ).map(([sourceEvent, spec]) => ({
    sourceEvent,
    metaEvent: spec.metaEvent,
    standard: spec.standard,
    metaPermitted: spec.metaPermitted,
    complianceNote: spec.complianceNote,
    description: spec.description,
  }));

  return {
    marketingApiConnected: hasToken,
    pixelId: META_PIXEL_INTEGRATION_STATUS.pixelId,
    pixelConfigured: META_PIXEL_INTEGRATION_STATUS.pixelIdConfigured,
    consentRequired: META_PIXEL_INTEGRATION_STATUS.consentRequired,
    autoConfigDisabled: META_PIXEL_INTEGRATION_STATUS.autoConfigDisabled,
    advancedMatchingDisabled: META_PIXEL_INTEGRATION_STATUS.advancedMatchingDisabled,
    conversionsApiEnabled: META_PIXEL_INTEGRATION_STATUS.conversionsApiEnabled,
    statusMessage: hasToken
      ? "Meta Marketing API token detected in server environment; Pixel consent & CAPI-off preserved."
      : "Meta Marketing API not connected — manual spend/metrics entry active; Pixel consent & CAPI-off preserved",
    checkedEnvKeys,
    eventMappings,
  };
}

// ---------------------------------------------------------------------------
// Validation & Database Helpers
// ---------------------------------------------------------------------------

function normalizeOptionalString(value: string | null | undefined, maxLen = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function normalizeDateInput(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error("Dates must be in YYYY-MM-DD format.");
  }
  return trimmed;
}

function normalizeNonNegativeNumber(value: unknown, label: string): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} must be a non-negative number.`);
  }
  return Math.round(num * 100) / 100;
}

function normalizeNonNegativeInt(value: unknown, label: string): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} must be a non-negative integer.`);
  }
  return Math.floor(num);
}

function validateCampaignInput(input: AdCampaignInput) {
  const name = normalizeOptionalString(input.name, 160);
  if (!name) throw new Error("Campaign name is required.");
  if (!AD_PLATFORMS.includes(input.platform)) {
    throw new Error("Invalid advertising platform.");
  }
  if (!AD_CAMPAIGN_STATUSES.includes(input.status)) {
    throw new Error("Invalid campaign status.");
  }
  const startDate = normalizeDateInput(input.startDate);
  const endDate = normalizeDateInput(input.endDate);
  if (startDate && endDate && endDate < startDate) {
    throw new Error("End date cannot be earlier than start date.");
  }

  return {
    name,
    platform: input.platform,
    start_date: startDate,
    end_date: endDate,
    budget_ngn: normalizeNonNegativeNumber(input.budgetNgn, "Budget (NGN)"),
    actual_spend_ngn: normalizeNonNegativeNumber(input.actualSpendNgn, "Actual spend (NGN)"),
    impressions: normalizeNonNegativeInt(input.impressions, "Impressions"),
    reach: normalizeNonNegativeInt(input.reach, "Reach"),
    clicks: normalizeNonNegativeInt(input.clicks, "Clicks"),
    status: input.status,
    utm_source: normalizeOptionalString(input.utmSource, 120)?.toLowerCase() ?? null,
    utm_medium: normalizeOptionalString(input.utmMedium, 120)?.toLowerCase() ?? null,
    utm_campaign: normalizeOptionalString(input.utmCampaign, 120)?.toLowerCase() ?? null,
    utm_content: normalizeOptionalString(input.utmContent, 120)?.toLowerCase() ?? null,
    notes: normalizeOptionalString(input.notes, 2000),
  };
}

function mapCampaignRow(row: Record<string, unknown>): AdCampaignRecord {
  return {
    id: String(row.id ?? ""),
    name: String(row.name ?? ""),
    platform: String(row.platform ?? "Other"),
    start_date: typeof row.start_date === "string" ? row.start_date : null,
    end_date: typeof row.end_date === "string" ? row.end_date : null,
    budget_ngn: Number(row.budget_ngn ?? 0) || 0,
    actual_spend_ngn: Number(row.actual_spend_ngn ?? 0) || 0,
    impressions: Math.floor(Number(row.impressions ?? 0) || 0),
    reach: Math.floor(Number(row.reach ?? 0) || 0),
    clicks: Math.floor(Number(row.clicks ?? 0) || 0),
    status: (AD_CAMPAIGN_STATUSES.includes(row.status as AdCampaignStatus)
      ? row.status
      : "draft") as AdCampaignStatus,
    utm_source: typeof row.utm_source === "string" ? row.utm_source : null,
    utm_medium: typeof row.utm_medium === "string" ? row.utm_medium : null,
    utm_campaign: typeof row.utm_campaign === "string" ? row.utm_campaign : null,
    utm_content: typeof row.utm_content === "string" ? row.utm_content : null,
    notes: typeof row.notes === "string" ? row.notes : null,
    created_by: typeof row.created_by === "string" ? row.created_by : null,
    updated_by: typeof row.updated_by === "string" ? row.updated_by : null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchAllPaginated<T>(buildQuery: (from: number, to: number) => any): Promise<T[]> {
  const PAGE_SIZE = 1000;
  const all: T[] = [];
  let from = 0;
  while (true) {
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await buildQuery(from, to);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
    if (from > 100_000) break;
  }
  return all;
}

function resolvePeriodStartIso(period: AdsReportingPeriod): string | null {
  if (period === "all") return null;
  const days = period === "7d" ? 7 : period === "30d" ? 30 : 90;
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

// ---------------------------------------------------------------------------
// Admin-Gated Server Operations
// ---------------------------------------------------------------------------

export async function getAdsDashboardServer(
  actorUserId: string,
  options?: { period?: AdsReportingPeriod },
): Promise<AdsDashboardData> {
  if (!actorUserId) throw new Error("Unauthorized");
  const deps = await defaultAdminSecurityDeps();
  const isAdmin = await deps.hasAdminRole(actorUserId);
  if (!isAdmin) throw new Error("Forbidden");

  const period: AdsReportingPeriod = options?.period ?? "all";
  const periodStartIso = resolvePeriodStartIso(period);

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  const [campaignsRaw, attributions, events, trades, profiles, paymentIntents, adExpenses] = await Promise.all([
    fetchAllPaginated<Record<string, unknown>>((from, to) =>
      admin
        .from("admin_ad_campaigns")
        .select("*")
        .order("created_at", { ascending: false })
        .range(from, to),
    ),
    fetchAllPaginated<AttributionRow>((from, to) =>
      admin
        .from("user_acquisition_attribution")
        .select(
          "user_id, utm_source, utm_medium, utm_campaign, utm_content, landing_path, account_created_at, is_new_registration, attributed_at",
        )
        .range(from, to),
    ),
    fetchAllPaginated<AppEventRow>((from, to) =>
      admin
        .from("app_events")
        .select("user_id, event, meta, created_at")
        .in("event", [
          "page_view",
          "landing_view",
          "registration_completed",
          "first_scan_completed",
          "onboarding_3_scans_completed",
          "view_pricing",
          "checkout_initiated",
        ])
        .range(from, to),
    ),
    fetchAllPaginated<TradeRow>((from, to) =>
      admin
        .from("trades")
        .select("id, user_id, source, created_at")
        .or("source.is.null,source.neq.manual")
        .range(from, to),
    ),
    fetchAllPaginated<ProfileOnboardingRow>((from, to) =>
      admin
        .from("profiles")
        .select("id, created_at, onboarding_free_scans_granted, onboarding_free_scans_used")
        .range(from, to),
    ),
    fetchAllPaginated<PaymentIntentRow>((from, to) =>
      admin
        .from("payment_intents")
        .select(
          "id, user_id, reference, kind, status, amount, currency, ngn_equivalent, confirmed_at, updated_at, created_at",
        )
        .eq("status", "confirmed")
        .in("kind", ["subscription", "topup"])
        .range(from, to),
    ),
    fetchAllPaginated<{
      amount: number;
      currency: string;
      ngn_equivalent: number | null;
      expense_date: string;
    }>((from, to) =>
      admin
        .from("admin_expenses")
        .select("amount, currency, ngn_equivalent, expense_date")
        .eq("payment_status", "paid")
        .in("category", ["meta_ads", "google_youtube_ads"])
        .range(from, to),
    ),
  ]);

  const campaigns = campaignsRaw.map(mapCampaignRow);
  const { performanceRows, summary } = aggregateCampaignPerformance({
    campaigns,
    attributions,
    events,
    trades,
    profiles,
    paymentIntents,
    periodStartIso,
  });

  const periodStartDate = periodStartIso ? periodStartIso.slice(0, 10) : null;
  let financePaidAdExpensesNgn = 0;
  for (const exp of adExpenses) {
    if (periodStartDate && exp.expense_date.slice(0, 10) < periodStartDate) continue;
    const ngn =
      exp.ngn_equivalent != null && Number.isFinite(Number(exp.ngn_equivalent))
        ? Number(exp.ngn_equivalent)
        : (exp.currency ?? "NGN").trim().toUpperCase() === "NGN"
          ? Number(exp.amount ?? 0)
          : 0;
    if (Number.isFinite(ngn) && ngn > 0) {
      financePaidAdExpensesNgn += ngn;
    }
  }

  let periodCampaignSpendNgn = 0;
  for (const camp of campaigns) {
    const campEnd = camp.end_date?.slice(0, 10) ?? camp.created_at.slice(0, 10);
    if (periodStartDate && campEnd < periodStartDate) continue;
    periodCampaignSpendNgn += Number(camp.actual_spend_ngn ?? 0) || 0;
  }

  return {
    period,
    periodStartIso,
    campaigns,
    performanceRows,
    summary,
    metaStatus: inspectMetaIntegrationStatusServer(),
    financeSpendReconciliation: computeAdsFinanceSpendReconciliation({
      campaignAttributionSpendNgn: periodCampaignSpendNgn,
      financePaidAdExpensesNgn,
    }),
  };
}

export async function createAdCampaignServer(
  actorUserId: string,
  input: AdCampaignInput,
  ctx: StepUpContext,
): Promise<AdCampaignRecord> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: "admin.ad_campaign.create",
    resourceType: "admin_ad_campaign",
  });

  const validated = validateCampaignInput(input);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  try {
    const { data, error } = await admin
      .from("admin_ad_campaigns")
      .insert({
        ...validated,
        created_by: actorUserId,
        updated_by: actorUserId,
      })
      .select("*")
      .single();

    if (error) throw new Error(error.message);
    const created = mapCampaignRow(data as Record<string, unknown>);

    await recordAdminAuditServer({
      adminUserId: actorUserId,
      action: "admin.ad_campaign.create",
      resourceType: "admin_ad_campaign",
      resourceId: created.id,
      outcome: "success",
      metadata: sanitizeAuditMetadata({
        name: created.name,
        platform: created.platform,
        status: created.status,
        budget_ngn: created.budget_ngn,
        actual_spend_ngn: created.actual_spend_ngn,
      }),
    });

    return created;
  } catch (err) {
    await recordAdminAuditServer({
      adminUserId: actorUserId,
      action: "admin.ad_campaign.create",
      resourceType: "admin_ad_campaign",
      outcome: "failed",
      metadata: sanitizeAuditMetadata({
        error: err instanceof Error ? err.message : String(err),
      }),
    }).catch(() => {});
    throw err;
  }
}

export async function updateAdCampaignServer(
  actorUserId: string,
  id: string,
  input: AdCampaignInput,
  ctx: StepUpContext,
): Promise<AdCampaignRecord> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: "admin.ad_campaign.update",
    resourceType: "admin_ad_campaign",
    resourceId: id,
  });

  const validated = validateCampaignInput(input);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  try {
    const { data, error } = await admin
      .from("admin_ad_campaigns")
      .update({
        ...validated,
        updated_by: actorUserId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("*")
      .single();

    if (error) throw new Error(error.message);
    const updated = mapCampaignRow(data as Record<string, unknown>);

    await recordAdminAuditServer({
      adminUserId: actorUserId,
      action: "admin.ad_campaign.update",
      resourceType: "admin_ad_campaign",
      resourceId: id,
      outcome: "success",
      metadata: sanitizeAuditMetadata({
        name: updated.name,
        platform: updated.platform,
        status: updated.status,
        budget_ngn: updated.budget_ngn,
        actual_spend_ngn: updated.actual_spend_ngn,
      }),
    });

    return updated;
  } catch (err) {
    await recordAdminAuditServer({
      adminUserId: actorUserId,
      action: "admin.ad_campaign.update",
      resourceType: "admin_ad_campaign",
      resourceId: id,
      outcome: "failed",
      metadata: sanitizeAuditMetadata({
        error: err instanceof Error ? err.message : String(err),
      }),
    }).catch(() => {});
    throw err;
  }
}

export async function deleteAdCampaignServer(
  actorUserId: string,
  id: string,
  ctx: StepUpContext,
): Promise<{ deleted: true; id: string }> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: ctx.authSessionId,
    stepUpToken: ctx.stepUpToken,
    action: "admin.ad_campaign.delete",
    resourceType: "admin_ad_campaign",
    resourceId: id,
  });

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  try {
    const { error } = await admin.from("admin_ad_campaigns").delete().eq("id", id);
    if (error) throw new Error(error.message);

    await recordAdminAuditServer({
      adminUserId: actorUserId,
      action: "admin.ad_campaign.delete",
      resourceType: "admin_ad_campaign",
      resourceId: id,
      outcome: "success",
      metadata: sanitizeAuditMetadata({ id }),
    });

    return { deleted: true, id };
  } catch (err) {
    await recordAdminAuditServer({
      adminUserId: actorUserId,
      action: "admin.ad_campaign.delete",
      resourceType: "admin_ad_campaign",
      resourceId: id,
      outcome: "failed",
      metadata: sanitizeAuditMetadata({
        error: err instanceof Error ? err.message : String(err),
      }),
    }).catch(() => {});
    throw err;
  }
}
