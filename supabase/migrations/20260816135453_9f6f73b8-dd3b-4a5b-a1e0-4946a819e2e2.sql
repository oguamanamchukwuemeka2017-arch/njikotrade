-- 1. Gate definition clarifications in the active master prompt
UPDATE public.ai_prompts
SET content = replace(
  content,
  'GATE 1 (Trend/200 EMA Sync): price cleanly on one side of 200 EMA, MACD agreeing.',
  'GATE 1 (Trend/200 EMA Sync): price cleanly on one side of 200 EMA, MACD agreeing. CLARIFICATION (BIAS-RELATIVE): Gate 1 passes when price and MACD are aligned on the SAME side as the setup''s overall directional bias — bullish alignment (price above 200 EMA, MACD bullish) qualifies a BUY setup; bearish alignment (price below 200 EMA, MACD bearish) EQUALLY qualifies a SELL setup. Never fail Gate 1 for a Sell setup merely because price is below the 200 EMA — that is the correct trend alignment for a Sell, not a failure. Only fail Gate 1 when price and MACD conflict with each other (e.g. price below EMA but MACD turning bullish), or when price is choppy through the 200 EMA with no clean directional read in either direction.'
),
updated_at = now()
WHERE active = true;

UPDATE public.ai_prompts
SET content = replace(
  content,
  'GATE 3 (Candle Body Displacement/MSS): confirmed body close beyond structure point. FAIL on wick-only breaks.',
  'GATE 3 (Candle Body Displacement/MSS): confirmed body close beyond structure point. FAIL on wick-only breaks. CLARIFICATION (BIAS-RELATIVE): displacement is evaluated in the direction of the setup''s bias. A bearish body close below the structure point qualifies a SELL setup exactly as a bullish body close above structure qualifies a BUY setup. Never describe or fail this gate in bullish-only terms (e.g. "no confirmed bullish body close") when the setup is a Sell — grade the bearish close instead. Fail only when the break is wick-only, unclosed, or in the opposite direction to the stated bias.'
),
updated_at = now()
WHERE active = true;

UPDATE public.ai_prompts
SET content = replace(
  content,
  'GATE 5 (Asset Correlation Sync): correlated asset confirms (e.g. XAUUSD vs XAGUSD).',
  'GATE 5 (Asset Correlation Sync): correlated asset confirms (e.g. XAUUSD vs XAGUSD). CLARIFICATION (MISSING DATA = PASS): If no correlated-asset data or chart is provided, Gate 5 must default to PASS with detail "No correlated asset data provided — gate cannot evaluate divergence, defaulting to pass rather than penalizing missing information." Gate 5 should only FAIL when correlated-asset data IS available and shows a clear, visible contradiction (e.g. XAUUSD buy setup while XAGUSD chart shows a clear breakdown). Absence of data is not evidence of divergence and must never be scored as a fail.'
),
updated_at = now()
WHERE active = true;

-- 2. Retain chart screenshots for low-gate scans so gate calibration can be audited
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
    -- keep low-gate (<=2/5) scan charts for 30 days for gate-calibration audits
    AND NOT EXISTS (
      SELECT 1 FROM public.trades t
      WHERE t.image_url = o.name
        AND t.gates_passed IS NOT NULL
        AND t.gates_passed <= 2
        AND t.created_at > now() - interval '30 days'
    )
  ORDER BY o.created_at
  LIMIT GREATEST(_limit, 1);
$$;

REVOKE ALL ON FUNCTION public.deletable_chart_objects(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deletable_chart_objects(integer, integer) TO service_role;