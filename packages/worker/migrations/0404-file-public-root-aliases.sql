CREATE TABLE file_public_root_aliases (
	source_slug TEXT NOT NULL,
	root_id TEXT NOT NULL,
	target_org_id TEXT NOT NULL,
	PRIMARY KEY (source_slug, root_id)
);

CREATE INDEX file_public_root_aliases_target
	ON file_public_root_aliases (target_org_id, root_id);
