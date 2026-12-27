---
id: locked_mcp_server
title: Lock an MCP server to a package
summary:
  Restrict a connected MCP server to specific packages and wrap the tools you
  need in a thin published export.
category: platform
---

# Lock an MCP server to a package

## What the lock does

**Usage** on the saved server (`usage_mode` on `mcp_server_settings`):

- **Any context** (default) - the usage setting does not restrict which
  execution contexts can call `kody.mcp["name"]`.
- **Specific packages** - the
  [runtime usage check](../../packages/worker/src/credentials/mcp-resolver.ts)
  denies ad hoc execute and packages whose IDs are not listed
  ([access tests](../../packages/worker/src/mcp-client/package-access.node.test.ts)).

The same check covers prompts, resources, watches, tasks and events, and the
`mcp.server.event`, `mcp.server.catalog.changed` and
`mcp.server.resource.updated` subscriptions of a package that is not listed are
not delivered.

This is a runtime resource lock, not a publish lock. It restricts access by
package, not by tool: expose only the tools callers need in your wrapper.

## Publish and lock

1. **Connect the server.** Follow
   [Connect remote MCP servers](../use/mcp-client-servers.md).
2. **Name the grant.** "This package may call these tools. Execute may not."
   Write that in README `## Intent` and in the export JSDoc Purpose.
3. **Save a thin wrapper package.** Follow
   [Package authoring](./package-authoring.md). Give it its own package name
   leaf.
4. **Publish, then lock.** After the first successful publish, call
   `resourceLock({ kind: 'mcp_server', server, package_id })` with the server id
   or name and the saved `package_id`. For an **Any context** server, the
   [first lock switches it to Specific packages](../../packages/worker/src/mcp-client/settings-service.node.test.ts)
   with that package as its sole grant (status `locked`).
5. **Smoke-test the wrapper.** Invoke the named export.

## Change grants

For an unlisted package on a locked server, `resourceLock` returns
`approval_required` and an `approval_url`
[without changing the grants](../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts).
Send the link to someone with `integration:write` on the server so they can
select **Approve**.

Use **Usage** at `/@<slug>/-/mcp-servers/:serverId` to remove grants or switch
back to **Any context**.
[The settings action checks `integration:write` on the server](../../packages/worker/src/app/handlers/account-mcp-servers.ts).

## Related

- [Package approval for OAuth integrations](./credentials.md#package-approval)
- [Publish lock](../use/packages.md#publish-lock)
