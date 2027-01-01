import { isCryptoSymbol, normalizePair, pairCurrencies } from "@/lib/scan-shared";

export const SUPPORTED_ACCOUNT_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "NGN",
  "ZAR",
  "CAD",
  "AUD",
  "NZD",
  "CHF",
  "JPY",
] as const;

export type SupportedAccountCurrency = (typeof SUPPORTED_ACCOUNT_CURRENCIES)[number];

export const CURRENCY_SYMBOL: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  NGN: "₦",
  ZAR: "R",
  CAD: "CA$",
  AUD: "A$",
  NZD: "NZ$",
  CHF: "CHF ",
  JPY: "¥",
};

export function normalizeAccountCurrency(raw?: unknown): SupportedAccountCurrency {
  const code = String(raw ?? "").trim().toUpperCase();
  if ((SUPPORTED_ACCOUNT_CURRENCIES as readonly string[]).includes(code)) {
    return code as SupportedAccountCurrency;
  }
  return "USD";
}

export function currencyPrefix(currency?: string | null): string {
  const code = normalizeAccountCurrency(currency);
  return CURRENCY_SYMBOL[code] ?? `${code} `;
}

/**
 * Formats an amount explicitly in its native account currency without ever
 * silently relabeling non-USD values with a `$` sign.
 */
export function formatAccountMoney(
  amount: number | null | undefined,
  currency?: string | null,
  opts?: { compactZeroDecimals?: boolean },
): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "—";
  const code = normalizeAccountCurrency(currency);
  const abs = Math.abs(amount);
  const maxDp = code === "JPY" && (opts?.compactZeroDecimals ?? true) && Math.abs(abs - Math.round(abs)) < 0.01 ? 0 : 2;
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: maxDp,
    maximumFractionDigits: maxDp,
  });
  const sign = amount < 0 ? "-" : "";
  const sym = CURRENCY_SYMBOL[code];
  if (sym && sym !== "CHF ") return `${sign}${sym}${formatted}`;
  return `${sign}${formatted} ${code}`;
}

export type InstrumentCurrencySpec = {
  normalizedPair: string;
  baseCurrency: string | null;
  quoteCurrency: string | null;
  profitCurrency: string | null;
  contractSize: number | null;
  specSource: "standard_metal" | "standard_fx" | "standard_crypto" | "unverified_cfd";
  reason: string | null;
};

const KNOWN_INDEX_PREFIXES = ["NAS100", "US30", "US500", "SPX500", "GER40", "UK100", "US100", "NDX"];

/**
 * Separates instrument base, quote, and profit currencies alongside standard
 * contract conventions. Ambiguous CFDs (indices, stocks, exotic broker contracts)
 * fail closed as `unverified_cfd` unless explicit broker contract specs exist.
 */
