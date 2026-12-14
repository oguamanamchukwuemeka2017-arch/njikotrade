import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  getGeminiConfigSummaryServer,
  getPaymentProviderSummaryServer,
  maskSecretHint,
  saveGeminiKeyConfigServer,
  savePaymentProviderConfigServer,
  type CredentialDeps,
} from "@/lib/admin-credentials.server";

const ADMIN = "admin-1";
const SK_LIVE = "sk_live_ABCDEFGHIJKLMNOP1234";
const SK_TEST = "sk_test_ZYXWVUTSRQPONMLK9876";
const GEMINI = "AIzaSyDUMMYKEYDUMMYKEY1234567890abcd";
const IPN = "ipn_secret_value_0000";

function makeDeps() {
  const rows: Record<string, Record<string, unknown>> = {
    korapay: { provider: "korapay", secret_key_live: SK_LIVE, secret_key_test: SK_TEST, public_key_live: "pk_live_x", live: true, updated_at: "t" },
    crypto: { provider: "crypto", secret_key_live: "np_api_live_123456", public_key_live: IPN, public_key: "m1", live: false },
  };
  const state = { gemini: GEMINI as string | null };
  const deps: CredentialDeps = {
    hasAdminRole: vi.fn(async (id: string) => id === ADMIN),
    getGeminiRow: vi.fn(async () => ({ api_key: state.gemini, updated_at: "t" })),
    upsertGeminiRow: vi.fn(async (k) => { state.gemini = k; }),
    invalidateGeminiCache: vi.fn(),
    resolveGeminiStatus: vi.fn(async () => ({ key: state.gemini, source: state.gemini ? ("admin" as const) : ("none" as const) })),
    pingGemini: vi.fn(async () => ({ ok: true, detail: "ok" })),
    getPaymentProviderRow: vi.fn(async (p) => rows[p] ?? null),
    upsertPaymentProviderRow: vi.fn(async (p, patch) => { rows[p] = { ...(rows[p] ?? {}), ...patch }; }),
    invalidatePaymentCache: vi.fn(),
  };
  return { deps, rows, state };
}

describe("ADM-8B-1 credential protection", () => {
  it("rejects non-admin and unauthenticated callers", async () => {
    const { deps } = makeDeps();
    await expect(getGeminiConfigSummaryServer("user-9", deps)).rejects.toThrow("Forbidden");
    await expect(getPaymentProviderSummaryServer("", "korapay", deps)).rejects.toThrow("Unauthorized");
    await expect(savePaymentProviderConfigServer("user-9", { provider: "korapay", secretKeyLive: "x" }, deps)).rejects.toThrow("Forbidden");
    expect(deps.upsertPaymentProviderRow).not.toHaveBeenCalled();
  });

  it("never returns raw secrets in summaries", async () => {
    const { deps } = makeDeps();
    const out = JSON.stringify([
      await getGeminiConfigSummaryServer(ADMIN, deps),
      await getPaymentProviderSummaryServer(ADMIN, "korapay", deps),
      await getPaymentProviderSummaryServer(ADMIN, "crypto", deps),
    ]);
    for (const s of [SK_LIVE, SK_TEST, GEMINI, IPN, "np_api_live_123456"]) expect(out).not.toContain(s);
    const k = await getPaymentProviderSummaryServer(ADMIN, "korapay", deps);
    expect(k).toMatchObject({ hasSecretLive: true, hasSecretTest: true, secretLiveMatchesPrefix: true, live: true });
    const c = await getPaymentProviderSummaryServer(ADMIN, "crypto", deps);
    expect(c.hasIpnLive).toBe(true);
    expect(c.publicKeyLive).toBeNull();
  });

  it("is write-only: non-secret edits and blank values preserve saved secrets", async () => {
    const { deps, rows } = makeDeps();
    await savePaymentProviderConfigServer(ADMIN, { provider: "korapay", webhookUrl: "https://x/y", secretKeyLive: "   " }, deps);
    expect(rows.korapay.secret_key_live).toBe(SK_LIVE);
    expect(rows.korapay.webhook_url).toBe("https://x/y");
    await savePaymentProviderConfigServer(ADMIN, { provider: "korapay", secretKeyLive: "sk_live_NEWNEWNEWNEW9999" }, deps);
    expect(rows.korapay.secret_key_live).toBe("sk_live_NEWNEWNEWNEW9999");
    expect(deps.invalidatePaymentCache).toHaveBeenCalledWith("korapay");
    await savePaymentProviderConfigServer(ADMIN, { provider: "crypto", ipnSecretLive: "newipn" }, deps);
    expect(rows.crypto.public_key_live).toBe("newipn");
  });

  it("gemini: blank save rejected, replace and explicit remove work, cache invalidated", async () => {
    const { deps, state } = makeDeps();
    await expect(saveGeminiKeyConfigServer(ADMIN, { apiKey: "" }, deps)).rejects.toThrow();
    await expect(saveGeminiKeyConfigServer(ADMIN, { apiKey: "badkey12345" }, deps)).rejects.toThrow();
    expect(state.gemini).toBe(GEMINI);
    const r = await saveGeminiKeyConfigServer(ADMIN, { apiKey: "AIzaSyNEWKEY1234567890" }, deps);
    expect(JSON.stringify(r)).not.toContain("AIzaSyNEWKEY1234567890");
    expect(deps.invalidateGeminiCache).toHaveBeenCalled();
    const removed = await saveGeminiKeyConfigServer(ADMIN, { remove: true }, deps);
    expect(removed.customConfigured).toBe(false);
  });

  it("maskSecretHint hides short secrets", () => {
    expect(maskSecretHint("")).toBeNull();
    expect(maskSecretHint("abcdefgh")).toBe("••••efgh");
  });

  it("browser code no longer reads credential tables; migration revokes client access", () => {
    const root = process.cwd();
    const admin = fs.readFileSync(path.join(root, "src/routes/admin.tsx"), "utf8");
    expect(admin).not.toMatch(/from\(\s*"(payment_provider_config|ai_provider_config)"/);
    const sql = fs.readFileSync(path.join(root, "drizzle/migrations/0026_adm8b1_protect_credentials.sql"), "utf8");
    expect(sql).toContain("REVOKE ALL ON TABLE public.ai_provider_config FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("REVOKE ALL ON TABLE public.payment_provider_config FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("TO service_role");
  });
});
