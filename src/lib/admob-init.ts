// AdMob native initialization + the single rewarded-ad entry point for native builds.
//
// capacitor.config.json only tells the plugin which app ID to use — the Google
// Mobile Ads SDK must still be initialized explicitly once at startup on native
// builds. `showRewardedAdReward()` is the one function every rewarded action
// (post unlock, scan refill, onboarding scan) uses on native Android.

import { isNativeApp } from "@/integrations/supabase/nativeStorage";

/** AdMob app (set in AndroidManifest + capacitor.config.json; SDK reads it at initialize). */
export const ADMOB_APP_ID = "ca-app-pub-2555056410331761~3849486299";
/** Fallback rewarded unit when Admin settings have none. */
export const ADMOB_REWARDED_UNIT_ID = "ca-app-pub-2555056410331761/9450734128";

let initPromise: Promise<void> | null = null;

export function initAdMob(): Promise<void> {
  if (!isNativeApp()) return Promise.resolve();
  if (!initPromise) {
    initPromise = (async () => {
      const { AdMob } = await import("@capacitor-community/admob");
      await AdMob.initialize({ initializeForTesting: false });
    })().catch((err) => {
      // Never let ad init crash the app; allow a retry on the next ad request.
      console.error("[admob] init failed:", err);
      initPromise = null;
    });
  }
  return initPromise ?? Promise.resolve();
}

/**
 * Prepares and shows the native AdMob rewarded video. Resolves true only when
 * AdMob fires the Rewarded event (user watched to completion).
 */
export async function showRewardedAdReward(adId: string = ADMOB_REWARDED_UNIT_ID): Promise<boolean> {
  if (!isNativeApp()) return false;
  await initAdMob();
  const { AdMob, RewardAdPluginEvents } = await import("@capacitor-community/admob");

  let earned = false;
  const rewardListener = await AdMob.addListener(RewardAdPluginEvents.Rewarded, () => {
    earned = true;
  });
  try {
    await AdMob.prepareRewardVideoAd({ adId });
    await AdMob.showRewardVideoAd();
  } catch (err) {
    console.error("[admob] rewarded ad failed:", err);
  } finally {
    await rewardListener.remove();
  }
  return earned;
}
