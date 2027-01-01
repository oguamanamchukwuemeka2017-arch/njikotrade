import { z } from "zod";
import { SUPPORTED_ACCOUNT_CURRENCIES } from "@/lib/currency-support";
import { RISK_PROFILES } from "@/lib/scan-shared";

/**
 * Exact allowlist of editable trading-profile columns on `public.profiles`.
 * Credits, subscriptions, roles, ROI/stats, and official flags are strictly excluded.
 */
export const EDITABLE_TRADING_PROFILE_KEYS = [
  "account_type",
  "instrument_type",
  "auto_post_enabled",
  "prop_firm_stage",
  "prop_firm_name",
  "profit_target_value",
  "profit_target_unit",
  "max_daily_drawdown_pct",
  "max_overall_drawdown_pct",
  "phase_time_limit_days",
  "no_time_limit",
  "min_trading_days",
  "consistency_rule_cap_pct",
  "account_size",
  "current_balance",
  "lot_sizing_mode",
  "account_currency",
  "account_hedging_mode",
  "account_leverage",
  "risk_per_trade_pct",
  "risk_profile",
  "timezone",
] as const;

export type EditableTradingProfileKey = (typeof EDITABLE_TRADING_PROFILE_KEYS)[number];

export const UpdateTradingProfileSchema = z
  .object({
    account_type: z.enum(["personal", "prop_firm", "binary"]).optional(),
    instrument_type: z.string().trim().min(1).max(40).optional(),
    auto_post_enabled: z.boolean().optional(),
    prop_firm_stage: z.string().trim().max(40).nullable().optional(),
    prop_firm_name: z.string().trim().max(120).nullable().optional(),
    profit_target_value: z.number().finite().gt(0).max(1_000_000_000).nullable().optional(),
    profit_target_unit: z.enum(["percent", "amount"]).optional(),
    max_daily_drawdown_pct: z.number().finite().gt(0).max(100).nullable().optional(),
    max_overall_drawdown_pct: z.number().finite().gt(0).max(100).nullable().optional(),
    phase_time_limit_days: z.number().int().min(1).max(3650).nullable().optional(),
    no_time_limit: z.boolean().optional(),
    min_trading_days: z.number().int().min(0).max(365).nullable().optional(),
    consistency_rule_cap_pct: z.number().finite().gt(0).max(100).nullable().optional(),
    account_size: z.number().finite().gt(0).max(1_000_000_000_000).nullable().optional(),
    current_balance: z.number().finite().gt(0).max(1_000_000_000_000).nullable().optional(),
    lot_sizing_mode: z.enum(["manual", "automatic"]).optional(),
    account_currency: z.enum(SUPPORTED_ACCOUNT_CURRENCIES).optional(),
    account_hedging_mode: z.enum(["hedging", "netting"]).optional(),
    account_leverage: z.number().int().min(1).max(2000).nullable().optional(),
    risk_per_trade_pct: z.number().finite().min(0.1).max(10).nullable().optional(),
    risk_profile: z.enum(RISK_PROFILES).optional(),
    timezone: z.string().trim().min(1).max(40).nullable().optional(),
  })
  .strict();

export type UpdateTradingProfileInput = z.infer<typeof UpdateTradingProfileSchema>;

/**
 * Copies only explicitly allowlisted keys from validated input into the DB patch.
 */
export function buildAllowedTradingProfilePatch(
  raw: unknown,
): Partial<Record<EditableTradingProfileKey, unknown>> {
  const parsed = UpdateTradingProfileSchema.parse(raw);
  const patch: Partial<Record<EditableTradingProfileKey, unknown>> = {};
  for (const key of EDITABLE_TRADING_PROFILE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(parsed, key) && parsed[key] !== undefined) {
      patch[key] = parsed[key];
    }
  }
  if (Object.keys(patch).length === 0) {
    throw new Error("No editable trading profile fields were provided.");
  }
  return patch;
}

/**
 * Translates server, auth, validation, or network failures into clear user-facing errors
 * without claiming success or masking persistence failures.
 */
export function formatTradingProfileSaveError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err !== null && "message" in err
        ? String((err as { message?: unknown }).message ?? "")
        : typeof err === "string"
          ? err
          : "";
  const lower = raw.toLowerCase();
  if (
    lower.includes("unauthorized") ||
    lower.includes("jwt") ||
    lower.includes("session") ||
    lower.includes("not authenticated") ||
    lower.includes("auth")
  ) {
    return "Your sign-in session expired or could not be verified. Please sign in again and retry saving — your previous settings remain active.";
  }
  if (
    lower.includes("unable to resolve host") ||
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("load failed") ||
    lower.includes("timeout") ||
    lower.includes("abort")
  ) {
    return "Could not reach NjikoTrade to save your trading profile. Your previous settings remain active — please check your connection and try again.";
  }
  if (lower.includes("risk_per_trade_pct_out_of_range")) {
    return "Risk / trade % must be between 0.1% and 10%.";
  }
  if (raw.trim().length > 0) return raw.trim();
  return "Could not save your trading profile. Your previous settings remain active.";
}
