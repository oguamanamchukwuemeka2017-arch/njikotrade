/**
 * Resolves the Gemini API key at call time.
 *
 * Priority: an admin-managed key stored in `ai_provider_config` (row
 * provider = 'gemini'), then the GEMINI_API_KEY environment variable.
 * Cached briefly so switching keys in the admin panel takes effect within
 * seconds without hammering the database on every scan.
 */
const TTL_MS = 15_000;

let cached: {
  key: string | null;
  source: "admin" | "env" | "none";
  keys: string[];
  at: number;
} | null = null;

/** Google API keys always carry this prefix. */
export const GEMINI_KEY_PREFIX = "AIzaSy";

export function isValidGeminiKeyFormat(key: string) {
  return key.trim().startsWith(GEMINI_KEY_PREFIX);
}

export function invalidateGeminiKeyCache() {
  cached = null;
}

export async function resolveGeminiKey(): Promise<{
  key: string | null;
  source: "admin" | "env" | "none";
  /** Ordered candidates: admin key first, env key as automatic fallback. */
  keys: string[];
}> {
  if (cached && Date.now() - cached.at < TTL_MS)
    return { key: cached.key, source: cached.source, keys: cached.keys };

  let adminKey: string | null = null;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("ai_provider_config")
      .select("api_key")
      .eq("provider", "gemini")
      .maybeSingle();
    adminKey = data?.api_key?.trim() || null;
  } catch (e) {
    console.error("[gemini-key] admin key lookup failed:", e);
  }

  const envKey = process.env.GEMINI_API_KEY?.trim() || null;
  const key = adminKey ?? envKey;
  const source = adminKey ? "admin" : envKey ? "env" : "none";
  // Both keys are handed to the caller so a dead/invalid admin key silently
  // rolls over to the environment key instead of failing the scan.
  const keys = [adminKey, envKey].filter((k): k is string => Boolean(k));
  cached = { key, source, keys, at: Date.now() };
  return { key, source, keys };
}

/** Lightweight validity ping — lists models with the given key. */
export async function pingGeminiKey(key: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${encodeURIComponent(key)}`,
      { signal: AbortSignal.timeout(15_000) },
    );
    if (res.ok) return { ok: true, detail: "Key is valid" };
    const body = (await res.text().catch(() => "")).slice(0, 300);
    return { ok: false, detail: `HTTP ${res.status}: ${body || "request rejected"}` };
  } catch (e: any) {
    return { ok: false, detail: String(e?.message || e).slice(0, 200) };
  }
}
