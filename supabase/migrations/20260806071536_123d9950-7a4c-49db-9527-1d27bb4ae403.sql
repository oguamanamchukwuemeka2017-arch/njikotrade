CREATE TABLE public.referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  referred_user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  referrer_reward integer NOT NULL DEFAULT 0,
  referred_reward integer NOT NULL DEFAULT 0,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT referrals_no_self CHECK (referrer_id <> referred_user_id),
  CONSTRAINT referrals_status_chk CHECK (status IN ('pending','paid'))
);

GRANT SELECT ON public.referrals TO authenticated;
GRANT ALL ON public.referrals TO service_role;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "referrals read own" ON public.referrals FOR SELECT TO authenticated
  USING (referrer_id = auth.uid() OR referred_user_id = auth.uid());
CREATE POLICY "referrals admin read" ON public.referrals FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE INDEX referrals_referrer_idx ON public.referrals (referrer_id, created_at DESC);

CREATE TRIGGER referrals_set_updated_at BEFORE UPDATE ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS referred_by uuid,
  ADD COLUMN IF NOT EXISTS referral_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS referral_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS referral_credits_earned integer NOT NULL DEFAULT 0;

-- Attach a referral at signup. Brand-new accounts only; also auto-follows the referrer.
CREATE OR REPLACE FUNCTION public.attach_referral(_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _referrer uuid;
  _created timestamptz;
  _referred_by uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _code IS NULL OR length(trim(_code)) = 0 THEN
    RETURN jsonb_build_object('attached', false, 'reason', 'invalid_code');
  END IF;

  SELECT created_at, referred_by INTO _created, _referred_by FROM public.profiles WHERE id = _uid FOR UPDATE;
  IF _created IS NULL THEN RETURN jsonb_build_object('attached', false, 'reason', 'no_profile'); END IF;
  IF _referred_by IS NOT NULL THEN RETURN jsonb_build_object('attached', false, 'reason', 'already_referred'); END IF;

  -- Only brand new accounts qualify.
  IF _created < now() - interval '1 hour' THEN
    RETURN jsonb_build_object('attached', false, 'reason', 'existing_user');
  END IF;
  IF EXISTS (SELECT 1 FROM public.trades WHERE user_id = _uid)
     OR EXISTS (SELECT 1 FROM public.scan_jobs WHERE user_id = _uid) THEN
    RETURN jsonb_build_object('attached', false, 'reason', 'existing_user');
  END IF;

  SELECT id INTO _referrer FROM public.profiles
    WHERE lower(handle) = lower(regexp_replace(trim(_code), '^@', ''));
  IF _referrer IS NULL THEN RETURN jsonb_build_object('attached', false, 'reason', 'unknown_referrer'); END IF;
  IF _referrer = _uid THEN RETURN jsonb_build_object('attached', false, 'reason', 'self_referral'); END IF;

  UPDATE public.profiles SET referred_by = _referrer WHERE id = _uid;

  INSERT INTO public.referrals (referrer_id, referred_user_id, status)
  VALUES (_referrer, _uid, 'pending')
  ON CONFLICT (referred_user_id) DO NOTHING;

  UPDATE public.profiles SET referral_count = referral_count + 1 WHERE id = _referrer;

  -- Auto-follow the referrer immediately.
  INSERT INTO public.follows (follower_id, following_id)
  VALUES (_uid, _referrer)
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('attached', true);
END;
$$;

-- Pays referral rewards once the referred user completes their first scan.
CREATE OR REPLACE FUNCTION public.settle_referral_for_user(_user_id uuid, _referrer_reward integer, _referred_reward integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _ref record;
BEGIN
  IF _user_id IS NULL THEN RETURN jsonb_build_object('paid', false, 'reason', 'missing_user'); END IF;

  SELECT * INTO _ref FROM public.referrals
    WHERE referred_user_id = _user_id AND status = 'pending' FOR UPDATE;
  IF _ref IS NULL THEN RETURN jsonb_build_object('paid', false, 'reason', 'no_pending_referral'); END IF;

  UPDATE public.referrals
    SET status = 'paid', paid_at = now(),
        referrer_reward = _referrer_reward, referred_reward = _referred_reward
    WHERE id = _ref.id;

  UPDATE public.profiles
    SET credits = credits + _referrer_reward,
        referral_credits = referral_credits + _referrer_reward,
        referral_credits_earned = referral_credits_earned + _referrer_reward
    WHERE id = _ref.referrer_id;
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
    VALUES (_ref.referrer_id, 'referral_reward', _referrer_reward, 'Referral reward (scan-only credits)', _ref.id::text);

  UPDATE public.profiles
    SET credits = credits + _referred_reward,
        referral_credits = referral_credits + _referred_reward,
        referral_credits_earned = referral_credits_earned + _referred_reward
    WHERE id = _user_id;
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
    VALUES (_user_id, 'referral_bonus', _referred_reward, 'Referral signup bonus (scan-only credits)', _ref.id::text);

  RETURN jsonb_build_object('paid', true, 'referrer_id', _ref.referrer_id);
END;
$$;

-- Scan spending draws down referral credits first so they stay scan-only.
CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _bal int;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  UPDATE public.profiles
    SET credits = credits - _amount,
        referral_credits = GREATEST(referral_credits - _amount, 0)
    WHERE id = _uid AND credits >= _amount
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_uid, 'scan', -_amount, COALESCE(_description, 'AI trade scan'));
  RETURN _bal;
END;
$$;

DROP FUNCTION IF EXISTS public.admin_list_users(text, integer);
CREATE OR REPLACE FUNCTION public.admin_list_users(_search text DEFAULT NULL::text, _limit integer DEFAULT 50)
RETURNS TABLE(id uuid, handle text, display_name text, avatar_url text, credits integer, signup_bonus_claimed boolean, referral_count integer, referral_credits_earned integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT p.id, p.handle, p.display_name, p.avatar_url, p.credits, p.signup_bonus_claimed,
           p.referral_count, p.referral_credits_earned
    FROM public.profiles p
    WHERE _search IS NULL OR _search = '' OR p.handle ILIKE '%' || _search || '%'
    ORDER BY p.created_at DESC
    LIMIT _limit;
END;
$$;