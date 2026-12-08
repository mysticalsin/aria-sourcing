-- My account (owner 2026-12-08: "améliore la gestion de son propre compte":
-- job title, profile photo, and other useful things).
--
-- profiles.job_title: shown under the person's name (Users page, menu).
-- profiles.photo_updated_at: set by the server when the photo changes; it
-- versions the photo URL (/api/account/photo/<user>?v=<it>) so browsers
-- cache a photo until it changes. A user may also write both columns of
-- their own row through the existing "own profile update" policy: harmless
-- (the check below bounds the title; a stale version only misses a photo).
alter table public.profiles
  add column job_title text check (job_title is null or char_length(job_title) between 1 and 80),
  add column photo_updated_at timestamptz;

-- The photo itself: a small square image (the browser crops and resizes it
-- to 256 px before upload). Read and written by the server only; teammates
-- of the same workspace see it through /api/account/photo/<user>.
create table public.user_photos (
  user_id uuid primary key references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  data bytea not null check (octet_length(data) between 1 and 300000),
  updated_at timestamptz not null default now()
);
create index user_photos_workspace on public.user_photos(workspace_id);

alter table public.user_photos enable row level security;
alter table public.user_photos force row level security;
revoke all on public.user_photos from public, anon, authenticated, authenticator;
grant select, insert, update, delete on public.user_photos to service_role;
create policy user_photos_owner on public.user_photos to postgres, supabase_admin using (true) with check (true);
