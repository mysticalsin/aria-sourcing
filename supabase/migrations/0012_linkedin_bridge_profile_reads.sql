-- Full profile reads (owner 2026-12-07: "the scan uses the extension to get
-- as much information as possible and score the candidates at best").
--
-- After a LinkedIn scan, the profiles it found are read in full by the
-- scanning user's extension, in that user's own LinkedIn session: the page
-- is opened in a background tab and its visible text read, the same reader
-- as "Add to ARIA". One read per extension poll at most, with a gap of a
-- minute, under the daily profile-view cap shared with contact lookups
-- (src/lib/linkedin-bridge/profile-reads.ts). A profile page that lists part
-- of the jobs ("Show all 14 experiences") gets a second read of its
-- experience page.

create table public.linkedin_bridge_profile_reads (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.linkedin_bridge_accounts(id) on delete cascade,
  workspace_id uuid not null,
  campaign_id text not null check (char_length(campaign_id) between 1 and 120),
  candidate_id text not null check (char_length(candidate_id) between 1 and 100),
  -- The public id from the candidate's LinkedIn URL (jane-doe-4a5b6c).
  public_id text not null check (public_id ~ '^[A-Za-z0-9%_-]{3,100}$'),
  page text not null default 'profile' check (page in ('profile', 'experience')),
  status text not null default 'queued' check (status in ('queued', 'reading', 'done', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts between 0 and 10),
  claim_until timestamptz,
  jobs integer check (jobs between 0 and 100),
  error text check (char_length(error) <= 300),
  requested_at timestamptz not null default now(),
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (account_id, candidate_id, page)
);
create index linkedin_bridge_profile_reads_due on public.linkedin_bridge_profile_reads(account_id, status, requested_at);
create index linkedin_bridge_profile_reads_read on public.linkedin_bridge_profile_reads(account_id, read_at);
create index linkedin_bridge_profile_reads_campaign on public.linkedin_bridge_profile_reads(account_id, campaign_id, status);

alter table public.linkedin_bridge_profile_reads enable row level security;
alter table public.linkedin_bridge_profile_reads force row level security;
revoke all on public.linkedin_bridge_profile_reads from public, anon, authenticated, authenticator;
grant select, insert, update, delete on public.linkedin_bridge_profile_reads to service_role;
create policy linkedin_bridge_profile_reads_owner on public.linkedin_bridge_profile_reads
  to postgres, supabase_admin using (true) with check (true);
