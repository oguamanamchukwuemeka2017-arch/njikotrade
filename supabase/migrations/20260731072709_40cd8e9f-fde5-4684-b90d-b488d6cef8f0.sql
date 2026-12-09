CREATE INDEX IF NOT EXISTS follows_following_idx ON public.follows (following_id);
CREATE INDEX IF NOT EXISTS trades_user_created_idx ON public.trades (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS trades_feed_live_idx ON public.trades (created_at DESC) WHERE shared = true;
CREATE INDEX IF NOT EXISTS scan_alerts_active_idx ON public.scan_alerts (user_id, remind_at) WHERE dismissed = false AND notified_at IS NULL;
CREATE INDEX IF NOT EXISTS trade_unlocks_trade_idx ON public.trade_unlocks (trade_id);
CREATE INDEX IF NOT EXISTS profiles_roi_idx ON public.profiles (roi DESC);
ANALYZE public.trades;
ANALYZE public.follows;
ANALYZE public.scan_alerts;