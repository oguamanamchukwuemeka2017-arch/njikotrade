/**
 * Pre-loaded, verified historical example used for the one-time sample scan.
 * Costs 0 credits and never hits the AI gateway — swap the numbers/image when
 * a new verified chart is supplied.
 */
export const SAMPLE_SCAN = {
  pair: "XAUUSD",
  timeframe: "H1",
  trade_type: "Single" as const,
  result: {
    score: 86,
    trade_bias: "Buy",
    confidence_pct: 82,
    gates_passed: 4,
    gates: {
      trend_structure: {
        pass: true,
        detail: "Higher highs and higher lows intact on H1; price holding above the 50 EMA.",
      },
      key_level: {
        pass: true,
        detail: "Pullback landed on a prior breakout level that flipped from resistance to support.",
      },
      momentum: {
        pass: true,
        detail: "MACD histogram turning back up from the zero line as the pullback stalls.",
      },
      confirmation_candle: {
        pass: true,
        detail: "Bullish engulfing close off the support retest with above-average volume.",
      },
      session_timing: {
        pass: false,
        detail: "Entry forms just outside the high-volume London/NY overlap — slightly thinner liquidity.",
      },
    },
    invalidation_triggered: false,
    entry: 2318.4,
    stop_loss: 2311.2,
    take_profit: 2336.5,
    stop_loss_pips: 72,
    risk_reward_ratio: 2.51,
    risk_assessment: "Moderate",
    overall_rationale:
      "Clean continuation setup: trend is up, price pulled back into a flipped support level and printed a bullish engulfing close with momentum rolling back over. Risk is defined below the swing low, giving roughly 1:2.5 to the prior high. Four of five gates pass — only session timing is sub-optimal.",
    key_levels_watch: ["2318.40-2319.10", "2325.00"],
    next_scan_suggestion:
      "Re-check on the next H1 close if price wicks back below the entry level, or once the London/NY overlap opens for a cleaner fill.",
    charged_credits: 0,
    refunded_credits: 0,
    lot_sizing_mode: "manual",
  },
};