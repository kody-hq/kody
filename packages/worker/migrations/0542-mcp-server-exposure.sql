-- Which prompts, resources and resource templates of a connected MCP server
-- Kody publishes on its own /mcp endpoint. NULL means none.
ALTER TABLE mcp_server_settings ADD COLUMN exposure_json TEXT;
