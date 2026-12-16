/**
 * Server-only admin step-up authentication, PIN management, immutable audit logging,
 * protected AI prompt operations, and step-up-gated admin mutations (ADM-8B-2).
 *
 * All privileged database operations run via `supabaseAdmin` (service_role) and
 * require both verified `admin` role and a valid `admin_stepup_sessions` token
 * (bound to the caller's user ID and auth session when present).
 */

export type StepUpStatus = {
  hasPin: boolean;
  lockedUntil: string | null;
};

export type StepUpIssueResult =
  | {
      ok: true;
      token: string;
      stepupId: string;
      expiresAt: string;
    }
  | {
      ok: false;
      error: string;
      failedAttempts?: number;
      lockedUntil?: string | null;
    };

export type PinChangeResult =
  | {
      ok: true;
      revokedSessions: number;
    }
  | {
      ok: false;
      error: string;
      failedAttempts?: number;
      lockedUntil?: string | null;
    };

export type AdminAuditOutcome = "success" | "denied" | "failed";

export type AuditMetadataScalar = string | number | boolean | null;
export type AuditMetadataValue = AuditMetadataScalar | AuditMetadataScalar[] | Record<string, AuditMetadataScalar>;

export type AdminAuditLogEntry = {
  id: string;
  admin_user_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  outcome: AdminAuditOutcome;
  metadata: Record<string, AuditMetadataValue>;
  created_at: string;
};

export type AiPromptMeta = {
  id: string;
  version_label: string;
  char_count: number;
  active: boolean;
  updated_at: string;
  created_at: string;
  kind: string;
};

export type AiPromptDetail = AiPromptMeta & {
  content: string;
};

export type AdminTradeFilter = "All" | "OPEN" | "PENDING" | "WIN" | "LOSS" | "BE" | "VOID";

export type AdminTradeStatus = "PENDING" | "WIN" | "LOSS" | "BE" | "VOID" | "OPEN";

export type AdminPayoutStatusFilter = "pending" | "paid" | "rejected" | "all";

export type AdminResolvePayoutStatus = "paid" | "rejected";

export type PaymentMethodFlagsPatch = {
  usd_enabled?: boolean;
  usdt_enabled?: boolean;
};

export type CommunityLinksPayload = {
  whatsapp_url?: string | null;
  telegram_url?: string | null;
  youtube_url?: string | null;
  instagram_url?: string | null;
  tiktok_url?: string | null;
  x_url?: string | null;
  support_whatsapp_url?: string | null;
  support_telegram_url?: string | null;
};

export type AdminAuditRecordInput = {
  adminUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  outcome?: AdminAuditOutcome;
  metadata?: Record<string, unknown>;
};

export type AdminSecurityDeps = {
  atomicSuccessAudit?: boolean;
  hasAdminRole: (userId: string) => Promise<boolean>;
  recordAudit: (entry: AdminAuditRecordInput) => Promise<string | null>;
  hasAdminPin: (userId: string) => Promise<boolean>;
  getAdminPinLockout: (userId: string) => Promise<string | null>;
  issueStepUp: (input: {
    userId: string;
    pin: string;
    authSessionId?: string | null;
    ttlSeconds?: number;
  }) => Promise<Record<string, unknown>>;
  verifyStepUp: (input: {
    userId: string;
    token: string;
    authSessionId?: string | null;
  }) => Promise<Record<string, unknown>>;
  revokeStepUp: (input: { userId: string; token?: string | null }) => Promise<number>;
  setAdminPin: (input: {
    userId: string;
    newPin: string;
    currentPin?: string | null;
    authSessionId?: string | null;
  }) => Promise<Record<string, unknown>>;
  listAuditLogs: (limit: number) => Promise<AdminAuditLogEntry[]>;
  listAiPromptsMeta: () => Promise<AiPromptMeta[]>;
  getAiPromptById: (id: string) => Promise<AiPromptDetail | null>;
  insertAiPrompt: (input: {
    actorUserId?: string;
    versionLabel: string;
    content: string;
    charCount: number;
  }) => Promise<AiPromptMeta>;
  updateAiPrompt: (
    id: string,
    input: { actorUserId?: string; versionLabel: string; content: string; charCount: number },
  ) => Promise<AiPromptMeta | null>;
  activateAiPrompt: (id: string, actorUserId?: string) => Promise<void>;
  listUsers: (input: {
    actorUserId: string;
    search?: string | null;
    limit: number;
  }) => Promise<Record<string, unknown>[]>;
  adjustCredits: (input: {
    actorUserId: string;
    userId: string;
    delta: number;
    description?: string | null;
  }) => Promise<number>;
  resetFreeScans: (input: {
    actorUserId: string;
    userId: string;
    count: number;
  }) => Promise<number>;
  grantAdminRole: (input: { actorUserId: string; userId: string }) => Promise<void>;
  setCreatorFlags: (input: {
    actorUserId: string;
    userId: string;
    creatorAccess?: boolean | null;
    payoutApproved?: boolean | null;
  }) => Promise<void>;
  listTrades: (
    filter: AdminTradeFilter,
    opts?: { limit?: number; offset?: number },
  ) => Promise<Record<string, unknown>[]>;
  getTradeEvidenceUrl?: (
    tradeId: string,
  ) => Promise<{ ok: true; url: string; expiresIn: number } | { ok: false; reason: string }>;
  setTradeStatus: (input: {
    actorUserId: string;
    tradeId: string;
    status: AdminTradeStatus;
  }) => Promise<void>;
  listPayouts: (input: {
    actorUserId: string;
    status?: string | null;
  }) => Promise<Record<string, unknown>[]>;
  resolvePayout: (input: {
    actorUserId: string;
    payoutId: string;
    status: AdminResolvePayoutStatus;
    note?: string | null;
  }) => Promise<void>;
  listUnresolvedTrades: (actorUserId: string) => Promise<Record<string, unknown>[]>;
  flagUnresolvedTrades: (actorUserId?: string) => Promise<number>;
  updatePlatformSettings: (
    patch: Record<string, unknown>,
    actorUserId?: string,
    action?: string,
  ) => Promise<void>;
  getScanFieldMap?: () => Promise<Record<string, string>>;
  saveScanFieldMap?: (input: { actorUserId: string; mapping: Record<string, string> }) => Promise<void>;
  updateMonetizationSettings?: (input: {
    actorUserId: string;
    patch: Record<string, unknown>;
    action: string;
  }) => Promise<void>;
  saveAdNetwork?: (input: {
    actorUserId: string;
    network: string;
    enabled: boolean;
    credentials: Record<string, string>;
  }) => Promise<void>;
  saveSocialLink?: (input: {
    actorUserId: string;
    platform: string;
    url: string | null;
    channelId?: string | null;
    includeChannel?: boolean;
  }) => Promise<void>;
  saveTutorialLink?: (input: {
    actorUserId: string;
    id?: string | null;
    title: string;
    url: string;
    description: string | null;
    topic: string;
    duration: string | null;
    sortOrder: number;
  }) => Promise<string>;
  deleteTutorialLink?: (input: { actorUserId: string; id: string }) => Promise<void>;
  reorderTutorialLink?: (input: { actorUserId: string; id: string; sortOrder: number }) => Promise<void>;
};

