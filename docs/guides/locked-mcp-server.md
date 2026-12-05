---
id: locked_mcp_server
title: Lock an MCP server to a package
summary:
  Connected MCP servers expose every discovered tool to execute and every
  package. Lock the server to a thin package so only that published surface can
  call it.
category: platform
---

# Lock an MCP server to a package

Lock a remote MCP connector to a named package so ad hoc code and other packages
cannot use it. This is a runtime resource lock, not a publish lock. For OAuth
integrations use `resourceLock({ kind: 'integration', name, package_id })`.

## What the lock does

**Usage** on the saved server (`usage_mode` on `mcp_server_settings`):

- **Any context** (default) - execute and every package can call
  `kody.mcp["name"]`.
- **Specific packages** - only the listed saved package ids can call it. Ad hoc
  execute is denied. Other packages are denied.

Tokens stay in the per-user MCP client hub. Disable still hides tools for
everyone; lock leaves the connection up and narrows who may use it.

`resourceLock({ kind: 'mcp_server', server, package_id })` on a server that any
context can use switches it to packages mode and adds that package id (status
`locked`). Once the server is locked, agents cannot add packages. Unlocking or
removing a grant is website-only at `/@<slug>/-/mcp-servers/:serverId`.

## The loop

1. **Connect the server.** Follow
   [Connect remote MCP servers](../use/mcp-client-servers.md) (`mcpServerAdd`,
   authorize if needed). Confirm tools with `mcpServerList`.
2. **Name the grant.** "This package may call these tools. Execute may not."
   Write that in README `## Intent` and in the export JSDoc Purpose.
3. **Save a thin wrapper package.** Follow `package_authoring`. Give it its own
   package name leaf. The export calls `kody.mcp["server-name"]` for the allowed
   tools only. Do not re-export the whole server.
4. **Publish, then lock.** After the first successful publish, call
   `resourceLock({ kind: 'mcp_server', server, package_id })` with the server id
   or name and the saved `package_id` (or set Usage on
   `/@<slug>/-/mcp-servers/:serverId`). Say so in chat so the owner knows unlock
   is a website click.
5. **Smoke-test from the package, not execute.** Invoke the named export. A
   later `execute` that calls `kody.mcp["server-name"]` should fail with the
   account URL.

## Later grants

`resourceLock({ kind: 'mcp_server', server, package_id })` with another
`package_id` on a locked server adds nothing. It returns status
`approval_required` and an `approval_url`
(`/@<slug>/-/mcp-servers/:serverId?package_id=...`). Send the owner that link;
the package can call the server only after they click **Approve**. The owner
removes a grant or returns the server to any context on the same page.

If a package needs the lock off, send the owner to
`/@<slug>/-/mcp-servers/:serverId`. Do not invent an unlock capability.

## When to load this guide

Load `locked_mcp_server` when someone wants a connected MCP server that execute
must not call, when a home or third-party MCP is coarser than the intended
package, or when they ask how MCP usage compares to publish lock or
`resourceLock({ kind: 'integration', name, package_id })`. For connecting the
server, load the [usage page](../use/mcp-client-servers.md) and
`local_mcp_tunnels` for home LAN servers. For holding a published tree still,
load `locked_gmail_drafts` and
[Packages → Publish lock](../use/packages.md#publish-lock).
