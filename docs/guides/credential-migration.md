---
id: credential_migration
title: Migrate legacy credential references
summary:
  Replace credential placeholders, name-based picks, and bundled secret mounts
  with declared needs, credential ID mappings, and scoped clients.
category: platform
---

# Migrate legacy credential references

For new packages, start with the [Credentials guide](./credentials.md). Use this
page to update packages that still rely on legacy credential references.

## Secret mounts for bundled dependents

Keep a legacy `kody.secretMounts` alias until `static_dependents` shows no stale
bundle calls `packageSecrets.get`. Publish reports kept aliases and warns which
dependents would break on removal.

Bundled code looks up the dependency's current published mount, never a pinned
or historical alias. The mounted secret name (not the alias) needs an untyped,
`secret`, or `signing` stamp slot; otherwise `credential_need_undeclared`. A
fresh lookup, Use, and package approval still apply. Deleting the secret stops
old callers. New source using the legacy getter fails publish; a dependent
cannot declare a call under the dependency's stamp. Mounts resolve on the
package's own job, app, subscription, or HTTP surface.

Migrate the dependency to `credential(key)`, republish dependents, then remove
the mount.

## Migrating from placeholders

Placeholder references (secret and integration-token templates written into a
request, with or without a scope suffix), `kody.secretMounts` with
`packageSecrets` refs, `createAuthenticatedFetch(name)`, vault provider
templates, and name-based provider settings are **legacy**. Existing references
can still resolve during migration. For eligible Key placeholders, the
[legacy resolver](../../packages/worker/src/secrets/legacy-placeholder-gateway.ts)
checks a mapped credential ID before using name lookup. Retirement is tracked
separately
([ADR 0068 sunset amendment](../contributing/architecture/credentials.md#amendment-2026-11-19-credential-reference-sunset)).
Do not add new legacy references, and do not paste the old template into docs,
prompts, or examples.

The
[placeholder publish check](../../packages/worker/src/credentials/legacy-placeholder-publish-gate.ts)
rejects added executable placeholder sites relative to the serving commit (an
empty baseline for a first publish). An incomplete serving baseline produces a
warning instead of counting every site as new. Without detected additions,
retained sites or an incomplete proposed scan can also produce a warning. A
complete scan that adds sites can still pass with a warning when the source
passes the
[rollback check](../../packages/worker/src/credentials/legacy-migration-sites.ts)
for the immediately preceding serving snapshot.

Publish also warns when the
[token scanner](../../packages/worker/src/package-codemods/codemods/0010-detect-legacy-credential-patterns.ts)
finds `secretJwtSign` or `oauthClientCredentials` calls without a literal
`tokenFormat` of `'client'` or `'structured'`. Use `tokenFormat: 'client'` and
call `client.fetch()`.

For an operator-assisted migration, see
[codemod 0022](../contributing/package-codemod-catalog.md#0022-migrate-legacy-credentials).

When the [fetch gateway](../../packages/worker/src/mcp/fetch-gateway.ts) records
legacy placeholder use, it adds `x-kody-legacy-credential-warning` to the
response; sandboxed execute also logs that warning.

To move a package, declare each service in `kody.credentials`. Use
`credentialMappingPropose` or the package's **Default mappings** tab to map a
need to a credential ID. For an executor need in a direct run, set **Your
default** and use `credential(key)`. For a publisher need, use the **Org
default** and `credential(key)`. For an executor need in an app, use
`credential.visitor(key)` instead: the visitor picks the credential at consent.
See the [app credential recipes](./credentials.md#app-credential-recipes).

Publish and check one request on each surface that uses the migrated need.
Publish stamps declared needs without inferring them from source. For example, a
stamped package's Key placeholder for an undeclared name fails at runtime with
`credential_need_undeclared`
([runtime enforcement test](../../packages/worker/src/credentials/credential-need-enforcement.node.test.ts)).

A publish result may include `legacy_credential_migration` with a status and
reason per affected need. `eligible` means the binding proof passed; `bound`
means Kody wrote the org mapping. If the
[write guard](../../packages/worker/src/credentials/legacy-migration-approvals.ts#L534-L551)
refuses an eligible write, the outcome is `approval_required` with reason
`write_guard_refused`.

Saving a `body`, `path`, or `composition` request profile on a Key immediately
stops all legacy placeholder fills for that Key. A composition call through
`credential(key).fetch` needs the saved profile to fill its request. Publish the
updated code and save the profile together as one cutover. Remove the profile
before rolling back to code that uses placeholders.

| Legacy use                                                                 | Replacement                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A secret filled into a request header                                      | `credential(key).fetch(url, init)`; set the Key's **inject** when the header is not `Authorization: Bearer` ([Key](./credentials.md#key))                                                                                                                                                                                                       |
| A secret filled into the query string                                      | Key inject `{ kind: 'query', param }`                                                                                                                                                                                                                                                                                                           |
| A secret filled into the URL path                                          | A URL credential for a secret URL prefix ([URL](./credentials.md#url)), or an approved path profile ([Approve an exact request](./credentials.md#approve-an-exact-request))                                                                                                                                                                     |
| A secret URL path segment and a Bearer token from another Key              | An approved composition profile with a `path` site for the segment and an `Authorization` header site for the Bearer token. Call `credential(key).fetch` with the approved endpoint, including its literal `:credential` segment ([Exact request profiles](../contributing/credential-request-profiles.md)).                                    |
| A secret filled into a JSON body field                                     | An approved body or composition profile on the Key ([Approve an exact request](./credentials.md#approve-an-exact-request)); form-encoded bodies have no profile yet                                                                                                                                                                             |
| An integration token, or `createAuthenticatedFetch(name)`                  | `credential(key).fetch` on an OAuth need; the client refreshes once on a 401 ([OAuth](./credentials.md#oauth))                                                                                                                                                                                                                                  |
| A password or refresh token in a login, session, or token body             | A Login credential; Kody runs the exchange ([Login](./credentials.md#login))                                                                                                                                                                                                                                                                    |
| `secretJwtSign`, `secretHeaders.basic`, or an HMAC over a secret           | `credential(key).sign(...)` ([Signing](./credentials.md#signing)); Key inject `{ kind: 'basic', ... }` or a composition profile for Basic auth from two values. Use `tokenFormat: 'client'` on JWT signing or `oauthClientCredentials`, then `client.fetch()`                                                                                   |
| A vault provider template                                                  | A vault-backed Key used through `credential(key)` ([Custom secret providers](./secret-providers.md#use-a-vault-backed-key))                                                                                                                                                                                                                     |
| A fetch that quotes template text                                          | Set `x-kody-secret-resolution: headers-only` to skip URL and body substitution or `off` to skip all substitution ([gateway implementation](../../packages/worker/src/secrets/legacy-placeholder-gateway.ts); see [Mentioning placeholders without resolving them](../use/secrets-and-values.md#mentioning-placeholders-without-resolving-them)) |
| `kody.secretMounts` and `packageSecrets.get`                               | A `kody.credentials` need and `credential(key)` ([Secret mounts](#secret-mounts-for-bundled-dependents)). `credential()` never opens a session-scope Key, so save a session-scope value as an org Key first                                                                                                                                     |
| Name picks (`credentials: { github: 'work' }`, `--credential github=work`) | ID picks (`{ github: { id } }`, `--credential github=id:<credential id>`) so a rename never changes the result                                                                                                                                                                                                                                  |

The gateway rules that existing legacy code still relies on are in
[Legacy placeholders](../use/secrets-and-values.md#legacy-placeholders).

The runtime logs a
[deprecation warning](../../packages/worker/src/package-runtime/package-secret-get-warning.ts)
at most once per `packageSecrets` helper instance for `get()`, not `has()`. Use
a declared need and `credential(key)` instead.

## Legacy runtime names

For legacy runtime names, `prefix: true` on `google` covers `google` and
`google-work`, not `googlework`; it works with no kind, `secret`, or `oauth`.
`credential(key)` still takes the exact key.

Stored app versions with `ownerCredentialForVisitors: true` still work, but
publish warns on that flag. Use `supplier: "publisher"` in authored manifests.
