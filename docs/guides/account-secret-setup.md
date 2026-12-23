---
id: connect_secret
title: Ask the user to save a secret, API key, or token
summary:
  Send the user a prefilled secret setup link when they must type a secret value
  such as an API key, PAT, or token into Kody themselves. Covers the
  /connect/secret-set URL and its parameters, including provider matching and
  links for package needs, plus host and package approvals.
category: platform
---

# Ask the user to save a secret, API key, or token

Use the hosted Key form whenever the user needs to enter a secret value such as
an API key or personal access token. Both `/connect/credential?kind=secret` and
`/connect/secret-set` open the same form. Send the URL and wait until the user
confirms they saved the key.

If the secret will power a downstream package or package app, open
`search({ entity: "guide:integration_bootstrap" })` before building that
package. For the common non-OAuth path after bootstrap, open
`search({ entity: "guide:secret_backed_integration" })`. This guide covers the
secret-collection step only.

## Prefill the secret form with a setup link

In-app "New secret" from `/@<slug>/-/secrets` opens `/@<slug>/-/secrets/new`
without query params. Prefill links to `/@<slug>/-/secrets/new` that include
`name` redirect to `/@<slug>/-/credentials/new?kind=secret&...` so agent links
do not land on the general secrets list.

## When to use `/connect/secret-set`

Use it when:

- the user must provide a sensitive value
- a named secret needed for `fetch` placeholders or a named lookup (for example
  `secretJwtSign`) is missing
- the user needs to rotate a stored secret value

Send the setup URL and have the user review **Allowed hosts**, then paste the
secret into **Value**.

## URL format

Provide the user a URL like:

`https://<your-kody-origin>/connect/credential?kind=secret&kindMode=required&name=exampleApiKey&description=Example%20API%20key&expiresAt=2026-12-01T00:00:00.000Z&allowedHosts=api.example.com,uploads.example.com&scope=user&allowedPackages=pkg_123`

## Query params

| Param             | Description                                                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`            | On `/connect/credential`, preselects `secret` (Key, the default), `url`, `login`, `signing`, `oauth`, or `mcp`. The legacy `/connect/secret-set` URL ignores this parameter.                                                                           |
| `kindMode`        | `hint` (default) preselects the kind but allows changes. `required` locks a specified kind.                                                                                                                                                            |
| `name`            | Prefills the credential name (for example `exampleApiKey`). The Key form requires a name to save.                                                                                                                                                      |
| `provider`        | Prefills the provider slug (1 to 64 lowercase letters, digits, or hyphens). Either the package need's explicit provider or its fallback need key must be a valid slug; fix an invalid explicit provider on the need before putting it in a setup link. |
| `description`     | Prefills the human-readable description.                                                                                                                                                                                                               |
| `expiresAt`       | Prefills Kody's cutoff for sending the secret, separate from the provider token's expiration. Use UTC ISO (`2026-12-01T00:00:00.000Z`) or a `YYYY-MM-DD` date stored as midnight UTC. Omit it for a new Key with no expiry.                            |
| `allowedHosts`    | Prefills the editable **Allowed hosts** field. For Keys, use comma-separated public host names or repeat the parameter.                                                                                                                                |
| `allowedPackages` | Comma-separated saved package IDs to review for approval. Repeated parameters also work. Ignored for package-scoped Keys.                                                                                                                              |
| `scope`           | For Keys, `user` (org-wide by default) or `package`.                                                                                                                                                                                                   |
| `packageId`       | Saved ID of the package that owns the Key. Required with `scope=package`. If supplied without `scope`, selects package scope.                                                                                                                          |
| `forPackage`      | Kody ID of the package declaring the need. For Key, URL, login, and signing saves, use with `need` to offer a link after saving that makes the credential your default for that need. MCP links (`kind=mcp`) do not offer this link.                   |
| `need`            | Need key declared by `forPackage`.                                                                                                                                                                                                                     |
| `loginExchange`   | For `kind=login`, prefills the [login exchange](../contributing/contracts/credential-mappings-api.md#credential-creation-link) from JSON.                                                                                                              |
| `url`             | For `kind=mcp`, passed with `name` to the add-server form.                                                                                                                                                                                             |
| `org`             | On `/connect/credential` and `/connect/secret-set`, selects the workspace by slug. The workspace-scoped URL uses the slug in its path.                                                                                                                 |

Package needs match by provider and kind, not by the Key's name. If you leave
`provider` blank, an org-wide Key is not automatically matched to the need, even
if the names agree. The `forPackage` and `need` parameters identify the need for
the approval link; they do not set the provider.

If a need key or explicit provider is not a valid slug (for example,
`OPENAI_API_KEY` or `Stripe_API`), set a valid explicit provider slug on the
need and use that slug in the link. If you cannot change the need, omit the
invalid provider and have the user pick the Key explicitly.

The link has no parameter for a Key's header name or format. If the service
needs something other than the default Bearer header, save the Key first, then
[configure its `inject` setting](./credentials.md#key).

The legacy `/connect/secret-set` URL opens the Key form. It preserves
`kindMode`, so `kindMode=required` locks the form to Key. To preselect a
different kind, use `/connect/credential`. On the legacy URL, `allowed-host`
maps to `allowedHosts`, and `package` and `package_id` map to `allowedPackages`.

## Approval policy reminders

The form lowercases and deduplicates approved hosts. For replacements it starts
with current plus suggested hosts; a blank field keeps the current list. A new
Key with no approved hosts sends nowhere. See
[host approval](./credentials.md#host-approval) for adding hosts later.

## Package approval URLs (after a package exists)

Follow [package approval](./credentials.md#package-approval). Use the link
returned by `resourceLock` or the save/publish result; prefer the bulk link for
several Keys.

## Agent instructions

Send the form link, not a chat request for the value. Wait for confirmation,
then follow the
[non-OAuth smoke test](./secret-backed-integration.md#default-recipe) and
[credential mapping](./credentials.md#picking-a-credential).
