-- Personal organization metadata is deliberately separate from diagram/workspace
-- payloads. Older clients can continue saving diagrams without erasing folders.
CREATE TABLE flowline_library_state (
  subject TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at INTEGER NOT NULL
);
CREATE TABLE flowline_library_collections (
  subject TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (subject, id),
  FOREIGN KEY (subject) REFERENCES flowline_library_state(subject) ON DELETE CASCADE
);
CREATE TABLE flowline_library_placements (
  subject TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('private', 'collab')),
  document_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  PRIMARY KEY (subject, kind, document_id),
  FOREIGN KEY (subject, collection_id) REFERENCES flowline_library_collections(subject, id) ON DELETE CASCADE
);
CREATE INDEX flowline_library_placements_collection_idx ON flowline_library_placements(subject, collection_id);
CREATE TABLE flowline_library_write_limits (
  subject TEXT NOT NULL,
  minute INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  PRIMARY KEY (subject, minute)
);
CREATE INDEX flowline_library_write_limits_minute_idx ON flowline_library_write_limits(minute);
