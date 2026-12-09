# Resend live-send quickstart — turn the proven send path into real inbox delivery

The send code is proven end-to-end (see the SEND-PATH E2E: it delivers a
correct, compliant email — recipient, subject, plain+HTML body, one-click
unsubscribe, RFC Message-ID, send-attempt header — to the provider). The only
remaining atom is a provider credential. Resend is the fastest: free tier, no
card, ~2 minutes.

## 1. Get a Resend API key (test mode works without a domain)
1. Sign up at https://resend.com (free).
2. Dashboard → API Keys → Create → copy the `re_...` key.
3. Resend test mode: you can send to the email you signed up with (your own
   inbox) without verifying a domain. To send from your own domain later, add
   it under Domains and set the SPF/DKIM DNS records Resend shows.

## 2. Set the key and restart the app
```bash
# from the repo root
echo 'RESEND_API_KEY=re_your_key_here' >> .env.local
docker compose up -d app   # recreates the app container with the new env
```

## 3. (Optional) dry-run against a mock first
The code honours `RESEND_BASE_URL` — point it at a mock to watch the exact email
without sending, then unset it to go live. 

## 4. Configure a live Resend seat + send one candidate
In the app (http://localhost:3000):
1. Mailboxes → add/enable a seat with provider **Resend**, `status = active`,
   `mode = live`. (Resend needs no `domain_verified` for test-mode sends to your
   own address; for a custom domain, verify DNS first.)
2. Source ONE candidate whose email is an address YOU control (your Resend
   signup inbox for the first test).
3. Draft the outreach → **Approve** it (this records the hash+scope-bound human
   approval the send path re-verifies — the never-auto-send gate).
4. Click **Send**. Expect `sent`. Check the inbox.

## 5. Verify the full loop
- The email arrives (from your seat address, one-click unsubscribe present).
- `outreach_ledger` row for the candidate flips to `sent`; `rfc_message_id` is
  stamped (so a bounce/complaint webhook can correlate + suppress).
- If an adapter relays Resend's delivery events to `/api/webhooks/email-delivery`
  (ARIA's normalized event shape, signed with `EMAIL_DELIVERY_WEBHOOK_SECRET`:
  `X-Aria-Timestamp` + `X-Aria-Signature`, see DEPLOYMENT.md "Signed webhooks";
  Resend's own Svix signature is not accepted directly), a hard bounce or complaint auto-suppresses
  the address (proven: reactivates an expired suppression, replay-idempotent,
  soft→permanent handled).

## Channels beyond email
- **LinkedIn**: no compliant automated-send API — capture + human-sent draft by
  design; the send endpoint refuses it before any provider call.
