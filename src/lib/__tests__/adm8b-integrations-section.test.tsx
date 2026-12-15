import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getGeminiConfigSummaryMock,
  saveGeminiKeyConfigMock,
  testSavedGeminiKeyMock,
  getPaymentProviderSummaryMock,
  savePaymentProviderConfigMock,
  geminiKeyStatusMock,
  testGeminiKeyMock,
} = vi.hoisted(() => ({
  getGeminiConfigSummaryMock: vi.fn(),
  saveGeminiKeyConfigMock: vi.fn(),
  testSavedGeminiKeyMock: vi.fn(),
  getPaymentProviderSummaryMock: vi.fn(),
  savePaymentProviderConfigMock: vi.fn(),
  geminiKeyStatusMock: vi.fn(),
  testGeminiKeyMock: vi.fn(),
}));

vi.mock("@/lib/admin-credentials.functions", () => ({
  getGeminiConfigSummary: getGeminiConfigSummaryMock,
  saveGeminiKeyConfig: saveGeminiKeyConfigMock,
  testSavedGeminiKey: testSavedGeminiKeyMock,
  getPaymentProviderSummary: getPaymentProviderSummaryMock,
  savePaymentProviderConfig: savePaymentProviderConfigMock,
}));

vi.mock("@/lib/ai-config.functions", () => ({
  GEMINI_KEY_ERROR: "Invalid Gemini API key format — keys must start with AIzaSy.",
  geminiKeyStatus: geminiKeyStatusMock,
  testGeminiKey: testGeminiKeyMock,
}));

vi.mock("@/lib/payment-flags", () => ({
  usePaymentFlags: () => ({
    data: { usd_enabled: false, usdt_enabled: true },
    isLoading: false,
  }),
}));

vi.mock("@/lib/admin-stepup", () => ({
  useAdminStepUp: () => ({
    token: "stepup-test-token",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    setStepUp: vi.fn(),
    clearStepUp: vi.fn(),
    handleStepUpError: () => false,
  }),
}));

import {
  IntegrationsErrorBoundary,
  IntegrationsSection,
} from "@/components/admin/IntegrationsSection";

function renderWithQuery(node: React.ReactElement): string {
  const qc = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  return renderToStaticMarkup(
    React.createElement(QueryClientProvider, { client: qc }, node),
  );
}

describe("ADM-8B IntegrationsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders all provider and Gemini credential cards without crashing", () => {
    const html = renderWithQuery(React.createElement(IntegrationsSection));

    expect(html).toContain("Market-data provider");
    expect(html).toContain("Korapay configuration");
    expect(html).toContain("Paystack configuration");
    expect(html).toContain("Disabled under current configuration");
    expect(html).toContain("BlockBee (USDT BEP-20) configuration");
    expect(html).toContain("Crypto (USDT) configuration");
    expect(html).toContain("NOWPayments");
    expect(html).toContain("Gemini API key");
    expect(html).toContain("Test connection");
  });

  it("displays safe masked hints and explicit removal buttons from pre-populated query cache without exposing raw secrets", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["payment_provider_config", "korapay", "stepup-test-token"], {
      provider: "korapay",
      live: true,
      publicKey: null,
      publicKeyTest: "pk_test_123",
      publicKeyLive: "pk_live_456",
      webhookUrl: "https://njikotrade.com/api/public/payments/korapay",
      hasSecretTest: true,
      secretTestMasked: "sk_test_…9999",
      secretTestMatchesPrefix: true,
      hasSecretLive: true,
      secretLiveMasked: "sk_live_…8888",
      secretLiveMatchesPrefix: true,
      hasIpnTest: false,
      ipnTestMasked: null,
      hasIpnLive: false,
      ipnLiveMasked: null,
      updatedAt: null,
    });
    qc.setQueryData(["payment_provider_config", "blockbee", "stepup-test-token"], {
      provider: "blockbee",
      live: true,
      publicKey: null,
      publicKeyTest: null,
      publicKeyLive: null,
      webhookUrl: null,
      hasSecretTest: false,
      secretTestMasked: null,
      secretTestMatchesPrefix: null,
      hasSecretLive: true,
      secretLiveMasked: "bb_liv…1234",
      secretLiveMatchesPrefix: null,
      hasIpnTest: false,
      ipnTestMasked: null,
      hasIpnLive: false,
      ipnLiveMasked: null,
      updatedAt: null,
    });
    qc.setQueryData(["payment_provider_config", "crypto", "stepup-test-token"], {
      provider: "crypto",
      live: false,
      publicKey: "merchant-abc",
      publicKeyTest: null,
      publicKeyLive: null,
      webhookUrl: null,
      hasSecretTest: true,
      secretTestMasked: "np_tst…2222",
      secretTestMatchesPrefix: null,
      hasSecretLive: true,
      secretLiveMasked: "np_liv…3333",
      secretLiveMatchesPrefix: null,
      hasIpnTest: true,
      ipnTestMasked: "ipn_ts…4444",
      hasIpnLive: true,
      ipnLiveMasked: "ipn_lv…5555",
      updatedAt: null,
    });
    qc.setQueryData(["ai_provider_config", "gemini", "stepup-test-token"], {
      configured: true,
      source: "admin",
      customConfigured: true,
      customMasked: "AIzaSy…7777",
      updatedAt: null,
    });
    qc.setQueryData(["gemini-key-status", "stepup-test-token"], {
      source: "admin",
      configured: true,
    });

    const html = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(IntegrationsSection),
      ),
    );

    expect(html).toContain("sk_test_…9999");
    expect(html).toContain("sk_live_…8888");
    expect(html).toContain("bb_liv…1234");
    expect(html).toContain("np_tst…2222");
    expect(html).toContain("ipn_ts…4444");
    expect(html).toContain("AIzaSy…7777");
    expect(html).toContain("Remove Korapay test secret key");
    expect(html).toContain("Remove Korapay live secret key");
    expect(html).toContain("Remove BlockBee API key");
    expect(html).toContain("Remove API key (sandbox)");
    expect(html).toContain("Remove IPN secret (sandbox)");
  });

  it("renders a recoverable error fallback in IntegrationsErrorBoundary without crashing", () => {
    const throwingState = IntegrationsErrorBoundary.getDerivedStateFromError(
      new Error("Simulated card render failure"),
    );
    expect(throwingState.error?.message).toBe("Simulated card render failure");

    const boundary = new IntegrationsErrorBoundary({
      title: "Korapay configuration card failed to load",
      children: React.createElement("div", null, "ok"),
    });
    boundary.state = throwingState;
    const html = renderToStaticMarkup(boundary.render() as React.ReactElement);

    expect(html).toContain("Korapay configuration card failed to load");
    expect(html).toContain("Simulated card render failure");
    expect(html).toContain("Try again");
  });
});
