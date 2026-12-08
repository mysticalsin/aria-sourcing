-- Users page (owner 2026-12-08, .scratch/users-admin/spec.md): admins see
-- each user's AI spend and activity, set a monthly AI quota per user, and
-- invite new users with a single-use link.
--
-- Every table here is written and read by the server only (service role,
-- after an admin or invitation check in the route); browsers get no grant.

-- A user's monthly AI quota in USD, set by an admin. No row: no personal
-- limit (the workspace caps AI_MONTHLY_BUDGET_USD / AI_DAILY_BUDGET_USD
-- still apply to everyone).
create table public.user_ai_quotas (
  user_id uuid primary key references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  monthly_usd numeric(10,2) not null check (monthly_usd >= 0 and monthly_usd <= 100000),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index user_ai_quotas_workspace on public.user_ai_quotas(workspace_id);

-- One row per Claude call made for a signed-in user (or the owner of an
-- autopilot): what it cost, never what it said.
create table public.ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  -- Kept (null) when the user is deleted, so the workspace total stays right.
  user_id uuid references auth.users(id) on delete set null,
  task text not null check (task ~ '^[a-z][a-z0-9_-]{0,39}$'),
  activity text not null check (activity ~ '^[a-z][a-z0-9_-]{0,39}$'),
  model text not null check (model ~ '^[A-Za-z0-9._:/-]{1,160}$'),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  cache_read_tokens integer not null default 0 check (cache_read_tokens >= 0),
  web_searches integer not null default 0 check (web_searches >= 0),
  cost_usd numeric(14,6) not null check (cost_usd >= 0 and cost_usd < 10000),
  created_at timestamptz not null default now()
);
create index ai_usage_events_user on public.ai_usage_events(user_id, created_at);
create index ai_usage_events_workspace on public.ai_usage_events(workspace_id, created_at);

-- Invitation links. Only the SHA-256 of the token is stored; the link itself
-- is shown once to the admin who made it. Single use, 7 days; a new link for
-- the same user revokes the previous one.
create table public.user_invitations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  check (expires_at > created_at),
  check (accepted_at is null or revoked_at is null)
);
create index user_invitations_user on public.user_invitations(user_id, created_at desc);

alter table public.user_ai_quotas enable row level security;
alter table public.user_ai_quotas force row level security;
alter table public.ai_usage_events enable row level security;
alter table public.ai_usage_events force row level security;
alter table public.user_invitations enable row level security;
alter table public.user_invitations force row level security;
revoke all on public.user_ai_quotas, public.ai_usage_events, public.user_invitations
  from public, anon, authenticated, authenticator;
grant select, insert, update, delete on public.user_ai_quotas, public.ai_usage_events, public.user_invitations
  to service_role;
create policy user_ai_quotas_owner on public.user_ai_quotas to postgres, supabase_admin using (true) with check (true);
create policy ai_usage_events_owner on public.ai_usage_events to postgres, supabase_admin using (true) with check (true);
create policy user_invitations_owner on public.user_invitations to postgres, supabase_admin using (true) with check (true);

-- What one user spent since p_since (the server passes the start of the UTC
-- month, the same month as the workspace ledger) and their quota, if any.
create function public.ai_user_spend(p_user_id uuid, p_since timestamptz)
returns jsonb language sql stable
set search_path = pg_catalog, public, pg_temp as $$
  select jsonb_build_object(
    'spent_usd', coalesce((select sum(e.cost_usd) from public.ai_usage_events e
                            where e.user_id = p_user_id and e.created_at >= p_since), 0),
    'quota_usd', (select q.monthly_usd from public.user_ai_quotas q where q.user_id = p_user_id)
  );