const REDACTED = "[REDACTED]";

const SENSITIVE_KEY_DELIMITED_RE =
  /(^|[-_])(secret|token|pin|password|api_key|authorization|content|prompt_content|raw_key|pin_hash)($|[-_])/i;
const SENSITIVE_KEY_SUBSTRING_RE =
  /(secret|token|password|api_key|apikey|prompt_content|promptcontent|raw_key|rawkey|pin_hash|pinhash|authorization)/i;
const SENSITIVE_KEY_CAMEL_RE = /(^|[a-z])(Pin|Token|Secret|Password|Content)$/;
const SENSITIVE_VALUE_RE = /(AIzaSy|sk_live_|sk_test_|pk_live_|pk_test_|Bearer\s|eyJ)/;

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    SENSITIVE_KEY_DELIMITED_RE.test(lower) ||
    SENSITIVE_KEY_SUBSTRING_RE.test(lower) ||
    SENSITIVE_KEY_CAMEL_RE.test(key)
  );
}

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    return SENSITIVE_VALUE_RE.test(value) ? REDACTED : value;
  }
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return REDACTED;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = isSensitiveKey(k) ? REDACTED : sanitizeValue(v, seen);
  }
  return out;
}

/**
 * Recursively redacts sensitive keys (`secret`, `token`, `pin`, `password`,
 * `api_key`, `authorization`, `content`, `prompt_content`, `raw_key`, `pin_hash`)
 * and credential-like string values (`AIzaSy`, `sk_live_`, `sk_test_`,
 * `pk_live_`, `pk_test_`, `Bearer `, `eyJ`) from audit metadata.
 */
export function sanitizeAuditMetadata(meta: unknown): Record<string, unknown> {
  if (meta === null || meta === undefined || typeof meta !== "object" || Array.isArray(meta)) {
    return {};
  }
  const sanitized = sanitizeValue(meta, new WeakSet<object>());
  if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
    return sanitized as Record<string, unknown>;
  }
  return {};
}

