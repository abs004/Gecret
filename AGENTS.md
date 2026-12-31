# Gecret

An anonymous-message inbox PWA. Several "owners" (e.g. a college Instagram
page admin, and the developer for G-Chat feedback) each have their own inbox
and a public link /to/<handle>. Anyone can send an anonymous message with no
login. Built by a student for GEC Palakkad (Kerala). Users are students on
phones, mostly Android, often opening links inside Instagram's in-app browser.
Messages are English, Manglish and Malayalam script.

## Privacy rules (never break these)
1. Never store or log sender identity: no IP, user agent, cookies, sessions
   or device info on public endpoints. No console.log of requests or bodies.
2. Messages are end-to-end encrypted in the sender's browser to the owner's
   public key. The server stores ciphertext only (plus the metadata in rule 4).
   Private keys never leave the owner's device and are never sent to the server.
3. Owner accounts have no email, phone or personal data: a handle and a key
   only. The page admin must stay anonymous, even to the developer.
4. Submissions store only ciphertext, the owner id, a UTC day (YYYY-MM-DD) and
   a server-set created_at sending timestamp (nullable for older rows). The
   sending time is stored and visible only to the inbox owner. Store nothing
   else new about the sender.
5. Push subscriptions are stored, linked to the owner (several devices per
   owner): only the HTTPS push service endpoint and the browser-generated
   encryption keys (p256dh, auth). No sender data, message text or notification
   history. Any push notification says only "New anonymous message" and opens
   /inbox. Subscriptions are removed on logout/unsubscribe, key reset, owner
   removal and on push-service 404/410.
6. Retention: submissions older than 30 days are deleted.
7. No third-party scripts, fonts or analytics except Cloudflare Turnstile.
   Strict CSP. Referrer-Policy: no-referrer.
8. Use WebCrypto only. Never invent crypto. Never log or print secrets.

## Privacy limits (state honestly in docs and UI)
- End-to-end encryption protects message text from the server, but the person or
  account that controls the deployed Worker/site code could serve code that
  captures plaintext or keys before encryption. The code is only as trustworthy
  as whoever deploys and maintains it.
- The server stores ciphertext, owner id, UTC day and server-set sending time;
  owner accounts store handle, display name, optional blurb, public key, login
  key hash and push subscriptions (endpoint + p256dh/auth). Invite codes are
  stored only as SHA-256 hashes. HMAC rate-limit buckets are stored and expire
  with their windows.
- Cloudflare and push services (Google/Mozilla/Apple/Microsoft) see connection
  or delivery metadata as network providers; the app itself does not log
  requests or store raw IPs, and observability is disabled.
- Deleting a message, resetting keys or removing an owner deletes live rows,
  but deleted rows may persist in D1 backups / point-in-time recovery until
  those backups expire. Deletion cannot be guaranteed across backups.
- Anyone with access to an unlocked owner device, the IndexedDB session or the
  recovery code can read the inbox.

## Stack and constraints
- React + Vite frontend served as static assets by a single Cloudflare Worker,
  which also serves the /api routes and runs a daily cron trigger for cleanup.
  Cloudflare D1 (SQLite) and Turnstile. Free tiers only, free *.workers.dev
  address, no custom domain.
- Worker name: gecret. Account subdomain: gecapps
  (live URL: gecret.gecapps.workers.dev).
- D1 database already created: name gecret-db, id
  206f88da-992d-42f4-9922-00d1fb8b1a1e. Use the binding name DB.
- Turnstile widget already created. Secrets (TURNSTILE_SECRET,
  RATE_LIMIT_SECRET, VAPID_PRIVATE_KEY) are set with wrangler, never committed.
  The public VAPID key (VITE_VAPID_PUBLIC_KEY) lives in `.env.production`;
  `npm run vapid:keys` generates a local key pair.
- Disable request logging: observability.enabled = false.
- Keep dependencies and bundle size small; justify any new dependency.
- Style: G-Chat theme (dark, mobile-first).

## Decided
- No categories. No profanity filter (owners review everything by hand).
- Owners are invite-only; no public signup.
- Owner login is a key, plus a recovery code shown once at setup.
- The sent screen links to G-Chat with ?ref=gecret as a subtle, low-contrast text link (not a button).

## Roadmap
1. Sending side (public form, crypto, submit endpoint, rate limits) — done
2. Owner side (invites, setup, login, inbox with decryption, recovery, key reset,
   copy link, message delete) — done
3. PWA install/offline shell, daily cleanup, story-card export (transparent PNG,
   local background photo, six themes, split parts), web push alerts — done

All planned product roadmap items are built. Launch readiness now means
deployment, real secrets in Wrangler, applying remote D1 migrations, checking
the production `.env.production` values (including the VAPID key pair), and
documenting the privacy limits above honestly. The temporary `owner:remote`
script was removed; owner removal stays available as `npm run owner:remove`.

## Working agreements
- Run build and tests before saying a task is done, and summarize changes.
- Ask before deviating from these rules or the task.
- Flag anything security-relevant you're unsure about rather than guessing.
- Never commit real secrets. Use env vars and document them in the README.