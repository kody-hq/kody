-- The grants a package app's profile needs for its latest published commit,
-- recorded at publish (ADR 0104). They join the app's capability fingerprint,
-- so an owner approves them with the rest of the set, and approval applies
-- them to the profile. Purely additive: an older Worker ignores both columns.

ALTER TABLE package_app_authority ADD COLUMN profile_grants_commit TEXT;

ALTER TABLE package_app_authority ADD COLUMN profile_grants_json TEXT;
