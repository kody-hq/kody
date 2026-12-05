---
id: local_mcp_tunnels
title: Connect a home MCP server
summary:
  Run an MCP server beside a vault, CLI, or home device, publish it with
  Cloudflare Tunnel and Access, and connect its HTTPS URL to Kody.
category: platform
image: /images/kody-home-nas.webp
imageAlt: Kody in a living room with his hand on a logo-free home NAS
ogImage: /images/kody-home-nas-og.jpg
---

# Connect a home MCP server

Expose a narrow MCP server over protected HTTPS to let Kody call tools on your
home network. Kody cannot reach your `localhost` or LAN directly. Start with
[home-mcp-starter](https://github.com/kody-bot/home-mcp-starter), then connect
its URL and inspect tools with `search({ entity: "mcp-server:<name>" })`.

## Use cases

Use a narrow local server for notes or vaults, LAN devices, or allowlisted CLI
commands. Do not expose an unrestricted filesystem or shell. Kody itself stays
up if the NAS goes offline, but jobs calling the tunnel still depend on the NAS.

## The pattern

Local MCP → Cloudflare Tunnel (no inbound port) → Access for human consent,
server OAuth for tools. The starter serves Streamable HTTP `/mcp` (protocol
`2026-07-28`), CIMD only, no DCR.

## 1. Run the server next to the resource

Start from the starter (Node 24 or Docker):

```bash
git clone https://github.com/kody-bot/home-mcp-starter.git
cd home-mcp-starter
cp .env.example .env
npm install
npm run dev
```

Or run the published image. See the starter's
[Docker guide](https://raw.githubusercontent.com/kody-bot/home-mcp-starter/main/docs/docker.md).

Bind the process to a local interface and confirm `/health` and the MCP endpoint
before adding a tunnel. Keep authorization checks in the MCP server; the tunnel
is transport, not a replacement for tool-level policy.

Replace the example notes tools with adapters for your vault, devices, or CLIs.
The starter's
[adding-tools guide](https://raw.githubusercontent.com/kody-bot/home-mcp-starter/main/docs/adding-tools.md)
covers schemas, destructive hints, and why unrestricted shells do not belong
here.

## 2. Publish it with Cloudflare Tunnel

Route a
[Cloudflare Tunnel](https://raw.githubusercontent.com/kody-bot/home-mcp-starter/main/docs/cloudflare-tunnel.md)
to the origin (typically `http://127.0.0.1:4040`). Run the connector as a
service. Set `HOME_MCP_PUBLIC_BASE_URL` to the public HTTPS origin without
trailing slash; issuer, endpoints, and RFC 8707 `resource` derive from it. Paste
the matching `https://home.example.com/mcp` in Kody.

## 3. Put Access in front of the human authorize route

In
[Cloudflare Access](https://raw.githubusercontent.com/kody-bot/home-mcp-starter/main/docs/cloudflare-access.md),
allow authorized humans on `/authorize` and `/`. Bypass `/mcp`, `/token`,
`/revoke`, `/.well-known`, and `/health`; keep server OAuth on `/mcp`. Use the
well-known documents to build policies. Kody supports one `Authorization` value,
not Access service-token header pairs. Use separate grants per account and
enforce tenant isolation in the server.

## 4. Connect the public MCP URL to Kody

[Add a server](../use/mcp-client-servers.md#add-a-server) with the public HTTPS
URL, pass Access, and approve. Confirm `mcpServerList`, then
`search({ entity: "mcp-server:home" })` or `search({ domain: "mcp:home" })`.
Smoke-test `home_get_metadata` before a write.
[Allowlist the origin, callback, and CIMD client ID](../use/mcp-client-servers.md#oauth-allowlists-common-failure);
use your deployment's origin if self-hosted.

## Security checklist

- Expose an MCP endpoint, not a general-purpose shell or filesystem server.
- Restrict the local process to the smallest vault, command set, or device set.
- Never share connector credentials between Kody accounts. On a shared endpoint,
  enforce tenant isolation for credentials, authorization state, and every
  local-resource lookup.
- Keep MCP authentication enabled even where Access allows protocol traffic.
- Review Access logs, MCP server logs, and Kody activity after a smoke test.
- Rotate MCP grants and tunnel credentials if the connector machine is lost or
  rebuilt.
- Remove the Kody MCP connection and disable the tunnel when the local
  capability is retired.
