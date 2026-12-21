---
id: connect_secret
title: Ask the user to save a secret, API key, or token
summary:
  Send the user a prefilled secret setup link when they must type a secret value
  such as an API key, PAT, or token into Kody themselves. Covers the
  /connect/secret-set URL and its parameters (name, description, allowed hosts,
  expiry as expiresAt, scope), approval policy, and post-hoc package approval
  URLs including bulk approve.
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

| Param             | Required | Description                                                                                                                                                                                                                                                           |
| ----------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | yes      | Secret name (for example `exampleApiKey`).                                                                                                                                                                                                                            |
| `description`     | no       | Human-readable description shown in the UI.                                                                                                                                                                                                                           |
| `expiresAt`       | no       | Optional. Kody’s cutoff for sending the secret, separate from the provider token’s own expiration. UTC ISO (`2026-12-01T00:00:00.000Z`) or a `YYYY-MM-DD` date stored as midnight UTC. Prefills Expires. Leave omitted and Kody keeps the secret until it is deleted. |
| `allowedHosts`    | no       | Comma-separated public host names. Prefills the editable **Allowed hosts** field. Repeated parameters also work.                                                                                                                                                      |
| `allowedPackages` | no       | Comma-separated saved package ids to review for approval.                                                                                                                                                                                                             |
| `scope`           | no       | `user` (default) or `package`.                                                                                                                                                                                                                                        |
| `packageId`       | no       | Required when `scope=package`. Use the saved package id that owns the secret.                                                                                                                                                                                         |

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
