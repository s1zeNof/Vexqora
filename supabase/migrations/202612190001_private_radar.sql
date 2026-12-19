-- A single bounded dashboard shared by the owner's browsers. No tick, candle or prompt log.
create table public.radar_workspace (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  singleton boolean not null default true unique check (singleton),
  filters jsonb check (jsonb_typeof(filters) = 'object' and octet_length(filters::text) <= 2048),
  revision integer not null default 0,
  holder uuid not null,
  lease_until timestamptz not null,
  published_at timestamptz,
  peers jsonb not null default '[]' check (jsonb_typeof(peers) = 'array' and jsonb_array_length(peers) <= 2),
  feed jsonb check (jsonb_typeof(feed) = 'object' and octet_length(feed::text) <= 131072),
  history jsonb not null default '[]' check (
    jsonb_typeof(history) = 'array' and jsonb_array_length(history) <= 120 and octet_length(history::text) <= 98304)
);
alter table public.radar_workspace enable row level security;
revoke all on public.radar_workspace from public, anon, authenticated;
grant select(owner_id, filters, revision, published_at, feed, history) on public.radar_workspace to authenticated;
create policy radar_owner_read on public.radar_workspace for select to authenticated
  using ((select auth.uid()) = owner_id);

-- One winner, also during simultaneous startup on two PCs. Fence out an expired writer.
create function public.radar_claim(p_owner uuid, p_holder uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare state jsonb;
begin
  insert into public.radar_workspace as w (owner_id, holder, lease_until)
  values (p_owner, p_holder, clock_timestamp() + interval '25 seconds')
  on conflict (owner_id) do update set holder = p_holder, lease_until = excluded.lease_until
    where w.holder = p_holder or w.lease_until <= clock_timestamp()
  returning jsonb_build_object('feed', w.feed, 'history', w.history, 'filters', w.filters) into state;
  return state;
end;
$$;

create function public.radar_publish(p_owner uuid, p_holder uuid, p_feed jsonb, p_history jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  update public.radar_workspace set
    feed = p_feed, history = coalesce(p_history, history), published_at = clock_timestamp(),
    lease_until = clock_timestamp() + interval '25 seconds'
  where owner_id = p_owner and holder = p_holder and lease_until > clock_timestamp()
    and (p_feed->>'asOf')::bigint > coalesce((feed->>'asOf')::bigint, 0)
    and abs(extract(epoch from clock_timestamp()) * 1000 - (p_feed->>'asOf')::bigint) < 20000
  returning jsonb_build_object('filters', filters) into result;
  return result;
end;
$$;

-- Optimistic writes prevent an old tab on PC 2 from overwriting PC 1.
create function public.radar_save_filters(p_revision integer, p_filters jsonb)
returns integer language sql security definer set search_path = '' as $$
  update public.radar_workspace set filters = p_filters, revision = revision + 1
  where owner_id = (select auth.uid()) and revision = p_revision and p_filters is not null
  returning revision;
$$;

-- Acknowledge what each browser actually received, not what was just published.
-- Keep two random client IDs. Neither client receives the other's identifier.
create function public.radar_seen(p_client uuid, p_revision integer, p_observed bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous jsonb;
  peer jsonb;
  stamp bigint := floor(extract(epoch from clock_timestamp()) * 1000);
begin
  select peers into previous from public.radar_workspace
    where owner_id = (select auth.uid()) and p_revision between 0 and revision
      and p_observed between 0 and stamp + 20000 and p_client is not null
    for update;
  if not found then return null; end if;
  select item into peer from jsonb_array_elements(previous) as item
    where item->>'client' <> p_client::text and (item->>'at')::bigint >= stamp - 86400000 limit 1;
  update public.radar_workspace
    set peers = jsonb_build_array(jsonb_build_object('client',p_client, 'at',stamp,
      'revision',p_revision, 'observed',p_observed)) ||
      case when peer is null then '[]'::jsonb else jsonb_build_array(peer) end
    where owner_id = (select auth.uid());
  return peer - 'client';
end;
$$;

create function public.radar_expire()
returns void language sql security definer set search_path = '' as $$
  update public.radar_workspace set history = '[]', feed = null, peers = '[]'
  where published_at < now() - interval '24 hours' and feed is not null;
$$;

revoke all on function public.radar_claim(uuid,uuid), public.radar_publish(uuid,uuid,jsonb,jsonb),
  public.radar_save_filters(integer,jsonb), public.radar_seen(uuid,integer,bigint), public.radar_expire() from public, anon, authenticated;
grant execute on function public.radar_claim(uuid,uuid), public.radar_publish(uuid,uuid,jsonb,jsonb) to service_role;
grant execute on function public.radar_save_filters(integer,jsonb), public.radar_seen(uuid,integer,bigint) to authenticated;

-- Running workers prune on each scan. If Cron is enabled, clear even a stopped instance.
do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vexqora-radar-expire', '17 * * * *', 'select public.radar_expire()');
  end if;
end;
$$;
