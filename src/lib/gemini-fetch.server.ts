/**
 * Resilient wrapper around the Gemini OpenAI-compatible chat endpoint.
 *
 * Google returns 503 UNAVAILABLE ("this model is currently experiencing high
 * demand") in bursts on the flash-lite tier. A single unretried call turns
 * those transient blips into user-visible "Analysis failed" errors, so every
 * call here retries with jittered backoff and then falls back to a sibling
 * model before giving up.
 */
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

/** Upstream statuses that are worth another attempt. */
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

/** Statuses that mean "this key is bad/exhausted" — try the next key. */
const KEY_FAILURE = new Set([400, 401, 403, 429]);

export type ProviderAttemptLog = {
  model: string;
  attempt: number;
  http_status: number;
  duration_ms: number;
  fallback_used: boolean;
  classification: "ok" | "overload" | "rate_limit" | "timeout" | "auth_or_quota" | "error";
};

export type GeminiCallResult =
  | {
      ok: true;
      body: any;
      model?: string;
      requestedModel?: string;
      fallbackUsed?: boolean;
      attempts?: ProviderAttemptLog[];
      overloadDetected?: boolean;
    }
  | {
      ok: false;
      status: number;
      detail: string;
      retryable: boolean;
      attempts?: ProviderAttemptLog[];
      overloadDetected?: boolean;
    };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Rollback switch: set to false to restore the old behaviour (3 attempts per
 * model on overload, no shared cooldown).
 */
export const FAST_FAILOVER = true;
/** Overload responses in a row before a model is parked for other scans. */
const COOLDOWN_AFTER = 2;
const COOLDOWN_MS = 90_000;
const overloadStreak = new Map<string, number>();
const cooledUntil = new Map<string, number>();

function noteOverload(model: string) {
  const n = (overloadStreak.get(model) ?? 0) + 1;
  overloadStreak.set(model, n);
  if (n >= COOLDOWN_AFTER) cooledUntil.set(model, Date.now() + COOLDOWN_MS);
}
function noteSuccess(model: string) {
  overloadStreak.delete(model);
  cooledUntil.delete(model);
}
/** Same models, same set — healthy ones first, cooled ones kept as backup. */
export function orderModels(models: string[], now = Date.now()): string[] {
  if (!FAST_FAILOVER) return models;
  const hot = (m: string) => (cooledUntil.get(m) ?? 0) > now;
  return [...models.filter((m) => !hot(m)), ...models.filter(hot)];
}
/** Test helper. */
export function resetModelHealth() {
  overloadStreak.clear();
  cooledUntil.clear();
}

