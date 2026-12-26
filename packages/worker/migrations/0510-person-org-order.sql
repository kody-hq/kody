-- The order a person dragged their organization tiles into. Organization
-- ids, first to last, after the signup organization, which always leads.
-- Organizations missing from the list follow it by slug.
CREATE TABLE person_org_order (
	person_id TEXT PRIMARY KEY NOT NULL,
	org_ids_json TEXT NOT NULL CHECK (json_valid(org_ids_json)),
	updated_at TEXT NOT NULL
);
