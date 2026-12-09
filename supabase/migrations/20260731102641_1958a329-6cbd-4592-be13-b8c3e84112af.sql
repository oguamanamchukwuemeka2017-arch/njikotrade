DROP POLICY IF EXISTS "chart uploads read authenticated" ON storage.objects;
CREATE POLICY "chart uploads read own folder" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'chart-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

REVOKE ALL ON FUNCTION public.claim_scan_job(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_scan_job(uuid, text, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_scan_job(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_scan_job(uuid, text, jsonb, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.handle_like_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_comment_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_like_change() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_comment_change() TO service_role;