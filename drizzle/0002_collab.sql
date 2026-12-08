CREATE TABLE `flowline_collab_identities` (
  `subject` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `email` text NOT NULL,
  `owner_email_hash` text NOT NULL DEFAULT '',
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `flowline_collab_rooms` (
  `id` text PRIMARY KEY NOT NULL,
  `owner_subject` text NOT NULL,
  `name` text NOT NULL,
  `state` blob NOT NULL,
  `revision` integer NOT NULL CHECK (`revision` > 0),
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `write_token` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `flowline_collab_members` (
  `room_id` text NOT NULL REFERENCES `flowline_collab_rooms` (`id`) ON DELETE CASCADE,
  `subject` text NOT NULL,
  `role` text NOT NULL CHECK (`role` IN ('editor', 'viewer')),
  `created_at` integer NOT NULL,
  PRIMARY KEY (`room_id`, `subject`)
);
--> statement-breakpoint
CREATE TABLE `flowline_collab_presence` (
  `room_id` text NOT NULL REFERENCES `flowline_collab_rooms` (`id`) ON DELETE CASCADE,
  `subject` text NOT NULL,
  `client_id` text NOT NULL,
  `selection` text NOT NULL,
  `seen_at` integer NOT NULL,
  `write_token` text NOT NULL,
  PRIMARY KEY (`room_id`, `subject`, `client_id`)
);
--> statement-breakpoint
CREATE TABLE `flowline_collab_limits` (
  `scope` text NOT NULL,
  `subject` text NOT NULL,
  `bucket` integer NOT NULL,
  `requests` integer NOT NULL DEFAULT 0 CHECK (`requests` >= 0),
  PRIMARY KEY (`scope`, `subject`, `bucket`)
);
--> statement-breakpoint
CREATE INDEX `flowline_collab_rooms_owner_idx` ON `flowline_collab_rooms` (`owner_subject`, `updated_at`);
--> statement-breakpoint
CREATE INDEX `flowline_collab_members_subject_idx` ON `flowline_collab_members` (`subject`, `room_id`);
--> statement-breakpoint
CREATE INDEX `flowline_collab_presence_seen_idx` ON `flowline_collab_presence` (`seen_at`);
--> statement-breakpoint
CREATE INDEX `flowline_collab_limits_bucket_idx` ON `flowline_collab_limits` (`scope`, `bucket`);
