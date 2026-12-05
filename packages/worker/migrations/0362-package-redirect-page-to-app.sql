-- Owner opt-in: browser visitors to the package page (/@owner/leaf) land in
-- the package's hosted app instead. Off by default.
ALTER TABLE saved_packages ADD COLUMN redirect_page_to_app INTEGER NOT NULL DEFAULT 0;
