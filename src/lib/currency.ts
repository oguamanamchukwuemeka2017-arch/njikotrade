import { useEffect, useState } from "react";
import type { Currency } from "@/lib/payments/packs";

const MANUAL_KEY = "njiko_currency";
const DETECTED_KEY = "njiko_currency_detected";

/**
 * Wallet currency: a manual choice wins; otherwise detect the country once by IP
 * (Nigeria → NGN, everywhere else → USD) and cache it. Defaults to NGN until known.
 */
export function useWalletCurrency() {
  const [currency, setCurrencyState] = useState<Currency>("NGN");
  const [detecting, setDetecting] = useState(true);

  useEffect(() => {
    const manual = localStorage.getItem(MANUAL_KEY) as Currency | null;
    if (manual === "NGN" || manual === "USD" || manual === "USDT") {
      setCurrencyState(manual);
      setDetecting(false);
      return;
    }
    const cached = sessionStorage.getItem(DETECTED_KEY) as Currency | null;
    if (cached === "NGN" || cached === "USD") {
      setCurrencyState(cached);
      setDetecting(false);
      return;
    }
    let cancelled = false;
    fetch("https://ipapi.co/json/")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j?.country_code) return;
        const c: Currency = j.country_code === "NG" ? "NGN" : "USD";
        sessionStorage.setItem(DETECTED_KEY, c);
        if (!localStorage.getItem(MANUAL_KEY)) setCurrencyState(c);
      })
      .catch(() => {})
      .finally(() => !cancelled && setDetecting(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const setCurrency = (c: Currency) => {
    localStorage.setItem(MANUAL_KEY, c);
    setCurrencyState(c);
  };

  return { currency, setCurrency, detecting };
}