export async function defaultAdminSecurityDeps(): Promise<AdminSecurityDeps> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  return {
    atomicSuccessAudit: true,
    async hasAdminRole(userId) {
      const { data, error } = await admin.rpc("has_role", {
        _user_id: userId,
        _role: "admin",
      });
      if (error) throw new Error(error.message);
      return data === true;
    },

    async recordAudit(entry) {
      const { data, error } = await admin.rpc("record_admin_audit", {
        _admin_user_id: entry.adminUserId,
        _action: entry.action,
        _resource_type: entry.resourceType,
        _resource_id: entry.resourceId ?? null,
        _outcome: entry.outcome ?? "success",
        _metadata: sanitizeAuditMetadata(entry.metadata ?? {}),
      });
      if (error) throw new Error(error.message);
      return typeof data === "string" ? data : null;
    },

    async hasAdminPin(userId) {
      const { data, error } = await admin.rpc("has_admin_pin_for_user", {
        _user_id: userId,
      });
      if (error) throw new Error(error.message);
      return data === true;
    },

    async getAdminPinLockout(userId) {
      const { data, error } = await admin
        .from("admin_pins")
        .select("locked_until")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const raw = typeof data?.locked_until === "string" ? data.locked_until : null;
      if (!raw) return null;
      return new Date(raw).getTime() > Date.now() ? raw : null;
    },

    async issueStepUp({ userId, pin, authSessionId, ttlSeconds }) {
      const { data, error } = await admin.rpc("issue_admin_stepup_for_user", {
        _user_id: userId,
        _pin: pin,
        _auth_session_id: authSessionId ?? null,
        _ttl_seconds: ttlSeconds ?? 900,
      });
      if (error) throw new Error(error.message);
      return (data as Record<string, unknown>) ?? {};
    },

    async verifyStepUp({ userId, token, authSessionId }) {
      const { data, error } = await admin.rpc("verify_admin_stepup_for_user", {
        _user_id: userId,
        _token: token,
        _auth_session_id: authSessionId ?? null,
      });
      if (error) throw new Error(error.message);
      return (data as Record<string, unknown>) ?? {};
    },

    async revokeStepUp({ userId, token }) {
      const { data, error } = await admin.rpc("revoke_admin_stepups_for_user", {
        _user_id: userId,
        _token: token ?? null,
      });
      if (error) throw new Error(error.message);
      return typeof data === "number" ? data : 0;
    },

    async setAdminPin({ userId, newPin, currentPin, authSessionId }) {
      const { data, error } = await admin.rpc("set_admin_pin_for_user", {
        _user_id: userId,
        _new_pin: newPin,
        _current_pin: currentPin ?? null,
        _auth_session_id: authSessionId ?? null,
      });
      if (error) throw new Error(error.message);
      return (data as Record<string, unknown>) ?? {};
    },

    async listAuditLogs(limit) {
      const { data, error } = await admin
        .from("admin_audit_logs")
        .select("id, admin_user_id, action, resource_type, resource_id, outcome, metadata, created_at")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new Error(error.message);
      return ((data ?? []) as AdminAuditLogEntry[]).map((row) => ({
        ...row,
        metadata: sanitizeAuditMetadata(row.metadata) as AdminAuditLogEntry["metadata"],
      }));
    },

    async listAiPromptsMeta() {
      const { data, error } = await admin
        .from("ai_prompts")
        .select("id, version_label, char_count, active, updated_at, created_at, kind")
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as AiPromptMeta[];
    },

    async getAiPromptById(id) {
      const { data, error } = await admin
        .from("ai_prompts")
        .select("id, version_label, content, char_count, active, updated_at, created_at, kind")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as AiPromptDetail | null) ?? null;
    },

    async insertAiPrompt({ actorUserId, versionLabel, content }) {
      const { data, error } = await admin.rpc("admin_save_ai_prompt_version", {
        _actor_user_id: actorUserId ?? null,
        _id: null,
        _version_label: versionLabel,
        _content: content,
      });
      if (error) throw new Error(error.message);
      return data as AiPromptMeta;
    },

    async updateAiPrompt(id, { actorUserId, versionLabel, content }) {
      const { data, error } = await admin.rpc("admin_save_ai_prompt_version", {
        _actor_user_id: actorUserId ?? null,
        _id: id,
        _version_label: versionLabel,
        _content: content,
      });
      if (error) {
        if (error.message.includes("prompt_not_found")) return null;
        throw new Error(error.message);
      }
      return (data as AiPromptMeta | null) ?? null;
    },

    async activateAiPrompt(id, actorUserId) {
      const { error } = await admin.rpc("admin_activate_ai_prompt_version", {
        _actor_user_id: actorUserId ?? null,
        _id: id,
      });
      if (error) throw new Error(error.message);
    },

    async listUsers({ actorUserId, search, limit }) {
      const { data, error } = await admin.rpc("admin_list_users", {
        _search: search || null,
        _limit: limit,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
      return (data ?? []) as Record<string, unknown>[];
    },

    async adjustCredits({ actorUserId, userId, delta, description }) {
      const { data, error } = await admin.rpc("adjust_credits", {
        _user_id: userId,
        _delta: delta,
        _description: description ?? "Admin adjustment",
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
      return typeof data === "number" ? data : 0;
    },

    async resetFreeScans({ actorUserId, userId, count }) {
      const { data, error } = await admin.rpc("admin_reset_free_scans", {
        _user_id: userId,
        _count: count,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
      return typeof data === "number" ? data : 0;
    },

    async grantAdminRole({ actorUserId, userId }) {
      const { error } = await admin.rpc("grant_admin_role", {
        _user_id: userId,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
    },

    async setCreatorFlags({ actorUserId, userId, creatorAccess, payoutApproved }) {
      const { error } = await admin.rpc("admin_set_creator_flags", {
        _user_id: userId,
        _creator_access: creatorAccess ?? null,
        _payout_approved: payoutApproved ?? null,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
    },

    async listTrades(filter, opts) {
      const limit = Math.min(Math.max(Number(opts?.limit ?? 50), 1), 100);
      const offset = Math.max(Number(opts?.offset ?? 0), 0);
      let q = admin
        .from("trades")
        .select(
          "id,user_id,market,pair,timeframe,trade_type,status,score,created_at,shared,settled_at,execution_state,user_outcome,outcome_target,outcome_platform,outcome_provenance,settlement_verified,verification_method,settlement_note,settlement_proof_path",
        )
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);

      if (filter === "WIN" || filter === "LOSS" || filter === "BE" || filter === "VOID") {
        q = q.or(`status.eq.${filter},user_outcome.eq.${filter}`);
      } else if (filter === "OPEN") {
        q = q.or("status.eq.OPEN,execution_state.eq.IN_TRADE");
      } else if (filter === "PENDING") {
        q = q.eq("status", "PENDING");
      }

      const { data, error } = await q;
      if (error) throw new Error(error.message);
      // Never return private settlement_proof_path strings to the browser; expose boolean has_proof only.
      return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
        const { settlement_proof_path, ...safeRow } = row;
        return {
          ...safeRow,
          has_proof: Boolean(settlement_proof_path),
        };
      });
    },

    async getTradeEvidenceUrl(tradeId) {
      const { isValidLegacyUploadObjectPath, isValidTradeProofObjectPath } = await import(
        "@/lib/trade-outcomes"
      );
      const { data: row, error } = await admin
        .from("trades")
        .select("id,user_id,settlement_proof_path")
        .eq("id", tradeId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!row || !row.settlement_proof_path) {
        return { ok: false as const, reason: "Trade evidence screenshot is unavailable." };
      }
      const proofPath = String(row.settlement_proof_path).trim();
      const validScoped =
        isValidTradeProofObjectPath(String(row.user_id ?? ""), String(row.id ?? ""), proofPath) ||
        isValidLegacyUploadObjectPath(String(row.user_id ?? ""), proofPath);
      if (!validScoped) {
        return { ok: false as const, reason: "Trade evidence path is invalid." };
      }
      const { data: signed, error: signErr } = await admin.storage
        .from("chart-uploads")
        .createSignedUrl(proofPath, 600);
      if (signErr || !signed?.signedUrl) {
        return { ok: false as const, reason: "Could not load trade evidence screenshot." };
      }
      return { ok: true as const, url: String(signed.signedUrl), expiresIn: 600 };
    },

    async setTradeStatus({ actorUserId, tradeId, status }) {
      const { error } = await admin.rpc("set_trade_status", {
        _trade_id: tradeId,
        _status: status,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
    },

    async listPayouts({ actorUserId, status }) {
      const { data, error } = await admin.rpc("admin_list_payouts", {
        _status: status ?? null,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
      return (data ?? []) as Record<string, unknown>[];
    },

    async resolvePayout({ actorUserId, payoutId, status, note }) {
      const { error } = await admin.rpc("admin_resolve_payout", {
        _payout_id: payoutId,
        _status: status,
        _note: note ?? null,
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
    },

    async listUnresolvedTrades(actorUserId) {
      const { data, error } = await admin.rpc("admin_list_unresolved_trades", {
        _actor_user_id: actorUserId,
      });
      if (error) throw new Error(error.message);
      return (data ?? []) as Record<string, unknown>[];
    },

    async flagUnresolvedTrades(actorUserId) {
      const { data, error } = await admin.rpc("admin_flag_unresolved_trades", {
        _actor_user_id: actorUserId ?? null,
      });
      if (error) throw new Error(error.message);
      return typeof data === "number" ? data : 0;
    },

    async updatePlatformSettings(patch, actorUserId, action) {
      const { error } = await admin.rpc("admin_update_platform_settings", {
        _actor_user_id: actorUserId ?? null,
        _patch: patch,
        _action: action ?? "platform_settings.update",
      });
      if (error) throw new Error(error.message);
    },

    async getScanFieldMap() {
      const { data, error } = await admin
        .from("scan_field_map")
        .select("mapping")
        .eq("id", "default")
        .maybeSingle();
      if (error) throw new Error(error.message);
      return ((data?.mapping ?? {}) as Record<string, string>) || {};
    },

    async saveScanFieldMap({ actorUserId, mapping }) {
      const { error } = await admin.rpc("admin_save_scan_field_map", {
        _actor_user_id: actorUserId,
        _mapping: mapping,
      });
      if (error) throw new Error(error.message);
    },

    async updateMonetizationSettings({ actorUserId, patch, action }) {
      const { error } = await admin.rpc("admin_update_monetization_settings", {
        _actor_user_id: actorUserId,
        _patch: patch,
        _action: action,
      });
      if (error) throw new Error(error.message);
    },

    async saveAdNetwork({ actorUserId, network, enabled, credentials }) {
      const { error } = await admin.rpc("admin_save_ad_network", {
        _actor_user_id: actorUserId,
        _network: network,
        _enabled: enabled,
        _credentials: credentials,
      });
      if (error) throw new Error(error.message);
    },

    async saveSocialLink({ actorUserId, platform, url, channelId, includeChannel }) {
      const { error } = await admin.rpc("admin_save_social_link", {
        _actor_user_id: actorUserId,
        _platform: platform,
        _url: url,
        _channel_id: channelId ?? null,
        _include_channel: Boolean(includeChannel),
      });
      if (error) throw new Error(error.message);
    },

    async saveTutorialLink({ actorUserId, id, title, url, description, topic, duration, sortOrder }) {
      const { data, error } = await admin.rpc("admin_save_tutorial_link", {
        _actor_user_id: actorUserId,
        _id: id ?? null,
        _title: title,
        _url: url,
        _description: description,
        _topic: topic,
        _duration: duration,
        _sort_order: sortOrder,
      });
      if (error) throw new Error(error.message);
      return String(data ?? "");
    },

    async deleteTutorialLink({ actorUserId, id }) {
      const { error } = await admin.rpc("admin_delete_tutorial_link", {
        _actor_user_id: actorUserId,
        _id: id,
      });
      if (error) throw new Error(error.message);
    },

    async reorderTutorialLink({ actorUserId, id, sortOrder }) {
      const { error } = await admin.rpc("admin_reorder_tutorial_link", {
        _actor_user_id: actorUserId,
        _id: id,
        _sort_order: sortOrder,
      });
      if (error) throw new Error(error.message);
    },
  };
}

async function safeRecordAudit(deps: AdminSecurityDeps, entry: AdminAuditRecordInput): Promise<void> {
  try {
    await deps.recordAudit({
      ...entry,
      metadata: sanitizeAuditMetadata(entry.metadata ?? {}),
    });
  } catch {
    // Audit write failures must not mask the underlying authorization or operation error.
  }
}

async function assertVerifiedAdmin(actorUserId: string, deps: AdminSecurityDeps): Promise<void> {
  if (!actorUserId) throw new Error("Unauthorized");
  const isAdmin = await deps.hasAdminRole(actorUserId);
  if (!isAdmin) throw new Error("Forbidden");
}

/** Records a sanitized entry in `public.admin_audit_logs` via service_role RPC. */
export async function recordAdminAuditServer(
  input: AdminAuditRecordInput,
  depsArg?: AdminSecurityDeps,
): Promise<string | null> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return deps.recordAudit({
    ...input,
    metadata: sanitizeAuditMetadata(input.metadata ?? {}),
  });
}

/**
 * Enforces both `admin` role membership and a valid, unexpired `admin_stepup_sessions`
 * token bound to the caller (and auth session when present). Logs a `'denied'` audit
 * entry before throwing `'Forbidden'` or `'ADMIN_STEPUP_REQUIRED: ...'`.
 */
export async function requireAdminStepUp(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ stepupId: string; expiresAt: string }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());

  if (!input.actorUserId) {
    await safeRecordAudit(deps, {
      adminUserId: null,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: "denied",
      metadata: { reason: "unauthenticated" },
    });
    throw new Error("Forbidden");
  }

  const isAdmin = await deps.hasAdminRole(input.actorUserId);
  if (!isAdmin) {
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: "denied",
      metadata: { reason: "not_admin" },
    });
    throw new Error("Forbidden");
  }

  const cleanSessionId = (input.authSessionId ?? "").trim();
  if (!cleanSessionId) {
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: "denied",
      metadata: { reason: "missing_auth_session" },
    });
    throw new Error("ADMIN_STEPUP_REQUIRED: Authenticated session identifier missing.");
  }

  const cleanToken = (input.stepUpToken ?? "").trim();
  if (!cleanToken) {
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: "denied",
      metadata: { reason: "missing_stepup_token" },
    });
    throw new Error("ADMIN_STEPUP_REQUIRED: Admin PIN verification expired or missing.");
  }

  const res = await deps.verifyStepUp({
    userId: input.actorUserId,
    token: cleanToken,
    authSessionId: cleanSessionId,
  });

  if (res?.ok !== true) {
    const reason = typeof res?.error === "string" ? res.error : "invalid_stepup_token";
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: "denied",
      metadata: { reason },
    });
    if (reason === "forbidden") {
      throw new Error("Forbidden");
    }
    throw new Error("ADMIN_STEPUP_REQUIRED: Admin PIN verification expired or missing.");
  }

  return {
    stepupId: typeof res.stepup_id === "string" ? res.stepup_id : "",
    expiresAt: typeof res.expires_at === "string" ? res.expires_at : "",
  };
}

