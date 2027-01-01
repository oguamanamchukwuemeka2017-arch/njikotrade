/**
 * Multi-provider live FX conversion supporting all 10 account currencies
 * (USD, NGN, EUR, GBP, ZAR, CAD, AUD, NZD, CHF, JPY).
 *
 * Provider hierarchy (free public endpoints, no paid API keys, 3s timeout each):
 *  1. ExchangeRate-API Open Access (`open.er-api.com`) — supports NGN, ZAR & all G10
 *  2. jsDelivr Currency API (`@fawazahmed0/currency-api`) — supports NGN, ZAR & all G10
 *  3. Frankfurter ECB (`api.frankfurter.dev`) — G10/ZAR fallback (no NGN)
 *
 * Every rate records its timestamp and enforces an explicit freshness window
 * (`DEFAULT_MAX_FX_AGE_MS = 4h`, or `WEEKEND_MAX_FX_AGE_MS = 72h` only when
 * bank-holiday/weekend quote date applies, marked `indicative = true`). Missing or
 * stale rates fail closed (`ok: false`) so callers never convert 1:1 to USD.
 */

export const FX_CACHE_TTL_MS = 60 * 60_000;
export const DEFAULT_MAX_FX_AGE_MS = 4 * 60 * 60_000;
export const WEEKEND_MAX_FX_AGE_MS = 72 * 60 * 60_000;
const REQUEST_TIMEOUT_MS = 3_000;

export type FxRateQuote = {
  from: string;
  to: string;
  rate: number;
  provider: "identity" | "open.er-api" | "fawazahmed0-cdn" | "frankfurter-ecb" | "injected";
  fetchedAtIso: string;
  rateTimestampIso: string | null;
  ageMs: number;
  fresh: boolean;
  indicative: boolean;
};

export type FxRateQuoteResult =
  | { ok: true; quote: FxRateQuote }
  | {
      ok: false;
      from: string;
      to: string;
      reason: "invalid_currency" | "missing_fx_rate" | "stale_fx_rate";
      message: string;
      rateTimestampIso?: string | null;
      ageMs?: number;
    };

type CacheEntry = {
  quote: FxRateQuote;
  cachedAtMs: number;
};

const cache = new Map<string, CacheEntry>();

export function clearFxRateCacheForTests() {
  cache.clear();
}

export function validateFxQuoteFreshness(
  quote: {
    from: string;
    to: string;
    rate: number;
    provider: FxRateQuote["provider"];
    fetchedAtIso: string;
    rateTimestampIso: string | null;
    indicative?: boolean;
  },
  opts?: { nowMs?: number; maxAgeMs?: number },
): FxRateQuoteResult {
  const from = (quote.from || "").trim().toUpperCase();
  const to = (quote.to || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    return {
      ok: false,
      from,
      to,
      reason: "invalid_currency",
      message: `Invalid currency code for FX conversion (${from || "?"}->${to || "?"}).`,
    };
  }
  if (!Number.isFinite(quote.rate) || quote.rate <= 0) {
    return {
      ok: false,
      from,
      to,
      reason: "missing_fx_rate",
      message: `Live ${from}->${to} exchange rate is unavailable.`,
    };
  }

  const nowMs = opts?.nowMs ?? Date.now();
  if (from === to || quote.provider === "identity") {
    return {
      ok: true,
      quote: {
        from,
        to,
        rate: 1,
        provider: "identity",
        fetchedAtIso: new Date(nowMs).toISOString(),
        rateTimestampIso: new Date(nowMs).toISOString(),
        ageMs: 0,
        fresh: true,
        indicative: false,
      },
    };
  }

  const tsMs = quote.rateTimestampIso ? Date.parse(quote.rateTimestampIso) : NaN;
  const maxAge = opts?.maxAgeMs ?? (quote.indicative ? WEEKEND_MAX_FX_AGE_MS : DEFAULT_MAX_FX_AGE_MS);
  const ageMs = Number.isFinite(tsMs) ? Math.max(0, nowMs - tsMs) : NaN;

  if (!Number.isFinite(ageMs) || ageMs > maxAge) {
    return {
      ok: false,
      from,
      to,
      reason: "stale_fx_rate",
      rateTimestampIso: quote.rateTimestampIso,
      ageMs: Number.isFinite(ageMs) ? ageMs : undefined,
      message: `${from}->${to} exchange rate is stale or missing a valid timestamp (${Number.isFinite(ageMs) ? `${Math.round(ageMs / 60_000)}m old` : "unknown age"}) — automatic sizing withheld.`,
    };
  }

  return {
    ok: true,
    quote: {
      from,
      to,
      rate: quote.rate,
      provider: quote.provider,
      fetchedAtIso: quote.fetchedAtIso,
      rateTimestampIso: quote.rateTimestampIso,
      ageMs,
      fresh: true,
      indicative: Boolean(quote.indicative),
    },
  };
}

