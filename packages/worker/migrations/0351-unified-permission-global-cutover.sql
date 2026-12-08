CREATE TABLE unified_permission_cutover (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	captured_at TEXT NOT NULL
);

INSERT INTO unified_permission_cutover (id, captured_at)
VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE unified_permission_cutover_members (
	org_id TEXT NOT NULL,
	user_id TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('owner', 'admin')),
	PRIMARY KEY (org_id, user_id)
);

INSERT INTO unified_permission_cutover_members (org_id, user_id, role)
SELECT m.org_id, m.user_id, m.role
FROM org_memberships m
JOIN users u ON u.stable_user_id = m.user_id
WHERE m.deleted_at IS NULL AND m.role IN ('owner', 'admin')
	AND u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL;
