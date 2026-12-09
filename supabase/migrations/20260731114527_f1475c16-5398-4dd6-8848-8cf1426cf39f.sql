ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS prop_firm_name text,
  ADD COLUMN IF NOT EXISTS profit_target_value numeric,
  ADD COLUMN IF NOT EXISTS profit_target_unit text NOT NULL DEFAULT 'percent',
  ADD COLUMN IF NOT EXISTS max_daily_drawdown_pct numeric,
  ADD COLUMN IF NOT EXISTS max_overall_drawdown_pct numeric,
  ADD COLUMN IF NOT EXISTS phase_time_limit_days integer,
  ADD COLUMN IF NOT EXISTS no_time_limit boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS min_trading_days integer,
  ADD COLUMN IF NOT EXISTS consistency_rule_cap_pct numeric;