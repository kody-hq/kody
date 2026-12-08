-- Profiles graduated (ADRs 0092 and 0104): the `profiles` flag left the
-- registry, so remove its stored row and overrides, matching the admin
-- stale-flag delete.

DELETE FROM feature_flag_user_overrides WHERE flag_key = 'profiles';
DELETE FROM feature_flag_repo_overrides WHERE flag_key = 'profiles';
DELETE FROM feature_flag_org_overrides WHERE flag_key = 'profiles';
DELETE FROM feature_flags WHERE key = 'profiles';
