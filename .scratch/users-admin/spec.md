# Users, AI quotas, invitations, Chrome extension install

Status: ready-for-agent
Owner ask (2026-12-08, shift 478, in French, paraphrased):

1. Several admin accounts and user accounts; a "Users" page in the menu.
2. Admins see each user's AI spend and follow how many candidates each one
   sourced and contacted (outreach).
3. Admins change each user's AI quota on the fly from the page.
4. Admins create users from the page and hand them an invitation link (copy
   and paste now, email later); the invited person sets their own password.
5. Users install the Chrome extension easily from the app.
6. A warning when the browser is not Chrome: some features will not work.

## Decisions (agent, within the ask)

- Roles stay `admin` / `member` / `viewer` (`profiles.role`). "Several admins"
  = an admin can change any teammate's role on the Users page; the last admin
  of a workspace cannot be demoted.
- AI spend per user: one row per Claude call in `ai_usage_events` (user,
  workspace, task, activity, model, tokens, cost; never content). The global
  JSON ledger (`src/lib/ai/usage.ts`) and the workspace caps are unchanged.
- Quota = a monthly USD amount per user (`user_ai_quotas`), no row = no
  personal limit (the workspace caps still apply). Checked before every
  Claude call made for that user (chat, briefs, outreach drafts, sourcing web
  search, autopilot of that owner): reached = the call is not made and the
  caller falls back, as for the workspace caps. A change applies to the next
  call. Unreadable quota (database error) = no call (fail closed).
- Activity per user, from server tables only (the shared workspace JSON has no
  per-user attribution): sourcing runs and candidates added
  (`campaign_sourcing_jobs.actor_id`, steps' `added`), LinkedIn profiles read
  in full, invitations and messages sent (`linkedin_bridge_*` of the user's
  paired account). Email outreach is out of the POC scope.
- Invitations are ARIA's own single-use tokens (32 random bytes, SHA-256 hash
  stored, 7 days, a new link revokes the previous one), not GoTrue invite
  emails: no SMTP or redirect allow-list needed, and the same link can be
  emailed later. Link: `{app}/auth/invite#token=...` (fragment: never sent to
  the server in a URL or in a Referer). The invitee sets a password (10+
  characters); ARIA sets it through the GoTrue admin API, then signs them in.
- A link can only be made for a user who has never signed in: an admin cannot
  take over an active account (its LinkedIn pairing is personal). Password
  reset for active users: later, by email.
- An invitation still pending can be cancelled: the never-used account is
  deleted (typo in an email).
- With `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAIN` set, only that domain can be
  invited (the sign-in gate would refuse anyone else).
- Extension: `GET /api/extension/download` builds the zip at request time with
  this ARIA's address already set (`config.js`; an https address is also
  added to the manifest's hosts so pairing works without the popup's
  settings). Install = download, unzip, chrome://extensions, Developer mode,
  Load unpacked, then "Connect in one click". Chrome Web Store or a managed
  (IT policy) install is the next step for a no-developer-mode install.
- Browser warning: shown when the browser is not desktop Google Chrome
  (other Chromium browsers get a softer "not supported" note); dismissible,
  remembered in this browser only.

## Owner decision, same day: no self sign-up

- Owner 2026-12-08: "on va désactiver l'inscription des users, pour le
  moment on ne passe que par un admin". `GOTRUE_DISABLE_SIGNUP: "true"`
  (docker-compose.yml) and `enable_signup = false` (supabase/config.toml).
  Every account is created by an admin (Users page, GoTrue admin API), the
  bootstrap seed or `npm run demo:user` (admin API too). A Microsoft first
  sign-in by someone not added is refused; /auth/callback turns GoTrue's
  `signup_disabled` into "Ask an ARIA admin to add you".

## Team table (owner, same day: "améliore l'UI et l'UX du tableau Team")

- Search (name or email, accents ignored), filter All / Active / Not signed
  in yet with counts, sortable columns (User, AI this month, Sourced,
  LinkedIn, Last sign-in), initials avatars (dashed until the person signs
  in), "expires in N days", relative sign-in times, zeros faded, the only
  admin's role locked, quota meter with what is left and quick amounts
  ($5 / $10 / $25 / $50 / No limit, one click), cards on a phone, an
  "Add your first teammate" prompt when the admin is alone.

## My account (owner, same day: job title, photo, "other useful things")

- /account (user menu > My account; command search): name, job title
  (`profiles.job_title`, 80 chars), photo, email read-only; this month's AI
  against my quota and my activity; role, workspace, member since; LinkedIn
  extension state; change password (current one checked through GoTrue,
  5 tries per 15 min per account, other devices signed out after);
  "Sign out everywhere". Microsoft-only accounts get no password form.
- Photo: the browser crops the centred square and resizes it to 256 px
  JPEG; the server keeps it in `user_photos` (bytea, 300 kB max, type read
  from the bytes: JPEG / PNG / WebP only) and stamps
  `profiles.photo_updated_at`, the version in
  `/api/account/photo/<user>?v=<version>` (same workspace only, else 404;
  nosniff, sandbox CSP, cached privately while the version holds).
- The photo and job title show in the user menu and on the Users page.
  Migration 0015 (0014 is the autopilot work of shift 479).

## Out of scope (next)

- Sending the invitation by email (SMTP / Microsoft Graph).
- Disabling or deleting an active user; password reset for active users.
- Chrome Web Store publication / IT policy force-install.
