-- A package app profile's site-role grant (ADR 0104): the site role, such as
-- admin, its publisher held live when the app version that needs it was
-- granted. Site-admin capabilities pass through the profile only while this is
-- set and the publisher still holds the role. Purely additive: an older Worker
-- ignores the column.

ALTER TABLE profiles ADD COLUMN site_role TEXT;

-- The site role the app's latest published commit needs, recorded at publish
-- beside profile_grants_json so an owner approves it with the rest of the set.
ALTER TABLE package_app_authority ADD COLUMN profile_site_role TEXT;
