CREATE TABLE public.trade_likes (
  user_id uuid NOT NULL,
  trade_id uuid NOT NULL REFERENCES public.trades(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, trade_id)
);
GRANT SELECT, INSERT, DELETE ON public.trade_likes TO authenticated;
GRANT SELECT ON public.trade_likes TO anon;
GRANT ALL ON public.trade_likes TO service_role;
ALTER TABLE public.trade_likes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "likes read all" ON public.trade_likes FOR SELECT USING (true);
CREATE POLICY "likes insert own" ON public.trade_likes FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "likes delete own" ON public.trade_likes FOR DELETE TO authenticated USING (user_id = auth.uid());
CREATE INDEX trade_likes_trade_idx ON public.trade_likes(trade_id);

CREATE TABLE public.trade_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_id uuid NOT NULL REFERENCES public.trades(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trade_comments TO authenticated;
GRANT SELECT ON public.trade_comments TO anon;
GRANT ALL ON public.trade_comments TO service_role;
ALTER TABLE public.trade_comments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "comments read all" ON public.trade_comments FOR SELECT USING (true);
CREATE POLICY "comments insert own" ON public.trade_comments FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "comments update own" ON public.trade_comments FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "comments delete own" ON public.trade_comments FOR DELETE TO authenticated USING (user_id = auth.uid());
CREATE INDEX trade_comments_trade_idx ON public.trade_comments(trade_id, created_at DESC);
CREATE TRIGGER trade_comments_updated_at BEFORE UPDATE ON public.trade_comments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.handle_like_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.trades SET likes_count = likes_count + 1 WHERE id = NEW.trade_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.trades SET likes_count = GREATEST(likes_count - 1, 0) WHERE id = OLD.trade_id;
  END IF;
  RETURN NULL;
END; $$;
CREATE TRIGGER trade_likes_count_trg AFTER INSERT OR DELETE ON public.trade_likes
  FOR EACH ROW EXECUTE FUNCTION public.handle_like_change();

CREATE OR REPLACE FUNCTION public.handle_comment_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.trades SET comments_count = comments_count + 1 WHERE id = NEW.trade_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.trades SET comments_count = GREATEST(comments_count - 1, 0) WHERE id = OLD.trade_id;
  END IF;
  RETURN NULL;
END; $$;
CREATE TRIGGER trade_comments_count_trg AFTER INSERT OR DELETE ON public.trade_comments
  FOR EACH ROW EXECUTE FUNCTION public.handle_comment_change();

CREATE TRIGGER follows_count_trg AFTER INSERT OR DELETE ON public.follows
  FOR EACH ROW EXECUTE FUNCTION public.handle_follow_change();