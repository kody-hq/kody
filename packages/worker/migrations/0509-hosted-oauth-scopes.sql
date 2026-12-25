-- Public OAuth scope names for newly added hosted servers. NULL keeps SDK discovery.
ALTER TABLE platform_hosted_mcp ADD COLUMN oauth_scopes TEXT;
