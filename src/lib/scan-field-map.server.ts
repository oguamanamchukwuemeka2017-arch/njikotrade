/**
 * Server-side resolver for the admin-configured scan field mapping.
 * Cached briefly so editing the mapping takes effect within seconds without
 * a database round-trip on every scan.
 */
import type { FieldMap } from "@/lib/scan-field-map";

const TTL_MS = 15_000;
let cached: { map: FieldMap; at: number } | null = null;

export function invalidateFieldMapCache() {
  cached = null;
}

export async function resolveFieldMap(): Promise<FieldMap> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.map;
  let map: FieldMap = {};
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("scan_field_map")
      .select("mapping")
      .eq("id", "default")
      .maybeSingle();
    const raw = (data as any)?.mapping;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "string" && v.trim()) map[k] = v.trim();
      }
    }
  } catch (e) {
    // A missing/unreadable mapping must never break a scan — v23 prompts
    // already emit canonical field names.
    console.error("[scan-field-map] lookup failed:", e);
  }
  cached = { map, at: Date.now() };
  return map;
}
