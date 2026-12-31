# Gecret

Anonymous-message inbox PWA. This repo implements the **sending side** (roadmap step 1)
— a public send page at `/to/<handle>`, end-to-end encryption in the sender's browser,
a submit API with Turnstile + rate limits, and a daily cleanup cron — **roadmap
step 2**: invite-only owner setup at `/setup`, recovery at `/recover`, and an inbox
with in-browser decryption, key reset and deletion at `/inbox` — and the **story-card
export** part of roadmap step 3: a transparent, variable-size message-box PNG
"Share as story" export (with optional splitting into multiple images for long
messages) rendered entirely on the owner's device.

Web push alerts and PWA install are **not built yet**.

## Architecture

A single Cloudflare Worker named `gecret` (`worker/index.js`):

- **Static assets**: serves the Vite + React build from `dist/` with SPA fallback, so
  `/to/<handle>`, `/setup`, `/recover` and `/inbox` load the app. The owner pages are
  lazy-loaded JS chunks so the public send page stays small. `assets.run_worker_first`
  is `["/api/*"]`, so every non-API request is served by Cloudflare's asset router
  without invoking the Worker.
- **API**: `GET /api/owner/:handle`, `POST /api/submit`, `POST /api/setup`,
  `GET /api/inbox`, `DELETE /api/inbox/:id` and `POST /api/inbox/reset`.
- **Cron**: `30 21 * * *` (21:30 UTC = 03:00 IST) runs `scheduled()`, deleting
  submissions older than 30 days, expired rate-limit buckets and unused invites older
  than 7 days.
- **Storage**: D1 database `gecret-db` (binding `DB`), schema in `migrations/`.
- **Bot protection**: Cloudflare Turnstile.
- `observability.enabled` is `false` and the code never calls `console.*`, so request
  details are not logged.

## Animated background

`src/components/LiveBackground.jsx` is mounted once at the app root (`src/main.jsx`)
and fills a fixed, pointer-events-none layer behind the app. The React Bits
`MicroSlats` component (`src/components/MicroSlats.jsx`, using `ogl`) is lazy-loaded
in its own chunk after first paint (`requestIdleCallback`, with a `setTimeout`
fallback), then fades in over 600 ms. It makes no network requests and needs no CSP
changes.

A static CSS background (dark `--bg` base with a very subtle accent-tinted gradient)
is always rendered underneath and is the permanent fallback. `MicroSlats` is not
mounted at all when:

- `prefers-reduced-motion: reduce` is set,
- `navigator.connection.saveData` is true,
- WebGL2 is unavailable, or
- `navigator.hardwareConcurrency <= 2`.

On touch / coarse-pointer devices it pauses after the 1.2 s intro; on fine-pointer
devices it keeps animating. Pointer/touch input interacts with the slats on all
devices. It also pauses while the document is hidden. Slat colors are derived at
runtime from the `--accent` and `--bg` CSS variables.

To turn the animated background off, set `BACKGROUND_ENABLED = false` in
`src/components/LiveBackground.jsx` and rebuild (`npm run build`); the static
background remains.

## Privacy and security model

- **No sender identity is stored or logged.** `submissions` has no IP, user agent,
  cookie, session or device column. Submissions store only ciphertext, the owner id,
  a UTC day (`YYYY-MM-DD`) and a server-set `created_at` sending timestamp (nullable
  for older rows). The sending time is stored and visible only to the inbox owner;
  the sender cannot supply or change it. Nothing else about the sender is stored.
- **The sender's IP is used once, in memory.** `POST /api/submit` reads
  `CF-Connecting-IP` only to compute
  `HMAC-SHA256(RATE_LIMIT_SECRET, "daily:v1\n" + ip + "\n" + ownerId + "\n" + day)`.
  Only the HMAC output is stored (in `rate_limits.bucket`). The raw IP is never stored,
  logged, returned, or sent to Turnstile (`remoteip` is deliberately omitted).
- **No cookies or auth headers** are read on submit; the browser sends the request
  with `credentials: "omit"`.
- **Owner auth** (`/api/inbox` and `DELETE /api/inbox/:id`) uses
  `Authorization: Gecret <handle>:<loginKey>`, never credentials in the URL. The login
  key is hashed with SHA-256 exactly as the owner scripts do and compared in constant
  time. Unknown handles, wrong keys, bad headers and revoked owners all return the same
  `401 {"error":"unauthorized"}`. Deletes include the authenticated owner id in the
  `DELETE` predicate, so one owner can never read or delete another owner's messages.
