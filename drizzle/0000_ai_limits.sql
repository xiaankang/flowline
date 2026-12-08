CREATE TABLE `ai_usage_days` (
  `subject` text NOT NULL,
  `utc_day` integer NOT NULL,
  `requests` integer NOT NULL DEFAULT 0,
  PRIMARY KEY (`subject`, `utc_day`),
  CHECK (`requests` >= 0)
);
--> statement-breakpoint
CREATE TABLE `ai_request_leases` (
  `token` text PRIMARY KEY NOT NULL,
  `user_hash` text NOT NULL,
  `started_at` integer NOT NULL,
  `expires_at` integer NOT NULL,
  CHECK (`started_at` >= 0),
  CHECK (`expires_at` >= 0)
);
--> statement-breakpoint
CREATE INDEX `ai_usage_days_day_idx` ON `ai_usage_days` (`utc_day`);
--> statement-breakpoint
CREATE INDEX `ai_request_leases_user_started_idx` ON `ai_request_leases` (`user_hash`, `started_at`);
--> statement-breakpoint
CREATE INDEX `ai_request_leases_expiry_idx` ON `ai_request_leases` (`expires_at`);
