CREATE TABLE file_transfer_attempts (
  id TEXT PRIMARY KEY,
  source_org_id TEXT NOT NULL,
  target_org_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('staging', 'committed', 'aborted')),
  CHECK (source_org_id <> target_org_id)
);
