DROP INDEX IF EXISTS public.tx_reference_unique;
CREATE UNIQUE INDEX tx_topup_reference_unique ON public.credit_transactions (reference) WHERE reference IS NOT NULL AND type = 'topup';

UPDATE public.ai_prompts
SET content = content || E'\n\nADDITIONAL REQUIRED OUTPUT FIELD:\n- next_scan_suggestion (string, required): one short, specific recommendation for when to reasonably re-check this setup, referencing the chart timeframe, session timing (user timezone), or a price condition. Examples: "Re-check after the current M5 candle closes.", "Revisit near the London/NY overlap (12:45-1:30 PM WAT) if still ranging.", "Wait for a confirmed retracement into premium before reassessing." Always include this key in the JSON response.',
    updated_at = now(),
    char_count = length(content) + 620
WHERE active = true AND content NOT LIKE '%next_scan_suggestion%';