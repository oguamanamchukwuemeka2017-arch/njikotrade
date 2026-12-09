import { describe, expect, it } from "vitest";
import { parseCryptoDeposit, USDT_NETWORKS } from "../payments/crypto-checkout";
import { DIRECT_USDT_PLANS, MIN_USDT_DEPOSIT, PLAN_LIST, SUBSCRIPTION_PLANS } from "../payments/packs";

describe("direct USDT subscription payments", () => {
  it("offers weekly, monthly and yearly USD-priced plans without filtering", () => {
    expect(PLAN_LIST.map((p) => [p.id, p.usd])).toEqual([["weekly", 3], ["monthly", 10], ["yearly", 50]]);
  });
  it("uses the explicit TRC20 and BEP20 tickers", () => {
    expect(USDT_NETWORKS.map((n) => n.id)).toEqual(["usdtbsc", "usdttrc20"]);
  });
  it("preserves the exact provider-generated amount and address", () => {
    expect(parseCryptoDeposit({ payment_id: 123, pay_address: "deposit-address", pay_amount: "3.018274", pay_currency: "usdtbsc", order_id: "reference" }, "reference", "usdtbsc"))
      .toMatchObject({ paymentId: "123", amount: "3.018274", address: "deposit-address", network: "usdtbsc" });
  });
  it("rejects a deposit for the wrong network", () => {
    expect(() => parseCryptoDeposit({ payment_id: 123, pay_address: "address", pay_amount: 3, pay_currency: "usdttrc20", order_id: "ref" }, "ref", "usdtbsc")).toThrow();
  });
  it("rejects missing or zero amounts instead of displaying a guessed amount", () => {
    expect(() => parseCryptoDeposit({ payment_id: 123, pay_address: "address", pay_amount: 0, pay_currency: "usdtbsc", order_id: "ref" }, "ref", "usdtbsc")).toThrow();
  });
  it("only Yearly Pro goes straight to a USDT payment", () => {
    expect(DIRECT_USDT_PLANS).toEqual(["yearly"]);
  });
  it("requires at least a $10 USDT wallet deposit", () => {
    expect(MIN_USDT_DEPOSIT).toBe(10);
  });
  it("uses the restored Naira prices", () => {
    expect([SUBSCRIPTION_PLANS.weekly.naira, SUBSCRIPTION_PLANS.monthly.naira, SUBSCRIPTION_PLANS.yearly.naira]).toEqual([3950, 9950, 64950]);
  });
});
