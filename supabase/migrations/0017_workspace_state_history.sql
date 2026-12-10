-- Hourly snapshots of the shared workspace document (POC with 8 users,
-- shift 484). Everyone in a workspace edits one JSON document; a mistaken
-- bulk delete, or a merge that went wrong, must be recoverable without
-- restoring the whole database.
--
-- On a save that changes the document, the PREVIOUS version is kept when the
-- workspace's latest snapshot is more than an hour old. Snapshots older than
-- 14 days are dropped. Only postgres / supabase_admin can read them (they
-- hold candidate data): restoring is an operator action
-- (docs/runbooks/poc-8-users.md).
--
-- Erasure: a save that adds an erasure tombstone (an anonymized candidate)
-- deletes every snapshot of that workspace and keeps none, so an erased
-- person never survives in the history.
create table public.workspace_state_history (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  state jsonb not null,
  state_updated_at timestamptz not null,
  captured_at timestamptz not null default clock_timestamp()
);
create index workspace_state_history_ws_time
  on public.workspace_state_history (workspace_id, captured_at desc);

alter table public.workspace_state_history enable row level security;
alter table public.workspace_state_history force row level security;
revoke all on public.workspace_state_history from public, anon, authenticated, authenticator, service_role;
create policy workspace_state_history_owner on public.workspace_state_history
  to postgres, supabase_admin using (true) with check (true);

create function public.workspace_state_tombstones(p_state jsonb)
returns integer language sql immutable
set search_path = pg_catalog, public, pg_temp as $$
  select case when jsonb_typeof(p_state->'candidates') = 'array' then (
    select count(*)::integer
      from jsonb_array_elements(p_state->'candidates') item(value)
     where item.value->'complianceFlags'->'anonymized' = 'true'::jsonb
  ) else 0 end;
$$;
revoke all on function public.workspace_state_tombstones(jsonb) from public, anon, authenticated, service_role;

create function public.capture_workspace_state_history()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
begin
  if old.state is not distinct from new.state then
    return null;
  end if;
  if public.workspace_state_tombstones(new.state) > public.workspace_state_tombstones(old.state) then
    delete from public.workspace_state_history where workspace_id = new.workspace_id;
    return null;
  end if;
  if not exists (
    select 1 from public.workspace_state_history h
     where h.workspace_id = old.workspace_id
       and h.captured_at > clock_timestamp() - interval '1 hour'
  ) then
    insert into public.workspace_state_history (workspace_id, state, state_updated_at)
      values (old.workspace_id, old.state, old.updated_at);
    delete from public.workspace_state_history
     where workspace_id = old.workspace_id
       and captured_at < clock_timestamp() - interval '14 days';
  end if;
  return null;
end;
$$;
revoke all on function public.capture_workspace_state_history() from public, anon, authenticated, service_role;

create trigger workspace_state_history_capture
  after update on public.workspace_state
  for each row execute function public.capture_workspace_state_history();