async function runAuditedAdminAction<T>(
  ctx: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    metadata?: Record<string, unknown>;
    atomicSuccessAudit?: boolean;
  },
  deps: AdminSecurityDeps,
  fn: () => Promise<T>,
  onSuccessMetadata?: (result: T) => Record<string, unknown>,
): Promise<T> {
  await requireAdminStepUp(ctx, deps);
  try {
    const result = await fn();
    if (!ctx.atomicSuccessAudit || !deps.atomicSuccessAudit) {
      await deps.recordAudit({
        adminUserId: ctx.actorUserId,
        action: ctx.action,
        resourceType: ctx.resourceType,
        resourceId: ctx.resourceId ?? null,
        outcome: "success",
        metadata: sanitizeAuditMetadata(
          onSuccessMetadata ? onSuccessMetadata(result) : ctx.metadata ?? {},
        ),
      });
    }
    return result;
  } catch (err) {
    await safeRecordAudit(deps, {
      adminUserId: ctx.actorUserId,
      action: ctx.action,
      resourceType: ctx.resourceType,
      resourceId: ctx.resourceId ?? null,
      outcome: "failed",
      metadata: {
        ...(ctx.metadata ?? {}),
        error: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Step-up & PIN handlers
// ---------------------------------------------------------------------------

export async function getAdminStepUpStatusServer(
  actorUserId: string,
  depsArg?: AdminSecurityDeps,
): Promise<StepUpStatus> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  await assertVerifiedAdmin(actorUserId, deps);
  const [hasPin, lockedUntil] = await Promise.all([
    deps.hasAdminPin(actorUserId),
    deps.getAdminPinLockout(actorUserId),
  ]);
  return { hasPin, lockedUntil };
}

export async function issueAdminStepUpServer(
  input: { actorUserId: string; authSessionId?: string | null; pin: string },
  depsArg?: AdminSecurityDeps,
): Promise<StepUpIssueResult> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  await assertVerifiedAdmin(input.actorUserId, deps);

  const cleanSessionId = (input.authSessionId ?? "").trim();
  if (!cleanSessionId) {
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action: "admin.stepup.verify",
      resourceType: "admin_stepup_session",
      resourceId: null,
      outcome: "denied",
      metadata: { reason: "missing_auth_session" },
    });
    return { ok: false, error: "missing_auth_session" };
  }

  const res = await deps.issueStepUp({
    userId: input.actorUserId,
    pin: input.pin,
    authSessionId: cleanSessionId,
  });

  if (res?.ok === true && typeof res.token === "string") {
    const stepupId = typeof res.stepup_id === "string" ? res.stepup_id : "";
    const expiresAt = typeof res.expires_at === "string" ? res.expires_at : "";
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action: "admin.stepup.verify",
      resourceType: "admin_stepup_session",
      resourceId: stepupId || null,
      outcome: "success",
      metadata: { expires_at: expiresAt },
    });
    return { ok: true, token: res.token, stepupId, expiresAt };
  }

  const errorCode = typeof res?.error === "string" ? res.error : "invalid_pin";
  const failedAttempts = typeof res?.failed_attempts === "number" ? res.failed_attempts : undefined;
  const lockedUntil = typeof res?.locked_until === "string" ? res.locked_until : null;

  await safeRecordAudit(deps, {
    adminUserId: input.actorUserId,
    action: "admin.stepup.verify",
    resourceType: "admin_stepup_session",
    resourceId: null,
    outcome: "failed",
    metadata: {
      error: errorCode,
      failed_attempts: failedAttempts ?? null,
      locked_until: lockedUntil,
    },
  });

  return { ok: false, error: errorCode, failedAttempts, lockedUntil };
}