export async function geminiChat(
  payload: Record<string, unknown>,
  opts: {
    /** One key, or an ordered list where later keys are fallbacks. */
    apiKey: string | string[];
    /** Tried in order; each gets the full retry budget before moving on. */
    models: string[];
    timeoutMs?: number;
    attemptsPerModel?: number;
    /** Optional cumulative wall-clock ceiling across all retries and models. */
    totalBudgetMs?: number;
  },
): Promise<GeminiCallResult> {
  const { apiKey, models, timeoutMs = 90_000, attemptsPerModel = 3, totalBudgetMs } = opts;
  const deadline = typeof totalBudgetMs === "number" && totalBudgetMs > 0 ? Date.now() + totalBudgetMs : null;
  const keys = (Array.isArray(apiKey) ? apiKey : [apiKey]).map((k) => k.trim()).filter(Boolean);
  if (keys.length === 0) return { ok: false, status: 0, detail: "no api key configured", retryable: false };
  let last: GeminiCallResult = { ok: false, status: 0, detail: "no attempt made", retryable: true };
  const attemptLogs: ProviderAttemptLog[] = [];
  const overloadedModels = new Set<string>();

  for (let k = 0; k < keys.length; k++) {
    if (deadline !== null && deadline - Date.now() <= 1_500) break;
    const key = keys[k]!;
    const isLastKey = k === keys.length - 1;
    const ordered = orderModels(models);
    const requestedModel = models[0] ?? ordered[0] ?? "";
    for (let mi = 0; mi < ordered.length; mi++) {
      if (deadline !== null && deadline - Date.now() <= 1_500) break;
      const model = ordered[mi]!;
      const hasNextModel = mi < ordered.length - 1;
      for (let attempt = 1; attempt <= attemptsPerModel; attempt++) {
        const remaining = deadline !== null ? deadline - Date.now() : timeoutMs;
        if (deadline !== null && remaining <= 1_500) break;
        const effectiveTimeoutMs = deadline !== null ? Math.max(1_000, Math.min(timeoutMs, remaining)) : timeoutMs;
        const attemptStart = Date.now();
        try {
          const res = await fetch(ENDPOINT, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
            body: JSON.stringify({ ...payload, model }),
            signal: AbortSignal.timeout(effectiveTimeoutMs),
          });
          const durationMs = Date.now() - attemptStart;
          if (res.ok) {
            noteSuccess(model);
            attemptLogs.push({
              model,
              attempt,
              http_status: res.status || 200,
              duration_ms: durationMs,
              fallback_used: Boolean(requestedModel && model !== requestedModel),
              classification: "ok",
            });
            return {
              ok: true,
              body: await res.json(),
              model,
              requestedModel,
              fallbackUsed: model !== requestedModel,
              attempts: attemptLogs,
              overloadDetected: overloadedModels.size > 0,
            };
          }
          const detail = (await res.text().catch(() => "")).slice(0, 500);
          const retryable = RETRYABLE.has(res.status);
          const classification: ProviderAttemptLog["classification"] =
            res.status === 503
              ? "overload"
              : res.status === 429
                ? "rate_limit"
                : res.status === 408 || res.status === 504
                  ? "timeout"
                  : res.status === 401 || res.status === 402 || res.status === 403
                    ? "auth_or_quota"
                    : "error";
          attemptLogs.push({
            model,
            attempt,
            http_status: res.status,
            duration_ms: durationMs,
            fallback_used: Boolean(requestedModel && model !== requestedModel),
            classification,
          });
          last = {
            ok: false,
            status: res.status,
            detail,
            retryable,
            attempts: attemptLogs,
            overloadDetected: overloadedModels.size > 0 || res.status === 503,
          };
          console.error(`gemini ${model} attempt ${attempt} -> ${res.status}: ${detail}`);
          // A rejected/expired key (400/401/403) or exhausted quota should hand
          // over to the next key rather than kill the request.
          if (!retryable) {
            if (!isLastKey && KEY_FAILURE.has(res.status)) break;
            return last;
          }
          if (!isLastKey && res.status === 429) break;
          if (res.status === 503) {
            noteOverload(model);
            overloadedModels.add(model);
            // Overloaded model: hand over to the next model straight away, and on the
            // final sibling after an earlier distinct model overloaded, stop without redundant retries.
            if (FAST_FAILOVER && (hasNextModel || overloadedModels.size > 1)) break;
          }
        } catch (e: any) {
          const durationMs = Date.now() - attemptStart;
          const detail = String(e?.message || e).slice(0, 300);
          const isTimeout = /timeout|abort/i.test(detail);
          attemptLogs.push({
            model,
            attempt,
            http_status: 0,
            duration_ms: durationMs,
            fallback_used: Boolean(requestedModel && model !== requestedModel),
            classification: isTimeout ? "timeout" : "error",
          });
          last = {
            ok: false,
            status: 0,
            detail,
            retryable: true,
            attempts: attemptLogs,
            overloadDetected: overloadedModels.size > 0,
          };
          console.error(`gemini ${model} attempt ${attempt} threw: ${detail}`);
          if (FAST_FAILOVER && hasNextModel) {
            noteOverload(model);
            overloadedModels.add(model);
            break;
          }
        }
        if (attempt < attemptsPerModel) {
          // 0.6s, 1.8s (+ up to 400ms jitter) — short enough to stay inside the
          // job's polling window, long enough to ride out a demand spike.
          const backoffMs = 600 * 3 ** (attempt - 1) + Math.random() * 400;
          if (deadline !== null && deadline - Date.now() - backoffMs <= 2_000) break;
          await sleep(backoffMs);
        }
      }
      if (last.status && KEY_FAILURE.has(last.status) && !isLastKey) break;
    }
    // Only retry another API key when the failure indicates key/quota trouble;
    // repeating global 503 overloads or timeouts on a backup key wastes budget.
    if (!isLastKey && last.status && KEY_FAILURE.has(last.status)) {
      console.error(`gemini: key #${k + 1} failed (${last.status}) — falling back to next key`);
      continue;
    }
    break;
  }
  return {
    ...last,
    attempts: attemptLogs,
    overloadDetected: overloadedModels.size > 0 || last.status === 503,
  };
}

/**
 * INT-07B grading chain: Gemini 3.5 Flash-Lite primary (faster consistency and
 * compliant R2 pending construction), followed strictly on technical failures
 * (503/429/timeout/network/malformed JSON) by Gemini 3.6 Flash and 3.1 Flash-Lite.
 */
export const GRADING_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.1-flash-lite"];
/** Detection is pure OCR — proven INT-04A-R1 ordering preserved. */
export const DETECTION_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
