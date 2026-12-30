# Gecret

Anonymous-message inbox PWA. This repo currently implements the **sending side**
(roadmap step 1): a public send page at `/to/<handle>`, end-to-end encryption in the
sender's browser, a submit API with Turnstile + rate limits, and a daily cleanup cron.

Owner login, inbox/decryption UI, invites UI, web push and PWA install are **not built yet**.

## Architecture

A single Cloudflare Worker named `gecret` (`worker/index.js`):

- **Static assets**: serves the Vite + React build from `dist/` with SPA fallback, so
  `/to/<handle>` loads the app. `assets.run_worker_first` is `["/api/*"]`, so every
  non-API request is served by Cloudflare's asset router without invoking the Worker.
- **API**: `GET /api/owner/:handle` and `POST /api/submit`.
- **Cron**: `30 21 * * *` (21:30 UTC = 03:00 IST) runs `scheduled()`, deleting
  submissions older than 30 days and expired rate-limit buckets.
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
  cookie, session or device column. Submissions store only ciphertext, the owner id
  and a UTC day (`YYYY-MM-DD`) — never an exact timestamp.
- **The sender's IP is used once, in memory.** `POST /api/submit` reads
  `CF-Connecting-IP` only to compute
  `HMAC-SHA256(RATE_LIMIT_SECRET, "daily:v1\n" + ip + "\n" + ownerId + "\n" + day)`.
  Only the HMAC output is stored (in `rate_limits.bucket`). The raw IP is never stored,
  logged, returned, or sent to Turnstile (`remoteip` is deliberately omitted).
- **No cookies or auth headers** are read on submit; the browser sends the request
  with `credentials: "omit"`.
- **End-to-end encryption in the browser** (`src/lib/crypto.js`): plaintext and keys
  never leave the device. The server only ever sees the ciphertext envelope.
- **Strict headers**: CSP (only `'self'` + `https://challenges.cloudflare.com` for
  Turnstile), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `Permissions-Policy`. Static
  assets and the SPA shell get them from `public/_headers`; Worker/API responses set
  their own in `worker/index.js`.

## Encryption format (v1)

The future owner inbox must implement the inverse with the same parameters.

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

## Project layout

```
wrangler.jsonc            Worker config: assets, D1, cron, observability off
migrations/0001_init.sql  owners, invites, submissions, rate_limits
worker/index.js           API routes, Turnstile check, rate limits, cleanup, headers
scripts/create-dev-owner.mjs  creates a local dev owner, prints private key once
scripts/create-remote-owner.mjs  TEMPORARY: creates a remote test owner (asks first)
scripts/remove-remote-owner.mjs  TEMPORARY: removes a remote owner + submissions (asks first)
src/lib/crypto.js         encryptFor / decryptWith (WebCrypto only)
src/pages/SendPage.jsx    /to/:handle send form + sent screen
src/components/Turnstile.jsx  explicit Turnstile widget loader
src/config.js             public build-time config (sitekey, G-Chat URL)
src/styles.css            dark, mobile-first G-Chat-style theme
public/_headers           CSP + security headers for static assets / SPA
public/site.webmanifest   PWA manifest (name, icons, dark theme colors)
public/assets/            favicons, app icons, header logo (256px WebP)
design/Gecret logo.png    original large logo source (not served)
test/                     node:test suites (crypto + worker helpers)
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
npm run owner:dev -- alice "Alice" "Ask me anything — anonymously."
npm run dev
```

- `npm run db:migrate:local` applies `migrations/` to the local D1 database in
  `.wrangler/state/`.
- `npm run owner:dev -- <handle> "<display name>" ["blurb"]` generates an ECDH P-256
  keypair, inserts the owner into **local** D1 and prints the private key (PKCS#8
  base64) **once**. Only the public key and a hash of a random login key go into the
  database.
- `npm run dev` builds the frontend for local dev (`vite build --mode development`,
  which loads `.env` with the Turnstile test keys) and starts `wrangler dev` on
  <http://localhost:8787>. Open <http://localhost:8787/to/alice>.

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
deletes submissions whose `day` is older than 30 days and rate-limit buckets whose
`expires_at` has passed. (`wrangler.jsonc` includes `/__scheduled` in
`run_worker_first` so the dev-only test route reaches the Worker instead of being
answered with the SPA fallback; without `--test-scheduled` that path just serves the
app shell.)

## Remote test owners (temporary)

> **Temporary test tools.** These commands are only a stopgap for testing the live
> site before the owner flow exists. They will be replaced by the invite and setup
> flow (owners are invite-only; no public signup).

With `wrangler login` done and remote migrations applied (`npm run db:migrate:remote`):

```sh
npm run owner:remote -- alice "Alice" "Ask me anything"
npm run owner:remove -- alice
```

- `owner:remote` generates the ECDH P-256 keypair **locally**, inserts the owner into
  the **remote** `gecret-db` D1 database via `wrangler d1 execute --remote`, and prints
  the PKCS#8 private key (and the future login key) **once**. The private key is never
  stored anywhere.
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
Responses: `201 {"ok":true}`; errors `400 invalid_request`, `403 turnstile_failed`,
`404 not_found`, `413 payload_too_large`, `429 rate_limited`, `500 server_error`.
Non-POST requests get `405`.

Rate limits (both stored as HMAC-SHA256 hex buckets, never raw IPs or handles):

- **30 per UTC day** per sender IP + owner:
  `bucket = HMAC(RATE_LIMIT_SECRET, "daily:v1\n" + ip + "\n" + ownerId + "\n" + YYYY-MM-DD)`,
  expiring at the next UTC midnight.
- **200 per UTC hour per owner** across all senders:
  `bucket = HMAC(RATE_LIMIT_SECRET, "hourly:v1\n" + ownerId + "\n" + YYYY-MM-DDTHH)`,
  expiring at the end of that hour.

Buckets are incremented atomically with a single `INSERT ... ON CONFLICT ... RETURNING`
statement. If `RATE_LIMIT_SECRET` or `TURNSTILE_SECRET` is missing the endpoint fails
closed with `500`.

## Cleanup and retention

The daily cron (`30 21 * * *`) deletes:

- `submissions` where `day < current UTC day - 30 days` (the day column is the only
  time information stored), and
- `rate_limits` where `expires_at <= now` (unix seconds).

## Tests

```sh
npm test        # node:test, no extra dependencies
npm run build   # Vite production build (loads .env.production)
```

`test/crypto.test.js` covers round trip, wrong key and tampering failures, fresh
ephemeral key/IV per message, bucket padding hiding length, bucket boundaries,
Malayalam/emoji/Manglish text, and the plaintext size limit.
`test/worker.test.js` covers strict base64 decoding, submission envelope validation and
the UTC day/retention helpers.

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

Owner invites/setup/login, inbox with decryption, web push alerts, PWA install, and
story-card export.
