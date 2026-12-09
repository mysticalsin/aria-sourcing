\set ON_ERROR_STOP on

-- rate_limit_hit (migration 0016): the sliding window shared by every app
-- instance. Run as supabase_admin; the calls run as service_role, the only
-- role that may execute it.
begin;

set local role service_role;

do $aria_shared_rate_limit_test$
declare
  v_bucket constant text := repeat('a', 64);
  v_other constant text := repeat('b', 64);
  verdict jsonb;
begin
  verdict := public.rate_limit_hit(v_bucket, 60000, 2);
  if (verdict->>'ok')::boolean is not true or (verdict->>'remaining')::integer <> 1 then
    raise exception 'first hit refused: %', verdict;
  end if;
  verdict := public.rate_limit_hit(v_bucket, 60000, 2);
  if (verdict->>'ok')::boolean is not true or (verdict->>'remaining')::integer <> 0 then
    raise exception 'second hit refused: %', verdict;
  end if;
  verdict := public.rate_limit_hit(v_bucket, 60000, 2);
  if (verdict->>'ok')::boolean is not false or (verdict->>'retry_after_sec')::integer not between 1 and 60 then
    raise exception 'third hit should wait for the window: %', verdict;
  end if;
  if (select count(*) from public.rate_limit_hits h where h.bucket = repeat('a', 64)) <> 2 then
    raise exception 'a refused hit must not be recorded';
  end if;

  verdict := public.rate_limit_hit(v_other, 60000, 2);
  if (verdict->>'ok')::boolean is not true then
    raise exception 'buckets must be independent: %', verdict;
  end if;

end
$aria_shared_rate_limit_test$;

-- Age the first bucket's hits past the window (service_role may not update).
reset role;
update public.rate_limit_hits h set hit_at = clock_timestamp() - interval '2 minutes' where h.bucket = repeat('a', 64);
set local role service_role;

do $aria_shared_rate_limit_expiry$
declare
  v_bucket constant text := repeat('a', 64);
  verdict jsonb;
begin
  -- Hits older than the window no longer count.
  verdict := public.rate_limit_hit(v_bucket, 60000, 2);
  if (verdict->>'ok')::boolean is not true then
    raise exception 'expired hits still counted: %', verdict;
  end if;

  begin
    perform public.rate_limit_hit('203.0.113.7:anon', 60000, 2);
    raise exception 'a clear-text bucket was accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.rate_limit_hit(v_bucket, 0, 2);
    raise exception 'a zero window was accepted';
  exception when sqlstate '22023' then null;
  end;
end
$aria_shared_rate_limit_expiry$;

reset role;

do $aria_shared_rate_limit_privileges$
begin
  if has_function_privilege('authenticated', 'public.rate_limit_hit(text,integer,integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.rate_limit_hit(text,integer,integer)', 'EXECUTE')
     or has_table_privilege('authenticated', 'public.rate_limit_hits', 'SELECT')
     or has_table_privilege('anon', 'public.rate_limit_hits', 'INSERT') then
    raise exception 'rate limits must be reachable by service_role only';
  end if;
end
$aria_shared_rate_limit_privileges$;

rollback;
