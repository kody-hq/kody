---
id: api_versioning
title: API versioning and deprecation
summary:
  How Kody versions the HTTP Open API under /v1, signals deprecations, and
  migrates without breaking people and their packages.
category: platform
---

# API versioning and deprecation

Kody’s public HTTP API is versioned under `/v1` at
[api.kody.codes](https://api.kody.codes). The OpenAPI document is at
[/openapi.json](https://api.kody.codes/openapi.json); interactive docs are at
[api-docs.kody.codes](https://api-docs.kody.codes).

## Principle

Within `/v1`, prefer additive changes: new operations, optional fields, and
error codes clients can ignore. See
[No breaking changes](../principles/no-breaking-changes.md).

## When something must change

Ship a codemod when possible; otherwise announce early with agent prompts or
manual steps. Keep the old behavior through a deprecation window based on age,
migration difficulty, and impact. After the window, finish dual-write and shim
cleanup before removing the old shape.

## How deprecation is signaled

When an operation, field, or path is deprecated:

- The OpenAPI document marks it deprecated and describes the replacement.
- HTTP responses may include `Deprecation` and `Sunset` headers once something
  is actually deprecated (we do not send those headers preemptively).
- Docs and [`/llms.txt`](/llms.txt) point at the replacement guide.

## Current deprecations

This is the formal deprecation list; every row is tracked by a cleanup issue.

| operationId          | route                                       | replacement                                                              | deprecated | sunset     | cleanup                                              |
| -------------------- | ------------------------------------------- | ------------------------------------------------------------------------ | ---------- | ---------- | ---------------------------------------------------- |
| `secretLock`         | `POST /v1/secrets/lock`                     | `resourceLock` (POST `/v1/resource-locks`) with kind `"secret"`          | 2026-10-24 | 2027-01-22 | [#4322](https://github.com/kody-hq/kody/issues/4322) |
| `secretProviderLock` | `POST /v1/secret-providers/{provider}/lock` | `resourceLock` (POST `/v1/resource-locks`) with kind `"secret_provider"` | 2026-10-24 | 2027-01-22 | [#4322](https://github.com/kody-hq/kody/issues/4322) |
| `integrationLock`    | `POST /v1/integrations/{name}/lock`         | `resourceLock` (POST `/v1/resource-locks`) with kind `"integration"`     | 2026-10-24 | 2027-01-22 | [#4322](https://github.com/kody-hq/kody/issues/4322) |
| `mcpServerLock`      | `POST /v1/mcp-servers/{server}/lock`        | `resourceLock` (POST `/v1/resource-locks`) with kind `"mcp_server"`      | 2026-10-24 | 2027-01-22 | [#4322](https://github.com/kody-hq/kody/issues/4322) |

## Rate limits

Edge rate limits on `api.kody.codes` return HTTP `429` with `Retry-After`
(seconds) and a `RateLimit-Policy` advertisement. Entitlement and plan-cap
limits also use `429` with the same error envelope and a `Retry-After` hint.
Prefer backing off for at least that many seconds before retrying.

## Related

- [Open API](./open-api.md) - minting tokens and calling operations
- Engineering principle:
  [No breaking changes](../principles/no-breaking-changes.md)
