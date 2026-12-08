-- A per-account credential never becomes an instance-wide default.
-- Tombstones retain their revision to prevent stale DELETE/PUT ABA writes.
CREATE TABLE flowline_model_settings (
  subject TEXT PRIMARY KEY NOT NULL REFERENCES flowline_auth_users(subject) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('personal', 'default')),
  base_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  api_key_encrypted TEXT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at INTEGER NOT NULL,
  CHECK (mode = 'default' OR (length(base_url) > 0 AND length(model) > 0 AND api_key_encrypted IS NOT NULL))
);
