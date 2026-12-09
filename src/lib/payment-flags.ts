import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type PaymentFlags = { usd_enabled: boolean; usdt_enabled: boolean };
export const PAYMENT_FLAGS_KEY = ["payment-flags"] as const;

/** Admin switches for USD / USDT payments; live-updates when an admin flips them. */
export function usePaymentFlags() {
  const qc = useQueryClient();
  useEffect(() => {
    const channel = supabase
      .channel("payment-flags")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "platform_settings" }, () => {
        void qc.invalidateQueries({ queryKey: PAYMENT_FLAGS_KEY });
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [qc]);
  return useQuery({
    queryKey: PAYMENT_FLAGS_KEY,
    queryFn: async (): Promise<PaymentFlags> => {
      const { data } = await supabase.from("platform_settings").select("usd_enabled, usdt_enabled").eq("id", true).maybeSingle();
      return { usd_enabled: data?.usd_enabled !== false, usdt_enabled: data?.usdt_enabled !== false };
    },
    staleTime: 30_000,
  });
}