export function resolveInstrumentCurrencySpec(
  pair: string,
  market?: string | null,
  opts?: { brokerContractSize?: number | null; brokerProfitCurrency?: string | null },
): InstrumentCurrencySpec {
  const p = normalizePair(pair);
  const m = String(market ?? "").trim().toLowerCase();
  const explicitContract =
    typeof opts?.brokerContractSize === "number" &&
    Number.isFinite(opts.brokerContractSize) &&
    opts.brokerContractSize > 0
      ? opts.brokerContractSize
      : null;
  const explicitProfit =
    typeof opts?.brokerProfitCurrency === "string" && /^[A-Z]{3}$/.test(opts.brokerProfitCurrency.trim().toUpperCase())
      ? opts.brokerProfitCurrency.trim().toUpperCase()
      : null;

  if (!p) {
    return {
      normalizedPair: p,
      baseCurrency: null,
      quoteCurrency: null,
      profitCurrency: null,
      contractSize: null,
      specSource: "unverified_cfd",
      reason: "Instrument symbol is missing.",
    };
  }

  if (p.startsWith("XAU") && p.length === 6) {
    const quote = p.slice(3);
    return {
      normalizedPair: p,
      baseCurrency: "XAU",
      quoteCurrency: quote,
      profitCurrency: explicitProfit ?? quote,
      contractSize: explicitContract ?? 100,
      specSource: "standard_metal",
      reason: null,
    };
  }
  if (p.startsWith("XAG") && p.length === 6) {
    const quote = p.slice(3);
    return {
      normalizedPair: p,
      baseCurrency: "XAG",
      quoteCurrency: quote,
      profitCurrency: explicitProfit ?? quote,
      contractSize: explicitContract ?? 5_000,
      specSource: "standard_metal",
      reason: null,
    };
  }
  if (p === "BTCUSD" || p === "BTCUSDT" || p === "XBTUSD") {
    const quote = p === "BTCUSDT" ? "USD" : "USD";
    return {
      normalizedPair: p,
      baseCurrency: "BTC",
      quoteCurrency: quote,
      profitCurrency: explicitProfit ?? quote,
      contractSize: explicitContract ?? 1,
      specSource: "standard_crypto",
      reason: null,
    };
  }
  if (isCryptoSymbol(p)) {
    const usdQuote = p.endsWith("USDT") || p.endsWith("USD") ? "USD" : null;
    if (usdQuote && explicitContract != null) {
      return {
        normalizedPair: p,
        baseCurrency: p.replace(/(?:USDT|USD)$/, "") || p,
        quoteCurrency: usdQuote,
        profitCurrency: explicitProfit ?? usdQuote,
        contractSize: explicitContract,
        specSource: "standard_crypto",
        reason: null,
      };
    }
    return {
      normalizedPair: p,
      baseCurrency: p.replace(/(?:USDT|USD)$/, "") || null,
      quoteCurrency: usdQuote,
      profitCurrency: explicitProfit ?? usdQuote,
      contractSize: explicitContract,
      specSource: "unverified_cfd",
      reason: `Contract size / tick value for ${p} varies across brokers — verify broker specs manually.`,
    };
  }

  const isIndexOrEquity =
    KNOWN_INDEX_PREFIXES.some((prefix) => p.startsWith(prefix)) ||
    m.includes("stock") ||
    m.includes("share") ||
    m.includes("ind");
  if (isIndexOrEquity || !/^[A-Z]{6}$/.test(p)) {
    return {
      normalizedPair: p,
      baseCurrency: null,
      quoteCurrency: explicitProfit ?? (p.endsWith("USD") ? "USD" : null),
      profitCurrency: explicitProfit,
      contractSize: explicitContract,
      specSource: explicitContract != null ? "standard_fx" : "unverified_cfd",
      reason: `Contract size and point value for ${p} vary by broker — automatic sizing is withheld unless broker specs are verified.`,
    };
  }

  const { base, quote } = pairCurrencies(p);
  return {
    normalizedPair: p,
    baseCurrency: base,
    quoteCurrency: quote,
    profitCurrency: explicitProfit ?? quote,
    contractSize: explicitContract ?? 100_000,
    specSource: "standard_fx",
    reason: null,
  };
}

/**
 * Resolves exact conversion rate `profitCurrency -> accountCurrency` directly
 * from the instrument's own price when mathematically self-contained (`0` external API needed).
 */
export function resolveSelfDerivedProfitToAccountRate(args: {
  profitCurrency?: string | null;
  baseCurrency?: string | null;
  quoteCurrency?: string | null;
  accountCurrency?: string | null;
  referencePrice?: number | null;
}): { rate: number; source: "identity" | "instrument_inverse" } | null {
  const profit = (args.profitCurrency ?? "").trim().toUpperCase();
  const base = (args.baseCurrency ?? "").trim().toUpperCase();
  const quote = (args.quoteCurrency ?? "").trim().toUpperCase();
  const acct = normalizeAccountCurrency(args.accountCurrency);

  if (!profit || !acct) return null;
  if (profit === acct) {
    return { rate: 1, source: "identity" };
  }
  const refPrice = args.referencePrice;
  if (
    base &&
    quote &&
    profit === quote &&
    base === acct &&
    typeof refPrice === "number" &&
    Number.isFinite(refPrice) &&
    refPrice > 0
  ) {
    return { rate: 1 / refPrice, source: "instrument_inverse" };
  }
  return null;
}

/**
 * Converts `accountCurrency -> baseCurrency` using a verified rate when needed
 * for approximate margin estimation (`notional = lot * contractSize` in base).
 */
export function isSafeMarginEstimatePair(spec: InstrumentCurrencySpec): boolean {
  return spec.contractSize != null && spec.specSource !== "unverified_cfd";
}
