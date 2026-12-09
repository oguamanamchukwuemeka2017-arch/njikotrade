
-- Roles
CREATE TYPE public.app_role AS ENUM ('admin', 'user');

CREATE TABLE public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  UNIQUE(user_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "roles read own" ON public.user_roles FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;

-- Profiles
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  handle TEXT UNIQUE NOT NULL,
  display_name TEXT,
  avatar_url TEXT,
  credits INTEGER NOT NULL DEFAULT 500,
  cash_ngn INTEGER NOT NULL DEFAULT 0,
  followers_count INTEGER NOT NULL DEFAULT 0,
  following_count INTEGER NOT NULL DEFAULT 0,
  settled_trades INTEGER NOT NULL DEFAULT 0,
  win_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  roi NUMERIC(6,2) NOT NULL DEFAULT 0,
  max_drawdown NUMERIC(5,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT ON public.profiles TO anon, authenticated;
GRANT UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "profiles public read" ON public.profiles FOR SELECT USING (true);
CREATE POLICY "profiles update own" ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- Trades
CREATE TABLE public.trades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  market TEXT NOT NULL,
  pair TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  trade_type TEXT NOT NULL DEFAULT 'single',
  direction TEXT NOT NULL DEFAULT 'long',
  entry NUMERIC,
  sl NUMERIC,
  tp NUMERIC,
  note TEXT,
  score INTEGER,
  status TEXT NOT NULL DEFAULT 'PENDING',
  shared BOOLEAN NOT NULL DEFAULT false,
  unlock_cost INTEGER NOT NULL DEFAULT 50,
  likes_count INTEGER NOT NULL DEFAULT 0,
  comments_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trades TO authenticated;
GRANT SELECT ON public.trades TO anon;
GRANT ALL ON public.trades TO service_role;
ALTER TABLE public.trades ENABLE ROW LEVEL SECURITY;
CREATE POLICY "trades read shared or own" ON public.trades FOR SELECT
  USING (shared = true OR user_id = auth.uid());
CREATE POLICY "trades insert own" ON public.trades FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
CREATE POLICY "trades update own" ON public.trades FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "trades delete own" ON public.trades FOR DELETE TO authenticated
  USING (user_id = auth.uid());
CREATE INDEX trades_shared_created_idx ON public.trades (shared, created_at DESC);
CREATE INDEX trades_user_idx ON public.trades (user_id);

-- Follows
CREATE TABLE public.follows (
  follower_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  following_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, following_id)
);
GRANT SELECT, INSERT, DELETE ON public.follows TO authenticated;
GRANT SELECT ON public.follows TO anon;
GRANT ALL ON public.follows TO service_role;
ALTER TABLE public.follows ENABLE ROW LEVEL SECURITY;
CREATE POLICY "follows read all" ON public.follows FOR SELECT USING (true);
CREATE POLICY "follows insert own" ON public.follows FOR INSERT TO authenticated
  WITH CHECK (follower_id = auth.uid());
CREATE POLICY "follows delete own" ON public.follows FOR DELETE TO authenticated
  USING (follower_id = auth.uid());

-- Trade unlocks
CREATE TABLE public.trade_unlocks (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trade_id UUID NOT NULL REFERENCES public.trades(id) ON DELETE CASCADE,
  cost INTEGER NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, trade_id)
);
GRANT SELECT ON public.trade_unlocks TO authenticated;
GRANT ALL ON public.trade_unlocks TO service_role;
ALTER TABLE public.trade_unlocks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "unlocks read own" ON public.trade_unlocks FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Credit transactions
CREATE TABLE public.credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  description TEXT,
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT ON public.credit_transactions TO authenticated;
GRANT ALL ON public.credit_transactions TO service_role;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tx read own" ON public.credit_transactions FOR SELECT TO authenticated
  USING (user_id = auth.uid());
CREATE INDEX tx_user_created_idx ON public.credit_transactions (user_id, created_at DESC);
CREATE UNIQUE INDEX tx_reference_unique ON public.credit_transactions (reference) WHERE reference IS NOT NULL;

