ALTER TABLE `ai_language_settings` ADD `daily_check_limit` integer DEFAULT 1000 NOT NULL
  CONSTRAINT "ai_language_settings_daily_limit" CHECK("daily_check_limit" BETWEEN 1 AND 999999999);
