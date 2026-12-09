CREATE POLICY "chart uploads insert own folder"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'chart-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "chart uploads update own folder"
ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id = 'chart-uploads' AND (storage.foldername(name))[1] = auth.uid()::text)
WITH CHECK (bucket_id = 'chart-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "chart uploads delete own folder"
ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'chart-uploads' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "chart uploads read authenticated"
ON storage.objects FOR SELECT TO authenticated
USING (bucket_id = 'chart-uploads');