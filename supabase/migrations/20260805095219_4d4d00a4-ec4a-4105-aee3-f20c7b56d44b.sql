CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

SELECT cron.unschedule('njiko-push-dispatch') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'njiko-push-dispatch'
);

SELECT cron.schedule(
  'njiko-push-dispatch',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--5656a9fe-4d5b-4bb1-a744-75e065db4953.lovable.app/api/public/push/dispatch',
    headers := '{"Content-Type":"application/json","x-dispatch-secret":"njk_push_7f3a9c2e5b184d06a1c8e4f2b9d73a51"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 20000
  );
  $$
);