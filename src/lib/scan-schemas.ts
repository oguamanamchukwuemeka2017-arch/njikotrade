import { z } from "zod";

export const OpenPositionInput = z.object({
  direction: z.enum(["Buy", "Sell"]),
  entry: z.number().finite().positive(),
  sl: z.number().finite().positive().nullable().optional(),
  original_sl: z.number().finite().positive().nullable().optional(),
  tp: z.number().finite().positive().nullable().optional(),
  lot_size: z.number().finite().nonnegative().max(1000).nullable().optional(),
  realized_r: z.number().finite().nullable().optional(),
  ticket: z.string().max(40).nullable().optional(),
  trade_id: z.string().max(64).nullable().optional(),
  label: z.string().max(80).nullable().optional(),
});

export const AnalyzeInput = z.object({
  image_base64: z.string().min(50).max(12_000_000),
  image_mime: z.string().regex(/^image\/(png|jpe?g|webp)$/i),
  market: z.string().min(1).max(40),
  pair: z.string().min(1).max(40),
  timeframe: z.string().min(1).max(20),
  trade_type: z.enum(["Single", "Scalp", "Swing", "Position", "Binary"]),
  /** "ad" = funded by a rewarded ad instead of credits (daily admin cap). */
  pay_with: z.enum(["credits", "ad"]).nullable().optional(),
  /** Expiry timer read off a binary platform (e.g. "00:01:00", "5 min"). */
  binary_timer: z.string().max(30).nullable().optional(),
  /** Detected chart platform, e.g. "Quotex", "MT5". */
  platform: z.string().max(40).nullable().optional(),
  /** Pre-scan context: trading session and strategy style the user trades. */
  session_context: z.enum(["London", "New York", "Asian", "Other"]).nullable().optional(),
  strategy: z.enum(["SMC", "Price Action", "Retail", "Other"]).nullable().optional(),
  user_lot_size: z.number().nonnegative().max(1000).optional(),
  scan_mode: z.enum(["entry", "management"]).optional().default("entry"),
  /** Prompt contract context per Master Prompt v39.0 ("new_entry" default for fresh entry scans). */
  request_context: z.enum(["new_entry", "manage_positions", "additional_entry"]).optional(),
  /** Client-stashed server-signed chart open-position detection from pre-scan metadata check. */
  chart_position_detection: z.record(z.string(), z.any()).nullable().optional(),
  chart_position_detection_token: z.string().max(4000).nullable().optional(),
  open_position: OpenPositionInput.nullable().optional(),
  /** Multiple simultaneous open positions (trade-management mode). */
  open_positions: z.array(OpenPositionInput).max(10).nullable().optional(),
  /**
   * Live price visible on the chart at scan time. Used server-side to verify
   * whether each position is actually in profit or loss before any
   * breakeven/trail advice is allowed through.
   */
  current_price: z.number().finite().positive().nullable().optional(),
  image_path: z.string().max(300).nullable().optional(),
  /** Answer to the "what happened with your last call on this pair?" prompt. */
  prior_trade_outcome: z.enum(["Win", "Loss", "Breakeven", "Didn't take it"]).nullable().optional(),
  /** Sizing-only risk mode (Section 5B). Defaults to Balanced. */
  risk_profile: z.enum(["Safe", "Balanced", "Aggressive", "Custom"]).nullable().optional(),
  /** Explicit confirmation when Aggressive (1.5x) or Personal >2% raises effective risk above baseline. */
  confirm_higher_risk: z.boolean().optional(),
  /** Consecutive losing outcomes today; drives the auto-downgrade breaker. */
  consecutive_losses_today: z.number().int().min(0).max(100).nullable().optional(),
});

export type AnalyzeInputT = z.infer<typeof AnalyzeInput>;
