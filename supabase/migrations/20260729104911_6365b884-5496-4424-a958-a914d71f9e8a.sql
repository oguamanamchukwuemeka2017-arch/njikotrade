
CREATE TABLE public.ai_prompts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_label text NOT NULL UNIQUE,
  content text NOT NULL,
  char_count integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.ai_prompts TO authenticated;
GRANT ALL ON public.ai_prompts TO service_role;
ALTER TABLE public.ai_prompts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "prompts read admins" ON public.ai_prompts FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "prompts write admins" ON public.ai_prompts FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- ensure only one active prompt at a time
CREATE UNIQUE INDEX ai_prompts_one_active ON public.ai_prompts (active) WHERE active = true;

-- admin: adjust credits for a user
CREATE OR REPLACE FUNCTION public.adjust_credits(_user_id uuid, _delta integer, _description text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _bal integer;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.profiles SET credits = GREATEST(credits + _delta, 0) WHERE id = _user_id
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_user_id, 'admin_adjust', _delta, COALESCE(_description, 'Admin adjustment'));
  RETURN _bal;
END; $$;

-- admin: grant admin role
CREATE OR REPLACE FUNCTION public.grant_admin_role(_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'admin')
    ON CONFLICT (user_id, role) DO NOTHING;
END; $$;

-- admin: set trade status
CREATE OR REPLACE FUNCTION public.set_trade_status(_trade_id uuid, _status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _status NOT IN ('PENDING','WIN','LOSS','VOID','OPEN') THEN RAISE EXCEPTION 'invalid_status'; END IF;
  UPDATE public.trades SET status = _status WHERE id = _trade_id;
END; $$;

-- updated_at trigger
CREATE OR REPLACE FUNCTION public.update_updated_at_column() RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$ LANGUAGE plpgsql SET search_path = public;
CREATE TRIGGER update_ai_prompts_updated_at BEFORE UPDATE ON public.ai_prompts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