- **Failed logins are rate limited** in HMAC buckets: `login-fail:v1\n<ip>\n<YYYY-MM-DDTHH>`
  keyed with `RATE_LIMIT_SECRET`; the raw IP is only an HMAC input and is never stored
  or logged.
- **Owners are invite-only.** Invite links carry the random code in the URL fragment
  (`/setup#<code>`), which browsers never send to the server or include in logs. The
  invites table stores only its SHA-256 hash. `/setup` reads the fragment and removes
  it from the address bar with `history.replaceState`; the Worker accepts the code only
  in the setup POST body. Unused invites expire after 7 days and are deleted by the
  daily cron. Setup consumes the invite and inserts the owner in one atomic D1 batch,
  so concurrent requests can create only one owner; a taken handle returns
  `409 handle_taken` without consuming the invite.
- **Only public material is sent during setup and reset.** The browser generates the
  ECDH keypair and login key locally and sends just `public_key` and `login_key_hash`
  (plus profile fields at setup). The private key and recovery code never leave the
  browser.
- **Client-only recovery code (`gr1`).** The recovery code is
  `gr1.<base64url(private scalar d (32 bytes) || login key raw (32 bytes))>`, about 90
  characters. It is shown once with the handle, and the user must confirm they saved
  both before setup or reset finishes. The server never receives or stores it. On
  `/recover`, the browser fetches the public profile, rebuilds the keypair, checks it
  against the public key and verifies the login key against `/api/inbox`.
- **The private key never leaves the device.** On `/setup`, `/recover` and `/inbox` it
  is imported with WebCrypto as a **non-extractable** `CryptoKey` (`extractable: false`)
  and stored in IndexedDB together with the handle, login key and public profile data.
  The temporary extractable keypair used to build the recovery code is not stored. The
  key is checked against the owner's public key locally by comparing
  `ECDH(ephemeral private, owner public)` with `ECDH(owner private, ephemeral public)`,
  so nothing needs to be exported for login. Logging out clears IndexedDB.
- **Resetting keys is destructive and atomic.** `POST /api/inbox/reset` requires the
  current login key and replaces the owner's public key and login-key hash while
  deleting all of that owner's submissions in one D1 batch. Old login keys and old
  recovery codes stop working immediately. Other devices that still hold the old login
  key get a `401` from `/api/inbox`, clear their stored session and are sent to
  `/recover`.
- **End-to-end encryption in the browser** (`src/lib/crypto.js`): plaintext and keys
  never leave the device. The server only ever sees the ciphertext envelope.
- **Story cards never leave the device to be made.** The inbox message is drawn to an
  off-screen `<canvas>` and exported locally as a transparent PNG (or a set of PNGs
  when split). No message bytes are sent to the Worker or any other server; only the
  same-origin Gecret logo image is loaded for the card.
- **Strict headers**: CSP (only `'self'` + `https://challenges.cloudflare.com` for
  Turnstile, plus `blob:` in `img-src` so the local story-card preview can display
  its object URL), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `Permissions-Policy`. Static
  assets and the SPA shell get them from `public/_headers`; Worker/API responses set
  their own in `worker/index.js`.

## Encryption format (v1)

The owner inbox at `/inbox` implements the inverse with the same parameters.

```
ephemeral_pub : base64 of the ephemeral public key, raw uncompressed P-256 point (65 bytes, starts 0x04)
iv            : base64 of the random 12-byte AES-GCM nonce
ciphertext    : base64 of AES-GCM output; decoded length = bucket + 16 (GCM tag)
```

1. Generate a fresh ephemeral ECDH P-256 keypair for every message.
2. `shared = ECDH(ephemeral private, owner public)` (256 bits).
3. `aesKey = HKDF-SHA256(ikm = shared, salt = ephemeral_pub raw bytes, info = "gecret:v1", 32 bytes)`.
4. Pad the plaintext: `uint16_be(utf8 byte length) || UTF-8 plaintext || zero bytes`,
   to the smallest bucket in **256 / 512 / 1024 / 2048 bytes** that fits.
   Every message in a bucket has the same ciphertext length, hiding the exact length.
5. Encrypt with AES-GCM-256, 12-byte random IV, 128-bit tag, no AAD.
6. Result: `{ ephemeral_pub, iv, ciphertext }`, all base64.

Decryption: ECDH with the owner private key and `ephemeral_pub` → same HKDF → AES-GCM
decrypt → read the 2-byte length → decode UTF-8. A wrong key or any tampering fails
the GCM tag check. The plaintext byte limit is 2046 bytes (2-byte header + 2048
bucket); the UI allows up to 1000 characters and warns when multi-byte text (Malayalam,
emoji) exceeds the byte limit. The dev owner script prints the owner private key as
PKCS#8 base64, which imports directly with
`crypto.subtle.importKey("pkcs8", ..., { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])`.

