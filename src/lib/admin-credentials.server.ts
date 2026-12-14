/**
 * Server-only credential summary & write-only management for ADM-8B-1.
 *
 * Raw API keys, payment provider secret keys, and NOWPayments IPN secrets are
 * never returned to browser callers. Browser admin views receive only safe
 * configuration status flags, public/non-secret metadata, and masked hints.
 */

export type PaymentProviderId = "korapay" | "paystack" | "blockbee" | "crypto";

export type GeminiConfigSummary = {
  configured: boolean;
  source: "admin" | "env" | "none";
  customConfigured: boolean;
  customMasked: string | null;
  updatedAt: string | null;
};

export type PaymentProviderSummary = {
  provider: PaymentProviderId;
  live: boolean;
  publicKey: string | null;
  publicKeyTest: string | null;
  publicKeyLive: string | null;
  webhookUrl: string | null;
  hasSecretTest: boolean;
  secretTestMasked: string | null;
  secretTestMatchesPrefix: boolean | null;
  hasSecretLive: boolean;
  secretLiveMasked: string | null;
  secretLiveMatchesPrefix: boolean | null;
  hasIpnTest: boolean;
  ipnTestMasked: string | null;
  hasIpnLive: boolean;
  ipnLiveMasked: string | null;
  updatedAt: string | null;
};

export type PaymentProviderSaveInput = {
  provider: PaymentProviderId;
  live?: boolean;
  publicKey?: string | null;
  publicKeyTest?: string | null;
  publicKeyLive?: string | null;
  webhookUrl?: string | null;
  /** Write-only replacement secret for test/sandbox key. Non-empty replaces; omitted preserves. */
  secretKeyTest?: string;
  clearSecretKeyTest?: boolean;
  /** Write-only replacement secret for live/BlockBee key. Non-empty replaces; omitted preserves. */
  secretKeyLive?: string;
  clearSecretKeyLive?: boolean;
  /** Write-only replacement IPN secret for NOWPayments crypto sandbox (`public_key_test`). */
  ipnSecretTest?: string;
  clearIpnSecretTest?: boolean;
  /** Write-only replacement IPN secret for NOWPayments crypto live (`public_key_live`). */
  ipnSecretLive?: string;
  clearIpnSecretLive?: boolean;
};

export type CredentialDeps = {
  hasAdminRole: (userId: string) => Promise<boolean>;
  getGeminiRow: () => Promise<{ api_key: string | null; updated_at: string | null } | null>;
  upsertGeminiRow: (apiKey: string | null) => Promise<void>;
  invalidateGeminiCache: () => void;
  resolveGeminiStatus: () => Promise<{ key: string | null; source: "admin" | "env" | "none" }>;
  pingGemini: (key: string) => Promise<{ ok: boolean; detail: string }>;
  getPaymentProviderRow: (provider: PaymentProviderId) => Promise<Record<string, unknown> | null>;
  upsertPaymentProviderRow: (provider: PaymentProviderId, patch: Record<string, unknown>) => Promise<void>;
  invalidatePaymentCache: (provider: PaymentProviderId) => void;
};

/** Masks a secret for UI display without leaking key material. */
export function maskSecretHint(raw: unknown, prefixLen = 6, suffixLen = 4): string | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return null;
  if (s.length <= prefixLen + suffixLen + 2) {
    const tail = s.length > 4 ? s.slice(-4) : "";
    return tail ? `••••${tail}` : "••••";
  }
  return `${s.slice(0, prefixLen)}…${s.slice(-suffixLen)}`;
}

