-- Gecret schema change: owner-linked Web Push subscriptions (one row per device).
--
-- Privacy: this table stores only the push service endpoint (a capability URL), the
-- browser-generated push encryption keys (p256dh, auth) and the owning owner id. It
-- stores no sender data, no message content and no notification history. Rows are
-- removed on logout/unsubscribe, key reset, owner removal and when a push service
-- answers 404 or 410.

CREATE TABLE push_subscriptions (
  endpoint   TEXT NOT NULL PRIMARY KEY,      -- HTTPS endpoint hosted by a known push service
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,                  -- base64url, raw 65-byte P-256 public key
  auth       TEXT NOT NULL                   -- base64url, 16-byte auth secret
);

CREATE INDEX idx_push_subscriptions_owner ON push_subscriptions (owner_id);
