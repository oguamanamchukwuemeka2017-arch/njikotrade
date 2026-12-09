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
      SELECT 1 FROM public.trades t WHERE t.shared = true AND t.image_url = o.name
    )
  ORDER BY o.created_at
  LIMIT GREATEST(_limit, 1);
$$;

REVOKE ALL ON FUNCTION public.deletable_chart_objects(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deletable_chart_objects(integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.chart_storage_usage()
RETURNS TABLE(total_objects bigint, total_bytes bigint, shared_objects bigint, shared_bytes bigint, temp_objects bigint, temp_bytes bigint)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, storage
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
  WITH o AS (
    SELECT obj.name,
           COALESCE((obj.metadata->>'size')::bigint, 0) AS bytes,
           EXISTS (SELECT 1 FROM public.trades t WHERE t.shared = true AND t.image_url = obj.name) AS is_shared
    FROM storage.objects obj
    WHERE obj.bucket_id = 'chart-uploads'
  )
  SELECT count(*)::bigint,
         COALESCE(sum(o.bytes), 0)::bigint,
         count(*) FILTER (WHERE o.is_shared)::bigint,
         COALESCE(sum(o.bytes) FILTER (WHERE o.is_shared), 0)::bigint,
         count(*) FILTER (WHERE NOT o.is_shared)::bigint,
         COALESCE(sum(o.bytes) FILTER (WHERE NOT o.is_shared), 0)::bigint
  FROM o;
END;
$$;

REVOKE ALL ON FUNCTION public.chart_storage_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chart_storage_usage() TO authenticated, service_role;