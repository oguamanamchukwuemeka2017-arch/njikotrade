/**
 * Manual-signal eligibility + pricing tiers.
 *
 * Eligibility reuses the exact creator-monetization bar already shown in the
 * Wallet (followers / settled trades / win rate) so there is only one standard
 * in the product.
 */

export type CreatorStats = {
  followers_count?: number | null;
  settled_trades?: number | null;
  win_rate?: number | string | null;
  /** Admin-granted posting access, bypassing the automatic bar. */
  creator_access_granted?: boolean | null;
};

export const MANUAL_SIGNAL_REQUIREMENTS = {
  followers: 500,
  settledTrades: 30,
  winRate: 55,
} as const;

export const MANUAL_SIGNAL_MIN_COST = 10;

/** Entry windows a creator can pick when posting a manual signal. */
export const ENTRY_WINDOW_CHOICES = [2, 5, 10, 15] as const;
export type EntryWindowChoice = (typeof ENTRY_WINDOW_CHOICES)[number];

export type CreatorTier = {
  key: "rising" | "pro" | "elite";
  label: string;
  maxUnlockCost: number;
  next?: string;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function manualSignalEligibility(stats: CreatorStats) {
  const followers = num(stats.followers_count);
  const settled = num(stats.settled_trades);
  const winRate = num(stats.win_rate);
  const granted = stats.creator_access_granted === true;
  const missing: string[] = [];
  if (followers < MANUAL_SIGNAL_REQUIREMENTS.followers)
    missing.push(`${MANUAL_SIGNAL_REQUIREMENTS.followers - followers} more followers`);
  if (settled < MANUAL_SIGNAL_REQUIREMENTS.settledTrades)
    missing.push(`${MANUAL_SIGNAL_REQUIREMENTS.settledTrades - settled} more settled trades`);
  if (winRate < MANUAL_SIGNAL_REQUIREMENTS.winRate)
    missing.push(`${MANUAL_SIGNAL_REQUIREMENTS.winRate}% verified win rate`);
  // Manual access is posting rights only — it never implies payout approval.
  return { eligible: granted || missing.length === 0, granted, missing, followers, settled, winRate };
}

/** Price ceiling scales with proven track record and audience size. */
export function manualSignalTier(stats: CreatorStats): CreatorTier {
  const followers = num(stats.followers_count);
  const winRate = num(stats.win_rate);
  if (winRate >= 70 && followers >= 5000)
    return { key: "elite", label: "Elite creator", maxUnlockCost: 200 };
  if (winRate >= 65 || followers >= 1500)
    return {
      key: "pro",
      label: "Pro creator",
      maxUnlockCost: 100,
      next: "70% win rate + 5,000 followers unlocks a 200 CR cap",
    };
  return {
    key: "rising",
    label: "Rising creator",
    maxUnlockCost: 60,
    next: "65% win rate or 1,500 followers unlocks a 100 CR cap",
  };
}

export function clampManualUnlockCost(cost: number, stats: CreatorStats) {
  const cap = manualSignalTier(stats).maxUnlockCost;
  if (!Number.isFinite(cost)) return MANUAL_SIGNAL_MIN_COST;
  return Math.min(Math.max(Math.round(cost), MANUAL_SIGNAL_MIN_COST), cap);
}

/** Reward:risk of a manual call, computed deterministically (never trusted to the model). */
export function riskReward(entry: number, sl: number, tp: number) {
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  if (!risk) return null;
  return Math.round((reward / risk) * 100) / 100;
}