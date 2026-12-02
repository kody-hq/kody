-- Package apps act as a hidden profile derived from their publisher. The
-- profile row is an ordinary person profile (acting_user_id is the publisher)
-- in the app's owning org, marked with the app's package id so profile
-- surfaces never list it and nobody picks it. At most one live profile per
-- app. `package_app_authority.profile_id` is the app's current profile.
-- Purely additive: an older Worker ignores both columns.

ALTER TABLE profiles ADD COLUMN package_app_id TEXT;

CREATE UNIQUE INDEX profiles_live_package_app ON profiles (package_app_id)
WHERE package_app_id IS NOT NULL AND revoked_at IS NULL;

ALTER TABLE package_app_authority ADD COLUMN profile_id TEXT;
