/**
 * Client-side helper for interactive Google OAuth reauthentication during
 * Stage B account deletion.
 *
 * Security notes:
 * - Never stores tokens or credentials; stores only the short-lived server-issued
 *   challenge metadata (`challengeId`, `challengeNonce`, `actorUserId`, `expiresAt`)
 *   so Web, iPhone PWA, and Capacitor Android return navigation can resume back on
 *   `/settings?deletion_reauth=google`.
 * - Actual identity proof is enforced exclusively on the server/database by
 *   `account_deletion_confirm_reauth_challenge` verifying a genuinely NEW session
 *   with `auth.mfa_amr_claims` (`oauth`) created strictly AFTER challenge issuance.
 */

export const PENDING_DELETION_OAUTH_STORAGE_KEY = "njiko:pending_deletion_reauth_v1";

export type PendingDeletionOAuthReauth = {
  challengeId: string;
  challengeNonce: string;
  actorUserId: string;
  expiresAt: string;
  issuedAt: number;
};

const MAX_FALLBACK_TTL_MS = 5 * 60 * 1000;

function safeGetStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function savePendingDeletionOAuthReauth(input: {
  challengeId: string;
  challengeNonce: string;
  actorUserId: string;
  expiresAt: string;
  nowMs?: number;
}): PendingDeletionOAuthReauth | null {
  if (!input.challengeId || !input.challengeNonce || !input.actorUserId) return null;
  const record: PendingDeletionOAuthReauth = {
    challengeId: input.challengeId,
    challengeNonce: input.challengeNonce,
    actorUserId: input.actorUserId,
    expiresAt: input.expiresAt,
    issuedAt: input.nowMs ?? Date.now(),
  };
  const storage = safeGetStorage();
  if (storage) {
    try {
      storage.setItem(PENDING_DELETION_OAUTH_STORAGE_KEY, JSON.stringify(record));
    } catch {
      /* ignore storage quota failures */
    }
  }
  return record;
}

export function clearPendingDeletionOAuthReauth(): void {
  const storage = safeGetStorage();
  if (!storage) return;
  try {
    storage.removeItem(PENDING_DELETION_OAUTH_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function loadPendingDeletionOAuthReauth(
  expectedUserId?: string | null,
  nowMs: number = Date.now(),
): PendingDeletionOAuthReauth | null {
  const storage = safeGetStorage();
  if (!storage) return null;
  let parsed: Partial<PendingDeletionOAuthReauth> | null = null;
  try {
    const raw = storage.getItem(PENDING_DELETION_OAUTH_STORAGE_KEY);
    if (!raw) return null;
    parsed = JSON.parse(raw) as Partial<PendingDeletionOAuthReauth>;
  } catch {
    clearPendingDeletionOAuthReauth();
    return null;
  }

  if (
    !parsed ||
    typeof parsed.challengeId !== "string" ||
    typeof parsed.challengeNonce !== "string" ||
    typeof parsed.actorUserId !== "string" ||
    typeof parsed.expiresAt !== "string"
  ) {
    clearPendingDeletionOAuthReauth();
    return null;
  }

  const expMs = Date.parse(parsed.expiresAt);
  const issuedMs = typeof parsed.issuedAt === "number" ? parsed.issuedAt : 0;
  const expired =
    (Number.isFinite(expMs) && expMs <= nowMs) ||
    (!Number.isFinite(expMs) && issuedMs + MAX_FALLBACK_TTL_MS <= nowMs);
  if (expired) {
    clearPendingDeletionOAuthReauth();
    return null;
  }

  if (expectedUserId && parsed.actorUserId !== expectedUserId) {
    clearPendingDeletionOAuthReauth();
    return null;
  }

  return {
    challengeId: parsed.challengeId,
    challengeNonce: parsed.challengeNonce,
    actorUserId: parsed.actorUserId,
    expiresAt: parsed.expiresAt,
    issuedAt: issuedMs || nowMs,
  };
}

/**
 * Inspects whether a completed OAuth callback belongs to an active deletion
 * reauthentication challenge for `authenticatedUserId`, returning the `/settings`
 * return destination when valid and `null` for ordinary sign-in flows.
 */
export function peekPendingDeletionOAuthReturnTarget(
  authenticatedUserId?: string | null,
  nowMs: number = Date.now(),
): { to: "/settings"; search: { deletion_reauth: "google" } } | null {
  if (!authenticatedUserId) return null;
  const pending = loadPendingDeletionOAuthReauth(authenticatedUserId, nowMs);
  if (!pending) return null;
  return {
    to: "/settings",
    search: { deletion_reauth: "google" },
  };
}

/**
 * Forces Google OAuth interactive re-consent/account confirmation rather than
 * accepting passive session selection alone.
 */
export function buildGoogleOAuthReauthOptions(redirectTo: string) {
  return {
    redirectTo,
    queryParams: {
      prompt: "consent select_account",
    },
  };
}
