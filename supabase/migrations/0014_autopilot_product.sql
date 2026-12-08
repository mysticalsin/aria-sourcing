-- Autopilot as a product (shift 479, .scratch/autopilot-product/spec.md).
--
-- * agent_workspace_policies: the admins' workspace switch (default off),
--   whether automatic LinkedIn sending is allowed (default off) and the cap
--   of automatic contacts per person and day. No row = these defaults.
-- * agent_runner_status: the runner's heartbeat (one row), so a page can
--   say that the agents service is not running.
-- * agent_campaign_autopilots: a mode (find / prepare for approval /
--   contact automatically) replaces contact_enabled; a schedule at an hour
--   of the owner's time zone replaces "every N hours"; consecutive errors
--   and the last one (back-off, "Needs attention").
-- * agent_missions: 'stopped' (turned off mid-run), the candidates a search
--   added, and until when its picks wait for the full profile reads.
-- * agent_outreach: review states (drafted, approved, rejected), the mode
--   the pick was made under, retries (attempts, retry_at) and when it was
--   queued on LinkedIn (the daily cap).
--
-- Service role only, like 0009.

create table public.agent_workspace_policies (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  autopilot_enabled boolean not null default false,
  auto_send_allowed boolean not null default false,
  daily_contact_cap integer not null default 10 check (daily_contact_cap between 1 and 40),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.agent_runner_status (
  id smallint primary key default 1 check (id = 1),
  last_tick_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.agent_campaign_autopilots
  add column mode text not null default 'review' check (mode in ('source', 'review', 'auto')),
  add column schedule text not null default 'weekdays' check (schedule in ('daily', 'weekdays', 'twice_weekly', 'weekly')),
  add column run_hour integer not null default 8 check (run_hour between 0 and 23),
  add column timezone text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  add column failures integer not null default 0 check (failures between 0 and 1000),
  add column last_error text check (char_length(last_error) <= 300),
  add column last_error_at timestamptz;
update public.agent_campaign_autopilots set mode = case when contact_enabled then 'auto' else 'source' end;
alter table public.agent_campaign_autopilots
  drop column contact_enabled,
  drop column source_every_hours;

alter table public.agent_missions drop constraint if exists agent_missions_status_check;
alter table public.agent_missions
  add constraint agent_missions_status_check
    check (status in ('running', 'completed', 'partial', 'failed', 'skipped', 'stopped')),
  add column added integer not null default 0 check (added >= 0),
  add column reads_until timestamptz;
create index agent_missions_running on public.agent_missions(workspace_id, campaign_id) where status = 'running';

alter table public.agent_outreach drop constraint if exists agent_outreach_state_check;
alter table public.agent_outreach
  add constraint agent_outreach_state_check
    check (state in ('selected', 'awaiting_lookup', 'drafted', 'approved', 'queued', 'sent', 'rejected', 'skipped', 'failed')),
  add column mode text not null default 'auto' check (mode in ('review', 'auto')),
  add column attempts integer not null default 0 check (attempts between 0 and 100),
  add column retry_at timestamptz,
  add column queued_at timestamptz;
create index agent_outreach_owner_queued on public.agent_outreach(workspace_id, owner_id, queued_at) where queued_at is not null;

do $aria_autopilot_rls$
declare
  t text;
begin
  foreach t in array array['agent_workspace_policies', 'agent_runner_status'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, authenticator', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('create policy %I on public.%I to postgres, supabase_admin using (true) with check (true)', t || '_owner', t);
  end loop;
end
$aria_autopilot_rls$;
