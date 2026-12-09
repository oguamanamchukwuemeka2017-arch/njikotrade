CREATE TABLE public.scan_field_map (
  id text PRIMARY KEY DEFAULT 'default',
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.scan_field_map TO authenticated;
GRANT ALL ON public.scan_field_map TO service_role;

ALTER TABLE public.scan_field_map ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can read scan field map"
  ON public.scan_field_map FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can insert scan field map"
  ON public.scan_field_map FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update scan field map"
  ON public.scan_field_map FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

INSERT INTO public.scan_field_map (id, mapping) VALUES ('default', '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;