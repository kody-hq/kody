CREATE TABLE client_installs (
  id INTEGER PRIMARY KEY,
  install_id TEXT,
  client TEXT NOT NULL CHECK (client IN ('cli', 'desktop')),
  version TEXT NOT NULL,
  built_at TEXT,
  platform TEXT,
  user_id TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  CHECK (install_id IS NOT NULL OR user_id IS NOT NULL)
);

CREATE UNIQUE INDEX client_installs_install
  ON client_installs(client, install_id) WHERE install_id IS NOT NULL;
CREATE UNIQUE INDEX client_installs_user_only
  ON client_installs(client, user_id, version) WHERE install_id IS NULL;
CREATE INDEX client_installs_last_seen ON client_installs(last_seen_at);
CREATE INDEX client_installs_user ON client_installs(user_id);
