import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { computeDeviceFingerprint } from "@/lib/device";
import { claimSignupBonus } from "@/lib/bonus.functions";
import { useMyProfile, useSession } from "@/lib/session";

/**
 * Claims the one-time ad-funded onboarding allowance (3 Scalp scans, each paid
 * for with a rewarded ad) once per physical device. Duplicate devices get an
 * account but no allowance.
 */
export function useSignupBonusClaim() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const attempted = useRef(false);

  useEffect(() => {
    if (!session || !profile || attempted.current) return;
    if (profile.signup_bonus_claimed) return;
    attempted.current = true;

    (async () => {
      const fp = await computeDeviceFingerprint();
      if (!fp) return;
      try {
        const res = await claimSignupBonus({
          data: { fingerprint: fp.fingerprint, legacyFingerprint: fp.legacy },
        });
        qc.invalidateQueries({ queryKey: ["profile", "me"] });
        qc.invalidateQueries({ queryKey: ["onboarding-ads"] });
        if (res.granted) {
          toast.success(`Welcome! ${res.allowed ?? 3} ad-funded scans unlocked 🎉`, {
            description: "Watch one short ad per scan for your first 3 Scalp scans.",
          });
        } else if (res.reason === "device_already_claimed" || res.reason === "ip_limit") {
          toast.message("Starter scans already used on this device", {
            description: "The ad-funded onboarding scans are limited to one per device.",
          });
        }
      } catch {
        attempted.current = false; // allow a retry on the next mount
      }
    })();
  }, [session, profile, qc]);
}