-- New user handler: create profile with 500 credits
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  base_handle TEXT;
  final_handle TEXT;
  suffix INT := 0;
BEGIN
  base_handle := lower(regexp_replace(
    COALESCE(NEW.raw_user_meta_data->>'handle',
             NEW.raw_user_meta_data->>'display_name',
             split_part(NEW.email, '@', 1),
             'trader'),
    '[^a-z0-9_]', '', 'g'));
  IF base_handle = '' OR base_handle IS NULL THEN base_handle := 'trader'; END IF;
  final_handle := base_handle;
  WHILE EXISTS(SELECT 1 FROM public.profiles WHERE handle = final_handle) LOOP
    suffix := suffix + 1;
    final_handle := base_handle || suffix::text;
  END LOOP;

  INSERT INTO public.profiles (id, handle, display_name, avatar_url)
  VALUES (
    NEW.id,
    final_handle,
    COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.raw_user_meta_data->>'full_name'),
    NEW.raw_user_meta_data->>'avatar_url'
  );

  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (NEW.id, 'signup_bonus', 500, 'Welcome bonus');

  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Unlock trade RPC: atomic credit deduction
CREATE OR REPLACE FUNCTION public.unlock_trade(_trade_id uuid)
RETURNS TABLE(new_balance integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _cost int;
  _owner uuid;
  _bal int;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  SELECT unlock_cost, user_id INTO _cost, _owner FROM public.trades
    WHERE id = _trade_id AND shared = true;
  IF _cost IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner = _uid THEN RAISE EXCEPTION 'cannot_unlock_own_trade'; END IF;

  IF EXISTS(SELECT 1 FROM public.trade_unlocks WHERE user_id = _uid AND trade_id = _trade_id) THEN
    SELECT credits INTO _bal FROM public.profiles WHERE id = _uid;
    RETURN QUERY SELECT _bal; RETURN;
  END IF;

  UPDATE public.profiles SET credits = credits - _cost
    WHERE id = _uid AND credits >= _cost
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'insufficient_credits'; END IF;

  INSERT INTO public.trade_unlocks (user_id, trade_id, cost) VALUES (_uid, _trade_id, _cost);
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
    VALUES (_uid, 'unlock', -_cost, 'Unlocked trade setup', _trade_id::text);

  -- Credit the creator with 70% revenue share
  UPDATE public.profiles SET credits = credits + (_cost * 70 / 100) WHERE id = _owner;
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
    VALUES (_owner, 'creator_reward', (_cost * 70 / 100), 'Trade unlock reward', _trade_id::text);

  RETURN QUERY SELECT _bal;
END;
$$;
REVOKE ALL ON FUNCTION public.unlock_trade(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.unlock_trade(uuid) TO authenticated;

-- Credit topup RPC (service_role only, called from Paystack verify)
CREATE OR REPLACE FUNCTION public.credit_topup(_user_id uuid, _amount int, _ref text, _naira int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
  VALUES (_user_id, 'topup', _amount, 'Paystack top-up ₦' || _naira::text, _ref);
  -- unique reference index above prevents double-crediting
  UPDATE public.profiles SET credits = credits + _amount WHERE id = _user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.credit_topup(uuid, int, text, int) FROM PUBLIC;

-- Follow trigger: keep counters in sync
CREATE OR REPLACE FUNCTION public.handle_follow_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.profiles SET followers_count = followers_count + 1 WHERE id = NEW.following_id;
    UPDATE public.profiles SET following_count = following_count + 1 WHERE id = NEW.follower_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.profiles SET followers_count = GREATEST(followers_count - 1, 0) WHERE id = OLD.following_id;
    UPDATE public.profiles SET following_count = GREATEST(following_count - 1, 0) WHERE id = OLD.follower_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER follows_counters
  AFTER INSERT OR DELETE ON public.follows
  FOR EACH ROW EXECUTE FUNCTION public.handle_follow_change();