export async function revokeAdminStepUpServer(
  input: { actorUserId: string; token?: string | null },
  depsArg?: AdminSecurityDeps,
): Promise<{ revokedCount: number }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  await assertVerifiedAdmin(input.actorUserId, deps);

  const revokedCount = await deps.revokeStepUp({
    userId: input.actorUserId,
    token: input.token ?? null,
  });

  await safeRecordAudit(deps, {
    adminUserId: input.actorUserId,
    action: "admin.stepup.revoke",
    resourceType: "admin_stepup_session",
    resourceId: null,
    outcome: "success",
    metadata: {
      revoked_count: revokedCount,
      scope: input.token ? "single" : "all",
    },
  });

  return { revokedCount };
}

export async function changeAdminPinServer(
  input: {
    actorUserId: string;
    newPin: string;
    currentPin?: string | null;
    authSessionId?: string | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<PinChangeResult> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  await assertVerifiedAdmin(input.actorUserId, deps);

  const hadPin = await deps.hasAdminPin(input.actorUserId);
  const action = hadPin ? "admin.pin.change" : "admin.pin.set";
  const cleanSessionId = (input.authSessionId ?? "").trim();
  if (!cleanSessionId) {
    await safeRecordAudit(deps, {
      adminUserId: input.actorUserId,
      action,
      resourceType: "admin_pin",
      resourceId: input.actorUserId,
      outcome: "denied",
      metadata: { reason: "missing_auth_session" },
    });
    return { ok: false, error: "missing_auth_session" };
  }

  const res = await deps.setAdminPin({
    userId: input.actorUserId,
    newPin: input.newPin,
    currentPin: input.currentPin ?? null,
    authSessionId: cleanSessionId,
  });

  if (res?.ok === true) {
    const revokedSessions =
      typeof res.revoked_sessions === "number" ? res.revoked_sessions : 0;
    if (!deps.atomicSuccessAudit) {
      await deps.recordAudit({
        adminUserId: input.actorUserId,
        action,
        resourceType: "admin_pin",
        resourceId: input.actorUserId,
        outcome: "success",
        metadata: { revoked_sessions: revokedSessions },
      });
    }
    return { ok: true, revokedSessions };
  }

  const errorCode = typeof res?.error === "string" ? res.error : "pin_change_failed";
  const failedAttempts = typeof res?.failed_attempts === "number" ? res.failed_attempts : undefined;
  const lockedUntil = typeof res?.locked_until === "string" ? res.locked_until : null;

  await safeRecordAudit(deps, {
    adminUserId: input.actorUserId,
    action,
    resourceType: "admin_pin",
    resourceId: input.actorUserId,
    outcome: "failed",
    metadata: {
      error: errorCode,
      failed_attempts: failedAttempts ?? null,
      locked_until: lockedUntil,
    },
  });

  return { ok: false, error: errorCode, failedAttempts, lockedUntil };
}

export async function listAdminAuditLogsServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    limit?: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<AdminAuditLogEntry[]> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
  await requireAdminStepUp(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "admin_audit.list",
      resourceType: "admin_audit_logs",
    },
    deps,
  );
  return deps.listAuditLogs(safeLimit);
}

