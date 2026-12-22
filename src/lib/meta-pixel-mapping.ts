/**
 * Meta Pixel event specification, compliance gating, and privacy sanitizer.
 *
 * Authorized configuration (NjikoTrade Dedicated Pixel):
 * - Pixel ID: `1151175850877803` (NjikoTrade Official Pixel · Financial service dataset)
 * - Previous mixed-use and legacy Pixel initializations removed completely.
 * - FirstScanCompleted remains DISABLED for Meta transmission under Meta Business Tools
 *   Financial Services / Core Setup data restrictions; internal analytics remain active.
 */

export const META_PIXEL_ID = "1151175850877803" as const;

export const META_PIXEL_INTEGRATION_STATUS = {
  pixelId: META_PIXEL_ID,
  pixelIdConfigured: true,
  consentRequired: true,
  autoConfigDisabled: true,
  advancedMatchingDisabled: true,
  conversionsApiEnabled: false,
} as const;

export type InternalPixelSourceEvent =
  | "page_view"
  | "registration_completed"
  | "first_scan_completed"
  | "checkout_initiated"
  | "purchase_completed";

export type MetaPixelEventName =
  | "PageView"
  | "CompleteRegistration"
  | "FirstScanCompleted"
  | "InitiateCheckout"
  | "Purchase";

export const INTERNAL_TO_META_EVENT_MAP: Record<
  InternalPixelSourceEvent,
  {
    metaEvent: MetaPixelEventName;
    standard: boolean;
    metaPermitted: boolean;
    complianceNote: string;
    description: string;
    allowedFields: readonly string[];
  }
> = {
  page_view: {
    metaEvent: "PageView",
    standard: true,
    metaPermitted: true,
    complianceNote:
      "Permitted after marketing consent on approved public njikotrade.com routes (upper-funnel baseline under Financial service / Core Setup; query params stripped).",
    description: "Consented visit to an approved public page.",
    allowedFields: [],
  },
  registration_completed: {
    metaEvent: "CompleteRegistration",
    standard: true,
    metaPermitted: false,
    complianceNote:
      "DISABLED pending Meta Events Manager verification: Financial service datasets may restrict mid/lower-funnel standard events. Tracked in internal analytics only.",
    description: "Confirmed new account registration (internal analytics active; disabled on Meta Pixel pending verification).",
    allowedFields: [],
  },
  first_scan_completed: {
    metaEvent: "FirstScanCompleted",
    standard: false,
    metaPermitted: false,
    complianceNote:
      "DISABLED for Meta transmission: custom trading-analysis activity event prohibited/restricted under Financial Services / Core Setup. Tracked in internal analytics only.",
    description: "First successful AI scan (internal analytics only; disabled on Meta Pixel).",
    allowedFields: [],
  },
  checkout_initiated: {
    metaEvent: "InitiateCheckout",
    standard: true,
    metaPermitted: false,
    complianceNote:
      "DISABLED pending Meta Events Manager verification: Financial service datasets may restrict lower-funnel checkout events & custom parameters. Tracked internally only.",
    description: "Subscription checkout initiation (internal analytics active; disabled on Meta Pixel pending verification).",
    allowedFields: [],
  },
  purchase_completed: {
    metaEvent: "Purchase",
    standard: true,
    metaPermitted: false,
    complianceNote:
      "DISABLED pending Meta Events Manager verification: Financial service datasets may restrict lower-funnel Purchase events & custom parameters. Tracked internally only.",
    description: "Server-confirmed subscription payment (internal analytics active; disabled on Meta Pixel pending verification).",
    allowedFields: [],
  },
};

const DISALLOWED_PRIVACY_KEYS = new Set([
  "screenshot",
  "image",
  "image_url",
  "image_base64",
  "settlement_proof_path",
  "trigger_proof_path",
  "account_balance",
  "account_size",
  "account_currency",
  "balance",
  "credits",
  "cash_ngn",
  "risk_per_trade_pct",
  "lot_size",
  "entry",
  "stop_loss",
  "take_profit",
  "sl",
  "tp",
  "tp1",
  "tp2",
  "tp3",
  "trade_bias",
  "trade_type",
  "pair",
  "instrument",
  "timeframe",
  "analysis",
  "score",
  "confidence_pct",
  "email",
  "phone",
  "handle",
  "display_name",
  "user_id",
  "reference",
  "transaction_id",
  "wallet_address",
  "payout_details",
  "prompt",
  "access_token",
  "refresh_token",
]);

export type MappedMetaPixelPayload = {
  pixelId: string;
  sourceEvent: InternalPixelSourceEvent;
  metaEvent: MetaPixelEventName;
  standard: boolean;
  permitted: boolean;
  params: Record<string, string | number | boolean | string[]>;
};

/**
 * Builds a privacy-sanitized Meta Pixel payload for one event.
 * Strips all trading intelligence, screenshots, balances, references, tokens, and PII.
 */
export function buildMetaPixelEventPayload(
  sourceEvent: InternalPixelSourceEvent,
  rawInput: Record<string, unknown> = {},
): MappedMetaPixelPayload {
  const spec = INTERNAL_TO_META_EVENT_MAP[sourceEvent];
  const allowed = new Set(spec.allowedFields);
  const params: Record<string, string | number | boolean | string[]> = {};

  if (spec.metaPermitted) {
    for (const [k, v] of Object.entries(rawInput)) {
      const keyLower = k.trim().toLowerCase();
      if (DISALLOWED_PRIVACY_KEYS.has(keyLower) || !allowed.has(keyLower)) continue;
      if (v === null || v === undefined) continue;

      if (typeof v === "string") {
        const clean = v.trim().split("?")[0]?.split("#")[0]?.slice(0, 120) ?? "";
        if (!clean || clean.includes("@")) continue;
        params[keyLower] = clean;
      } else if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
        params[keyLower] = v;
      } else if (typeof v === "boolean") {
        params[keyLower] = v;
      } else if (Array.isArray(v) && keyLower === "content_ids") {
        const ids = v
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0 && !x.includes("@"))
          .map((x) => x.trim().slice(0, 40));
        if (ids.length > 0) params.content_ids = ids;
      }
    }
  }

  return {
    pixelId: META_PIXEL_ID,
    sourceEvent,
    metaEvent: spec.metaEvent,
    standard: spec.standard,
    permitted: spec.metaPermitted,
    params,
  };
}
