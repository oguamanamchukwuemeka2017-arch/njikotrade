/**
 * Global zero-credit paywall controller. Lets any flow (scan, unlock) pop the
 * micro top-up bottom sheet without navigating away.
 */
export type TopUpRequest = {
  /** Short line explaining what the user was trying to do. */
  reason?: string;
  /** Credits the blocked action needed, for context. */
  needed?: number;
};

type Listener = (req: TopUpRequest) => void;

let listener: Listener | null = null;

export function registerTopUpHost(fn: Listener | null) {
  listener = fn;
}

export function openTopUpSheet(req: TopUpRequest = {}) {
  listener?.(req);
}
