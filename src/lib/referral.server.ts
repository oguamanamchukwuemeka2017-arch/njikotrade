/**
 * Referral payouts. Rewards are only released once the referred user has
 * completed their first scan, which is why this runs from the scan engine
 * rather than at signup.
 */
export const REFERRER_REWARD = 5;
export const REFERRED_REWARD = 50;

export async function settleReferralAfterScan(userId: string) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.rpc("settle_referral_for_user", {
      _user_id: userId,
      _referrer_reward: REFERRER_REWARD,
      _referred_reward: REFERRED_REWARD,
    });
  } catch {
    // Never fail a scan because a referral payout could not be written.
  }
}