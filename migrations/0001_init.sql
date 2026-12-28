-- Gecret schema (D1 / SQLite) — sending side.
-- Privacy: submissions carry NO sender fields (no IP, user agent, cookie, session or device id).

CREATE TABLE owners (
  id             TEXT PRIMARY KEY,
  handle         TEXT NOT NULL UNIQUE
                 CHECK (length(handle) BETWEEN 3 AND 20
                        AND handle = lower(handle)
                        AND handle NOT GLOB '*[^a-z0-9_]*'),
  display_name   TEXT NOT NULL,
  blurb          TEXT NOT NULL DEFAULT '',
  public_key     TEXT NOT NULL,              -- base64 of raw ECDH P-256 public key (65 bytes)
  login_key_hash TEXT NOT NULL,              -- SHA-256 hex of the login key; the key itself is never stored
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  revoked        INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1))
);

CREATE TABLE invites (
  code_hash  TEXT PRIMARY KEY,               -- SHA-256 hex of the invite code
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  used_at    TEXT
);

CREATE TABLE submissions (
  id            TEXT PRIMARY KEY,            -- random UUID
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  ephemeral_pub TEXT NOT NULL,               -- base64, 65-byte raw P-256 point
  iv            TEXT NOT NULL,               -- base64, 12 bytes
  ciphertext    TEXT NOT NULL,               -- base64, 256/512/1024/2048-byte padded plaintext + 16-byte GCM tag
  day           TEXT NOT NULL                -- UTC day only (YYYY-MM-DD); never an exact timestamp
                CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status        TEXT NOT NULL DEFAULT 'new'
);

CREATE INDEX idx_submissions_owner_day ON submissions (owner_id, day);
CREATE INDEX idx_submissions_day ON submissions (day);

CREATE TABLE rate_limits (
  bucket     TEXT PRIMARY KEY,               -- HMAC-SHA256 hex; never a raw IP or handle
  count      INTEGER NOT NULL,
  expires_at INTEGER NOT NULL                -- unix seconds
);

CREATE INDEX idx_rate_limits_expires ON rate_limits (expires_at);
