/**
 * Live FX conversion for floating P&L, quote currency -> account currency.
 *
 * Free public source (Frankfurter, ECB daily rates), short in-memory cache and
 * a hard 3s timeout. Every failure path returns null so the caller silently
 * falls back to reporting the gross figure in the pair's quote currency.
 */
const TTL_MS = 60_000;
const TIMEOUT_MS = 3_000;

const cache = new Map<string, { rate: number; at: number }>();

/** Rate to multiply an amount in `from` by, to express it in `to`. */
export async function getFxRate(from?: string | null, to?: string | null): Promise<number | null> {
  const a = (from || "").trim().toUpperCase();
  const b = (to || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(a) || !/^[A-Z]{3}$/.test(b)) return null;
  if (a === b) return 1;

  const key = `${a}->${b}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rate;

  try {
    const res = await fetch(
      `https://api.frankfurter.dev/v1/latest?base=${a}&symbols=${b}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { rates?: Record<string, number> };
    const rate = body?.rates?.[b];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
    cache.set(key, { rate, at: Date.now() });
    return rate;
  } catch (e) {
    console.error("[fx] rate fetch failed", a, b, e);
    return null;
  }
}