## Invites, setup, recovery and reset

1. Generate a one-time invite with `npm run invite:remote` (remote D1, asks for `y`
   confirmation) or `npm run invite:dev` (local D1). The script stores only the
   SHA-256 hash of the random code and prints a `/setup#<code>` link once. Unused
   invites expire after 7 days.
2. Open the link on `/setup`. The page reads the code from the URL fragment and
   immediately strips it from the address bar. If it detects a common in-app browser
   (Instagram, Facebook, WhatsApp, etc.), it advises opening the link in Chrome and
   offers a copy button for the setup link, because in-app browser storage may not
   carry over.
3. Choose a handle, display name and optional blurb. The browser generates an ECDH
   P-256 keypair, a 32-byte login key and the `gr1` recovery code. Only the public key
   and SHA-256 login-key hash are sent to `POST /api/setup`.
4. The page shows the handle together with the recovery code and requires the user to
   confirm they saved both before creating the inbox. If the handle is taken, the same
   keys and recovery code stay on screen, the user picks another handle, and is warned
   to update the saved handle. On a lost/ambiguous response, the page probes the new
   login key before retrying and never generates replacement keys automatically.
5. On `/recover`, the user enters the handle and recovery code. The browser rebuilds
   the non-extractable private key locally, checks it against the owner's public key,
   verifies the login key against `/api/inbox`, saves the session in IndexedDB and
   opens `/inbox`.
6. Logged-in owners can use **Reset my keys** in `/inbox`. After a warning that all
   existing messages will become unreadable and be deleted, the browser generates a
   new keypair, login key and recovery code; the user again confirms they saved the new
   recovery details. `POST /api/inbox/reset` atomically replaces the owner's public key
   and login-key hash and deletes all of that owner's submissions. Lost responses are
   handled the same way: the new login key is checked before any retry, and the new
   recovery code stays on screen until success is confirmed.

## Sharing your send link

At the top of `/inbox`, **Copy my link** copies `<current origin>/to/<handle>` so owners
can share their public send page. It shows **Copied!** for two seconds. If the Clipboard
API is unavailable or copying fails, the same link is shown in a read-only selectable
text field that selects its contents on focus or tap for manual copying.

## Inbox message cards

Message cards in `/inbox` rotate through soft mint, sky, violet and amber gradient
accents. The message text is the main focus at 18px, and Malayalam/emoji text wraps
with `overflow-wrap: anywhere` and preserved line breaks. Cards use a subtle staggered
entrance animation that is disabled under `prefers-reduced-motion: reduce`.

Each card shows the server-set sending time in the viewer's local timezone, for example
**31 Dec 2026, 9:42 PM**. Legacy rows created before the timestamp migration have no
`created_at` and show the date only (**Today**, **Yesterday**, **28 Dec**, or
**28 Dec 2025** when the year differs). Senders never provide a time. **Share as story**
is the primary 44px button, while **Delete** is a quieter 44px action with confirmation.
A 44px **Refresh** icon button (inline two-arrow SVG with `aria-label="Refresh messages"`)
above the list reloads the newest page, spins while loading (animation disabled under
`prefers-reduced-motion: reduce`), ignores repeat taps, and keeps the current messages if
refreshing fails.

## Inbox settings menu

A gear button at the top right of `/inbox` opens a small settings menu containing
**Log out** and **Reset my keys**. Reset my keys is styled as a destructive action and
separated from Log out by a divider. The menu closes on an outside tap, `Escape` or
choosing an option, supports arrow/Home/End keyboard navigation, and keeps 44px touch
targets. Logging out now asks for in-page confirmation and reminds the owner that their
handle and recovery code are needed to log in again.

## Story-card export

Each decrypted message in `/inbox` has a **Share as story** button. It lazy-loads
`src/components/StoryCardExport.jsx` (a separate Vite chunk, so the public send page
and inbox bundle stay small) and works entirely in the owner's browser:

- Draws **only the message box** as a transparent PNG on `<canvas>`: there is no
  full-screen background, footer, send link or reply field. Pixels outside the rounded
  corners are fully transparent.
- **Sizes the image to the message.** Width is calculated from the content between
  `480px` and `1080px` (short messages get a narrower box), while height follows the
  wrapped text with even `56px` padding and no large unused area. Height is capped at
  a 9:16 portrait ratio (`1920px` at `1080px` wide).
