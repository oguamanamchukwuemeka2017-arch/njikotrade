import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { buildAllowedTradingProfilePatch } from "@/lib/profile-schemas";

export type UserScopedSupabase = SupabaseClient<Database>;
export type MyProfileRow = Database["public"]["Tables"]["profiles"]["Row"];

/**
 * Fetches the authenticated user's authoritative profile via the existing
 * user-scoped `get_my_profile()` RPC (preserving RLS & active-session guards).
 */
export async function fetchMyTradingProfileServer({
  supabase,
  userId,
}: {
  supabase: UserScopedSupabase;
  userId: string;
}): Promise<MyProfileRow | null> {
  if (!userId) {
    throw new Error("Unauthorized: Missing authenticated user ID.");
  }
  const { data, error } = await supabase.rpc("get_my_profile");
  if (error) throw error;
  const rows = (data as unknown as MyProfileRow[] | null) ?? [];
  const profile = rows[0] ?? null;
  if (profile && typeof profile.id === "string" && profile.id !== userId) {
    throw new Error("Unauthorized: Profile ownership mismatch.");
  }
  return profile;
}

/**
 * Validates an allowlisted trading-profile patch, persists it strictly under the
 * caller's authenticated Supabase client (enforcing Postgres RLS & triggers), and
 * re-reads the authoritative saved row so clients never rely on optimistic guesses.
 */
export async function updateMyTradingProfileServer({
  supabase,
  userId,
  input,
}: {
  supabase: UserScopedSupabase;
  userId: string;
  input: unknown;
}): Promise<MyProfileRow> {
  if (!userId) {
    throw new Error("Unauthorized: Missing authenticated user ID.");
  }
  const sanitizedPatch = buildAllowedTradingProfilePatch(input);

  const { error: updateErr } = await supabase
    .from("profiles")
    .update(sanitizedPatch as Database["public"]["Tables"]["profiles"]["Update"])
    .eq("id", userId);
  if (updateErr) throw updateErr;

  const savedProfile = await fetchMyTradingProfileServer({ supabase, userId });
  if (!savedProfile) {
    throw new Error("Profile update completed, but the updated profile could not be verified.");
  }
  return savedProfile;
}
