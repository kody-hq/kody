ALTER TABLE entity_sources ADD COLUMN publish_attempt_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE entity_sources ADD COLUMN published_attempt INTEGER NOT NULL DEFAULT 0;
