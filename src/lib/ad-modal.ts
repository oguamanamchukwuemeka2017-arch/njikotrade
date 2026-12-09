/**
 * Global rewarded-ad modal controller.
 *
 * Web/stub rewarded ads must never resolve silently in the background — the
 * user has to actually see a sponsored placement counting down. This tiny
 * pub/sub lets non-React code (playRewardedAd) open the mounted modal and
 * await its result.
 */

export type RewardedAdRequest = {
  /** Countdown length in seconds. */
  seconds: number;
  /** Label for the claim button, e.g. "Claim +20 CR & Unlock". */
  rewardLabel: string;
  /** Optional note shown below the ad. */
  note?: string;
};

type Listener = (req: RewardedAdRequest, resolve: (rewarded: boolean) => void) => void;

let listener: Listener | null = null;

export function registerRewardedAdHost(fn: Listener | null) {
  listener = fn;
}

/** Opens the visible ad modal and resolves true only after the timer completes. */
export function showRewardedAdModal(req: RewardedAdRequest): Promise<boolean> {
  if (!listener) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => listener!(req, resolve));
}

export function hasRewardedAdHost() {
  return listener !== null;
}