async function defaultDeps(): Promise<CredentialDeps> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { invalidateGeminiKeyCache, resolveGeminiKey, pingGeminiKey } = await import("@/lib/gemini-key.server");
  const { invalidateKorapayKeyCache } = await import("@/lib/payments/adapters/korapay.server");
  const { invalidatePaystackKeyCache } = await import("@/lib/payments/adapters/paystack.server");
  const { invalidateBlockbeeKeyCache } = await import("@/lib/payments/adapters/blockbee.server");
  const { invalidateCryptoKeyCache } = await import("@/lib/payments/adapters/crypto.server");

  return {
    async hasAdminRole(userId: string) {
      const { data, error } = await supabaseAdmin.rpc("has_role", {
        _user_id: userId,
        _role: "admin",
      });
      if (error) throw new Error(error.message);
      return data === true;
    },
    async getGeminiRow() {
      const { data, error } = await supabaseAdmin
        .from("ai_provider_config")
        .select("api_key, updated_at")
        .eq("provider", "gemini")
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ?? null;
    },
    async upsertGeminiRow(apiKey: string | null) {
      const { error } = await supabaseAdmin
        .from("ai_provider_config")
        .upsert(
          { provider: "gemini", api_key: apiKey, updated_at: new Date().toISOString() },
          { onConflict: "provider" },
        );
      if (error) throw new Error(error.message);
    },
    invalidateGeminiCache: invalidateGeminiKeyCache,
    resolveGeminiStatus: async () => {
      const { key, source } = await resolveGeminiKey();
      return { key, source };
    },
    pingGemini: pingGeminiKey,
    async getPaymentProviderRow(provider) {
      const { data, error } = await supabaseAdmin
        .from("payment_provider_config")
        .select("provider, public_key, public_key_test, secret_key_test, public_key_live, secret_key_live, webhook_url, live, updated_at")
        .eq("provider", provider)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as Record<string, unknown> | null) ?? null;
    },
    async upsertPaymentProviderRow(provider, patch) {
      const { error } = await supabaseAdmin
        .from("payment_provider_config")
        .upsert(
          { provider, ...patch, updated_at: new Date().toISOString() },
          { onConflict: "provider" },
        );
      if (error) throw new Error(error.message);
    },
    invalidatePaymentCache(provider) {
      if (provider === "korapay") invalidateKorapayKeyCache();
      else if (provider === "paystack") invalidatePaystackKeyCache();
      else if (provider === "blockbee") invalidateBlockbeeKeyCache();
      else invalidateCryptoKeyCache();
    },
  };
}

async function assertVerifiedAdmin(actorUserId: string, deps: CredentialDeps) {
  if (!actorUserId) throw new Error("Unauthorized");
  const ok = await deps.hasAdminRole(actorUserId);
  if (!ok) throw new Error("Forbidden");
}

function toPaymentSummary(provider: PaymentProviderId, row: Record<string, unknown> | null): PaymentProviderSummary {
  const skTest = typeof row?.secret_key_test === "string" ? row.secret_key_test.trim() : "";
  const skLive = typeof row?.secret_key_live === "string" ? row.secret_key_live.trim() : "";
  const isCrypto = provider === "crypto";
  const ipnTest = isCrypto && typeof row?.public_key_test === "string" ? row.public_key_test.trim() : "";
  const ipnLive = isCrypto && typeof row?.public_key_live === "string" ? row.public_key_live.trim() : "";
  const checkSkPrefix = provider === "korapay" || provider === "paystack";

  return {
    provider,
    live: Boolean(row?.live),
    publicKey: typeof row?.public_key === "string" ? row.public_key : null,
    // For crypto (NOWPayments), public_key_test / public_key_live store IPN secrets; keep them out of plain fields.
    publicKeyTest: isCrypto ? null : typeof row?.public_key_test === "string" ? row.public_key_test : null,
    publicKeyLive: isCrypto ? null : typeof row?.public_key_live === "string" ? row.public_key_live : null,
    webhookUrl: typeof row?.webhook_url === "string" ? row.webhook_url : null,
    hasSecretTest: skTest.length > 0,
    secretTestMasked: maskSecretHint(skTest, checkSkPrefix ? 8 : 6, 4),
    secretTestMatchesPrefix: checkSkPrefix && skTest ? skTest.startsWith("sk_test_") : null,
    hasSecretLive: skLive.length > 0,
    secretLiveMasked: maskSecretHint(skLive, checkSkPrefix ? 8 : 6, 4),
    secretLiveMatchesPrefix: checkSkPrefix && skLive ? skLive.startsWith("sk_live_") : null,
    hasIpnTest: ipnTest.length > 0,
    ipnTestMasked: maskSecretHint(ipnTest, 6, 4),
    hasIpnLive: ipnLive.length > 0,
    ipnLiveMasked: maskSecretHint(ipnLive, 6, 4),
    updatedAt: typeof row?.updated_at === "string" ? row.updated_at : null,
  };
}

