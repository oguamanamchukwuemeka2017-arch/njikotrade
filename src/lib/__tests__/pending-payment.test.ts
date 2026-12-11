import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adScanAllowed,
  clearPendingPayment,
  inferPendingScope,
  isFinalFailure,
  pendingVerificationLabel,
  readAllPendingPayments,
  readPendingPayment,
  savePendingPayment,
} from "../pending-payment";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const mockInvalidateQueries = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
const mockRegisterTopUpHost = vi.fn();
let capturedMutationOpts: {
  mutationFn?: () => Promise<unknown>;
  onSuccess?: (res: Record<string, unknown>) => void;
  onError?: (err: unknown) => void;
} = {};

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
  useMutation: (opts: typeof capturedMutationOpts) => {
    capturedMutationOpts = opts;
    return { mutate: vi.fn(), isPending: false };
  },
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

vi.mock("@/lib/track", () => ({
  track: vi.fn(),
}));

vi.mock("@/lib/payments.functions", () => ({
  initTopup: vi.fn(),
  initSubscription: vi.fn(),
}));

vi.mock("@/lib/payment-flags", () => ({
  usePaymentFlags: () => ({ data: { usd_enabled: true, usdt_enabled: true } }),
}));

vi.mock("@/lib/topup-sheet", () => ({
  registerTopUpHost: (...args: unknown[]) => mockRegisterTopUpHost(...args),
}));

vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  SheetContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  SheetHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  SheetTitle: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  SheetDescription: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
    React.createElement("button", props, children),
}));

import { TopUpSheet } from "@/components/TopUpSheet";
import { PremiumSubscriptionCard } from "@/components/PremiumSubscriptionCard";

describe("ad-funded scan types", () => {
  it("allows Scalp and Binary", () => {
    expect(adScanAllowed("Scalp")).toBe(true);
    expect(adScanAllowed("Binary")).toBe(true);
  });
  it("keeps Single, Swing and Position on credits", () => {
    expect(adScanAllowed("Single")).toBe(false);
    expect(adScanAllowed("Swing")).toBe(false);
    expect(adScanAllowed("Position")).toBe(false);
  });
});

describe("payment polling stop rule", () => {
  it("stops on failed/cancelled, keeps polling while pending", () => {
    expect(isFinalFailure("failed")).toBe(true);
    expect(isFinalFailure("cancelled")).toBe(true);
    expect(isFinalFailure("pending")).toBe(false);
  });
});

