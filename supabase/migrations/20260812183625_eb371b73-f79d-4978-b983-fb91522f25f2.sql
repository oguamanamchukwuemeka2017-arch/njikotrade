alter table public.profiles
  add column if not exists auto_post_enabled boolean not null default true,
  add column if not exists instrument_type text not null default 'Forex';

alter table public.trades
  add column if not exists pending_order_type text,
  add column if not exists pending_entry numeric,
  add column if not exists pending_sl numeric,
  add column if not exists pending_tp numeric,
  add column if not exists pending_lot_size numeric;

create index if not exists scan_outcomes_user_pair_idx
  on public.scan_outcomes (user_id, pair, scanned_at desc);