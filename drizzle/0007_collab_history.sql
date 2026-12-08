ALTER TABLE flowline_collab_rooms ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0);
--> statement-breakpoint
ALTER TABLE flowline_collab_rooms ADD COLUMN deleted_at INTEGER;
--> statement-breakpoint
ALTER TABLE flowline_collab_rooms ADD COLUMN deletion_token TEXT;
--> statement-breakpoint
CREATE TABLE flowline_collab_history (
  id TEXT PRIMARY KEY NOT NULL,
  room_id TEXT NOT NULL REFERENCES flowline_collab_rooms(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  document TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  edge_count INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(room_id, revision)
);
--> statement-breakpoint
CREATE INDEX flowline_collab_history_room_idx ON flowline_collab_history(room_id, revision DESC);
--> statement-breakpoint
CREATE INDEX flowline_collab_rooms_trash_idx ON flowline_collab_rooms(owner_subject, deleted_at);
