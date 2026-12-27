-- Only a reviewed directory add records a listing. Existing servers may have
-- user-chosen provider labels, even where the address also matches a listing.
ALTER TABLE mcp_server_settings ADD COLUMN hosted_listing TEXT;