$$;
revoke all on function public.ai_user_spend(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.ai_user_spend(uuid, timestamptz) to service_role;

-- One row per member of the workspace: AI spend and calls, sourcing runs and
-- the candidates they found and added, LinkedIn profiles read in full, and
-- LinkedIn invitations and messages sent, all since p_since. Read from the
-- server tables only: the shared workspace JSON says nothing about who did what.
create function public.workspace_user_activity(p_workspace_id uuid, p_since timestamptz)
returns table (
  user_id uuid,
  ai_usd numeric,
  ai_calls bigint,
  sourcing_runs bigint,
  candidates_found bigint,
  candidates_added bigint,
  profiles_read bigint,
  invitations_sent bigint,
  messages_sent bigint
) language sql stable
set search_path = pg_catalog, public, pg_temp as $$
  with members as (
    select p.id from public.profiles p where p.workspace_id = p_workspace_id
  ), ai as (
    select e.user_id, sum(e.cost_usd) as usd, count(*) as calls
      from public.ai_usage_events e
     where e.workspace_id = p_workspace_id and e.created_at >= p_since and e.user_id is not null
     group by e.user_id
  ), steps as (
    select j.actor_id, j.id as job_id,
           case when jsonb_typeof(s.value->'found') = 'number' then (s.value->>'found')::numeric else 0 end as found,
           case when jsonb_typeof(s.value->'added') = 'number' then (s.value->>'added')::numeric else 0 end as added
      from public.campaign_sourcing_jobs j
      cross join lateral jsonb_array_elements(j.steps) as s(value)
     where j.workspace_id = p_workspace_id and j.created_at >= p_since
  ), runs as (
    select actor_id, count(distinct job_id) as runs, sum(found)::bigint as found, sum(added)::bigint as added
      from steps group by actor_id
  ), reads as (
    select a.user_id, count(*) as n
      from public.linkedin_bridge_profile_reads r
      join public.linkedin_bridge_accounts a on a.id = r.account_id
     where a.workspace_id = p_workspace_id and r.status = 'done' and r.page = 'profile' and r.read_at >= p_since
     group by a.user_id
  ), sent as (
    select a.user_id,
           count(*) filter (where o.kind = 'invitation') as invitations,
           count(*) filter (where o.kind = 'message') as messages
      from public.linkedin_bridge_outbox o
      join public.linkedin_bridge_accounts a on a.id = o.account_id
     where a.workspace_id = p_workspace_id and o.status = 'sent' and o.sent_at >= p_since
     group by a.user_id
  )
  select m.id,
         coalesce(ai.usd, 0), coalesce(ai.calls, 0),
         coalesce(runs.runs, 0), coalesce(runs.found, 0), coalesce(runs.added, 0),
         coalesce(reads.n, 0),
         coalesce(sent.invitations, 0), coalesce(sent.messages, 0)
    from members m
    left join ai on ai.user_id = m.id
    left join runs on runs.actor_id = m.id
    left join reads on reads.user_id = m.id
    left join sent on sent.user_id = m.id;
$$;
revoke all on function public.workspace_user_activity(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.workspace_user_activity(uuid, timestamptz) to service_role;

-- An admin changes a teammate's role. Role changes in one workspace are
-- serialized (row lock on the workspace), so two admins demoting each other at
-- the same moment cannot leave it without an admin: the last one stays.
create function public.set_workspace_member_role(p_workspace_id uuid, p_user_id uuid, p_role text)
returns text language plpgsql
set search_path = pg_catalog, public, pg_temp as $$
declare
  v_role text;
  v_admins integer;
begin
  if p_role is null or p_role not in ('admin', 'member', 'viewer') then return 'invalid_role'; end if;
  perform 1 from public.workspaces where id = p_workspace_id for update;
  if not found then return 'not_found'; end if;
  select role into v_role from public.profiles where id = p_user_id and workspace_id = p_workspace_id for update;
  if not found then return 'not_found'; end if;
  if v_role = p_role then return 'ok'; end if;
  if v_role = 'admin' then
    select count(*) into v_admins from public.profiles where workspace_id = p_workspace_id and role = 'admin';
    if v_admins <= 1 then return 'last_admin'; end if;
  end if;
  update public.profiles set role = p_role where id = p_user_id and workspace_id = p_workspace_id;
  return 'ok';
end $$;
revoke all on function public.set_workspace_member_role(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_workspace_member_role(uuid, uuid, text) to service_role;
