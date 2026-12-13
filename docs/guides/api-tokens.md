---
id: api_tokens
title: 'API tokens (API keys): list, revoke, delete, rotate'
summary:
  List, inspect, rotate, and revoke your Kody API tokens (kody_at_ API keys)
  with tokenList / tokenGet / tokenRotate / tokenRevoke. These are Open API
  operations, reachable from the MCP api tool, HTTPS, or `kody api`, not from
  execute.
category: platform
---

# API tokens (API keys)

Kody API tokens (`kody_at_…`, sometimes called API keys) authenticate the
[Open API](./open-api.md), the CLI, and CI. There is no account UI for them: you
manage them with these Open API operations.

| Task                     | `operationId`        | Needs scope    |
| ------------------------ | -------------------- | -------------- |
| List your tokens         | `tokenList`          | `token:read`   |
| Inspect one token        | `tokenGet`           | `token:read`   |
| Revoke a token           | `tokenRevoke`        | `token:delete` |
| Rotate a token           | `tokenRotate`        | `token:delete` |
| Mint a token             | `tokenCreate`        | none           |
| Revoke the calling token | `tokenRevokeCurrent` | none           |

Scopes apply when the caller is itself an API token. The MCP `api` tool runs as
you, so it can list and revoke any of your tokens.

In an org where your role lacks `token:read` or `token:delete`, `tokenList`,
`tokenGet`, and `tokenRevoke` still reach the tokens bound to your own
[profiles](./profiles.md) in that org, so you can find and revoke one without
revoking the profile.

## Revoke a token

1. List tokens and find the one to revoke by `name`, `scopes`, or
   `last_used_at`:

   ```json
   { "operationId": "tokenList" }
   ```

2. Revoke it by `id` (the part after `kody_at_` and before `_`):

   ```json
   { "operationId": "tokenRevoke", "params": { "token_id": "<id>" } }
   ```

Revoking is how you delete a token. Revocation is immediate. Anything still
using the token gets `401 API token was revoked.`

## Where to call these

- **MCP:** Call `api` with the JSON above.
- **CLI:** After `npx @kodycodes/cli login`, run
  `npx @kodycodes/cli api tokenList` or
  `npx @kodycodes/cli api tokenRevoke --params '{"token_id":"<id>"}'`.
  Precedence: `--token`, `KODY_API_TOKEN`, then the saved credential. Check the
  selection with `kody whoami`. A legacy token from the separate API-token slot
  migrates only if no credential is saved and neither `--org` nor `KODY_ORG` is
  set. Terminal `kody login` tries to remove that slot and reports failure.
  Desktop login (`KODY_CREDENTIAL_SOURCE=login`) ignores it. See
  [Local CLI execute](./local-execute.md).
- **HTTPS:** `GET /v1/tokens` or `DELETE /v1/tokens/{token_id}` with
  `token:read` or `token:delete` respectively.

These are Open API operations, not `execute` capabilities. Search returns the
guide, not a callable capability.

## Only `search` and `execute` in your tool list?

Kody's MCP server advertises `search`, `execute`, and `api` to every signed-in
account on every plan; nothing gates `api` by tier, scope, or client. If your
agent only sees `search` and `execute`, its MCP client has not picked up the
current tool list.

- **ChatGPT:** ChatGPT does not refresh Kody's tool list after reconnect, so
  `api` stays missing. Use the Kody CLI (see
  [Connect your agent](../use/connect-your-agent.md)):
  `npx @kodycodes/cli api tokenList` and
  `npx @kodycodes/cli api tokenRevoke --params '{"token_id":"<id>"}'`.
- **Other clients:** refresh the Kody server's tools (reconnect it, or restart
  the client) and `api` appears. Until then, use the CLI commands above.
