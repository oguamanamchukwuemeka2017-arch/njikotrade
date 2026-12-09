/** Remembers an in-flight checkout so the Wallet can finish crediting after the user returns. */
const KEY = "njiko:pending-payment";
const MAX_AGE_MS = 2 * 60 * 60 * 1000;

export function savePendingPayment(reference: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ reference, at: Date.now() }));
  } catch { /* storage unavailable */ }
}

export function readPendingPayment(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { reference?: string; at?: number };
    if (!v.reference || !v.at || Date.now() - v.at > MAX_AGE_MS) {
      localStorage.removeItem(KEY);
      return null;
    }
    return v.reference;
  } catch {
    return null;
  }
}

export function clearPendingPayment() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

/** Gateway statuses that will never turn into a credit. */
export function isFinalFailure(status: string | undefined | null) {
  return /fail|declin|cancel|abandon|reversed|expired/i.test(String(status ?? ""));
}

/** Ad-funded scans are limited to the lighter trade types. */
export const AD_SCAN_TYPES = ["Scalp", "Binary"] as const;
export function adScanAllowed(tradeType: string | null | undefined) {
  return (AD_SCAN_TYPES as readonly string[]).includes(String(tradeType ?? ""));
}
