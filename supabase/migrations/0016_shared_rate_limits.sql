-- Rate limits shared by every app instance (owner 2026-12-09, pre-audit: the
-- in-memory limiter held per process only, so two replicas doubled every
-- limit and a restart reset them).
--
-- One row per accepted request still inside its window (sliding-window log).
-- The bucket is a SHA-256 hex digest computed by the app from the limit's
-- scope, client address and user id: no address or id is stored in clear.
-- UNLOGGED: a crash empties the table, which only resets the counters.
create unlogged table public.rate_limit_hits (
  bucket text not null check (bucket ~ '^[0-9a-f]{64}$'),
  hit_at timestamptz not null default clock_timestamp()
);
create index rate_limit_hits_bucket_time on public.rate_limit_hits (bucket, hit_at);
create index rate_limit_hits_time on public.rate_limit_hits (hit_at);

alter table public.rate_limit_hits enable row level security;
alter table public.rate_limit_hits force row level security;
revoke all on public.rate_limit_hits from public, anon, authenticated, authenticator;
grant select, insert, delete on public.rate_limit_hits to service_role;
create policy rate_limit_hits_owner on public.rate_limit_hits to postgres, supabase_admin using (true) with check (true);

-- Record one request against a bucket, or refuse it. Serialized per bucket
-- (advisory transaction lock), so concurrent requests on any number of app
-- instances cannot both take the last slot.
-- Returns {ok, remaining, retry_after_sec}.
create function public.rate_limit_hit(p_bucket text, p_window_ms integer, p_max integer)
returns jsonb language plpgsql
set search_path = pg_catalog, public, pg_temp as $$
declare
  v_now timestamptz := clock_timestamp();
  v_window interval;
  v_count integer;
  v_oldest timestamptz;
begin
  if p_bucket is null or p_bucket !~ '^[0-9a-f]{64}$'
     or p_window_ms is null or p_window_ms not between 1000 and 86400000
     or p_max is null or p_max not between 1 and 10000 then
    raise exception 'invalid rate limit request' using errcode = '22023';
  end if;
  v_window := make_interval(secs => p_window_ms / 1000.0);
  perform pg_advisory_xact_lock(hashtextextended('aria-rate-limit:' || p_bucket, 0));

  delete from public.rate_limit_hits where bucket = p_bucket and hit_at <= v_now - v_window;
  select count(*), min(hit_at) into v_count, v_oldest
    from public.rate_limit_hits where bucket = p_bucket;

  if v_count >= p_max then
    return jsonb_build_object(
      'ok', false,
      'remaining', 0,
      'retry_after_sec', greatest(1, ceil(extract(epoch from (v_oldest + v_window - v_now)))::integer)
    );
  end if;

  insert into public.rate_limit_hits (bucket, hit_at) values (p_bucket, v_now);
  -- Now and then, drop rows of buckets nobody hit again (windows are a day at most).
  if random() < 0.01 then
    delete from public.rate_limit_hits where hit_at < v_now - interval '1 day';
  end if;
  return jsonb_build_object('ok', true, 'remaining', p_max - v_count - 1, 'retry_after_sec', 0);
end;
$$;
revoke all on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;
