DROP FUNCTION IF EXISTS public.admin_list_users(text, integer);

CREATE OR REPLACE FUNCTION public.admin_list_users(_search text DEFAULT NULL::text, _limit integer DEFAULT 50)
RETURNS TABLE(id uuid, handle text, display_name text, avatar_url text, credits integer, signup_bonus_claimed boolean, referral_count integer, referral_credits_earned integer, creator_access_granted boolean, payout_approved boolean, purchased_credits integer, cash_ngn integer, creator_earnings_ngn integer, unresolved_trades integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT p.id, p.handle, p.display_name, p.avatar_url, p.credits, p.signup_bonus_claimed,
           p.referral_count, p.referral_credits_earned,
           p.creator_access_granted, p.payout_approved, p.purchased_credits,
           p.cash_ngn, p.creator_earnings_ngn, p.unresolved_trades
    FROM public.profiles p
    WHERE _search IS NULL OR _search = '' OR p.handle ILIKE '%' || _search || '%'
    ORDER BY p.created_at DESC
    LIMIT _limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_unresolved_trades()
RETURNS TABLE(id uuid, user_id uuid, handle text, pair text, timeframe text, trade_type text, created_at timestamptz, resolution_deadline_at timestamptz, unresolved_at timestamptz)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT t.id, t.user_id, p.handle, t.pair, t.timeframe, t.trade_type, t.created_at,
           t.resolution_deadline_at, t.unresolved_at
    FROM public.trades t
    JOIN public.profiles p ON p.id = t.user_id
    WHERE t.unresolved AND t.settled_at IS NULL
    ORDER BY t.unresolved_at DESC NULLS LAST
    LIMIT 100;
END;
$$;