import type { PaymentProvider, PaymentProviderId } from "./types";
import { korapayProvider } from "./adapters/korapay.server";
import { paystackProvider } from "./adapters/paystack.server";
import { flutterwaveProvider } from "./adapters/flutterwave.server";
import { cryptoProvider } from "./adapters/crypto.server";

const PROVIDERS: Record<PaymentProviderId, PaymentProvider> = {
  korapay: korapayProvider,
  paystack: paystackProvider,
  flutterwave: flutterwaveProvider,
  crypto: cryptoProvider,
};

export const DEFAULT_PROVIDER: PaymentProviderId = "korapay";

/** Active provider, switchable with the PAYMENT_PROVIDER env var. */
export function getActiveProvider(): PaymentProvider {
  const id = (process.env.PAYMENT_PROVIDER ?? DEFAULT_PROVIDER) as PaymentProviderId;
  return PROVIDERS[id] ?? PROVIDERS[DEFAULT_PROVIDER];
}

/** Look up any provider by id — used by the webhook route, which is per-provider. */
export function getProvider(id: string): PaymentProvider | undefined {
  return PROVIDERS[id as PaymentProviderId];
}

export function listProviders(): PaymentProvider[] {
  return Object.values(PROVIDERS);
}