- A small Gecret logo sits in the top-right corner inside the box; the message starts
  below it, so the text never overlaps the logo.
- Wraps and auto-sizes text using `Intl.Segmenter` grapheme clusters, so emoji ZWJ
  sequences, flags, Malayalam combining clusters and Manglish text are never split.
  Hard line breaks, blank lines and very long unbroken words are handled. A
  1000-character message (English, Manglish, Malayalam or emoji) fits inside the 9:16
  limit without cutting anything off; text shrinks down to a readable minimum only
  when needed. No web fonts or third-party assets are used — only the system font
  stack and the same-origin logo.
- Shows the generated PNG as a **preview first**, on a checkerboard backdrop so its
  real shape and transparent corners are visible. If `navigator.share` supports PNG
  files (`navigator.canShare({ files })`), the primary button opens the share sheet
  with a `gecret-story-<handle>.png` `File`; otherwise it offers a PNG download
  (with a download fallback next to the share button). In detected in-app browsers
  where file sharing is unavailable, no share/download button is shown and the image
  is displayed with a **long-press to save** instruction.
- **Colour themes.** Six swatches in the dialog choose the card palette: **Dark**
  (default, the original gradient), **Light**, **Mint**, **Violet**, **Sunset** and
  **Ocean**. Swatches are 44px touch targets in a labelled radio group with a visible
  selected ring/label; changing one regenerates every preview (including all split parts)
  with the same layout, transparent corners and logo ring. Text and page-marker colours
  meet WCAG 4.5:1 contrast against every gradient stop. Share and Download stay disabled
  until the new-colour blobs are ready, so old colours are never exported. The last
  choice is remembered in `localStorage` (`gecret.storyTheme`) with a silent fallback to
  the default if storage is unavailable or contains an unknown value.
- **Optional splitting for long messages.** Only long messages (280+ grapheme clusters)
  show a **Split into multiple images** toggle, off by default. Splitting prefers
  paragraph boundaries, then sentences (with Malayalam/Manglish punctuation fallbacks),
  then line breaks, then words, and only breaks inside a word at grapheme boundaries
  when one word is too long by itself. Every part keeps the same box style, logo,
  width and font size, gets a small `1/3` marker, and is previewed together. Each PNG
  can be downloaded separately, and **Download all** waits until every blob exists, then
  triggers one `<a download>` at a time about 500ms apart in order (`gecret-1-of-3.png`,
  `gecret-2-of-3.png`, …), showing `Downloading 2 of 3` progress, ignoring repeat taps,
  and stopping if the dialog closes. Parts are shared together through
  `navigator.share({ files })` when `navigator.canShare` supports multiple files;
  otherwise each part can be shared one at a time. No text is lost or repeated.
- Preview object URLs are revoked when replaced or when the dialog closes, never
  immediately after a download click, and each download anchor stays attached briefly so
  the browser can start the download.

CSP note: `public/_headers` now allows `blob:` in `img-src` (`img-src 'self' data:
blob:`) so the preview `<img>` can show the locally generated PNG blob. Nothing else
in the CSP was loosened.

## Project layout

