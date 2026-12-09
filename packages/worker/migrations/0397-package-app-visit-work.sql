ALTER TABLE package_app_visits ADD COLUMN work_pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE package_app_visits ADD COLUMN response_done INTEGER NOT NULL DEFAULT 0;
