-- Local authentication is independent of Sites. Email is a login identifier;
-- membership approval, not an unverified email claim, grants application access.
CREATE TABLE flowline_auth_users (
  subject TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX flowline_auth_one_admin ON flowline_auth_users ((1)) WHERE role = 'admin';

CREATE TABLE flowline_auth_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  subject TEXT NOT NULL REFERENCES flowline_auth_users(subject) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX flowline_auth_sessions_subject ON flowline_auth_sessions(subject, created_at);
CREATE INDEX flowline_auth_sessions_expiry ON flowline_auth_sessions(expires_at);

CREATE TABLE flowline_auth_limits (
  scope TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, key_hash, bucket)
);
CREATE INDEX flowline_auth_limits_expiry ON flowline_auth_limits(expires_at);
