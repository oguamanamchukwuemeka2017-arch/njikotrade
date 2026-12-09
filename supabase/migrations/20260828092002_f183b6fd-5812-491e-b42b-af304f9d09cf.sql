
-- 1) Ad-funded onboarding scans -------------------------------------------
alter table public.profiles
  add column if not exists onboarding_ad_scans_allowed integer not null default 0,
  add column if not exists onboarding_ad_scans_used integer not null default 0;

create table if not exists public.onboarding_scan_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  step integer not null,
  created_at timestamptz not null default now()
);
grant select on public.onboarding_scan_events to authenticated;
grant all on public.onboarding_scan_events to service_role;
alter table public.onboarding_scan_events enable row level security;
drop policy if exists "own onboarding events" on public.onboarding_scan_events;
create policy "own onboarding events" on public.onboarding_scan_events
  for select to authenticated using (auth.uid() = user_id);
create index if not exists onboarding_scan_events_user_idx
  on public.onboarding_scan_events (user_id, step);

-- Grants the one-time ad-funded onboarding allowance (3 scans), device-gated.
create or replace function public.claim_onboarding_allowance(
  _user_id uuid, _fingerprint text, _ip_hash text, _legacy_fingerprint text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare _claimed boolean; _allowed integer := 3;
begin
  if _user_id is null or _fingerprint is null or length(_fingerprint) < 16 then
    return jsonb_build_object('granted', false, 'reason', 'invalid_request');
  end if;

  select signup_bonus_claimed into _claimed from public.profiles where id = _user_id for update;
  if _claimed is null then return jsonb_build_object('granted', false, 'reason', 'no_profile'); end if;
  if _claimed then return jsonb_build_object('granted', false, 'reason', 'already_claimed'); end if;

  if exists (
    select 1 from public.device_bonus_claims
    where fingerprint = _fingerprint
       or (_legacy_fingerprint is not null and fingerprint = _legacy_fingerprint)
  ) then
    update public.profiles set signup_bonus_claimed = true where id = _user_id;
    return jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  end if;

  insert into public.device_bonus_claims (fingerprint, ip_hash, user_id, amount)
  values (_fingerprint, _ip_hash, _user_id, 0)
  on conflict (fingerprint) do nothing;
  if not found then
    update public.profiles set signup_bonus_claimed = true where id = _user_id;
    return jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  end if;

  if _legacy_fingerprint is not null and _legacy_fingerprint <> _fingerprint then
    insert into public.device_bonus_claims (fingerprint, ip_hash, user_id, amount)
    values (_legacy_fingerprint, _ip_hash, _user_id, 0)
    on conflict (fingerprint) do nothing;
  end if;

  update public.profiles
    set signup_bonus_claimed = true,
        onboarding_ad_scans_allowed = greatest(onboarding_ad_scans_allowed, _allowed)
    where id = _user_id;

  return jsonb_build_object('granted', true, 'allowed', _allowed);
end;
$$;

create or replace function public.onboarding_ad_status()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare p record;
begin
  select onboarding_ad_scans_allowed a, onboarding_ad_scans_used u, credits c
    into p from public.profiles where id = auth.uid();
  if p is null then return jsonb_build_object('allowed', 0, 'used', 0, 'remaining', 0, 'credits', 0); end if;
  return jsonb_build_object(
    'allowed', p.a, 'used', p.u,
    'remaining', greatest(p.a - p.u, 0),
    'credits', coalesce(p.c, 0));
end;
$$;

-- Consumes one ad-funded onboarding scan. Scalp trade type only.
create or replace function public.consume_onboarding_ad_scan(_trade_type text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare _uid uuid := auth.uid(); _a integer; _u integer;
begin
  if _uid is null then raise exception 'not_authenticated'; end if;
  if coalesce(lower(_trade_type), '') <> 'scalp' then
    return jsonb_build_object('ok', false, 'reason', 'scalp_only');
  end if;

  select onboarding_ad_scans_allowed, onboarding_ad_scans_used into _a, _u
    from public.profiles where id = _uid for update;
  if _a is null or coalesce(_u, 0) >= coalesce(_a, 0) then
    return jsonb_build_object('ok', false, 'reason', 'onboarding_exhausted');
  end if;

  update public.profiles set onboarding_ad_scans_used = onboarding_ad_scans_used + 1
    where id = _uid;
  insert into public.onboarding_scan_events (user_id, step) values (_uid, _u + 1);
  insert into public.credit_transactions (user_id, type, amount, description)
    values (_uid, 'ad_scan', 0, 'Ad-funded onboarding scan ' || (_u + 1)::text || ' of ' || _a::text);

  return jsonb_build_object('ok', true, 'step', _u + 1, 'remaining', _a - _u - 1);
end;
$$;

-- 2) Ad-unlocks for already-graded posts ----------------------------------
create table if not exists public.daily_unlock_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  ad_unlocks integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
grant select on public.daily_unlock_usage to authenticated;
grant all on public.daily_unlock_usage to service_role;
alter table public.daily_unlock_usage enable row level security;
drop policy if exists "own unlock usage" on public.daily_unlock_usage;
create policy "own unlock usage" on public.daily_unlock_usage
  for select to authenticated using (auth.uid() = user_id);

create or replace function public.post_ad_unlock_limit(_day date, _tz_offset_min integer)
returns integer language plpgsql stable security definer set search_path to 'public' as $$
declare _created timestamptz; _reg_day date;
begin
  select created_at into _created from public.profiles where id = auth.uid();
  if _created is null then return 3; end if;
  _reg_day := ((_created + make_interval(mins => coalesce(_tz_offset_min, 0)))::date);
  if _day = _reg_day then return 10; end if;
  return 3;
end;
$$;

create or replace function public.post_ad_unlock_status(_day date, _tz_offset_min integer default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare _lim integer; _used integer; _d date := _day;
begin
  if _d is null or _d < ((now() at time zone 'utc')::date - 1) or _d > ((now() at time zone 'utc')::date + 1) then
    _d := (now() at time zone 'utc')::date;
  end if;
  _lim := public.post_ad_unlock_limit(_d, _tz_offset_min);
  select ad_unlocks into _used from public.daily_unlock_usage where user_id = auth.uid() and day = _d;
  return jsonb_build_object('day', _d, 'limit', _lim, 'used', coalesce(_used, 0),
    'remaining', greatest(_lim - coalesce(_used, 0), 0));
end;
$$;

-- Records a rewarded-ad unlock of an already-graded post (no credits charged).
create or replace function public.claim_post_ad_unlock(_trade_id uuid, _day date, _tz_offset_min integer default 0)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare _uid uuid := auth.uid(); _lim integer; _used integer; _owner uuid; _d date := _day;
begin
  if _uid is null then raise exception 'not_authenticated'; end if;
  if _d is null or _d < ((now() at time zone 'utc')::date - 1) or _d > ((now() at time zone 'utc')::date + 1) then
    _d := (now() at time zone 'utc')::date;
  end if;

  select user_id into _owner from public.trades where id = _trade_id and shared = true;
  if _owner is null then raise exception 'trade_not_found'; end if;
  if _owner = _uid then raise exception 'cannot_unlock_own_trade'; end if;

  if exists (select 1 from public.trade_unlocks where user_id = _uid and trade_id = _trade_id) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;

  _lim := public.post_ad_unlock_limit(_d, _tz_offset_min);
  insert into public.daily_unlock_usage (user_id, day) values (_uid, _d)
    on conflict (user_id, day) do nothing;
  select ad_unlocks into _used from public.daily_unlock_usage
    where user_id = _uid and day = _d for update;
  if coalesce(_used, 0) >= _lim then
    return jsonb_build_object('ok', false, 'reason', 'ad_unlock_limit');
  end if;

  update public.daily_unlock_usage set ad_unlocks = ad_unlocks + 1, updated_at = now()
    where user_id = _uid and day = _d;
  insert into public.trade_unlocks (user_id, trade_id, cost) values (_uid, _trade_id, 0);
  insert into public.credit_transactions (user_id, type, amount, description, reference)
    values (_uid, 'ad_unlock', 0, 'Unlocked setup with a rewarded ad', _trade_id::text);

  return jsonb_build_object('ok', true, 'remaining', _lim - coalesce(_used, 0) - 1);
end;
$$;

-- 3) Re-check reminders ----------------------------------------------------
alter table public.trades
  add column if not exists recheck_at timestamptz,
  add column if not exists recheck_notified_at timestamptz;
create index if not exists trades_recheck_idx on public.trades (recheck_at)
  where recheck_at is not null and recheck_notified_at is null;