export async function getGeminiConfigSummaryServer(
  actorUserId: string,
  depsArg?: CredentialDeps,
): Promise<GeminiConfigSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertVerifiedAdmin(actorUserId, deps);
  const [row, status] = await Promise.all([deps.getGeminiRow(), deps.resolveGeminiStatus()]);
  const customRaw = typeof row?.api_key === "string" ? row.api_key.trim() : "";
  return {
    configured: Boolean(status.key),
    source: status.source,
    customConfigured: customRaw.length > 0,
    customMasked: maskSecretHint(customRaw, 6, 4),
    updatedAt: row?.updated_at ?? null,
  };
}

export async function saveGeminiKeyConfigServer(
  actorUserId: string,
  input: { apiKey?: string; remove?: boolean },
  depsArg?: CredentialDeps,
): Promise<GeminiConfigSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertVerifiedAdmin(actorUserId, deps);

  if (input.remove) {
    await deps.upsertGeminiRow(null);
  } else {
    const trimmed = (input.apiKey ?? "").trim();
    if (!trimmed) {
      throw new Error("Enter a new Gemini API key to update, or click Remove to clear the custom key.");
    }
    if (!trimmed.startsWith("AIzaSy") || trimmed.length < 10) {
      throw new Error("Invalid Gemini API key format — keys must start with AIzaSy.");
    }
    await deps.upsertGeminiRow(trimmed);
  }

  deps.invalidateGeminiCache();
  return getGeminiConfigSummaryServer(actorUserId, deps);
}

export async function testSavedGeminiKeyServer(
  actorUserId: string,
  depsArg?: CredentialDeps,
): Promise<{ ok: boolean; detail: string }> {
  const deps = depsArg ?? (await defaultDeps());
  await assertVerifiedAdmin(actorUserId, deps);
  deps.invalidateGeminiCache();
  const { key } = await deps.resolveGeminiStatus();
  if (!key) return { ok: false, detail: "No Gemini API key is currently configured." };
  return deps.pingGemini(key);
}

export async function getPaymentProviderSummaryServer(
  actorUserId: string,
  provider: PaymentProviderId,
  depsArg?: CredentialDeps,
): Promise<PaymentProviderSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertVerifiedAdmin(actorUserId, deps);
  const row = await deps.getPaymentProviderRow(provider);
  return toPaymentSummary(provider, row);
}

export async function savePaymentProviderConfigServer(
  actorUserId: string,
  input: PaymentProviderSaveInput,
  depsArg?: CredentialDeps,
): Promise<PaymentProviderSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertVerifiedAdmin(actorUserId, deps);

  const patch: Record<string, unknown> = {};
  if (typeof input.live === "boolean") patch.live = input.live;
  if (input.publicKey !== undefined) patch.public_key = input.publicKey?.trim() || null;
  if (input.webhookUrl !== undefined) patch.webhook_url = input.webhookUrl?.trim() || null;

  if (input.provider !== "crypto") {
    if (input.publicKeyTest !== undefined) patch.public_key_test = input.publicKeyTest?.trim() || null;
    if (input.publicKeyLive !== undefined) patch.public_key_live = input.publicKeyLive?.trim() || null;
  } else {
    if (input.clearIpnSecretTest) patch.public_key_test = null;
    else if (typeof input.ipnSecretTest === "string" && input.ipnSecretTest.trim()) {
      patch.public_key_test = input.ipnSecretTest.trim();
    }
    if (input.clearIpnSecretLive) patch.public_key_live = null;
    else if (typeof input.ipnSecretLive === "string" && input.ipnSecretLive.trim()) {
      patch.public_key_live = input.ipnSecretLive.trim();
    }
  }

  // Write-only secret keys: blank submissions never overwrite an existing saved secret.
  if (input.clearSecretKeyTest) patch.secret_key_test = null;
  else if (typeof input.secretKeyTest === "string" && input.secretKeyTest.trim()) {
    patch.secret_key_test = input.secretKeyTest.trim();
  }

  if (input.clearSecretKeyLive) patch.secret_key_live = null;
  else if (typeof input.secretKeyLive === "string" && input.secretKeyLive.trim()) {
    patch.secret_key_live = input.secretKeyLive.trim();
  }

  if (Object.keys(patch).length > 0) {
    await deps.upsertPaymentProviderRow(input.provider, patch);
    deps.invalidatePaymentCache(input.provider);
  }

  return getPaymentProviderSummaryServer(actorUserId, input.provider, deps);
}