describe("scope-isolated pending payment hints", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.stubGlobal("window", { location: { href: "https://njikotrade.com/wallet" } });
    mockInvalidateQueries.mockClear();
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    mockRegisterTopUpHost.mockClear();
    capturedMutationOpts = {};
  });

  it("infers subscription vs topup scope from reference prefixes", () => {
    expect(inferPendingScope("ntsub_user1_abc")).toBe("subscription");
    expect(inferPendingScope("ntusd_sub_user1_abc")).toBe("subscription");
    expect(inferPendingScope("ntcrypto_user1_monthly_abc")).toBe("subscription");
    expect(inferPendingScope("nt_user1_abc")).toBe("topup");
    expect(inferPendingScope("ntusd_user1_abc")).toBe("topup");
    expect(inferPendingScope("ntcrypto_user1_500_abc")).toBe("topup");
  });

  it("stores simultaneous topup and subscription hints without overwriting or cross-clearing", () => {
    savePendingPayment("nt_topup_1", "topup");
    savePendingPayment("ntsub_sub_1", "subscription");

    expect(localStorage.getItem("njiko:pending-topup")).toContain("nt_topup_1");
    expect(localStorage.getItem("njiko:pending-subscription")).toContain("ntsub_sub_1");
    expect(readPendingPayment("topup")).toBe("nt_topup_1");
    expect(readPendingPayment("subscription")).toBe("ntsub_sub_1");
    expect(readAllPendingPayments()).toEqual({
      topup: "nt_topup_1",
      subscription: "ntsub_sub_1",
    });

    // Updating one scope keeps the other scope intact.
    savePendingPayment("nt_topup_2", "topup");
    expect(readAllPendingPayments()).toEqual({
      topup: "nt_topup_2",
      subscription: "ntsub_sub_1",
    });

    // Clearing by exact reference deletes ONLY that reference.
    clearPendingPayment("nt_wrong_ref");
    expect(readAllPendingPayments()).toEqual({
      topup: "nt_topup_2",
      subscription: "ntsub_sub_1",
    });

    clearPendingPayment("nt_topup_2");
    expect(readAllPendingPayments()).toEqual({
      topup: null,
      subscription: "ntsub_sub_1",
    });

    // Re-save topup, then clear by scope.
    savePendingPayment("nt_topup_3", "topup");
    clearPendingPayment("subscription");
    expect(readAllPendingPayments()).toEqual({
      topup: "nt_topup_3",
      subscription: null,
    });

    savePendingPayment("ntsub_sub_2", "subscription");
    clearPendingPayment("topup");
    expect(readAllPendingPayments()).toEqual({
      topup: null,
      subscription: "ntsub_sub_2",
    });
  });

  it("reads and cleans legacy njiko:pending-payment entries by inferred scope without touching the other scope", () => {
    const now = Date.now();
    localStorage.setItem("njiko:pending-payment", JSON.stringify({ reference: "ntsub_legacy_1", at: now }));

    expect(readPendingPayment("subscription")).toBe("ntsub_legacy_1");
    expect(readPendingPayment("topup")).toBeNull();
    expect(readAllPendingPayments()).toEqual({
      topup: null,
      subscription: "ntsub_legacy_1",
    });

    // Saving or clearing topup must NOT remove legacy subscription hint.
    savePendingPayment("nt_topup_new", "topup");
    clearPendingPayment("topup");
    expect(readPendingPayment("subscription")).toBe("ntsub_legacy_1");

    // Clearing subscription or exact legacy ref cleans legacy key.
    clearPendingPayment("ntsub_legacy_1");
    expect(localStorage.getItem("njiko:pending-payment")).toBeNull();
    expect(readPendingPayment("subscription")).toBeNull();

    // Legacy topup reference migrates cleanly when topup is saved/cleared.
    localStorage.setItem("njiko:pending-payment", JSON.stringify({ reference: "nt_legacy_1", at: now }));
    expect(readPendingPayment("topup")).toBe("nt_legacy_1");
    expect(readPendingPayment("subscription")).toBeNull();
    clearPendingPayment("subscription");
    expect(readPendingPayment("topup")).toBe("nt_legacy_1");
    clearPendingPayment("topup");
    expect(localStorage.getItem("njiko:pending-payment")).toBeNull();
  });

  it("evicts expired hints older than 24h", () => {
    const staleAt = Date.now() - 25 * 60 * 60 * 1000;
    localStorage.setItem("njiko:pending-topup", JSON.stringify({ reference: "nt_old", at: staleAt }));
    localStorage.setItem("njiko:pending-subscription", JSON.stringify({ reference: "ntsub_fresh", at: Date.now() }));

    expect(readAllPendingPayments()).toEqual({
      topup: null,
      subscription: "ntsub_fresh",
    });
    expect(localStorage.getItem("njiko:pending-topup")).toBeNull();
  });

  it("returns accurate pendingVerificationLabel and never labels subscription verification as top-up", () => {
    expect(pendingVerificationLabel("subscription")).toBe("Verifying subscription…");
    expect(pendingVerificationLabel("ntsub_123")).toBe("Verifying subscription…");
    expect(pendingVerificationLabel("ntusd_sub_123")).toBe("Verifying subscription…");
    expect(pendingVerificationLabel("ntcrypto_u1_yearly_123")).toBe("Verifying subscription…");
    expect(pendingVerificationLabel({ kind: "subscription", reference: "custom_ref" })).toBe("Verifying subscription…");
    expect(pendingVerificationLabel({ topup: null, subscription: "ntsub_123" })).toBe("Verifying subscription…");

    expect(pendingVerificationLabel("topup")).toBe("Verifying top-up…");
    expect(pendingVerificationLabel("nt_123")).toBe("Verifying top-up…");
    expect(pendingVerificationLabel("ntusd_123")).toBe("Verifying top-up…");
    expect(pendingVerificationLabel("ntcrypto_u1_150_123")).toBe("Verifying top-up…");
    expect(pendingVerificationLabel({ kind: "topup", reference: "custom_ref" })).toBe("Verifying top-up…");
    expect(pendingVerificationLabel({ topup: "nt_123", subscription: null })).toBe("Verifying top-up…");

    expect(pendingVerificationLabel()).toBe("Verifying payment…");
    expect(pendingVerificationLabel(null)).toBe("Verifying payment…");
    expect(pendingVerificationLabel("unknown_ref")).toBe("Verifying payment…");
    expect(pendingVerificationLabel({ topup: "nt_123", subscription: "ntsub_123" })).toBe("Verifying payment…");
    expect(pendingVerificationLabel(["nt_123", "ntsub_123"])).toBe("Verifying payment…");

    for (const subInput of [
      "subscription",
      "ntsub_abc",
      "ntusd_sub_abc",
      { kind: "subscription", reference: "any" },
      { topup: null, subscription: "ntsub_abc" },
    ]) {
      expect(pendingVerificationLabel(subInput)).not.toContain("Verifying top-up");
    }
  });

  it("TopUpSheet on alreadyConfirmed clears topup scope (preserving subscription) and invalidates profile & credit_transactions", () => {
    savePendingPayment("nt_topup_pending", "topup");
    savePendingPayment("ntsub_sub_pending", "subscription");

    const html = renderToStaticMarkup(React.createElement(TopUpSheet));
    expect(html).toContain("Out of credits");
    expect(capturedMutationOpts.onSuccess).toBeTypeOf("function");

    capturedMutationOpts.onSuccess!({
      provider: "korapay",
      reference: "nt_topup_pending",
      alreadyConfirmed: true,
      credits: 150,
    });

    expect(readPendingPayment("topup")).toBeNull();
    expect(readPendingPayment("subscription")).toBe("ntsub_sub_pending");
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["profile", "me"] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["credit_transactions"] });
    expect(mockToastSuccess).toHaveBeenCalledWith("Top-up confirmed · +150 CR");
  });

  it("TopUpSheet on redirect saves topup scope without overwriting subscription scope", () => {
    savePendingPayment("ntsub_sub_pending", "subscription");

    renderToStaticMarkup(React.createElement(TopUpSheet));
    capturedMutationOpts.onSuccess!({
      provider: "korapay",
      reference: "nt_topup_redirect",
      alreadyConfirmed: false,
      authorization_url: "https://checkout.example/topup",
    });

    expect(readAllPendingPayments()).toEqual({
      topup: "nt_topup_redirect",
      subscription: "ntsub_sub_pending",
    });
    expect(window.location.href).toBe("https://checkout.example/topup");
  });

  it("PremiumSubscriptionCard clears and saves subscription scope without touching topup scope", () => {
    savePendingPayment("nt_topup_pending", "topup");
    savePendingPayment("ntsub_sub_pending", "subscription");

    const onPaymentUpdated = vi.fn();
    renderToStaticMarkup(
      React.createElement(PremiumSubscriptionCard, {
        currency: "NGN",
        onCurrencyChange: vi.fn(),
        onCryptoCheckout: vi.fn(),
        onPaymentUpdated,
      }),
    );
    expect(capturedMutationOpts.onSuccess).toBeTypeOf("function");

    capturedMutationOpts.onSuccess!({
      provider: "korapay",
      reference: "ntsub_sub_pending",
      alreadyConfirmed: true,
      plan: "Monthly Pro",
    });

    expect(readPendingPayment("subscription")).toBeNull();
    expect(readPendingPayment("topup")).toBe("nt_topup_pending");
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["profile", "me"] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["credit_transactions"] });
    expect(onPaymentUpdated).toHaveBeenCalledTimes(1);

    capturedMutationOpts.onSuccess!({
      provider: "korapay",
      reference: "ntsub_sub_redirect",
      alreadyConfirmed: false,
      authorization_url: "https://checkout.example/sub",
    });

    expect(readAllPendingPayments()).toEqual({
      topup: "nt_topup_pending",
      subscription: "ntsub_sub_redirect",
    });
  });
});