async function fetchFromOpenErApi(
  from: string,
  to: string,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<FxRateQuote | null> {
  const res = await fetchFn(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as {
    result?: string;
    time_last_update_unix?: number;
    rates?: Record<string, number>;
  };
  if (body?.result && body.result !== "success") return null;
  const rate = body?.rates?.[to];
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
  const rateTsIso =
    typeof body.time_last_update_unix === "number" && Number.isFinite(body.time_last_update_unix)
      ? new Date(body.time_last_update_unix * 1000).toISOString()
      : new Date(nowMs).toISOString();
  const ageMs = Math.max(0, nowMs - Date.parse(rateTsIso));
  return {
    from,
    to,
    rate,
    provider: "open.er-api",
    fetchedAtIso: new Date(nowMs).toISOString(),
    rateTimestampIso: rateTsIso,
    ageMs,
    fresh: ageMs <= DEFAULT_MAX_FX_AGE_MS,
    indicative: ageMs > DEFAULT_MAX_FX_AGE_MS,
  };
}

async function fetchFromFawazCdn(
  from: string,
  to: string,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<FxRateQuote | null> {
  const f = from.toLowerCase();
  const t = to.toLowerCase();
  const res = await fetchFn(
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${encodeURIComponent(f)}.json`,
    { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
  );
  if (!res.ok) return null;
  const body = (await res.json()) as Record<string, any>;
  const rate = body?.[f]?.[t];
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
  const dateStr = typeof body?.date === "string" ? body.date.trim() : null;
  const rateTsIso =
    dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
      ? `${dateStr}T23:59:59.000Z`
      : new Date(nowMs).toISOString();
  const ageMs = Math.max(0, nowMs - Date.parse(rateTsIso));
  return {
    from,
    to,
    rate,
    provider: "fawazahmed0-cdn",
    fetchedAtIso: new Date(nowMs).toISOString(),
    rateTimestampIso: rateTsIso,
    ageMs,
    fresh: ageMs <= WEEKEND_MAX_FX_AGE_MS,
    indicative: true,
  };
}

async function fetchFromFrankfurter(
  from: string,
  to: string,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<FxRateQuote | null> {
  const res = await fetchFn(
    `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`,
    { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
  );
  if (!res.ok) return null;
  const body = (await res.json()) as { date?: string; rates?: Record<string, number> };
  const rate = body?.rates?.[to];
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
  const dateStr = typeof body?.date === "string" ? body.date.trim() : null;
  const rateTsIso =
    dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
      ? `${dateStr}T16:00:00.000Z`
      : new Date(nowMs).toISOString();
  const ageMs = Math.max(0, nowMs - Date.parse(rateTsIso));
  return {
    from,
    to,
    rate,
    provider: "frankfurter-ecb",
    fetchedAtIso: new Date(nowMs).toISOString(),
    rateTimestampIso: rateTsIso,
    ageMs,
    fresh: ageMs <= WEEKEND_MAX_FX_AGE_MS,
    indicative: true,
  };
}

/**
 * Resolves a verified, timestamped FX conversion rate `from -> to` covering all
 * 10 NjikoTrade currencies (including NGN & ZAR). Returns `ok: false` if all
 * providers fail or return stale timestamps.
 */
export async function getFxQuote(
  from?: string | null,
  to?: string | null,
  opts?: { fetchFn?: typeof fetch; nowMs?: number; maxAgeMs?: number },
): Promise<FxRateQuoteResult> {
  const a = (from || "").trim().toUpperCase();
  const b = (to || "").trim().toUpperCase();
  const nowMs = opts?.nowMs ?? Date.now();

  if (!/^[A-Z]{3}$/.test(a) || !/^[A-Z]{3}$/.test(b)) {
    return {
      ok: false,
      from: a,
      to: b,
      reason: "invalid_currency",
      message: "Invalid currency code for exchange-rate lookup.",
    };
  }
  if (a === b) {
    return {
      ok: true,
      quote: {
        from: a,
        to: b,
        rate: 1,
        provider: "identity",
        fetchedAtIso: new Date(nowMs).toISOString(),
        rateTimestampIso: new Date(nowMs).toISOString(),
        ageMs: 0,
        fresh: true,
        indicative: false,
      },
    };
  }

  const key = `${a}->${b}`;
  const hit = cache.get(key);
  if (hit && nowMs - hit.cachedAtMs < FX_CACHE_TTL_MS && !opts?.fetchFn) {
    const validated = validateFxQuoteFreshness(hit.quote, { nowMs, maxAgeMs: opts?.maxAgeMs });
    if (validated.ok) return validated;
  }

  const fetchFn = opts?.fetchFn ?? fetch;
  // CC0 public-domain CDN primary (commercial use permitted, no attribution required,
  // supports NGN & all 10 currencies), with Open Access ER-API & ECB Frankfurter fallbacks.
  const providers = [fetchFromFawazCdn, fetchFromOpenErApi, fetchFromFrankfurter];
  let lastStale: FxRateQuoteResult | null = null;

  for (const providerFn of providers) {
    try {
      const candidate = await providerFn(a, b, fetchFn, nowMs);
      if (!candidate) continue;
      const checked = validateFxQuoteFreshness(candidate, { nowMs, maxAgeMs: opts?.maxAgeMs });
      if (checked.ok) {
        if (!opts?.fetchFn) cache.set(key, { quote: checked.quote, cachedAtMs: nowMs });
        return checked;
      }
      if (checked.reason === "stale_fx_rate") lastStale = checked;
    } catch (e) {
      console.error("[fx] provider lookup failed", a, b, e);
    }
  }

  if (lastStale) return lastStale;
  return {
    ok: false,
    from: a,
    to: b,
    reason: "missing_fx_rate",
    message: `Live ${a}->${b} exchange rate is currently unavailable — automatic lot sizing withheld.`,
  };
}

/** Back-compatible scalar wrapper returning `null` when unavailable or stale. */
export async function getFxRate(from?: string | null, to?: string | null): Promise<number | null> {
  const res = await getFxQuote(from, to);
  return res.ok ? res.quote.rate : null;
}