```
wrangler.jsonc            Worker config: assets, D1, cron, observability off
migrations/0001_init.sql  owners, invites, submissions, rate_limits
migrations/0002_submission_created_at.sql  nullable server-set submissions.created_at
worker/index.js           API routes, Turnstile check, rate limits, cleanup, headers
scripts/create-invite.mjs     creates a local or remote one-time setup invite (hash only)
scripts/create-dev-owner.mjs  legacy local dev owner helper, prints private key once
scripts/create-remote-owner.mjs  TEMPORARY: creates a remote test owner (asks first)
scripts/remove-remote-owner.mjs  TEMPORARY: removes a remote owner + submissions (asks first)
src/lib/crypto.js         encryptFor / decryptWith (WebCrypto only)
src/lib/ownerKey.js       non-extractable PKCS#8 import + private/public key match check
src/lib/recovery.js       key/login generation, gr1 recovery codes, non-extractable key restore
src/lib/ownerApi.js       shared Authorization header + new-login-key probe helpers
src/lib/browser.js        in-app browser detection for setup warnings and story fallback
src/lib/messageDay.js     local date/time + legacy date-only formatting for message cards (pure)
src/lib/sendLink.js       builds the owner's public /to/<handle> send link (pure)
src/lib/session.js        IndexedDB session storage (private CryptoKey + login key)
src/lib/storyLayout.js    grapheme wrapping, auto-size and variable message-box geometry (pure)
src/lib/storyCanvas.js    local transparent message-box canvas renderer + PNG blob export
src/lib/storyDownload.js  split download filenames and sequential download helper (pure)
src/lib/storyThemes.js    story colour palettes, contrast-safe tokens, saved theme storage (pure)
src/pages/SendPage.jsx    /to/:handle send form + sent screen
src/pages/SetupPage.jsx   /setup invite-only owner setup + recovery confirmation (lazy chunk)
src/pages/RecoverPage.jsx /recover new-device recovery (lazy chunk)
src/pages/InboxPage.jsx   /inbox login, copy link, settings menu, logout, decryption, delete, reset keys, story export (lazy chunk)
src/components/RecoveryDetails.jsx  handle + recovery code display/copy block
src/components/StoryCardExport.jsx story preview, colour swatches, split toggle, share/download/long-press
src/components/Turnstile.jsx  explicit Turnstile widget loader
src/config.js             public build-time config (sitekey, G-Chat URL)
src/styles.css            dark, mobile-first G-Chat-style theme
public/_headers           CSP + security headers for static assets / SPA
public/site.webmanifest   PWA manifest (name, icons, dark theme colors)
public/assets/            favicons, app icons, header logo (256px WebP)
design/Gecret logo.png    original large logo source (not served)
test/                     node:test suites (crypto, recovery, browser, story, themes, worker)
.dev.vars.example         local Worker secrets (Turnstile test keys)
.env.example              local Vite build-time config (test sitekey)
.env.production           public production build-time config (loaded by `npm run build`)
```

## Prerequisites

- Node.js **22.12 or newer** (Vite 8 needs 20.19+/22.12+).
- npm.
- Wrangler is pinned to `4.172.0` because newer Wrangler releases require Node 22.19+.
  Bump the pin (and `compatibility_date`) once your Node is newer; Wrangler prints the
  newest date supported by its bundled `workerd`.

## Setup

```sh
npm install
cp .dev.vars.example .dev.vars   # local Worker secrets: official Turnstile TEST keys
cp .env.example .env             # local Vite config for dev: test sitekey + G-Chat URL
```

On Windows use `copy` instead of `cp`. Never commit real secrets; `.dev.vars` and
`.env` are gitignored. `.env.production` is committed and holds **public** production
values only (Turnstile sitekey and G-Chat URL); `npm run build` loads it automatically.

## Run locally

```sh
npm run db:migrate:local
npm run invite:dev
npm run dev
```

- `npm run db:migrate:local` applies `migrations/` to the local D1 database in
  `.wrangler/state/`.
- `npm run invite:dev` inserts a one-time invite hash into **local** D1 and prints a
  `http://localhost:8787/setup#<code>` link once. Start `npm run dev` and open that
  link to create an owner through the real `/setup` flow (generate keys, save the
  recovery code, create the inbox). Invites expire after 7 days if unused; run
  `npm run invite:dev` for another one.
- `npm run dev` builds the frontend for local dev (`vite build --mode development`,
  which loads `.env` with the Turnstile test keys) and starts `wrangler dev` on
  <http://localhost:8787>. Open <http://localhost:8787/to/alice> to send, or
  <http://localhost:8787/inbox> to log in, `/recover` to restore on a new device.
- Legacy helper: `npm run owner:dev -- <handle> "<display name>" ["blurb"]` still
  creates a local owner directly and prints the PKCS#8 private key and login key once
  for `/inbox` testing. Prefer `invite:dev` + `/setup` for the normal flow.

Notes:

- The local page uses Cloudflare's official **Turnstile test keys**
  (`VITE_TURNSTILE_SITEKEY=1x00000000000000000000AA` in `.env`,
  `TURNSTILE_SECRET=1x0000000000000000000000000000000AA` in `.dev.vars`). The sitekey
  always passes without interaction and its dummy token is accepted by the test secret.
  Other test combinations (always fail, forced interactive challenge, token already
  spent) are listed in Cloudflare's docs: <https://developers.cloudflare.com/turnstile/troubleshooting/testing/>.
- Create another owner with a different handle to test multiple inboxes. To wipe local
  data, stop Wrangler and delete `.wrangler/state/` (then migrate again).
- Optional HMR workflow: run `wrangler dev` in one terminal and `npm run dev:web` in
  another; Vite serves <http://localhost:5173> and proxies `/api` to port 8787.
  `public/_headers` (CSP) is only applied by Workers static assets, not by the Vite
  dev server, so check headers with `npm run dev`.

### Quick local checks

