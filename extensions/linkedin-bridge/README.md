# ARIA LinkedIn Bridge (experimental Chrome extension)

Syncs your LinkedIn inbox into ARIA (`/linkedin`) and sends the messages you
write there, from your own LinkedIn session in this browser. On a LinkedIn
profile, the popup's **Add to ARIA** adds that person to a campaign: it reads
the page you have open (scrolled once so every section is drawn), sends its
visible lines to ARIA, and ARIA reads the headline, place and every job with
its dates (`src/lib/sourcing/profile-page.ts`). No request to LinkedIn. Full design,
risks and troubleshooting: [docs/linkedin-bridge.md](../../docs/linkedin-bridge.md).

LinkedIn's User Agreement forbids automated access. Use it on your own
account, knowing LinkedIn may restrict it.

## Install

1. ARIA side: `LINKEDIN_BRIDGE_ENABLED=true` in `.env.local`, restart the app.
2. Users: ARIA -> **Settings -> Integrations -> LinkedIn** -> **Download the
   extension**. The zip (`GET /api/extension/download`,
   `src/lib/extension/package.ts`) is this folder with `config.js` set to
   that ARIA's address (an https address is also added to the manifest's
   hosts). Unzip it, keep the `aria-linkedin-extension` folder, then Chrome
   -> `chrome://extensions` -> Developer mode -> **Load unpacked** -> that
   folder. Update: download again, put the new folder in place of the old
   one, click the extension's reload arrow (same folder = same extension id,
   the pairing is kept).
   Developers: **Load unpacked** -> this folder (default address
   `http://localhost:3000`, see `config.js`). After a change: click the
   extension's reload arrow there, then reload the ARIA tab.
3. ARIA -> **LinkedIn** -> **Connect in one click**. The page hands the
   pairing code to the extension. (ARIA elsewhere than
   `http://localhost:3000`: set its address in the popup's Settings first,
   or use **Use a pairing code instead** and paste it there.)
4. Stay signed in to linkedin.com in this Chrome profile.

## Files

- `background.js`: polls ARIA every minute (immediately when nudged), runs
  the tasks in a LinkedIn tab, keeps the toolbar badge (unread count).
- `allowlist.js`: the only LinkedIn requests it will run.
- `queries.js`: reads LinkedIn's current GraphQL query ids from its own
  messaging requests.
- `aria-page.js`: relay with the ARIA page (one-click pairing, send nudges,
  live mode, status). Acts only for the ARIA address set in the extension.
- `linkedin-page.js`: watches the LinkedIn tab title; when LinkedIn's unread
  count goes up, asks ARIA for an inbox refresh. Passive.
- `profile-page.js`: "Add to ARIA": reads the profile open in the active tab
  (only on a click in the popup).
- `popup.html`, `popup.css`, `popup.js`: status, counters, settings and the
  "This LinkedIn profile" box (campaign, legal basis, Add to ARIA).
- `config.js`: the default ARIA address (rewritten in the downloaded copy).
- `icons/`: the ARIA mark.
- `package.json`: lets the Node tests import these modules; Chrome ignores it
  (and the downloaded copy leaves it out).

Permissions: `cookies` (to see that a LinkedIn session exists and to set
LinkedIn's CSRF header; cookie values never leave the browser), `scripting`
(to run the request inside the LinkedIn tab), `webRequest` (to read query
ids), `alarms`, `storage`. Hosts: www.linkedin.com and localhost; a remote
ARIA is asked for on save, or is already in the manifest of the copy
downloaded from that ARIA.