// ---------------------------------------------------------------------------
// Protected AI prompt handlers
// ---------------------------------------------------------------------------

export async function listAiPromptsServer(
  input: { actorUserId: string; authSessionId?: string | null; stepUpToken?: string | null },
  depsArg?: AdminSecurityDeps,
): Promise<AiPromptMeta[]> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  await requireAdminStepUp(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "ai_prompt.list",
      resourceType: "ai_prompts",
    },
    deps,
  );
  return deps.listAiPromptsMeta();
}

export async function getAiPromptForEditServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    id: string;
  },
  depsArg?: AdminSecurityDeps,
): Promise<AiPromptDetail> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "ai_prompt.read_for_edit",
      resourceType: "ai_prompts",
      resourceId: input.id,
    },
    deps,
    async () => {
      const prompt = await deps.getAiPromptById(input.id);
      if (!prompt) throw new Error("Prompt version not found");
      return prompt;
    },
    (prompt) => ({
      version_label: prompt.version_label,
      char_count: prompt.char_count,
    }),
  );
}

export async function saveAiPromptVersionServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    id?: string;
    versionLabel: string;
    content: string;
  },
  depsArg?: AdminSecurityDeps,
): Promise<AiPromptMeta> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const isUpdate = Boolean(input.id);
  const action = isUpdate ? "ai_prompt.update" : "ai_prompt.create";

  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action,
      resourceType: "ai_prompts",
      resourceId: input.id ?? null,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      const trimmedLabel = input.versionLabel.trim();
      if (!trimmedLabel) throw new Error("Version name is required");
      if (!input.content.trim()) throw new Error("Prompt content is required");

      if (input.id) {
        const updated = await deps.updateAiPrompt(input.id, {
          actorUserId: input.actorUserId,
          versionLabel: trimmedLabel,
          content: input.content,
          charCount: input.content.length,
        });
        if (!updated) throw new Error("Prompt version not found");
        return updated;
      }

      return deps.insertAiPrompt({
        actorUserId: input.actorUserId,
        versionLabel: trimmedLabel,
        content: input.content,
        charCount: input.content.length,
      });
    },
    (saved) => ({
      version_label: saved.version_label,
      char_count: saved.char_count,
    }),
  );
}

export async function activateAiPromptVersionServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    id: string;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ id: string; activated: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "ai_prompt.activate",
      resourceType: "ai_prompts",
      resourceId: input.id,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      const target = await deps.getAiPromptById(input.id);
      if (!target) throw new Error("Prompt version not found");
      await deps.activateAiPrompt(input.id, input.actorUserId);
      return { id: input.id, activated: true as const };
    },
  );
}

// ---------------------------------------------------------------------------
// Protected admin handlers
// ---------------------------------------------------------------------------

export async function adminListUsersServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    search?: string | null;
    limit?: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<Record<string, unknown>[]> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const cleanSearch = input.search?.trim() || null;
  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "admin_users.list",
      resourceType: "profiles",
      metadata: { has_search: Boolean(cleanSearch), limit: safeLimit },
    },
    deps,
    () => deps.listUsers({ actorUserId: input.actorUserId, search: cleanSearch, limit: safeLimit }),
    (rows) => ({ has_search: Boolean(cleanSearch), limit: safeLimit, count: rows.length }),
  );
}

export async function adjustUserCreditsServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    userId: string;
    delta: number;
    description?: string | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ balance: number }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "user.credits.adjust",
      resourceType: "profiles",
      resourceId: input.userId,
      metadata: { delta: input.delta, description: input.description ?? null },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      const balance = await deps.adjustCredits({
        actorUserId: input.actorUserId,
        userId: input.userId,
        delta: input.delta,
        description: input.description ?? null,
      });
      return { balance };
    },
    (res) => ({ delta: input.delta, balance: res.balance }),
  );
}

export async function adminResetFreeScansServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    userId: string;
    count?: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ remaining: number }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const count = input.count ?? 3;
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "user.free_scans.reset",
      resourceType: "profiles",
      resourceId: input.userId,
      metadata: { count },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      const remaining = await deps.resetFreeScans({
        actorUserId: input.actorUserId,
        userId: input.userId,
        count,
      });
      return { remaining };
    },
    (res) => ({ count, remaining: res.remaining }),
  );
}

export async function grantAdminRoleServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    userId: string;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "user.admin_role.grant",
      resourceType: "user_roles",
      resourceId: input.userId,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      await deps.grantAdminRole({ actorUserId: input.actorUserId, userId: input.userId });
      return { ok: true as const };
    },
  );
}

export async function adminSetCreatorFlagsServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    userId: string;
    creatorAccess?: boolean | null;
    payoutApproved?: boolean | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "user.creator_flags.update",
      resourceType: "profiles",
      resourceId: input.userId,
      metadata: {
        creator_access: input.creatorAccess ?? null,
        payout_approved: input.payoutApproved ?? null,
      },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      await deps.setCreatorFlags({
        actorUserId: input.actorUserId,
        userId: input.userId,
        creatorAccess: input.creatorAccess ?? null,
        payoutApproved: input.payoutApproved ?? null,
      });
      return { ok: true as const };
    },
  );
}

