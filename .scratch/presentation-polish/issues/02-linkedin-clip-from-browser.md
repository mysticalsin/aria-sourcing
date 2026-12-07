# Add the LinkedIn profile I am looking at to a campaign
Status: resolved (2026-12-07, shift 477, commit ef609fd2: extension v0.4
"Add to ARIA", POST /api/linkedin/bridge/clip, src/lib/sourcing/profile-page.ts;
see docs/linkedin-bridge.md "Add the profile you are looking at")

The owner finds the best candidates by browsing LinkedIn profile to profile.
Proposal: a button in the ARIA Chrome extension popup, on a linkedin.com/in/
page, "Add to campaign X": one click reads that page (already allowed: profile
reads "on click", owner 2026-11-06) and creates a scored candidate in the
chosen campaign. Needs the owner's go-ahead: it extends the bridge's reads.
