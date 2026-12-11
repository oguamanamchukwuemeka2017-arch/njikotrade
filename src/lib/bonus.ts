import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { computeDeviceFingerprint } from "@/lib/device";
import { claimSignupBonus } from "@/lib/bonus.functions";
import { useMyProfile, useSession } from "@/lib/session";

const inFlightClaims = new Map<string, Promise<boolean>>();

/**
 * Triggers the one-time server eligibility check for the 3-free-scan onboarding
 * trial if this account has not yet completed it. Deduplicated per user ID.
 */
export async function ensureOnboardingAllowance(
  userId: string,
  qc: QueryClient,
  opts: { notify?: boolean } = {},
): Promise<boolean> {
  const existing = inFlightClaims.get(userId);
  if (existing) return existing;

  const run = (async () => {
    const fp = await computeDeviceFingerprint();
    if (!fp) return false;
    const res = await claimSignupBonus({
      data: {
        fingerprint: fp.fingerprint,
        legacyFingerprint: fp.legacy,
        ...(fp.installId ? { installId: fp.installId } : {}),
      },
    });
    await qc.invalidateQueries({ queryKey: ["profile", "me"] });
    if (opts.notify) {
      if (res.granted) {
        toast.success(`Welcome! ${res.allowed ?? 3} free AI scans unlocked 🎉`, {
          description: "Try any chart setup free — upgrade anytime for unlimited daily credits.",
        });
      } else if (res.reason === "device_already_claimed") {
        toast.message("Starter trial already used on this device", {
          description: "Free onboarding scans are limited to one eligible account per device.",
        });
      }
    }
    return !!res.granted;
  })().finally(() => {
    inFlightClaims.delete(userId);
  });

  inFlightClaims.set(userId, run);
  return run;
}

/**
 * Claims the one-time 3-free-scan onboarding allowance once per eligible device.
 * Duplicate accounts on the same device get an account with 0 free scans.
 */
export function useSignupBonusClaim() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const attemptedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!session || !profile) return;
    if (profile.signup_bonus_claimed) return;
    if (attemptedFor.current === profile.id) return;
    attemptedFor.current = profile.id;

    void ensureOnboardingAllowance(profile.id, qc, { notify: true }).catch(() => {
      attemptedFor.current = null;
    });
  }, [session, profile, qc]);
}
