CREATE TABLE desktop_package_app_grants (
  code_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  person_id TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  source_issued_at INTEGER NOT NULL,
  source_remember_me INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX desktop_package_app_grants_expiry
ON desktop_package_app_grants(expires_at);
