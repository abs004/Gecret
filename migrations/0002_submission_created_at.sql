-- Gecret schema change: server-set exact sending time (UTC ISO-8601).
--
-- Nullable so submissions created before this migration stay valid and display
-- date only. Still no sender fields: the timestamp is set by the Worker, never
-- accepted from the request body.

ALTER TABLE submissions ADD COLUMN created_at TEXT;

CREATE INDEX idx_submissions_owner_created_at ON submissions (owner_id, created_at DESC, id DESC);
