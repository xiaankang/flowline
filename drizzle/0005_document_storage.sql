-- Document payloads are separated from the small account index. The existing
-- flowline_workspaces table remains an immutable migration source for rollback
-- inspection; the local server migrates each account atomically on first access.
CREATE TABLE flowline_workspace_state (
  subject TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  templates TEXT NOT NULL,
  current_id TEXT,
  document_order TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE flowline_workspace_documents (
  subject TEXT NOT NULL,
  document_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (subject, document_id),
  FOREIGN KEY (subject) REFERENCES flowline_workspace_state(subject)
);
CREATE TABLE flowline_document_versions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  document_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  edge_count INTEGER NOT NULL,
  payload TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  created_at INTEGER NOT NULL,
  UNIQUE (subject, version_id),
  FOREIGN KEY (subject) REFERENCES flowline_workspace_state(subject)
);
CREATE INDEX flowline_document_versions_document_idx ON flowline_document_versions(subject, document_id, sequence DESC);
CREATE TABLE flowline_workspace_trash (
  subject TEXT NOT NULL,
  document_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  edge_count INTEGER NOT NULL,
  payload TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (subject, document_id),
  FOREIGN KEY (subject) REFERENCES flowline_workspace_state(subject)
);
CREATE INDEX flowline_workspace_trash_expiry_idx ON flowline_workspace_trash(subject, deleted_at);
