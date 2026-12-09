export const USDT_NETWORKS = [
  { id: "usdtbsc", label: "BEP20 · BNB Smart Chain" },
  { id: "usdttrc20", label: "TRC20 · Tron" },
] as const;
export type UsdtNetwork = (typeof USDT_NETWORKS)[number]["id"];
export interface CryptoDeposit {
  paymentId: string;
  reference: string;
  network: UsdtNetwork;
  address: string;
  amount: string;
  status: string;
  expiresAt: string | null;
}

export function parseCryptoDeposit(body: Record<string, unknown>, reference: string, network: UsdtNetwork): CryptoDeposit {
  const amount = String(body.pay_amount ?? "");
  if (!body.payment_id || typeof body.pay_address !== "string" || !body.pay_address ||
      !Number.isFinite(Number(amount)) || Number(amount) <= 0 || body.pay_currency !== network || body.order_id !== reference) {
    throw new Error("Payment details are incomplete. Please try again.");
  }
  return {
    paymentId: String(body.payment_id), reference, network, address: body.pay_address,
    amount, status: String(body.payment_status ?? "waiting"),
    expiresAt: typeof body.expiration_estimate_date === "string" ? body.expiration_estimate_date : null,
  };
}