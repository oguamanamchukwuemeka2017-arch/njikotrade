CREATE TABLE public.social_links (
  platform text PRIMARY KEY,
  url text,
  channel_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.social_links TO anon;
GRANT SELECT, INSERT, UPDATE ON public.social_links TO authenticated;
GRANT ALL ON public.social_links TO service_role;

ALTER TABLE public.social_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Social links are public" ON public.social_links
  FOR SELECT USING (true);
CREATE POLICY "Admins manage social links" ON public.social_links
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update social links" ON public.social_links
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

INSERT INTO public.social_links (platform, url, channel_id) VALUES
  ('youtube', NULL, NULL),
  ('instagram', NULL, NULL),
  ('twitter', NULL, NULL),
  ('tiktok', NULL, NULL);

CREATE TRIGGER social_links_set_updated_at
  BEFORE UPDATE ON public.social_links
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.social_task_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL,
  fingerprint text NOT NULL,
  amount integer NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform),
  UNIQUE (fingerprint, platform)
);

GRANT SELECT ON public.social_task_claims TO authenticated;
GRANT ALL ON public.social_task_claims TO service_role;

ALTER TABLE public.social_task_claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own social task claims" ON public.social_task_claims
  FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.award_social_task(
  _user_id uuid, _platform text, _fingerprint text, _legacy_fingerprint text, _verified boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  _amount integer;
  _bal integer;
BEGIN
  IF _user_id IS NULL OR _fingerprint IS NULL OR length(_fingerprint) < 16 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_request');
  END IF;
  IF _platform NOT IN ('youtube','instagram','twitter','tiktok') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_platform');
  END IF;
  _amount := CASE WHEN _platform = 'youtube' THEN 5 ELSE 2 END;

  IF EXISTS (SELECT 1 FROM public.social_task_claims WHERE user_id = _user_id AND platform = _platform) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.social_task_claims
    WHERE platform = _platform
      AND (fingerprint = _fingerprint
           OR (_legacy_fingerprint IS NOT NULL AND fingerprint = _legacy_fingerprint))
  ) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;

  INSERT INTO public.social_task_claims (user_id, platform, fingerprint, amount, verified)
  VALUES (_user_id, _platform, _fingerprint, _amount, COALESCE(_verified, false))
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;

  UPDATE public.profiles SET credits = credits + _amount WHERE id = _user_id
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;

  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'social_task', _amount, 'Follow & Earn: ' || _platform);

  RETURN jsonb_build_object('granted', true, 'amount', _amount, 'balance', _bal);
END;
$$;

REVOKE ALL ON FUNCTION public.award_social_task(uuid, text, text, text, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.award_social_task(uuid, text, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_social_task(
  _platform text, _fingerprint text, _legacy_fingerprint text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  -- YouTube is server-verified only; it can never be self-reported.
  IF _platform NOT IN ('instagram','twitter','tiktok') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_platform');
  END IF;
  RETURN public.award_social_task(_uid, _platform, _fingerprint, _legacy_fingerprint, false);
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_social_task(text, text, text) TO authenticated;