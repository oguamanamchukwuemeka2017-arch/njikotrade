-- Protect all trade chart/proof references and active scan_jobs uploads from cleanup.
-- Only genuinely unreferenced temporary objects in `chart-uploads` remain deletable.

CREATE INDEX IF NOT EXISTS trades_image_url_idx
  ON public.trades (image_url)
  WHERE image_url IS NOT NULL;

CREATE INDEX IF NOT EXISTS trades_trigger_proof_path_idx
  ON public.trades (trigger_proof_path)
  WHERE trigger_proof_path IS NOT NULL;

CREATE INDEX IF NOT EXISTS trades_settlement_proof_path_idx
  ON public.trades (settlement_proof_path)
  WHERE settlement_proof_path IS NOT NULL;

CREATE OR REPLACE FUNCTION public.deletable_chart_objects(_older_than_minutes integer DEFAULT 5, _limit integer DEFAULT 500)
RETURNS TABLE(path text, bytes bigint)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public, storage
AS $$
  SELECT o.name, COALESCE((o.metadata->>'size')::bigint, 0)
  FROM storage.objects o
  WHERE o.bucket_id = 'chart-uploads'
    AND o.created_at < now() - make_interval(mins => GREATEST(_older_than_minutes, 0))
    AND NOT EXISTS (
      SELECT 1 FROM public.trades t WHERE t.image_url = o.name
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.trades t WHERE t.trigger_proof_path = o.name
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.trades t WHERE t.settlement_proof_path = o.name
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.scan_jobs j
      WHERE j.status IN ('queued', 'running')
        AND (j.input ->> 'image_path') = o.name
    )
  ORDER BY o.created_at
  LIMIT GREATEST(_limit, 1);
$$;

REVOKE ALL ON FUNCTION public.deletable_chart_objects(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deletable_chart_objects(integer, integer) TO service_role;
