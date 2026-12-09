
create table if not exists public.monetization_settings (
  id boolean primary key default true check (id),
  gate_enabled boolean not null default true,
  daily_free_scans integer not null default 2,
  daily_ad_unlocks integer not null default 2,
  updated_at timestamptz not null default now()
);
grant select on public.monetization_settings to authenticated, anon;
grant all on public.monetization_settings to service_role;
alter table public.monetization_settings enable row level security;
create policy "monetization settings readable" on public.monetization_settings for select using (true);
create policy "admins manage monetization settings" on public.monetization_settings for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
insert into public.monetization_settings (id) values (true) on conflict do nothing;

create table if not exists public.ad_networks (
  network text primary key,
  enabled boolean not null default false,
  credentials jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
grant select on public.ad_networks to authenticated, anon;
grant all on public.ad_networks to service_role;
alter table public.ad_networks enable row level security;
create policy "ad networks readable" on public.ad_networks for select using (true);
create policy "admins manage ad networks" on public.ad_networks for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));

insert into public.ad_networks (network, enabled) values
  ('stub', true), ('admob', false), ('unity', false), ('web', false)
on conflict (network) do nothing;

create or replace function public.ad_networks_single_active()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.enabled then
    update public.ad_networks set enabled = false, updated_at = now()
    where network <> new.network and enabled;
  end if;
  new.updated_at = now();
  return new;
end;
$$;
drop trigger if exists ad_networks_single_active_trg on public.ad_networks;
create trigger ad_networks_single_active_trg before insert or update on public.ad_networks
for each row execute function public.ad_networks_single_active();

create table if not exists public.daily_scan_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default (now() at time zone 'utc')::date,
  scans_used integer not null default 0,
  ad_unlocks integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
grant select on public.daily_scan_usage to authenticated;
grant all on public.daily_scan_usage to service_role;
alter table public.daily_scan_usage enable row level security;
create policy "own daily usage" on public.daily_scan_usage for select to authenticated using (auth.uid() = user_id);

create or replace function public.scan_gate_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s record; u record; cr integer; today date := (now() at time zone 'utc')::date;
begin
  select * into s from public.monetization_settings where id;
  select credits into cr from public.profiles where id = auth.uid();
  select * into u from public.daily_scan_usage where user_id = auth.uid() and day = today;
  return jsonb_build_object(
    'gate_enabled', coalesce(s.gate_enabled, false),
    'free_limit', coalesce(s.daily_free_scans, 0),
    'ad_limit', coalesce(s.daily_ad_unlocks, 0),
    'scans_used', coalesce(u.scans_used, 0),
    'ad_unlocks', coalesce(u.ad_unlocks, 0),
    'credits', coalesce(cr, 0),
    'applies', coalesce(s.gate_enabled, false) and coalesce(cr, 0) <= 0,
    'remaining', greatest(coalesce(s.daily_free_scans,0) + coalesce(u.ad_unlocks,0) - coalesce(u.scans_used,0), 0)
  );
end;
$$;
grant execute on function public.scan_gate_status() to authenticated;

create or replace function public.consume_gated_scan()
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; cr integer; today date := (now() at time zone 'utc')::date; used integer; granted integer;
begin
  select * into s from public.monetization_settings where id;
  select credits into cr from public.profiles where id = auth.uid();
  if not coalesce(s.gate_enabled, false) or coalesce(cr, 0) > 0 then
    return jsonb_build_object('gated', false);
  end if;
  insert into public.daily_scan_usage (user_id, day) values (auth.uid(), today)
  on conflict (user_id, day) do nothing;
  select scans_used, ad_unlocks into used, granted
  from public.daily_scan_usage where user_id = auth.uid() and day = today for update;
  if used >= coalesce(s.daily_free_scans,0) + coalesce(granted,0) then
    raise exception 'daily_scan_limit';
  end if;
  update public.daily_scan_usage set scans_used = scans_used + 1, updated_at = now()
  where user_id = auth.uid() and day = today;
  return jsonb_build_object('gated', true,
    'remaining', coalesce(s.daily_free_scans,0) + coalesce(granted,0) - used - 1);
end;
$$;
grant execute on function public.consume_gated_scan() to authenticated;

create or replace function public.grant_ad_unlock()
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; today date := (now() at time zone 'utc')::date; granted integer;
begin
  select * into s from public.monetization_settings where id;
  if not coalesce(s.gate_enabled, false) then
    return jsonb_build_object('ok', false, 'reason', 'gate_disabled');
  end if;
  insert into public.daily_scan_usage (user_id, day) values (auth.uid(), today)
  on conflict (user_id, day) do nothing;
  select ad_unlocks into granted from public.daily_scan_usage
  where user_id = auth.uid() and day = today for update;
  if coalesce(granted,0) >= coalesce(s.daily_ad_unlocks,0) then
    return jsonb_build_object('ok', false, 'reason', 'ad_limit_reached');
  end if;
  update public.daily_scan_usage set ad_unlocks = ad_unlocks + 1, updated_at = now()
  where user_id = auth.uid() and day = today;
  return jsonb_build_object('ok', true, 'ad_unlocks', coalesce(granted,0) + 1);
end;
$$;
grant execute on function public.grant_ad_unlock() to authenticated;
