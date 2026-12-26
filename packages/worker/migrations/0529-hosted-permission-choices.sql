-- One provider can serve several products or permission levels on one URL.
-- Preserve the exact reviewed scope order, and compare permission sets for
-- uniqueness. Tool names are optional and stored in canonical order.
CREATE TABLE platform_hosted_mcp_choices (
	name TEXT NOT NULL PRIMARY KEY,
	label TEXT NOT NULL COLLATE NOCASE UNIQUE,
	url TEXT NOT NULL,
	description TEXT NOT NULL,
	visibility TEXT NOT NULL DEFAULT 'draft' CHECK (visibility IN ('draft', 'published')),
	revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
	oauth_scopes TEXT,
	scope_set TEXT NOT NULL DEFAULT '',
	tool_set TEXT NOT NULL DEFAULT '',
	UNIQUE (url, scope_set, tool_set)
);

INSERT INTO platform_hosted_mcp_choices
	(name, label, url, description, visibility, revision, oauth_scopes, scope_set)
SELECT name, label, url, description, visibility, revision, oauth_scopes,
	CASE WHEN typeof(oauth_scopes) = 'text' THEN (
		SELECT group_concat(value, ' ') FROM (
			SELECT value FROM json_each('[' || replace(json_quote(oauth_scopes), ' ', '","') || ']')
			ORDER BY value COLLATE BINARY
		)
	) ELSE '' END
FROM platform_hosted_mcp;

DROP TABLE platform_hosted_mcp;

-- Older Workers cannot enforce a tool list. Keep their reads limited to
-- compatible entries and reject edits that would omit a reviewed restriction.
CREATE VIEW platform_hosted_mcp AS
SELECT name, label, url, description, visibility, revision, oauth_scopes
FROM platform_hosted_mcp_choices
WHERE tool_set = '';
