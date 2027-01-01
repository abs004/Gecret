# Gecret

Gecret is an anonymous-message inbox PWA: owners (for example a college page admin)
share a public link `/to/<handle>`, anyone can send a message without an account, and
only the owner can read it. Messages are encrypted end to end in the sender's browser
to the owner's public key. Built for students in GEC Palakkad (Kerala) on Android
phones, often inside Instagram's in-app browser; messages are English, Manglish or
Malayalam script.

Everything runs on free Cloudflare tiers: one Worker serves the Vite + React build and
the `/api/*` routes, uses D1 (SQLite) and Turnstile, and runs a daily cleanup cron. The
live Worker name is `gecret` (URL: <https://gecret.gecapps.workers.dev>).

## Screenshots

Add real captures before publishing the repo; the files below are placeholders that
should be replaced with current production images (portrait phone viewport).

| Screen | Placeholder | What it shows |
| --- | --- | --- |
| Send page | `docs/screenshots/send.png` | `/to/<handle>` message form, Turnstile widget and privacy note |
| Sent screen | `docs/screenshots/sent.png` | Confirmation that the message is in the inbox, with the subtle G-Chat link |
| Owner inbox | `docs/screenshots/inbox.png` | Decrypted message cards, sending time, Share as story and Refresh/settings controls |
| Story export | `docs/screenshots/story.png` | Story card preview with theme swatches, optional photo and split/download controls |
| Setup / recovery | `docs/screenshots/recovery.png` | One-time recovery-code screen with the saved-confirmation checkbox |

## Features

- **Public send page** at `/to/<handle>`: 1000-character message box (2046-byte
  plaintext limit), Turnstile verification, client-side encryption, offline/network
  error handling and a sent screen linking to G-Chat with `?ref=gecret` as a subtle
  text link. No accounts, cookies or sender identity.
- **Invite-only owner accounts**: one-time `/setup#<code>` invite links, browser-
  generated ECDH P-256 keys and login key, one-time human-readable `gr1` recovery code,
  `/recover` on a new device, and destructive key reset from the inbox.
- **Owner inbox** at `/inbox`: decrypts messages locally, shows the server-set sending
  time in local time (legacy rows show date only), supports paging/refresh, delete with
  confirmation, copy send link, log out, and a settings menu. Mobile stays the existing
  single column; from 900px the inbox uses one centred ~680px column (max-width 728px
  including page padding) with even 16px spacing between content-sized cards in
  newest-first order. Header, refresh, settings and **Copy my link** align to the same
  column. Cards have comfortable padding, readable line lengths, slightly larger text
  for short messages (up to 120 characters), and date plus actions stay on one tidy
  footer row; long messages wrap without stretching the column. The story/share dialog
  becomes two panes on desktop (preview beside controls) inside the window height with
  internal scrolling. Controls keep colour accents, hover and visible keyboard focus
  states, and dialogs close with Escape.
- **Story-card export**: renders a transparent PNG message box locally (or 1080×1920
  with an optional local background photo), eight colour themes, NGL-style header on
  part 1, grapheme-safe wrapping, optional splitting for long messages, share sheet or
  PNG download, and long-press saving in in-app browsers. Nothing is uploaded.
- **PWA install and offline shell**: the inbox is installable (standalone, `/inbox`),
  has a hand-written service worker scoped to `/inbox`, an offline fallback page,
  waiting-worker "Update available" flow, and install guidance for iOS and in-app
  browsers.
- **Web Push notifications**: optional per-device subscriptions; notifications always
  say only "New anonymous message" and open `/inbox`.
- **Animated background**: a lazy-loaded WebGL slat background on capable/fine-pointer
  devices, with a static dark gradient always underneath as fallback.
- **Daily cleanup cron** and **HMAC-only rate limiting**.

## Privacy and security model

### What is protected

- **Message text is end-to-end encrypted in the sender's browser** using WebCrypto
  (ECDH P-256 → HKDF-SHA256 → AES-GCM-256, padded to fixed size buckets). The server
  only ever receives the ciphertext envelope: `ephemeral_pub`, `iv` and `ciphertext`.
- **The owner's private key never leaves their device.** It is stored in IndexedDB as
  a non-extractable `CryptoKey`; only the public key and a SHA-256 hash of the login
  key are sent to the server during setup or reset. The `gr1` recovery code is shown
  once and never sent to the server.
- **No sender identity is stored or logged by the app.** Submissions have no IP, user
  agent, cookie, session or device columns. `POST /api/submit` reads `CF-Connecting-IP`
  only to compute an HMAC rate-limit bucket with `RATE_LIMIT_SECRET` (the raw IP is
  never stored, logged, returned or sent to Turnstile); the browser sends
  `credentials: "omit"`. `observability.enabled` is `false` and the Worker makes no
  `console.*` calls.
- **Owner auth stays out of URLs.** `/api/inbox`, `/api/inbox/reset` and `/api/push/*`
  use `Authorization: Gecret <handle>:<loginKey>`. Login keys are hashed and compared
  in constant time; unknown handles, wrong keys, malformed headers and revoked owners
  return the same `401`. Failed logins are rate limited via HMAC buckets.
- **Invites store only a SHA-256 hash** of the one-time code; the code lives in the URL
  fragment (`/setup#<code>`), which browsers do not send to the server. Unused invites
  expire after 7 days. Invite consumption and owner creation are atomic.
- **Strict headers and CSP** in `public/_headers` and Worker API responses: self-hosted
  scripts/styles/fonts only, Turnstile as the sole third-party origin, `Referrer-Policy:
  no-referrer`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, HSTS, and a
  restrictive `Permissions-Policy`. No analytics or third-party fonts.
- **The service worker** never caches API responses, authorized requests, `/setup`
  pages, Turnstile or non-GET requests.

### What the server stores

- **Submissions**: ciphertext envelope, owner id, UTC day (`YYYY-MM-DD`) and a
  server-set `created_at` sending timestamp (nullable for older rows). The sending
  time is shown only in the owner's inbox; senders cannot supply or change it.
- **Owners**: handle, display name, optional blurb, public key, SHA-256 login-key hash,
  reset/created metadata in the schema. No email, phone or personal account data.
- **Invites**: SHA-256 hash of the code, created/used timestamps (expires after 7 days).
- **Push subscriptions**: owner id, HTTPS push-service endpoint, browser-generated
  `p256dh`/`auth` keys. Several devices per owner are allowed. Notifications contain
  only the fixed title "New anonymous message" — no message text, sender data or time.
- **Rate limits**: HMAC-SHA256 bucket keys and counters, expiring with their daily or
  hourly windows; no raw IPs or handles.

### Honest limits (important)

- **Whoever controls the site controls the code the browser runs.** End-to-end
  encryption keeps message text from the database and the Worker, but the person or
  account that deploys and maintains Gecret (or compromises that Cloudflare account)
  could serve modified JavaScript that captures plaintext or keys before encryption.
  Trust in Gecret depends on trusting the operator and the deployed code.
- **Cloudflare and push services see infrastructure metadata.** Cloudflare terminates
  connections and can see sender/visitor IP addresses and request metadata at the edge;
  the app does not log or store them, but Cloudflare's own platform retention and
  policies apply. Push services (Google/Mozilla/Apple/Microsoft) receive the delivery
  request and subscription endpoint data; they never receive message text.
- **Deletion is not instantaneous across backups.** Deleting a message, resetting keys
  or removing an owner deletes rows from the live D1 database (and reset/removal clear
  the owner's subscriptions), but deleted rows can persist in D1 backups or
  point-in-time recovery until those backups expire. Do not promise that deleted
  messages are gone everywhere immediately.
- **Owner device security matters.** Anyone with access to an unlocked owner device,
  the stored IndexedDB session, or the `gr1` recovery code can read the inbox. Logging
  out clears IndexedDB and removes the local push subscription, but browser/OS copies
  are outside Gecret's control.
- **The recovery code is shown once.** If both the device session and the recovery code
  are lost, the inbox cannot be recovered. The owner can reset keys only while logged
  in; resetting deletes the old messages and invalidates the old recovery code.
- **Three third-party boundaries remain**: Cloudflare Turnstile on every send page,
  Cloudflare's platform (Workers/D1), and the browser's push service when notifications
  are enabled. No other third parties are contacted.

## Stack and architecture

- **Frontend**: React + Vite, mobile-first dark G-Chat theme. The public send page is
  in the main bundle; `/setup`, `/recover` and `/inbox` are lazy-loaded chunks.
- **Backend**: a single Cloudflare Worker (`worker/index.js`):
  - serves static assets from `dist/` with SPA fallback; `run_worker_first` is
    `["/api/*", "/__scheduled"]`, so static pages are served without invoking the
    Worker;
  - handles `GET /api/owner/:handle`, `POST /api/submit`, `POST /api/setup`,
    `GET /api/inbox`, `DELETE /api/inbox/:id`, `POST /api/inbox/reset`,
    `POST /api/push/subscribe`, `POST /api/push/unsubscribe`;
  - runs `scheduled()` on cron `30 21 * * *` (21:30 UTC = 03:00 IST);
  - attaches no-store security headers to API responses.
- **Storage**: Cloudflare D1 database `gecret-db`, binding `DB`, schema in `migrations/`.
- **Crypto**: WebCrypto only — ECDH P-256, HKDF-SHA256, AES-GCM-256 for message
  encryption; the same primitives implement Web Push `aes128gcm` + VAPID ES256 in the
  Worker with no crypto dependencies.
- **Dependencies**: only `react`, `react-dom` and `ogl` (animated background), plus Vite,
  Wrangler and the React Vite plugin as dev dependencies. Fonts, icons and the service
  worker are self-hosted/hand-written.

## Encryption format (v1)

Sender side (`src/lib/crypto.js`), inverse in the inbox:

```
ephemeral_pub : base64 of the ephemeral public key, raw uncompressed P-256 point
                (65 bytes, starts with 0x04)
iv            : base64 of a random 12-byte AES-GCM nonce
ciphertext    : base64 of AES-GCM output; decoded length = bucket + 16 (GCM tag)
```

1. Generate a fresh ephemeral ECDH P-256 keypair for every message.
2. `shared = ECDH(ephemeral private, owner public)` (256 bits).
3. `aesKey = HKDF-SHA256(ikm = shared, salt = ephemeral_pub raw bytes,
   info = "gecret:v1", length = 32 bytes)`.
4. Pad plaintext as `uint16_be(utf8 byte length) || UTF-8 plaintext || zero bytes` to
   the smallest bucket in **256 / 512 / 1024 / 2048 bytes**, so ciphertext length
   reveals only the bucket.
5. Encrypt with AES-GCM-256, 12-byte random IV, 128-bit tag, no AAD.
6. Send `{ ephemeral_pub, iv, ciphertext }`; the Worker validates strict canonical
   base64 and lengths.

Decryption uses the owner's non-extractable private key: ECDH → HKDF → AES-GCM decrypt →
read the 2-byte length → UTF-8 decode. Wrong keys or tampering fail the GCM tag. The
plaintext byte limit is 2046 bytes (2-byte header + 2048 bucket); the UI allows up to
1000 characters and warns when Malayalam/emoji bytes exceed the limit.

The `gr1` recovery code is `gr1.<base64url(32-byte private scalar d || 32-byte login
key)>`, about 90 characters, shown once at setup/reset. On `/recover`, the browser
rebuilds the keypair, checks it against the owner's public key, verifies the login key
against `/api/inbox`, and stores a non-extractable key in IndexedDB.

## Project layout

```
wrangler.jsonc                 Worker config: assets, D1, cron, observability off
migrations/0001_init.sql       owners, invites, submissions, rate_limits
migrations/0002_submission_created_at.sql  nullable server-set submissions.created_at
migrations/0003_push_subscriptions.sql     owner-linked Web Push subscriptions
worker/index.js                API routes, Turnstile, rate limits, Web Push, cleanup, headers
scripts/create-invite.mjs      creates a local or remote one-time setup invite (hash only)
scripts/create-dev-owner.mjs   legacy local dev owner helper (prints private key once)
scripts/remove-remote-owner.mjs  removes a remote owner + submissions + push subscriptions
scripts/generate-vapid-keys.mjs  prints a local VAPID key pair, writes nothing
src/lib/crypto.js              encryptFor / decryptWith (WebCrypto only)
src/lib/ownerKey.js            non-extractable PKCS#8 import + key match check
src/lib/recovery.js            key/login generation, gr1 recovery codes, key restore
src/lib/ownerApi.js            Authorization header + new-login-key probe helpers
src/lib/browser.js             in-app browser detection
src/lib/installPrompt.js       early beforeinstallprompt event capture
src/lib/pwa.js                 install guidance, standalone checks, Chrome intent helper
src/lib/push.js                push subscribe/unsubscribe helpers and support checks
src/lib/messageDay.js          local date/time + legacy date-only message labels
src/lib/sendLink.js            builds /to/<handle> links
src/lib/session.js             IndexedDB session storage (private CryptoKey + login key)
src/lib/storyLayout.js         grapheme wrapping, auto-size, box geometry (pure)
src/lib/storyFonts.js          awaits self-hosted Fredoka/Baloo Chettan 2/Poppins loads
src/lib/storyCanvas.js         story canvas renderer and PNG blob export
src/lib/storyPhoto.js          local photo decode/EXIF/downscale/geometry/errors
src/lib/storyDownload.js       split download filenames and sequential helper
src/lib/storyThemes.js         story palettes, contrast tokens, saved theme storage
src/inboxFonts.css             lazy @font-face rules for inbox/story fonts
src/pages/SendPage.jsx         /to/:handle send form + sent screen
src/pages/SetupPage.jsx        /setup invite-only owner setup + recovery confirmation
src/pages/RecoverPage.jsx      /recover new-device recovery
src/pages/InboxPage.jsx        /inbox login, inbox, settings, notifications, story dialog
src/components/RecoveryDetails.jsx  handle + recovery code display/copy block
src/components/StoryCardExport.jsx  story preview, photo controls, themes, split/share
src/components/Turnstile.jsx   explicit Turnstile widget loader
src/components/Shell.jsx       shared page shell/footer
src/components/LiveBackground.jsx / MicroSlats.jsx  animated background (WebGL)
src/config.js                  public build-time config
src/styles.css                 dark, mobile-first G-Chat-style theme
public/_headers                CSP + security headers (+ no-cache for /sw.js)
public/site.webmanifest        PWA manifest (id/start_url /inbox, standalone, icons)
public/sw.js                   hand-written owner-inbox service worker (scope /inbox)
public/offline.html/.css       offline navigation fallback
public/assets/                 favicons, app icons, header logo
public/fonts/                  self-hosted Fredoka, Baloo Chettan 2, Poppins 600 + OFL texts
design/Gecret logo.png         original logo source (not served)
test/                          node:test suites
.env.example                   local Vite build-time config template
.env.production                committed public production build-time config
.dev.vars.example              local Worker secret templates (Turnstile test keys)
```

## Prerequisites

- Node.js **22.12 or newer** (Vite 8 requires 20.19+/22.12+).
- npm.
- Wrangler is pinned to `4.172.0` because newer releases require Node 22.19+. Bump
  the pin and `compatibility_date` together once Node is newer (Wrangler prints the
  newest supported date).

## Setup and environment variables

```sh
npm install
cp .dev.vars.example .dev.vars   # local Worker secrets (Turnstile TEST keys)
cp .env.example .env             # local Vite config (test sitekey, G-Chat URL)
```

On Windows use `copy` instead of `cp`. `.env`, `.dev.vars`, `.wrangler/`, `dist/` and
`node_modules/` are gitignored. `.env.production` is committed and contains **public**
values only.

| Name | Kind | Where it lives | Purpose |
| --- | --- | --- | --- |
| `VITE_TURNSTILE_SITEKEY` | public build-time | `.env` locally; `.env.production` for builds | Turnstile widget sitekey in the bundle |
| `VITE_GCHAT_URL` | public build-time | `.env` locally; `.env.production` for builds | G-Chat link target on the sent screen (`?ref=gecret` appended) |
| `VITE_VAPID_PUBLIC_KEY` | public build-time | `.env` locally; `.env.production` for builds | VAPID public key for browser push subscriptions; empty hides notifications |
| `TURNSTILE_SECRET` | Worker secret | `.dev.vars` locally; `wrangler secret put` in production | Server-side Turnstile verification |
| `RATE_LIMIT_SECRET` | Worker secret | `.dev.vars` locally; `wrangler secret put` in production | HMAC key for rate-limit buckets |
| `VAPID_PRIVATE_KEY` | Worker secret | `.dev.vars` locally; `wrangler secret put` in production | P-256 JWK JSON private key for signing VAPID tokens |

- `VITE_*` values end up in the JS bundle and are public. Never put secrets in them.
- `npm run build` loads `.env.production` (committed public values). Local dev uses
  `.env` with Cloudflare's official Turnstile test sitekey/secret; `npm run dev` builds
  with `vite build --mode development` so `.env` is loaded instead of `.env.production`.
- Generate VAPID keys with `npm run vapid:keys` (printed once, nothing written to
  disk): put the private JWK in `.dev.vars`/`wrangler secret put VAPID_PRIVATE_KEY`
  and the public value in `.env`/`.env.production` as `VITE_VAPID_PUBLIC_KEY`.
- Generate a production `RATE_LIMIT_SECRET` with a 32-byte random value, e.g.
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- If `VITE_TURNSTILE_SITEKEY` is missing at build time the send page shows "This page
  isn't ready yet." The test sitekey in production would make real sends fail visibly
  ("Verification didn't go through"), not weaken security.

## Run locally

```sh
npm run db:migrate:local
npm run invite:dev
npm run dev
```

- `npm run db:migrate:local` applies `migrations/` to the local D1 database in
  `.wrangler/state/`.
- `npm run invite:dev` inserts a one-time invite hash into **local** D1 and prints a
  `http://localhost:8787/setup#<code>` link once. Open it after starting `npm run dev`
  to create an owner through the real `/setup` flow (generate keys, save the recovery
  code, create the inbox). Invites expire after 7 days if unused; run `invite:dev`
  again for another.
- `npm run dev` builds the frontend for local dev (`vite build --mode development`)
  and starts Wrangler on <http://localhost:8787>. Visit:
  - `http://localhost:8787/to/alice` — send page;
  - `http://localhost:8787/setup#<code>` — owner setup;
  - `http://localhost:8787/inbox` — owner login/inbox;
  - `http://localhost:8787/recover` — restore on a new device.
- Legacy helper (prefer invite + setup): `npm run owner:dev -- <handle> "<display
  name>" ["blurb"]` creates a local owner directly and prints its PKCS#8 private key
  and login key once for `/inbox` testing.

Local notes:

- `.env.example` uses Cloudflare's official **Turnstile test keys**: the sitekey
  always passes without interaction and the test secret accepts dummy tokens. Other
  test combinations (forced interactive, always-fail, spent token) are listed at
  <https://developers.cloudflare.com/turnstile/troubleshooting/testing/>.
- To wipe local data, stop Wrangler and delete `.wrangler/state/`, then migrate again.
- Optional HMR: run `npm run dev` (or `wrangler dev`) on port 8787 and `npm run dev:web`
  in another terminal; Vite serves <http://localhost:5173> and proxies `/api` to 8787.
  `public/_headers` is applied by Workers static assets, not the Vite dev server, so
  check security headers with `npm run dev`.

Quick checks:

```sh
curl -i http://localhost:8787/api/owner/alice
curl -i http://localhost:8787/api/owner/nobody
curl -i http://localhost:8787/api/inbox
curl -i http://localhost:8787/to/alice
```

`/to/alice` should include the CSP and `Referrer-Policy: no-referrer`; API responses
include their own security headers and `Cache-Control: no-store`.

### Testing the cron locally

Build for local dev first (`npx vite build --mode development`), then:

```sh
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=30+21+*+*+*"
```

The response is `Ran scheduled event`. This runs the cleanup once: submissions older
than 30 days, expired rate-limit buckets, unused invites older than 7 days, and push
subscriptions whose owner no longer exists.

## Owners: invites, setup, recovery, reset and removal

### Inviting an owner

Owners are invite-only; there is no public signup.

```sh
npm run invite:dev      # local D1, prints http://localhost:8787/setup#<code>
npm run invite:remote   # remote D1, asks for explicit y confirmation first
```

The script stores only the SHA-256 hash of a random 32-byte invite code, expires it
after 7 days if unused, and prints the `/setup#<code>` link **once**. Share it
privately with the new owner. `invite:remote` targets remote `gecret-db` via
`wrangler d1 execute --remote` and prints `https://gecret.gecapps.workers.dev/setup#<code>`.

### Setup (`/setup#<code>`)

The page reads the code from the URL fragment and removes it from the address bar. If
it detects an in-app browser (Instagram, Facebook, WhatsApp, etc.), it advises opening
in Chrome and offers a copy button for the setup link because in-app storage may not
carry over. The owner picks a handle, display name and optional blurb; the browser
generates the ECDH keypair, 32-byte login key and `gr1` recovery code. Only the invite
code, handle/profile, public key and login-key hash are sent to `POST /api/setup`.
The recovery code is shown once with the handle and must be confirmed saved before
the inbox is created. If the handle is taken, the same keys stay on screen to retry
with another handle. On an ambiguous response the page probes the new login key before
retrying and never silently regenerates keys.

### Recovery (`/recover`)

The owner enters their handle and recovery code. The code stays in the browser (never
sent to the server); the browser rebuilds the non-extractable key, checks it against
the owner's public key, verifies the login key against `/api/inbox`, saves the session
in IndexedDB and opens `/inbox`. The login screen also notes that an installed PWA may
not share the browser's saved login (especially on iOS), so keep the recovery code
handy and use **Recover access**.

### Reset keys (inbox settings)

**Reset my keys** is destructive: after a warning that all existing messages become
unreadable and are deleted, the browser generates a new keypair, login key and recovery
code. `POST /api/inbox/reset` atomically replaces the public key and login-key hash
and deletes all of that owner's submissions and push subscriptions in one D1 batch.
This device's local push subscription is removed and notifications are turned off.
Old login keys and recovery codes stop working immediately; other devices holding the
old login key get `401`, clear their session/local push subscription and are sent to
`/recover`. Ambiguous reset responses are probed with the new login key before retry.

### Removing an owner

```sh
npm run owner:remove -- alice
```

`owner:remove` asks for an explicit `y` confirmation, then deletes that owner, **all of
its submissions** and its push subscriptions from the **remote** `gecret-db` D1 database
via Wrangler. It cannot be undone; expired rate-limit buckets for the owner expire on
their own windows. If the remote database is not migrated yet the script tells you to
run `npm run db:migrate:remote`.

## Inbox, sharing and story export

### Sharing the send link

At the top of `/inbox`, **Copy my link** copies `<current origin>/to/<handle>` and
shows **Copied!** for two seconds. If clipboard access fails, the same link appears in
a read-only selectable field for manual copying.

### Message cards and settings

Message cards use soft mint/sky/violet/amber accents, 18px self-hosted **Fredoka 400**
for English/Manglish with **Baloo Chettan 2 400** for Malayalam and system emoji,
`overflow-wrap: anywhere`, preserved line breaks, subtle entrance animation (disabled
under reduced motion), and the server-set sending time in local time (legacy rows show
date only). **Share as story** is the primary 44px action; **Delete** is a quieter 44px
action with in-page confirmation. A 44px **Refresh** icon button sits left of the
settings gear, reloads the newest page, spins while loading, ignores repeat taps and
keeps current messages if refresh fails.

The settings gear opens a menu with **Install app** (when available), **Enable
notifications** toggle and privacy note, **Log out**, and **Reset my keys**. The menu
closes on outside tap, `Escape` or choice, supports arrow/Home/End keys, keeps 44px
touch targets, and explains unavailable notification states (unsupported/in-app,
blocked permission, missing config, iOS install requirement). Logging out confirms
in-page, removes this device's push subscription and clears IndexedDB.

### Story-card export

**Share as story** lazy-loads `src/components/StoryCardExport.jsx` (separate chunk)
and works entirely in the owner's browser:

- Draws only the rounded message box as a transparent PNG on `<canvas>`; no full-screen
  background, footer, send link or reply field by default.
- **Optional background photo**: exports become `1080×1920` PNGs with the photo
  cover-cropped, a dim overlay (default 25%, slider 0–60%), drag-to-reposition, zoom
  (100–300%) and message-box size (75–115%) inside a safe area that keeps 250px clear
  top and bottom. **Remove photo** returns to the transparent box export. Photos are
  decoded locally with EXIF orientation, downscaled to at most 2048px longest edge,
  files over 50 MB are rejected, unreadable formats show a clear error, and the photo
  is held only in memory — never uploaded, logged or persisted.
- **Header and themes**: every card and split part 1 has the NGL-style title **“Send me
  anonymous messages”** in self-hosted **Poppins 600** (40px), always on a single
  centred line in the coloured header band with even 56px padding (no story-card logo).
  The card is first widened to a minimum width that fits the full title; only when the
  available width bound (for example the photo safe area) still cannot fit it is the
  title font reduced until the line fits, never wrapped, clipped or squashed. Later
  split parts show only the message and a bottom page marker. Eight labelled swatches
  choose **Dark** (default), **Light**, **Mint**, **Violet**, **Sunset**, **Ocean**,
  **Rose** (deep pink header, soft pink message area) or **Gold** (amber header, warm
  cream message area); each has matching header/message gradients, clipped rounded
  corners, separate contrast-checked title, message and page-number colours, and
  wraps as a neat 4-column grid on a 320px screen (one row of 8 when wide). The chosen
  theme is remembered in `localStorage` (`gecret.storyTheme`) with silent fallback and
  applies to single cards, split parts, background-photo exports, sharing and
  downloads.
- **Text and sizing**: message text is centre-aligned horizontally on every line,
  including wrapped lines, paragraphs, emoji and Malayalam, while preserving hard line
  breaks and blank lines. Short messages stay vertically balanced in the message area
  with equal spacing above and below the text block. Width is sized from content and
  widened to the single-line title minimum, from a 480px base up to 1080px, with even
  56px padding; height follows wrapped text and is capped at 9:16 (1920px at 1080px
  wide). Wrapping uses
  `Intl.Segmenter` grapheme clusters (emoji ZWJ, flags, Malayalam conjuncts, Manglish),
  with a 1.5 line-height ratio. Messages of 280+ graphemes can optionally **Split into
  multiple images** (off by default), preferring paragraph/sentence/line/word
  boundaries; all parts share the same title-driven width, style and font (and the
  same bounds with the background-photo option), part 1 has the single-line header,
  each has a page marker, and no text is lost or repeated.
- **Fonts**: self-hosted Fredoka, Baloo Chettan 2 and Poppins 600 woff2 subsets with
  OFL texts in `public/fonts/`, under the existing `font-src 'self'`. `loadStoryFonts()`
  awaits all three `document.fonts.load` calls before measuring/drawing; on missing or
  stalled fonts it falls back to system fonts at weight 400 (no synthetic bold).
- **Preview/share/download**: preview appears on a checkerboard first; Share uses
  `navigator.share` with PNG files when supported, otherwise offers PNG download. In
  in-app browsers without file sharing, a long-press-to-save instruction is shown.
  Split parts can download individually or via **Download all** (sequential ~500ms
  apart, with progress and cancellation); Share all uses multi-file share when
  supported. Preview object URLs are revoked on replace/close.
- **Privacy**: no message or photo bytes are sent to the Worker or any server; only
  the local self-hosted font files are loaded (the app's own header logo and PWA icons
  are unchanged and are not drawn on story cards).

## PWA install and offline shell

The inbox is installable from `public/site.webmanifest` (`id` and `start_url` `/inbox`,
`display: standalone`, `#090b0f` theme/background, 192/512 PNGs plus a maskable 512
icon). Send pages never register the service worker or show install UI, and nothing
prompts on page load.

`public/sw.js` (no dependencies) is registered only from `InboxPage.jsx` in production
with `scope: "/inbox"` and `updateViaCache: "none"`. It pre-caches the app shell,
offline pages, manifest, fonts and icons; runtime-caches hashed `/assets/` chunks
cache-first; never caches or intercepts `/api`, `Authorization` requests, `/setup`,
Turnstile/cross-origin, non-GET or range requests; handles `/inbox` navigations
network-first and serves `/offline.html` ("Messages need a connection") when offline
or on 502/503/504. It does not auto `skipWaiting()`: a fixed **Update available** bar
with **Update now** sends `SKIP_WAITING`, cleans old caches on activation and reloads
on `controllerchange`; it also checks for updates when the app becomes visible. Push
and `notificationclick` handlers show only the fixed title "New anonymous message" and
open/focus `/inbox`. Bump `CACHE_NAME` when changing precached shell/font/icon files.

**Install app** captures `beforeinstallprompt` early in `src/main.jsx` and stores it in
`src/lib/installPrompt.js`. On `/inbox` it appears at the top when available (and in the
settings menu); tapping opens the native prompt directly. Otherwise it shows
**Add to Home Screen** steps on iOS, **Open in Chrome/Safari** guidance in in-app
browsers (with an Android Chrome intent link), or generic browser-menu steps. The UI
hides once installed/standalone and never appears on sender pages.

## Web Push notifications

Owners optionally enable notifications from the inbox settings menu (**Enable
notifications**). Permission is requested only on that tap, never on page load. The
browser subscription (endpoint + `p256dh`/`auth`) posts to authenticated
`POST /api/push/subscribe`; multiple devices per owner are supported. Turning it off
calls `POST /api/push/unsubscribe` and removes the browser subscription.

On each stored message, the Worker sends a standard Web Push (RFC 8030/8291/8292) using
WebCrypto only: VAPID ES256 JWT signed with `VAPID_PRIVATE_KEY`, plus a fresh ephemeral
ECDH P-256 + HKDF-SHA256 + AES-GCM `aes128gcm` record per subscription. The payload is
only `{"title":"New anonymous message"}`, and the service worker ignores payload
content anyway. Delivery runs via `ctx.waitUntil` after insert with no throttling or
batching; push failures never fail or delay the `201`, and subscriptions returning
HTTP 404/410 are deleted. Endpoints must be HTTPS on known push hosts (FCM, Mozilla,
Apple, Windows WNS) with no credentials, non-default port or fragment, max 2048 chars.

Subscriptions are deleted on logout/unsubscribe (local + server), key reset (all of the
owner's subscriptions), owner removal, and by the daily cron for orphaned rows. A 401
from inbox requests clears the local subscription and sends the owner to `/recover`.

## Animated background

`src/components/LiveBackground.jsx` is mounted once in `src/main.jsx` behind the app
as a fixed, pointer-events-none layer. It shows a static CSS dark gradient always, and
lazy-loads the React Bits `MicroSlats` WebGL component (`ogl`) after first paint
(`requestIdleCallback` with `setTimeout` fallback), fading in over 600ms with no
network requests or CSP changes. It is not mounted when `prefers-reduced-motion:
reduce`, `navigator.connection.saveData`, WebGL2 is unavailable, or
`navigator.hardwareConcurrency <= 2`. On touch/coarse-pointer devices it pauses after
the 1.2s intro; on fine-pointer devices it keeps animating; it pauses when the
document is hidden and still reacts to pointer/touch input. Colours derive from
`--accent`/`--bg`. Set `BACKGROUND_ENABLED = false` in `LiveBackground.jsx` and rebuild
to turn it off.

## Migrations

Schema changes live in `migrations/` as numbered `.sql` files. Never edit an applied
migration; add a new numbered file.

```sh
npm run db:migrate:local     # local D1 in .wrangler/state
npm run db:migrate:remote    # remote gecret-db (requires wrangler login)
```

List applied migrations with `npx wrangler d1 migrations list gecret-db --local` or
`--remote`. Existing migrations: `0001_init.sql` (owners, invites, submissions,
rate_limits), `0002_submission_created_at.sql` (nullable `submissions.created_at`) and
`0003_push_subscriptions.sql` (owner-linked push subscriptions).

## Deploying (not yet performed from this workspace)

Deployment is deliberately not run here and touches no remote database or secrets.
After `wrangler login`, with the Cloudflare account/Worker/D1 already configured:

```sh
npm ci
npm run db:migrate:remote
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put RATE_LIMIT_SECRET
npx wrangler secret put VAPID_PRIVATE_KEY   # from `npm run vapid:keys`
# Confirm VITE_VAPID_PUBLIC_KEY in .env.production matches that private key pair
npm run build
npx wrangler deploy
```

Checklist before going live:

- `wrangler.jsonc` points at Worker `gecret`, D1 `gecret-db` and cron `30 21 * * *`,
  with observability disabled.
- Real production secrets are set with `wrangler secret put` (never committed); the
  Turnstile sitekey in `.env.production` matches the production widget/secret.
- Remote migrations are applied before the first invite/send.
- Create the first production owner with `npm run invite:remote` and send the link
  privately.
- Verify CSP/security headers on `/to/<handle>` and API responses after deploy.

## API

All API responses are JSON with `Cache-Control: no-store` and security headers. Request
bodies are capped at **4096 bytes** (streamed/counted; `Content-Length` is not trusted).
Non-matching methods return `405`.

### `GET /api/owner/:handle`

- `200 { "display_name": "...", "blurb": "...", "public_key": "<base64 raw P-256>" }`
- `404 { "error": "not_found" }` for unknown/revoked owners or invalid handles.

### `POST /api/setup`

Creates an owner from a one-time invite:

```json
{
  "invite_code": "<base64url code from the /setup# fragment>",
  "handle": "alice",
  "display_name": "Alice",
  "blurb": "Ask me anything",
  "public_key": "<base64 raw P-256 public key, 65 bytes starting 0x04>",
  "login_key_hash": "<lowercase hex SHA-256 of the login key>"
}
```

- Validates handle, display name (1–60 chars), blurb (0–200 chars, no control chars),
  a real P-256 public key and a 64-char lowercase hash. Private key and recovery code
  are never accepted.
- `201 {"ok":true}` consumes the invite and inserts the owner in one atomic D1 batch;
  only one concurrent request can use an invite.
- `400 invalid_request`, `409 handle_taken` (invite stays unused so the same keys can
  retry with another handle), `410 invite_invalid` (unknown, used or older than 7
  days), `413 payload_too_large`, `500 server_error`.

### `GET /api/inbox`

- Auth: `Authorization: Gecret <handle>:<loginKey>` (never in the URL). The login key
  is SHA-256 hashed and compared in constant time. Missing/malformed headers, unknown
  handles, wrong keys and revoked owners all return `401 {"error":"unauthorized"}`.
- Query: `limit` (default 20, max 50) and `cursor` (previous `next_cursor`; omit for
  first page).
- `200 { "messages": [{ "id", "ephemeral_pub", "iv", "ciphertext", "day",
  "created_at" }], "next_cursor": "..." | null }`. `created_at` is the server-set UTC
  ISO timestamp (nullable for legacy rows). Newest first using
  `COALESCE(created_at, day || 'T00:00:00.000Z') DESC, id DESC`; cursors encode the sort
  key + id and support legacy day-only cursors.
- Errors: `400 invalid_request`, `401 unauthorized`, `429 rate_limited` (failed-login
  limit with `Retry-After`), `500 server_error` (missing `RATE_LIMIT_SECRET`).

### `DELETE /api/inbox/:id`

- Same auth and errors as `GET /api/inbox`.
- Deletes only when `id` belongs to the authenticated owner (`WHERE id = ? AND
  owner_id = ?`): `200 {"ok":true}`, or `404 {"error":"not_found"}` for invalid,
  missing or another owner's id.

### `POST /api/inbox/reset`

- Same auth and errors as `GET /api/inbox`.
- Body: `{ "public_key": "<base64 raw P-256>", "login_key_hash": "<64 hex>" }`.
- One D1 batch atomically updates the owner's public key and login-key hash and deletes
  all of that owner's submissions and push subscriptions. `200 {"ok":true}`; `400
  invalid_request`, `401 unauthorized`, `429 rate_limited`, `413 payload_too_large`,
  `500 server_error`. Old login key/recovery code stop working immediately.

### `POST /api/push/subscribe`

- Same auth and errors as `GET /api/inbox`.
- Body: `{ "endpoint": "<https known push service URL>", "keys": { "p256dh":
  "<base64url raw P-256, 65 bytes>", "auth": "<base64url 16-byte secret>" } }`.
- Endpoint must be `https:` on `fcm.googleapis.com`,
  `updates.push.services.mozilla.com`, `web.push.apple.com` or
  `*.notify.windows.com`, with no credentials/non-default port/fragment, max 2048 chars.
  `p256dh` must be an uncompressed P-256 point and `auth` exactly 16 bytes.
- Upserts by endpoint (`owner_id` + keys updated), so multiple devices per owner work
  and re-subscribing is idempotent. `200 {"ok":true}`; `400 invalid_request`, `401
  unauthorized`, `429 rate_limited`, `413 payload_too_large`, `500 server_error`.

### `POST /api/push/unsubscribe`

- Same auth and errors as `GET /api/inbox`.
- Body: `{ "endpoint": "<same HTTPS endpoint>" }`.
- Deletes only a subscription owned by the authenticated owner; `200 {"ok":true}`
  (also when already gone), `400 invalid_request`, `401 unauthorized`, `429
  rate_limited`, `413 payload_too_large`, `500 server_error`.

### `POST /api/submit`

Body:

```json
{
  "handle": "alice",
  "ephemeral_pub": "<base64, 65-byte raw P-256 point starting 0x04>",
  "iv": "<base64, 12 bytes>",
  "ciphertext": "<base64, 256/512/1024/2048 + 16 bytes>",
  "turnstileToken": "<Turnstile token>"
}
```

Order of checks: body size → strict base64/length validation → Turnstile (`siteverify`,
no `remoteip`) → owner exists/not revoked → rate limits → insert. The Worker sets
`created_at` from its own clock and the UTC `day`; neither is accepted from the body.
After insert, `ctx.waitUntil` notifies all subscribed devices with only
`{"title":"New anonymous message"}` and deletes subscriptions answering 404/410;
push failures are isolated. Responses: `201 {"ok":true}`, `400 invalid_request`, `403
turnstile_failed`, `404 not_found`, `413 payload_too_large`, `429 rate_limited`, `500
server_error`.

Rate limits (HMAC-SHA256 hex buckets only, never raw IPs/handles):

- **30 per UTC day** per sender IP + owner:
  `HMAC(RATE_LIMIT_SECRET, "daily:v1\n" + ip + "\n" + ownerId + "\n" + YYYY-MM-DD)`,
  expiring at next UTC midnight.
- **200 per UTC hour per owner** across all senders:
  `HMAC(RATE_LIMIT_SECRET, "hourly:v1\n" + ownerId + "\n" + YYYY-MM-DDTHH)`, expiring
  at the end of that hour.
- **10 failed inbox logins per UTC hour per IP**:
  `HMAC(RATE_LIMIT_SECRET, "login-fail:v1\n" + ip + "\n" + YYYY-MM-DDTHH)`, incremented
  on failed authenticated inbox/push requests; returns `429` with `Retry-After`. Requests
  without an `Authorization` header do not increment it.

Buckets increment atomically with `INSERT ... ON CONFLICT ... RETURNING`. Missing
`RATE_LIMIT_SECRET` or `TURNSTILE_SECRET` fails closed with `500`.

## Cleanup and retention

The daily cron (`30 21 * * *`) deletes:

- `submissions` where `day < current UTC day - 30 days` (retention uses stored UTC day;
  `created_at` is the nullable exact sending time),
- `rate_limits` where `expires_at <= now` (unix seconds),
- `invites` where `used_at IS NULL AND created_at < now - 7 days`,
- `push_subscriptions` whose `owner_id` no longer exists in `owners`.

Deleted rows may remain in D1 backups/point-in-time recovery; see the honest limits
above.

## Tests

```sh
npm test        # node:test, no extra dependencies
npm run build   # Vite production build (loads .env.production)
```

The suites cover: crypto round-trips, wrong-key/tamper/bucket/size limits and
Malayalam/emoji/Manglish (`crypto.test.js`); non-extractable key import and owner
key matching (`owner-key.test.js`); recovery codes, key generation/restoration and
wrong-code rejection (`recovery.test.js`); in-app browser detection (`browser.test.js`);
PWA manifest/offline/CSP/install guidance and service-worker caching/push behavior in
a mock SW scope (`pwa.test.js`); push client support, VAPID parsing, permission only on
toggle, authenticated subscribe/unsubscribe shapes, cleanup and privacy notices
(`push-client.test.js`); Worker push allowlist, payload validation, multi-device owner
isolation, VAPID JWT + `aes128gcm` round trip, non-blocking failures/404/410 cleanup
(`push-worker.test.js`); local date/time and legacy date labels (`message-day.test.js`);
send-link building (`send-link.test.js`); story grapheme wrapping, auto-sizing,
single-line centred Poppins header with title minimum width and shrink fallback,
centred message lines with preserved blank lines, vertical balance, no story-card
logo, theme edge/clipped corners, split/photo width consistency, split
boundaries/parts, Malayalam and 1000-char messages (`story-layout.test.js`); story
font loading/fallbacks and local
OFL assets (`story-fonts.test.js`); split downloads/progress/cancellation
(`story-download.test.js`); background-photo sizing/safe area/EXIF/downscale/errors and
local-only invariants (`story-photo.test.js`); eight story themes (including Rose and
Gold), title/message/page-number contrast, labelled swatches and 320px wrapping,
saved choice and storage fallback (`story-themes.test.js`); single-column desktop inbox
width/spacing, content-height cards, short-message typography, footer row, wrapping,
two-pane share dialog, hover/focus states and Escape dismissal
(`inbox-desktop.test.js`); Worker
base64/envelope/UTC-day/retention
(`worker.test.js`); and inbox auth uniform 401, owner isolation, pagination,
server-set timestamps, migration 0002, failed-login HMAC limiting, setup validation,
atomic invite consumption/expiry/handle rollback and atomic key reset
(`worker-inbox.test.js`).

## Known limitations and launch risks

- **Not deployed from this workspace**: production deploy, real secrets and remote
  migrations are still manual steps above; verify headers, Turnstile and push on the
  live Worker after deploy.
- **Operator trust and backups**: E2EE does not protect against modified site code or
  the operator, and deletions may persist in D1 backups. Both are disclosed in the UI,
  README and `AGENTS.md`.
- **Device/browser storage**: private keys and login sessions live in IndexedDB. iOS
  installed PWAs may not share browser storage; users need their recovery code. In-app
  browsers (Instagram/WhatsApp) may clear or restrict storage, so setup and inbox use
  recommend opening in Chrome/Safari.
- **No account recovery without the recovery code**: losing both the device session
  and the recovery code means the inbox cannot be recovered; only a logged-in owner can
  reset keys (which deletes old messages).
- **Push is best-effort**: delivery depends on browser push services and is not
  throttled/batched; iOS requires installing the PWA to the home screen; failures are
  silent by design and never affect sending.
- **Story export fonts/Photos**: self-hosted woff2 subsets cover Latin and Malayalam;
  unusual scripts fall back to system fonts. Very large/unsupported photos (e.g. HEIC
  on some browsers) show an error. Story export runs locally and needs enough memory
  for canvas/bitmaps.
- **Abuse controls are basic**: Turnstile plus per-IP/owner HMAC rate limits; there is
  no profanity filter or message categories by design, and owners review everything
  manually. Rate limits depend on `RATE_LIMIT_SECRET` and Cloudflare's `CF-Connecting-IP`.
- **No production screenshots committed yet**: replace the placeholder table above
  with real images before publishing.
