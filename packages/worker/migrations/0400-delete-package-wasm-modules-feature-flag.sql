-- Package WebAssembly is generally available: the `package-wasm-modules` flag
-- left the registry, so remove its stored row and overrides, matching the
-- admin stale-flag delete.

DELETE FROM feature_flag_user_overrides WHERE flag_key = 'package-wasm-modules';
DELETE FROM feature_flag_repo_overrides WHERE flag_key = 'package-wasm-modules';
DELETE FROM feature_flag_org_overrides WHERE flag_key = 'package-wasm-modules';
DELETE FROM feature_flags WHERE key = 'package-wasm-modules';
