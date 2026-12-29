-- Grants last at most one minute. Rows written by an earlier Worker have
-- no visit ID and must pass that Worker's stricter sign-in check.
ALTER TABLE desktop_package_app_grants ADD COLUMN source_activation_id TEXT;
