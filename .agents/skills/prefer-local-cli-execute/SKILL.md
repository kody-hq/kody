---
name: prefer-local-cli-execute
description: >
  Run Kody modules and smoke tests with @kodycodes/cli execute. Use when
  choosing an execution path or bootstrapping CLI credentials from MCP.
---

# Prefer local CLI execute

Use `execute` with Node 22.19+ and the CLI. In this repo, `pnpm install`
prepares the workspace CLI. Local CPU is not billed as hosted compute; proxied
capabilities still meter. See
[`guide:local_execute`](../../../docs/guides/local-execute.md).

## Command

If already on MCP, call `api` with:

```json
{ "operationId": "cliCredentialBootstrap", "params": {} }
```

Run the returned `cli_command`, then run the module:

```sh
pnpm dlx @kodycodes/cli execute --code 'import { kody } from "kody:runtime"; export default async () => kody.metaGetCurrentUser({})'
```

Omit `scopes` for the login-equivalent set and `lifetime` for a refreshable
credential. `short` can expire during a CI wait. Interactive humans can run
`pnpm dlx @kodycodes/cli login`; unattended CI can set `KODY_API_TOKEN`. Never
paste a token into chat. Use a static `kody:@…` import for saved packages.

## Failure

Follow CLI error hints. Use `cliCredentialBootstrap` again while connected to
MCP. If local cannot run, use the [Open API](https://kody.codes/docs/open-api)
(`guide:open_api`) or MCP `api` for direct operations. Pass `--remote` to run a
module on Kody using your default chain. For priority and git reuse, see
[CLI credentials](../../../packages/cli/README.md#which-credential-a-command-uses)
and
[bootstrap](../../../docs/contributing/decisions/0056-cli-credential-bootstrap.md).
