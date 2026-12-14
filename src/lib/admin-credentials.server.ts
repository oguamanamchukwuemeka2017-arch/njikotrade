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

export type StepUpContext = {
  stepUpToken?: string | null;
  authSessionId?: string | null;
};

export type CredentialDeps = {
  atomicSuccessAudit?: boolean;
  hasAdminRole: (userId: string) => Promise<boolean>;
  verifyStepUp?: (input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
  }) => Promise<unknown>;
  recordAudit?: (input: {
    adminUserId: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome?: "success" | "denied" | "failed";
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
  getGeminiRow: () => Promise<{ api_key: string | null; updated_at: string | null } | null>;
  upsertGeminiRow: (apiKey: string | null, actorUserId?: string) => Promise<void>;
  invalidateGeminiCache: () => void;
  resolveGeminiStatus: () => Promise<{ key: string | null; source: "admin" | "env" | "none" }>;
  pingGemini: (key: string) => Promise<{ ok: boolean; detail: string }>;
  getPaymentProviderRow: (provider: PaymentProviderId) => Promise<Record<string, unknown> | null>;
  upsertPaymentProviderRow: (
    provider: PaymentProviderId,
    patch: Record<string, unknown>,
    actorUserId?: string,
  ) => Promise<void>;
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
  const { requireAdminStepUp, recordAdminAuditServer } = await import("@/lib/admin-security.server");
  const { invalidateGeminiKeyCache, resolveGeminiKey, pingGeminiKey } = await import("@/lib/gemini-key.server");
  const { invalidateKorapayKeyCache } = await import("@/lib/payments/adapters/korapay.server");
  const { invalidatePaystackKeyCache } = await import("@/lib/payments/adapters/paystack.server");
  const { invalidateBlockbeeKeyCache } = await import("@/lib/payments/adapters/blockbee.server");
  const { invalidateCryptoKeyCache } = await import("@/lib/payments/adapters/crypto.server");

  return {
    atomicSuccessAudit: true,
    async hasAdminRole(userId: string) {
      const { data, error } = await supabaseAdmin.rpc("has_role", {
        _user_id: userId,
        _role: "admin",
      });
      if (error) throw new Error(error.message);
      return data === true;
    },
    verifyStepUp: (input) => requireAdminStepUp(input),
    recordAudit: (entry) => recordAdminAuditServer(entry),
    async getGeminiRow() {
      const { data, error } = await supabaseAdmin
        .from("ai_provider_config")
        .select("api_key, updated_at")
        .eq("provider", "gemini")
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ?? null;
    },
    async upsertGeminiRow(apiKey: string | null, actorUserId?: string) {
      const { error } = await (supabaseAdmin as any).rpc("admin_upsert_gemini_key", {
        _actor_user_id: actorUserId ?? null,
        _api_key: apiKey,
        _remove: apiKey === null,
      });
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
    async upsertPaymentProviderRow(provider, patch, actorUserId) {
      const { error } = await (supabaseAdmin as any).rpc("admin_upsert_payment_provider_config", {
        _actor_user_id: actorUserId ?? null,
        _provider: provider,
        _patch: patch,
      });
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

async function assertAdminAndStepUp(
  actorUserId: string,
  deps: CredentialDeps,
  stepUp: StepUpContext | undefined,
  auditTarget: { action: string; resourceType: string; resourceId?: string | null },
) {
  if (deps.verifyStepUp) {
    await deps.verifyStepUp({
      actorUserId,
      authSessionId: stepUp?.authSessionId ?? null,
      stepUpToken: stepUp?.stepUpToken ?? null,
      action: auditTarget.action,
      resourceType: auditTarget.resourceType,
      resourceId: auditTarget.resourceId ?? null,
    });
    return;
  }
  await assertVerifiedAdmin(actorUserId, deps);
}

async function safeRecordCredentialAudit(
  deps: CredentialDeps,
  entry: {
    adminUserId: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome?: "success" | "denied" | "failed";
    metadata?: Record<string, unknown>;
  },
) {
  if (!deps.recordAudit) return;
  try {
    await deps.recordAudit(entry);
  } catch {
    // Audit write failures must not mask the underlying credential operation.
  }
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

async function readGeminiConfigSummary(deps: CredentialDeps): Promise<GeminiConfigSummary> {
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

export async function getGeminiConfigSummaryServer(
  actorUserId: string,
  depsArg?: CredentialDeps,
  stepUp?: StepUpContext,
): Promise<GeminiConfigSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertAdminAndStepUp(actorUserId, deps, stepUp, {
    action: "ai_config.gemini.read",
    resourceType: "ai_provider_config",
    resourceId: "gemini",
  });
  try {
    const summary = await readGeminiConfigSummary(deps);
    if (deps.recordAudit) {
      await deps.recordAudit({
        adminUserId: actorUserId,
        action: "ai_config.gemini.read",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "success",
        metadata: {
          configured: summary.configured,
          source: summary.source,
          custom_configured: summary.customConfigured,
        },
      });
    }
    return summary;
  } catch (err) {
    await safeRecordCredentialAudit(deps, {
      adminUserId: actorUserId,
      action: "ai_config.gemini.read",
      resourceType: "ai_provider_config",
      resourceId: "gemini",
      outcome: "failed",
      metadata: { error: err instanceof Error ? err.message : "unknown_error" },
    });
    throw err;
  }
}

export async function saveGeminiKeyConfigServer(
  actorUserId: string,
  input: { apiKey?: string; remove?: boolean },
  depsArg?: CredentialDeps,
  stepUp?: StepUpContext,
): Promise<GeminiConfigSummary> {
  const deps = depsArg ?? (await defaultDeps());
  const action = input.remove ? "ai_config.gemini.remove" : "ai_config.gemini.save";
  await assertAdminAndStepUp(actorUserId, deps, stepUp, {
    action,
    resourceType: "ai_provider_config",
    resourceId: "gemini",
  });

  try {
    if (input.remove) {
      await deps.upsertGeminiRow(null, actorUserId);
    } else {
      const trimmed = (input.apiKey ?? "").trim();
      if (!trimmed) {
        throw new Error("Enter a new Gemini API key to update, or click Remove to clear the custom key.");
      }
      if (!trimmed.startsWith("AIzaSy") || trimmed.length < 10) {
        throw new Error("Invalid Gemini API key format — keys must start with AIzaSy.");
      }
      await deps.upsertGeminiRow(trimmed, actorUserId);
    }

    deps.invalidateGeminiCache();
    const summary = await readGeminiConfigSummary(deps);
    if (!deps.atomicSuccessAudit && deps.recordAudit) {
      await deps.recordAudit({
        adminUserId: actorUserId,
        action,
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "success",
        metadata: {
          remove: Boolean(input.remove),
          source: summary.source,
          custom_configured: summary.customConfigured,
        },
      });
    }
    return summary;
  } catch (err) {
    await safeRecordCredentialAudit(deps, {
      adminUserId: actorUserId,
      action,
      resourceType: "ai_provider_config",
      resourceId: "gemini",
      outcome: "failed",
      metadata: {
        remove: Boolean(input.remove),
        error: err instanceof Error ? err.message : "unknown_error",
      },
    });
    throw err;
  }
}

export async function testSavedGeminiKeyServer(
  actorUserId: string,
  depsArg?: CredentialDeps,
  stepUp?: StepUpContext,
): Promise<{ ok: boolean; detail: string }> {
  const deps = depsArg ?? (await defaultDeps());
  await assertAdminAndStepUp(actorUserId, deps, stepUp, {
    action: "ai_config.gemini.test_saved",
    resourceType: "ai_provider_config",
    resourceId: "gemini",
  });
  try {
    deps.invalidateGeminiCache();
    const { key } = await deps.resolveGeminiStatus();
    const result = !key
      ? { ok: false, detail: "No Gemini API key is currently configured." }
      : await deps.pingGemini(key);
    if (deps.recordAudit) {
      await deps.recordAudit({
        adminUserId: actorUserId,
        action: "ai_config.gemini.test_saved",
        resourceType: "ai_provider_config",
        resourceId: "gemini",
        outcome: "success",
        metadata: { ok: result.ok },
      });
    }
    return result;
  } catch (err) {
    await safeRecordCredentialAudit(deps, {
      adminUserId: actorUserId,
      action: "ai_config.gemini.test_saved",
      resourceType: "ai_provider_config",
      resourceId: "gemini",
      outcome: "failed",
      metadata: { error: err instanceof Error ? err.message : "unknown_error" },
    });
    throw err;
  }
}

async function readPaymentProviderSummary(
  provider: PaymentProviderId,
  deps: CredentialDeps,
): Promise<PaymentProviderSummary> {
  const row = await deps.getPaymentProviderRow(provider);
  return toPaymentSummary(provider, row);
}

export async function getPaymentProviderSummaryServer(
  actorUserId: string,
  provider: PaymentProviderId,
  depsArg?: CredentialDeps,
  stepUp?: StepUpContext,
): Promise<PaymentProviderSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertAdminAndStepUp(actorUserId, deps, stepUp, {
    action: "payment_provider.read",
    resourceType: "payment_provider_config",
    resourceId: provider,
  });
  try {
    const summary = await readPaymentProviderSummary(provider, deps);
    if (deps.recordAudit) {
      await deps.recordAudit({
        adminUserId: actorUserId,
        action: "payment_provider.read",
        resourceType: "payment_provider_config",
        resourceId: provider,
        outcome: "success",
        metadata: {
          provider,
          live: summary.live,
          has_secret_test: summary.hasSecretTest,
          has_secret_live: summary.hasSecretLive,
        },
      });
    }
    return summary;
  } catch (err) {
    await safeRecordCredentialAudit(deps, {
      adminUserId: actorUserId,
      action: "payment_provider.read",
      resourceType: "payment_provider_config",
      resourceId: provider,
      outcome: "failed",
      metadata: {
        provider,
        error: err instanceof Error ? err.message : "unknown_error",
      },
    });
    throw err;
  }
}

export async function savePaymentProviderConfigServer(
  actorUserId: string,
  input: PaymentProviderSaveInput,
  depsArg?: CredentialDeps,
  stepUp?: StepUpContext,
): Promise<PaymentProviderSummary> {
  const deps = depsArg ?? (await defaultDeps());
  await assertAdminAndStepUp(actorUserId, deps, stepUp, {
    action: "payment_provider.save",
    resourceType: "payment_provider_config",
    resourceId: input.provider,
  });

  try {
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

    const updatedFields = Object.keys(patch);
    if (updatedFields.length > 0) {
      await deps.upsertPaymentProviderRow(input.provider, patch, actorUserId);
      deps.invalidatePaymentCache(input.provider);
    }

    const summary = await readPaymentProviderSummary(input.provider, deps);
    if ((!deps.atomicSuccessAudit || updatedFields.length === 0) && deps.recordAudit) {
      await deps.recordAudit({
        adminUserId: actorUserId,
        action: "payment_provider.save",
        resourceType: "payment_provider_config",
        resourceId: input.provider,
        outcome: "success",
        metadata: {
          provider: input.provider,
          live: summary.live,
          updated_fields: updatedFields,
          has_secret_test: summary.hasSecretTest,
          has_secret_live: summary.hasSecretLive,
        },
      });
    }
    return summary;
  } catch (err) {
    await safeRecordCredentialAudit(deps, {
      adminUserId: actorUserId,
      action: "payment_provider.save",
      resourceType: "payment_provider_config",
      resourceId: input.provider,
      outcome: "failed",
      metadata: {
        provider: input.provider,
        error: err instanceof Error ? err.message : "unknown_error",
      },
    });
    throw err;
  }
}