```sh
curl -i http://localhost:8787/api/owner/alice
curl -i http://localhost:8787/api/owner/nobody
curl -i http://localhost:8787/api/inbox
curl -i http://localhost:8787/to/alice
```

The `/to/alice` response should include the CSP and `Referrer-Policy: no-referrer`
headers from `public/_headers`; API responses include their own security headers and
`Cache-Control: no-store`.

### Testing the cron locally

Build the frontend for local dev first (`npx vite build --mode development`, so
`.env` with the test keys is used), then start Wrangler with the scheduled-test flag
and call the test route:

```sh
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=30+21+*+*+*"
```

The response is `Ran scheduled event`. This runs the scheduled handler once: it
deletes submissions whose `day` is older than 30 days, rate-limit buckets whose
`expires_at` has passed, and unused invites older than 7 days. (`wrangler.jsonc`
includes `/__scheduled` in `run_worker_first` so the dev-only test route reaches the
Worker instead of being answered with the SPA fallback; without `--test-scheduled` that
path just serves the app shell.)

## Remote invites (and temporary legacy owner tools)

With `wrangler login` done and remote migrations applied (`npm run db:migrate:remote`):

```sh
npm run invite:remote
```

- `invite:remote` asks for an explicit `y` confirmation before touching the **remote**
  `gecret-db` D1 database. It generates a random invite code, stores **only its SHA-256
  hash** in `invites` (the code expires after 7 days if unused), and prints a
  `https://gecret.gecapps.workers.dev/setup#<code>` link **once**. Share that link
  privately with the new owner. Apply pending migrations (currently including
  `0002_submission_created_at.sql`) with `npm run db:migrate:remote` when deploying.

> **Temporary test tools.** The old direct remote-owner commands are still kept for
> legacy testing; normal owners should always be created through an invite and
> `/setup`.

```sh
npm run owner:remote -- alice "Alice" "Ask me anything"
npm run owner:remove -- alice
```

- `owner:remote` generates the ECDH P-256 keypair **locally**, inserts the owner into
  the **remote** `gecret-db` D1 database via `wrangler d1 execute --remote`, and prints
  the PKCS#8 private key and login key **once** (usable to log in at `/inbox`). The
  private key is never stored anywhere.
- `owner:remove` deletes that owner and **all of its submissions** from the remote
  database.
- Both commands print details and ask for an explicit `y` confirmation before touching
  the remote database; anything else aborts without changes.

## Migrations

Schema changes live in `migrations/` as numbered `.sql` files. Never edit a migration
that has already been applied; add a new numbered file instead.

```sh
# Local D1 (inside .wrangler/state)
npm run db:migrate:local
# Remote D1 (gecret-db) — requires `wrangler login` first
npm run db:migrate:remote
```

List applied migrations with `npx wrangler d1 migrations list gecret-db --local` or
`--remote`.

## Environment variables and secrets

| Name                     | Kind                    | Where it lives                                        | Purpose |
| ------------------------ | ----------------------- | ----------------------------------------------------- | ------- |
| `VITE_TURNSTILE_SITEKEY` | public build-time var   | `.env` for local dev (test key); `.env.production` for `npm run build` | Turnstile widget sitekey embedded in the bundle |
| `VITE_GCHAT_URL`         | public build-time var   | `.env` for local dev; `.env.production` for `npm run build` | subtle "Join G-Chat" text link on the sent screen (gets `?ref=gecret` appended) |
| `TURNSTILE_SECRET`       | Worker secret           | `.dev.vars` locally; `wrangler secret put` in prod    | Server-side Turnstile verification |
| `RATE_LIMIT_SECRET`      | Worker secret           | `.dev.vars` locally; `wrangler secret put` in prod    | HMAC key for rate-limit buckets |

- `VITE_*` values are **public** (they end up in the JS bundle). Never put secrets in them.
- `npm run build` runs Vite in production mode and loads `.env.production` (committed,
  public values only: `VITE_TURNSTILE_SITEKEY=0x4AAAAAAHEYKeSuDwvr6Nx5` and
  `VITE_GCHAT_URL=https://gec-chat.vercel.app/`). Local dev uses `.env` (gitignored,
  copied from `.env.example`) with the Turnstile **test** sitekey; `npm run dev` builds
  with `vite build --mode development` so `.env` is loaded instead of `.env.production`.
  Process environment variables still override both files if you need to.
- Generate a production `RATE_LIMIT_SECRET` with e.g.
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- Locally Wrangler reads `.dev.vars` automatically; in production set secrets with:

```sh
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put RATE_LIMIT_SECRET
```

