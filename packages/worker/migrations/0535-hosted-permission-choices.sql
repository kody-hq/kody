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

-- Older deployments still read the original table. Leave its rows intact
-- and reject stale writes just like a revision mismatch (no returned row).
CREATE TRIGGER platform_hosted_mcp_stop_legacy_insert
BEFORE INSERT ON platform_hosted_mcp
BEGIN
	SELECT RAISE(IGNORE);
END;

-- The only allowed transition on the old table is to hide a published
-- entry within the same transaction that saved its replacement.
CREATE TRIGGER platform_hosted_mcp_stop_legacy_update
BEFORE UPDATE ON platform_hosted_mcp
WHEN OLD.visibility <> 'published' OR NEW.visibility <> 'draft'
	OR NEW.revision <> OLD.revision
	OR NOT EXISTS (
		SELECT 1 FROM platform_hosted_mcp_choices
		WHERE name = OLD.name AND revision > OLD.revision
	)
BEGIN
	SELECT RAISE(IGNORE);
END;

-- Never serve a stale permission notice to a previous Worker. In particular,
-- do not expose a tool-limited replacement through the old write contract.
CREATE TRIGGER platform_hosted_mcp_retire_previous_listing
AFTER UPDATE ON platform_hosted_mcp_choices
BEGIN
	UPDATE platform_hosted_mcp SET visibility = 'draft'
	WHERE name = OLD.name AND visibility = 'published';
END;
