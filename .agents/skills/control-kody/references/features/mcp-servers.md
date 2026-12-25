# MCP servers

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /@jane/-/mcp-servers --contains 'MCP'
```

## Assert

- `/@{$orgSlug}/-/mcp-servers`, `/account/mcp-servers`,
  `/account/mcp-oauth-clients`
- OAuth callback: `/account/mcp-servers/oauth/callback`