If `VITE_TURNSTILE_SITEKEY` is missing at build time the page shows "This page isn't
ready yet." instead of rendering a widget. If the test sitekey ends up in a production
build, the real secret rejects its dummy tokens, so sends fail visibly with the
"Verification didn't go through" message (no security weakness, but broken UX).

## API

### `GET /api/owner/:handle`

- `200` `{ "display_name": "...", "blurb": "...", "public_key": "<base64 raw P-256>" }`
- `404` `{ "error": "not_found" }` for unknown or revoked owners, or invalid handles.

### `POST /api/setup`

Creates an owner from a one-time invite. Body (JSON, max **4096 bytes**):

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

- Validates the handle, display name (1–60 chars), blurb (0–200 chars, no control
  characters), a real P-256 public key and a 64-character lowercase login-key hash.
  The private key and recovery code are never accepted or sent.
- `201 {"ok":true}`: the invite is consumed and the owner row is inserted in one atomic
  D1 batch. Only one concurrent request can use an invite.
- `400 invalid_request`, `409 handle_taken` (the invite stays unused so the same keys
  can retry with another handle), `410 invite_invalid` (unknown, already used or older
  than 7 days), `413 payload_too_large`, `500 server_error`. Non-POST gets `405`.

### `GET /api/inbox`

- **Auth (never in the URL):** `Authorization: Gecret <handle>:<loginKey>`.
  The login key is hashed with SHA-256 hex and compared in constant time with
  `owners.login_key_hash`. Missing/malformed headers, unknown handles, wrong keys and
  revoked owners all return the same `401 {"error":"unauthorized"}`.
- **Query:** `limit` (default `20`, max `50`) and `cursor` (pass the previous
  `next_cursor` value; omit for the first page).
- **`200`:** `{ "messages": [{ "id", "ephemeral_pub", "iv", "ciphertext", "day", "created_at" }], "next_cursor": "..." | null }`.
  `created_at` is the server-set UTC ISO timestamp (nullable for legacy rows). Only
  the authenticated owner's messages are returned, newest first using
  `COALESCE(created_at, day || 'T00:00:00.000Z') DESC, id DESC`, with `next_cursor`
  set when an older page exists. Cursors encode the same sort key plus id, so exact
  timestamps and legacy day-only rows paginate without duplicates or gaps (legacy
  day-only cursors are still accepted).
- **Errors:** `400 invalid_request` (bad limit/cursor), `401 unauthorized`,
  `429 rate_limited` (failed-login limit, includes `Retry-After`), `500 server_error`
  (missing `RATE_LIMIT_SECRET`). Non-GET requests get `405`.

### `DELETE /api/inbox/:id`

- Same `Authorization` header and errors as `GET /api/inbox`.
- Deletes the message only if it belongs to the authenticated owner
  (`WHERE id = ? AND owner_id = ?`): `200 {"ok":true}`, or `404 {"error":"not_found"}`
  when the id is invalid, already gone, or belongs to another owner. Non-DELETE
  requests get `405`.

### `POST /api/inbox/reset`

- Same `Authorization` header and auth errors as `GET /api/inbox`.
- Body (JSON, max **4096 bytes**): `{ "public_key": "<base64 raw P-256>", "login_key_hash": "<64 lowercase hex>" }`.
  The private key and recovery code are never sent.
- Atomically (one D1 batch) updates the authenticated owner's `public_key` and
  `login_key_hash` and deletes **all** of that owner's submissions. Other owners'
  messages are untouched.
- `200 {"ok":true}`; `400 invalid_request`, `401 unauthorized`, `429 rate_limited`,
  `413 payload_too_large`, `500 server_error`. Non-POST gets `405`. After success the
  old login key and old recovery code are rejected.

### `POST /api/submit`

Body (JSON, max **4096 bytes**, streamed and counted, `Content-Length` is not trusted):

```json
{
  "handle": "alice",
  "ephemeral_pub": "<base64, 65-byte raw P-256 point starting 0x04>",
  "iv": "<base64, 12 bytes>",
  "ciphertext": "<base64, 256/512/1024/2048 + 16 bytes>",
  "turnstileToken": "<Turnstile token>"
}
```

Order of checks: body size → strict base64/length validation → Turnstile
(`siteverify`, no `remoteip`) → owner exists and not revoked → rate limits → insert.
The Worker sets `created_at` from its own clock and the UTC `day`; neither is accepted
from the request body. Responses: `201 {"ok":true}`; errors `400 invalid_request`, `403 turnstile_failed`,
`404 not_found`, `413 payload_too_large`, `429 rate_limited`, `500 server_error`.
Non-POST requests get `405`.