export async function adminListTradesServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    filter?: AdminTradeFilter;
    limit?: number;
    offset?: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<Record<string, unknown>[]> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const filter = input.filter ?? "All";
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "admin_trades.list",
      resourceType: "trades",
      metadata: { filter, limit, offset },
    },
    deps,
    () => deps.listTrades(filter, { limit, offset }),
    (rows) => ({ filter, limit, offset, count: rows.length }),
  );
}

/**
 * Generates a short-lived signed evidence URL for step-up-verified administrators
 * reviewing user-submitted outcome proofs. Read-only: never alters `settlement_verified`.
 */
export async function adminGetTradeEvidenceUrlServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    tradeId: string;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true; url: string; expiresIn: number } | { ok: false; reason: string }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "trade.evidence.view",
      resourceType: "trades",
      resourceId: input.tradeId,
      metadata: {},
    },
    deps,
    async () => {
      if (!deps.getTradeEvidenceUrl) {
        return { ok: false as const, reason: "Trade evidence inspection is unavailable." };
      }
      return deps.getTradeEvidenceUrl(input.tradeId);
    },
    (res) => ({ hasUrl: res.ok }),
  );
}

export async function setTradeStatusAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    tradeId: string;
    status: AdminTradeStatus;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "trade.status.override",
      resourceType: "trades",
      resourceId: input.tradeId,
      metadata: { status: input.status },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      await deps.setTradeStatus({
        actorUserId: input.actorUserId,
        tradeId: input.tradeId,
        status: input.status,
      });
      return { ok: true as const };
    },
  );
}

export async function adminListPayoutsServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    status?: AdminPayoutStatusFilter | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<Record<string, unknown>[]> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const cleanStatus = input.status && input.status !== "all" ? input.status : null;
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "admin_payouts.list",
      resourceType: "creator_payouts",
      metadata: { status: cleanStatus ?? "all" },
    },
    deps,
    () => deps.listPayouts({ actorUserId: input.actorUserId, status: cleanStatus }),
    (rows) => ({ status: cleanStatus ?? "all", count: rows.length }),
  );
}

export async function adminResolvePayoutServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    payoutId: string;
    status: AdminResolvePayoutStatus;
    note?: string | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "payout.resolve",
      resourceType: "creator_payouts",
      resourceId: input.payoutId,
      metadata: { status: input.status, has_note: Boolean(input.note?.trim()) },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      await deps.resolvePayout({
        actorUserId: input.actorUserId,
        payoutId: input.payoutId,
        status: input.status,
        note: input.note ?? null,
      });
      return { ok: true as const };
    },
  );
}

export async function adminListUnresolvedTradesServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<Record<string, unknown>[]> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "admin_unresolved_trades.list",
      resourceType: "trades",
    },
    deps,
    () => deps.listUnresolvedTrades(input.actorUserId),
    (rows) => ({ count: rows.length }),
  );
}

export async function flagUnresolvedTradesAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ flaggedCount: number }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "trades.flag_unresolved",
      resourceType: "trades",
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      const flaggedCount = await deps.flagUnresolvedTrades(input.actorUserId);
      return { flaggedCount };
    },
    (res) => ({ flagged_count: res.flaggedCount }),
  );
}

export async function savePaymentMethodFlagsServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    patch: PaymentMethodFlagsPatch;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const cleanPatch: Record<string, boolean> = {};
  if (typeof input.patch.usd_enabled === "boolean") cleanPatch.usd_enabled = input.patch.usd_enabled;
  if (typeof input.patch.usdt_enabled === "boolean") cleanPatch.usdt_enabled = input.patch.usdt_enabled;

  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "platform_settings.payment_methods.update",
      resourceType: "platform_settings",
      resourceId: "true",
      metadata: cleanPatch,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (Object.keys(cleanPatch).length === 0) {
        throw new Error("No payment method flags provided");
      }
      await deps.updatePlatformSettings(
        cleanPatch,
        input.actorUserId,
        "platform_settings.payment_methods.update",
      );
      return { ok: true as const };
    },
  );
}

export async function saveCreatorRevenueShareServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    pct: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ creatorRevenueSharePct: number }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "platform_settings.creator_revenue_share.update",
      resourceType: "platform_settings",
      resourceId: "true",
      metadata: { pct: input.pct },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!Number.isFinite(input.pct) || input.pct < 0 || input.pct > 100) {
        throw new Error("Creator revenue share must be between 0 and 100");
      }
      const rounded = Math.round(input.pct);
      await deps.updatePlatformSettings(
        { creator_revenue_share_pct: rounded },
        input.actorUserId,
        "platform_settings.creator_revenue_share.update",
      );
      return { creatorRevenueSharePct: rounded };
    },
    (res) => ({ creator_revenue_share_pct: res.creatorRevenueSharePct }),
  );
}

const COMMUNITY_LINK_KEYS: (keyof CommunityLinksPayload)[] = [
  "whatsapp_url",
  "telegram_url",
  "youtube_url",
  "instagram_url",
  "tiktok_url",
  "x_url",
  "support_whatsapp_url",
  "support_telegram_url",
];

export async function saveCommunityLinksServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    payload: CommunityLinksPayload;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "platform_settings.community_links.update",
      resourceType: "platform_settings",
      resourceId: "true",
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      const patch: Record<string, string | null> = {};
      for (const key of COMMUNITY_LINK_KEYS) {
        if (input.payload[key] === undefined) continue;
        const raw = typeof input.payload[key] === "string" ? input.payload[key]!.trim() : "";
        if (raw && !/^https?:\/\//i.test(raw)) {
          throw new Error(`${key} must start with http:// or https://`);
        }
        patch[key] = raw || null;
      }
      if (Object.keys(patch).length === 0) {
        throw new Error("No community links provided");
      }
      await deps.updatePlatformSettings(
        patch,
        input.actorUserId,
        "platform_settings.community_links.update",
      );
      return { ok: true as const };
    },
    () => ({ updated_keys: Object.keys(input.payload).filter((k) => COMMUNITY_LINK_KEYS.includes(k as keyof CommunityLinksPayload)) }),
  );
}

