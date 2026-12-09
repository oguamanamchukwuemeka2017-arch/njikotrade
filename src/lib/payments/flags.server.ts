/** Admin on/off switches for USD and USDT payments. Checked on the server so a hidden button can't be bypassed. */
export async function assertCurrencyEnabled(currency: "NGN" | "USD" | "USDT" | undefined) {
  if (!currency || currency === "NGN") return;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("platform_settings").select("usd_enabled, usdt_enabled").eq("id", true).maybeSingle();
  const on = currency === "USD" ? data?.usd_enabled !== false : data?.usdt_enabled !== false;
  if (!on) throw new Error(`${currency} payments are currently unavailable. Please choose another currency.`);
}
