CREATE TABLE `flowline_members` (
  `subject` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `email` text NOT NULL,
  `status` text NOT NULL CHECK (`status` IN ('pending', 'member', 'blocked')),
  `message` text NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `request_token` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `flowline_access_attempts` (
  `subject` text NOT NULL,
  `utc_day` integer NOT NULL,
  `requests` integer NOT NULL DEFAULT 0 CHECK (`requests` >= 0),
  `last_at` integer NOT NULL,
  PRIMARY KEY (`subject`, `utc_day`)
);
--> statement-breakpoint
CREATE TABLE `flowline_workspaces` (
  `subject` text PRIMARY KEY NOT NULL,
  `payload` text NOT NULL,
  `revision` integer NOT NULL CHECK (`revision` > 0),
  `updated_at` integer NOT NULL,
  `write_token` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `flowline_workspace_write_limits` (
  `subject` text NOT NULL,
  `minute` integer NOT NULL,
  `requests` integer NOT NULL DEFAULT 0 CHECK (`requests` >= 0),
  PRIMARY KEY (`subject`, `minute`)
);
--> statement-breakpoint
CREATE INDEX `flowline_members_status_idx` ON `flowline_members` (`status`, `created_at`);
--> statement-breakpoint
CREATE INDEX `flowline_access_attempts_day_idx` ON `flowline_access_attempts` (`utc_day`);
--> statement-breakpoint
CREATE INDEX `flowline_workspace_write_limits_minute_idx` ON `flowline_workspace_write_limits` (`minute`);