// ---------------------------------------------------------------------------
// Protected remaining admin configuration tables (scan_field_map, monetization,
// ad_networks, social_links, tutorial_links)
// ---------------------------------------------------------------------------

export async function getScanFieldMapAdminServer(
  input: { actorUserId: string; authSessionId?: string | null; stepUpToken?: string | null },
  depsArg?: AdminSecurityDeps,
): Promise<Record<string, string>> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "scan_field_map.read",
      resourceType: "scan_field_map",
      resourceId: "default",
    },
    deps,
    async () => (deps.getScanFieldMap ? deps.getScanFieldMap() : {}),
  );
}

export async function saveScanFieldMapAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    mapping: Record<string, string>;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.mapping ?? {})) {
    if (typeof v === "string" && v.trim()) clean[k] = v.trim();
  }
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "scan_field_map.update",
      resourceType: "scan_field_map",
      resourceId: "default",
      metadata: { field_count: Object.keys(clean).length },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.saveScanFieldMap) throw new Error("saveScanFieldMap not configured");
      await deps.saveScanFieldMap({ actorUserId: input.actorUserId, mapping: clean });
      return { ok: true as const };
    },
  );
}

export async function saveMinStopSettingsAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    minStopXauusd: number;
    minStopBtcusd: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const patch = {
    min_stop_xauusd: Math.max(0, Number(input.minStopXauusd) || 0),
    min_stop_btcusd: Math.max(0, Number(input.minStopBtcusd) || 0),
  };
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "monetization_settings.min_stop.update",
      resourceType: "monetization_settings",
      resourceId: "true",
      metadata: patch,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.updateMonetizationSettings) throw new Error("updateMonetizationSettings not configured");
      await deps.updateMonetizationSettings({
        actorUserId: input.actorUserId,
        patch,
        action: "monetization_settings.min_stop.update",
      });
      return { ok: true as const };
    },
  );
}

export async function saveMonetizationSettingsAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    gateEnabled: boolean;
    dailyFreeScans: number;
    dailyAdUnlocks: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const patch = {
    gate_enabled: Boolean(input.gateEnabled),
    daily_free_scans: Math.max(0, Math.trunc(Number(input.dailyFreeScans) || 0)),
    daily_ad_unlocks: Math.max(0, Math.trunc(Number(input.dailyAdUnlocks) || 0)),
  };
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "monetization_settings.scan_gate.update",
      resourceType: "monetization_settings",
      resourceId: "true",
      metadata: patch,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.updateMonetizationSettings) throw new Error("updateMonetizationSettings not configured");
      await deps.updateMonetizationSettings({
        actorUserId: input.actorUserId,
        patch,
        action: "monetization_settings.scan_gate.update",
      });
      return { ok: true as const };
    },
  );
}

export async function saveAdNetworkAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    network: string;
    enabled: boolean;
    credentials: Record<string, string>;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "ad_network.update",
      resourceType: "ad_networks",
      resourceId: input.network,
      metadata: { network: input.network, enabled: Boolean(input.enabled) },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.saveAdNetwork) throw new Error("saveAdNetwork not configured");
      await deps.saveAdNetwork({
        actorUserId: input.actorUserId,
        network: input.network,
        enabled: Boolean(input.enabled),
        credentials: input.credentials ?? {},
      });
      return { ok: true as const };
    },
  );
}

export async function saveSocialLinkAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    platform: string;
    url: string | null;
    channelId?: string | null;
    includeChannel?: boolean;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  const cleanUrl = (input.url ?? "").trim();
  if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
    throw new Error("Enter a full https:// link");
  }
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "social_link.update",
      resourceType: "social_links",
      resourceId: input.platform,
      metadata: { platform: input.platform, has_url: Boolean(cleanUrl) },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.saveSocialLink) throw new Error("saveSocialLink not configured");
      await deps.saveSocialLink({
        actorUserId: input.actorUserId,
        platform: input.platform,
        url: cleanUrl || null,
        channelId: input.channelId?.trim() || null,
        includeChannel: Boolean(input.includeChannel),
      });
      return { ok: true as const };
    },
  );
}

export async function saveTutorialLinkAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    id?: string | null;
    title: string;
    url: string;
    description?: string | null;
    topic?: string | null;
    duration?: string | null;
    sortOrder?: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ id: string }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: input.id ? "tutorial_link.update" : "tutorial_link.create",
      resourceType: "tutorial_links",
      resourceId: input.id ?? null,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.saveTutorialLink) throw new Error("saveTutorialLink not configured");
      const id = await deps.saveTutorialLink({
        actorUserId: input.actorUserId,
        id: input.id ?? null,
        title: input.title.trim(),
        url: input.url.trim(),
        description: input.description?.trim() || null,
        topic: input.topic?.trim() || "General",
        duration: input.duration?.trim() || null,
        sortOrder: Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0,
      });
      return { id };
    },
  );
}

export async function deleteTutorialLinkAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    id: string;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "tutorial_link.delete",
      resourceType: "tutorial_links",
      resourceId: input.id,
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.deleteTutorialLink) throw new Error("deleteTutorialLink not configured");
      await deps.deleteTutorialLink({ actorUserId: input.actorUserId, id: input.id });
      return { ok: true as const };
    },
  );
}

export async function reorderTutorialLinkAdminServer(
  input: {
    actorUserId: string;
    authSessionId?: string | null;
    stepUpToken?: string | null;
    id: string;
    sortOrder: number;
  },
  depsArg?: AdminSecurityDeps,
): Promise<{ ok: true }> {
  const deps = depsArg ?? (await defaultAdminSecurityDeps());
  return runAuditedAdminAction(
    {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      stepUpToken: input.stepUpToken,
      action: "tutorial_link.reorder",
      resourceType: "tutorial_links",
      resourceId: input.id,
      metadata: { sort_order: input.sortOrder },
      atomicSuccessAudit: true,
    },
    deps,
    async () => {
      if (!deps.reorderTutorialLink) throw new Error("reorderTutorialLink not configured");
      await deps.reorderTutorialLink({
        actorUserId: input.actorUserId,
        id: input.id,
        sortOrder: input.sortOrder,
      });
      return { ok: true as const };
    },
  );
}