Rate limits (both stored as HMAC-SHA256 hex buckets, never raw IPs or handles):

- **30 per UTC day** per sender IP + owner:
  `bucket = HMAC(RATE_LIMIT_SECRET, "daily:v1\n" + ip + "\n" + ownerId + "\n" + YYYY-MM-DD)`,
  expiring at the next UTC midnight.
- **200 per UTC hour per owner** across all senders:
  `bucket = HMAC(RATE_LIMIT_SECRET, "hourly:v1\n" + ownerId + "\n" + YYYY-MM-DDTHH)`,
  expiring at the end of that hour.
- **10 failed inbox logins per UTC hour per IP**:
  `bucket = HMAC(RATE_LIMIT_SECRET, "login-fail:v1\n" + ip + "\n" + YYYY-MM-DDTHH)`,
  incremented on failed `GET /api/inbox`, `DELETE /api/inbox/:id` or
  `POST /api/inbox/reset` authentication (wrong handle/key, malformed header or revoked
  owner). Once the limit is reached the endpoint returns `429 rate_limited` with
  `Retry-After`. Requests with no `Authorization` header do not increment it.

Buckets are incremented atomically with a single `INSERT ... ON CONFLICT ... RETURNING`
statement. If `RATE_LIMIT_SECRET` or `TURNSTILE_SECRET` is missing the endpoint fails
closed with `500`.

## Cleanup and retention

The daily cron (`30 21 * * *`) deletes:

- `submissions` where `day < current UTC day - 30 days` (retention still uses the
  stored UTC day; `created_at` is the nullable exact sending time),
- `rate_limits` where `expires_at <= now` (unix seconds), and
- `invites` where `used_at IS NULL AND created_at < now - 7 days`.

## Tests

```sh
npm test        # node:test, no extra dependencies
npm run build   # Vite production build (loads .env.production)
```

`test/crypto.test.js` covers round trip, wrong key and tampering failures, fresh
ephemeral key/IV per message, bucket padding hiding length, bucket boundaries,
Malayalam/emoji/Manglish text, and the plaintext size limit.
`test/owner-key.test.js` covers non-extractable PKCS#8 import and private/public key
matching. `test/recovery.test.js` covers owner key/login generation, `gr1` recovery
code round trips, non-extractable key restoration, decryption after recovery and
rejection of wrong/malformed codes. `test/browser.test.js` covers in-app browser
detection. `test/message-day.test.js` covers local date/time formatting, AM/PM edge cases, legacy
date-only fallback, and UTC Today/Yesterday labels for old rows. `test/send-link.test.js`
covers building `/to/<handle>` send links from the current origin.
`test/story-layout.test.js` covers `Intl.Segmenter` grapheme clustering, hard line
breaks, word/very-long-word wrapping, auto-sizing, compact/variable box dimensions,
logo placement, the 9:16 height cap, optional split thresholds and boundary priority
(paragraphs → sentences → lines → words → graphemes), consistent multi-part width/font,
page markers, no lost/repeated text, 1000-character English, Manglish, Malayalam and
emoji messages, and no-truncation/no-overlap checks. `test/story-download.test.js`
covers `gecret-1-of-3.png` part filenames, ordered sequential triggering with 500ms
waits and progress callbacks, cancellation when the dialog closes, repeat/failure
handling and abortable delay waits. `test/story-themes.test.js` covers the six palettes,
WCAG text/marker contrast against every gradient stop, logo rings, default/unknown theme
resolution, and `localStorage` read/write/blocked-storage fallbacks. `test/worker.test.js` covers
strict base64 decoding, submission envelope validation and the UTC day/retention
helpers. `test/worker-inbox.test.js` covers inbox authentication (including the
uniform 401 for wrong handle/key and revoked owners), owner isolation on reads and
deletes, exact-timestamp + legacy-row pagination/newest-first ordering, server-set
`created_at` on submit, migration 0002 preserving old rows, failed-login HMAC rate
limiting without storing raw IPs, setup payload validation, one-time/concurrent
invite consumption, 7-day expiry, taken-handle rollback, atomic key reset with
old-key invalidation and invite cleanup.

## Deploying (not done yet)

For reference, deployment (after `wrangler login`) looks like:

```sh
npm ci
npm run db:migrate:remote
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put RATE_LIMIT_SECRET
npm run build
npx wrangler deploy
```

Live URL: <https://gecret.gecapps.workers.dev>.

## Not built yet

Web push alerts and PWA install.
