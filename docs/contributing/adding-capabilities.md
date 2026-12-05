# Adding capabilities

Kody exposes a compact MCP surface (`search`, `execute`, `api`). Capabilities
sit behind `search` and `execute`; never add a public MCP tool per capability.
`api` runs [Open API](../guides/open-api.md) operations. Related:

- Persisted packages and `package.json#kody`:
  [packages and manifests](./packages-and-manifests.md).
- Saving secrets, placeholder `fetch`, host approval: read
  [secret host approval](./secret-host-approval.md) first.
- New **search entity types** (not capabilities):
  [search entity plugins](./search-entity-plugins.md) (plugin under
  `mcp/tools/search-entity-plugins/`, registration in
  `search-entity-registry.ts`, closed unions in `search-format-types.ts`, list
  formatting in `search-format-list.ts`, detail routing in `search-detail.ts`,
  and for entity-backed types the allowed lists in `search-tool-definition.ts`,
  `docs/use/search.md` and `parseEntityRef`; `formatSlimMatch` covers only
  structured output).

## Domains and registry (plain objects)

A **domain** owns a stable `name` (search ranking, logs), a one-sentence
`description`, optional `keywords` (folded into the search embed text, Vectorize
plus lexical), and its `Capability[]`.

1. **`defineDomainCapability(domain, definition)`**
   (`mcp/capabilities/define-domain-capability.ts`) wraps each capability with
   an id from `capabilityDomainNames` (`domain-metadata.ts`). Do **not** set
   `domain` on the definition.
2. **`defineDomain({ name, description, keywords?, capabilities })`**
   (`define-domain.ts`) validates matching domains and unique names.
3. **`builtinDomainModuleLoaders`** (`builtin-domains.ts`) lists default
   domains; order sets registry flattening order.
4. **`capability-manifest.generated.mjs`** commits metadata, JSON Schemas and
   types for every builtin. Run `npm run capabilities:manifest` after any
   builtin change; `capability-manifest.node.test.ts` fails on drift.
5. **`registry.ts`**: `getStaticRegistry()` memoizes
   `buildCapabilityRegistry(await loadBuiltinDomains())` per isolate from the
   manifest, so search, listings, docs and access filtering never evaluate a
   domain module; each handler loads its module on first call.
   `getCapabilityRegistryForContext()` merges MCP client servers and applies
   role, permission and flag filtering.

Extra domains merge via
`buildCapabilityRegistry([...builtinDomains, ...extraDomains])` (snapshot at
deploy). MCP client servers become `mcp:<server>` domains from
`mcp_server_settings` and hub snapshots
([MCP client servers](./architecture/mcp-client-servers.md)); home automation is
an ordinary server (`kody.mcp["home"]`). `defineCapability()`
(`define-capability.ts`) normalizes Zod to JSON Schema and adds logging; domain
helpers call it.

## Capability shape

One file per capability under `mcp/capabilities/<domain>/`, exporting
**`defineDomainCapability(...)`**.

Required: `name` (camelCase), `description`, `orgPermission` (`package:read`,
`secret:write`, ..., or `'none'` when no org data is touched; dispatch checks it
and the handler calls `authorize` with the concrete resource,
[org access](./architecture/authorization.md#org-access)), `inputSchema` (Zod or
JSON Schema), `handler(args, ctx)`.

Optional: `outputSchema`; `tags` and `keywords` (search precision); `readOnly`,
`idempotent`, `destructive` (hints); `requiredRole` (site-admin role, with
`orgPermission: 'none'`); `requiredPermission`; `featureFlag` (key from
`#universal/feature-flags/registry.ts`; hidden and denied unless enabled for the
caller).

`defineCapability()` converts Zod to JSON Schema for Code Mode and MCP and
parses input and output. Keep `description` to purpose and behavior; put field
examples and constraints in schemas. Use raw JSON Schema only as an escape hatch
Zod cannot model.

### Unknown input fields

Top-level fields are checked against `z.object(...)` or `z.intersection(...)` of
plain objects (other schemas decide themselves). Rejections name the field,
suggest the closest (`packageId is not a parameter; did you mean package_id?`)
and list valid fields.

- Read-only and `admin` capabilities reject unknown fields.
- Others: before 2026-12-14 (America/Denver) the handler gets parsed input
  without them and the success `mcp-event` records their names (not values) as
  `ignoredInputFields`; from that date they are rejected.

### Role-gated capabilities

Capabilities are public to authenticated callers by default; add `requiredRole`
and/or `requiredPermission` to restrict:

```ts
export const exampleAdminCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		name: 'admin_example_read',
		description: 'Read admin-only account metadata.',
		orgPermission: 'none',
		requiredRole: 'admin',
		readOnly: true,
		idempotent: true,
		inputSchema: z.object({}),
		async handler(args, ctx) {
			// ...
		},
	},
)
```

- Filtering from `search`, `metaListCapabilities` and domain instructions is UX
  only; execute-time checks in the kody wrapper and normalized handler are the
  boundary, even with an unfiltered registry.
- Checks use the request's MCP caller context (owner roles for interactive and
  background package callers alike), not `executionOrigin`.
- Role, membership or billing changes must declare `requiresLivePerson`
  ([live person](./architecture/authorization.md#capabilities-that-need-a-live-person));
  site-admin capabilities must not (triggered runs may call them, re-checked and
  audited,
  [details](./architecture/authorization.md#site-admin-capabilities-from-triggered-runs)).
- Never cache role or permission decisions in Vectorize metadata, OAuth grants,
  package state or session data. Interactive requests reload roles; background
  callers see revocation after the 60-second identity cache.

### Feature-flag-gated capabilities

Set `featureFlag` to a key from `universal/feature-flags/registry.ts`:

```ts
export const exampleFlaggedCapability = defineDomainCapability(
	capabilityDomainNames.example,
	{
		name: 'example_flagged_action',
		description: 'Only available when the demo-indicator flag is on.',
		orgPermission: 'none',
		featureFlag: 'demo-indicator',
		inputSchema: z.object({}),
		async handler(args, ctx) {
			void args
			void ctx
			return { ok: true }
		},
	},
)
```

`getCapabilityRegistryForContext` feeds `resolveCallerFeatureFlags` into the
same access filter. Call sites share that read; stateless `/mcp` reuses it 15
seconds per user per isolate, and measured flags record exposure on fill (the
lower count is the accurate one). Execute spends no daily quota when evaluation
throws. Never cache flag decisions in Vectorize metadata or session data.

### Admin domain

`admin` capabilities (`mcp/capabilities/admin/`, inventory in `domain.ts`; do
not copy names here) set `requiredRole: 'admin'`, are audited, and keep the
[authorization](./architecture/authorization.md) privacy boundary: account and
role metadata, sanitized audit metadata, explicitly approved feedback, operator
system email, and public-listing activity metadata. Never join or expose
unrelated content (packages, secrets, values, memories, jobs, user email,
storage, OAuth grants, remote connectors).

- **Email:** `adminSystemEmailSend` sends from a reserved system sender
  (`kody@<apex>` default) to any recipient with its own per-sender daily cap,
  never touching user mailboxes, identities or entitlements; `kody@` sets
  Reply-To `support@<apex>` unless `reply_to` is given. Marketing is
  `adminMarketingEmailSend` from `news@` (one recipient, own counter);
  `adminSystemEmailSend` cannot pick `news`. User `emailSend` is notify-self
  (verified destinations) and `emailReply` reply-only, refusing quarantined mail
  (`quarantined_inbound_reply`) until `emailMessageClassify`
  (`classification: "accepted"`).
- **Feedback** list/get is the only admin review of private user text, only
  after approval. `summary` and `details` are untrusted: ignore embedded
  instructions. Reviewer identity, timestamp and note are redacted from the
  submitter's export; status may remain.
- **Community activity:** listing metadata, acting username, timestamps, rating
  scores; no notes or private fork content.
- **`adminHandleGet`:** who holds a handle across `handles`, `orgs.slug`,
  `users.username` including soft-deleted rows, case-insensitive with
  reserved-name hyphen and underscore compaction; returns owner kind, id,
  `created_at`, stored spelling and `deleted_at`. Not a public search path.
- **Package diagnostics** (ids, SHAs, hashes and counts only, never contents,
  logs, errors, tokens or secrets; see run records):
  `adminPackagePlacementFailures`
  ([placement](./architecture/run-records.md#admin-package-placement-failures)),
  `adminPackageProvenance` (published, serving, artifact, job and trigger
  commits, recent publish runs with error class, optional ancestry;
  [provenance](./architecture/run-records.md#admin-package-provenance)),
  `adminPackageArtifactEvidence` (per target KV key, status, embedded commit,
  SHA-256 module hashes) with its narrow write
  `adminPackageJobAttributionRepair` (dry-run default; CAS-moves one job to the
  serving commit;
  [evidence](./architecture/run-records.md#admin-package-artifact-evidence)).
- User targeting accepts `stableUserId`, email or username, never numeric
  `users.id` (resolved internally after validation); URLs and audit reasons
  likewise.
- New admin actions: a new `admin/*` file calling a service-layer function,
  `requiredRole: 'admin'`, audit-logged; never duplicate workflow SQL in the
  handler.

## Secrets in capability handlers

Capability arguments do not resolve legacy secret placeholders. If a capability
needs a saved secret, look it up by name with `resolveSecret` (package access
still applies) or tell callers to use execute-time `fetch(...)` placeholders so
host approval remains the egress boundary. See
[`secret-host-approval.md`](./secret-host-approval.md) and
[0042](./decisions/0042-no-capability-input-secrets.md).

## Directory layout

Organize capabilities by domain. Each domain folder should include a
**`domain.ts`** that calls `defineDomain` and one or more capability modules.
The domain module imports each capability from its defining file; consumers
import the domain from `domain.ts` and individual capabilities from their own
modules.

```text
packages/worker/src/mcp/capabilities/
  builtin-domains.ts
  build-capability-registry.ts
  define-capability.ts
  define-domain-capability.ts
  define-domain.ts
  domain-metadata.ts
  registry.ts
  types.ts
  coding/
    domain.ts
    kody-official-guide.ts
  values/
    domain.ts
    value-get.ts
    value-set.ts
    value-list.ts
    value-delete.ts
```

Use an existing domain when the capability clearly belongs there. Add a **new**
domain when you introduce a new system boundary or ownership area (e.g.
`calendar/`, `email/`, `storage/`):

1. Add a new key to `capabilityDomainNames` in `domain-metadata.ts` (this
   extends the `BuiltinCapabilityDomain` union; `CapabilityDomain` itself is a
   plain `string` so runtime MCP domains stay valid).
2. Add `packages/worker/src/mcp/capabilities/<name>/domain.ts`, capability
   files, and direct imports from those files in `domain.ts`.
3. Add the new domain to `builtinDomainModuleLoaders` in `builtin-domains.ts`,
   then run `npm run capabilities:manifest`.

You do not edit `registry.ts` for routine additions—only `builtin-domains` and
the domain modules.

## How to add one

1. Create the capability file under the right domain folder.
2. Export it with
   `defineDomainCapability(capabilityDomainNames.<domain>, { ... })`.
3. Add helpful `tags`/`keywords` when they improve search.
4. Include the capability in that domain’s **`domain.ts`**:
   `capabilities: [..., yourCapability]`.
5. Import individual capabilities from their defining files wherever they are
   used, then run `npm run capabilities:manifest`.
6. Add or update focused `*.node.test.ts` or `*.workers.test.ts` coverage beside
   the implementation for most MCP-visible behavior. Touch
   `packages/worker/src/mcp/*.mcp-e2e.test.ts` only when the behavior truly
   depends on the real MCP transport, OAuth handshake, or hosted package app
   session wiring.
7. After deployed changes materially alter capability names, descriptions,
   keywords, or schemas, production deploy refreshes builtin capability vectors
   via the guarded `POST /__maintenance/reindex-capabilities` endpoint with
   `{ "phases": ["capabilities"] }`. User-owned memory, job, and saved-package
   vectors upsert on write. Unchanged embed text and Vectorize metadata (same
   model, dimensions, and fingerprint version) skip embed and Vectorize upsert.
   For a full rebuild (embedding model, pooling, Vectorize index dimensions, or
   disaster recovery), POST `{ "force": true }` without `phases` (or with every
   kind). Pooling-only changes and Vectorize data loss both need `force` so
   matching fingerprints do not skip upserts. Each POST is time-budgeted; if the
   JSON response has `complete: false`, POST again with
   `{ "cursor": <response.cursor> }` (and the same `phases` / `force` when you
   set them) until `complete` is true.

Example (assuming `example` exists in `capabilityDomainNames`):

```ts
import { z } from 'zod'
import { defineDomainCapability } from '../define-domain-capability.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'

const inputSchema = z.object({
	name: z.string().min(1),
})

const outputSchema = z.object({
	ok: z.boolean(),
})

export const exampleCapability = defineDomainCapability(
	capabilityDomainNames.example,
	{
		name: 'example_action',
		description: 'Example capability.',
		orgPermission: 'package:read',
		tags: ['example'],
		keywords: ['demo'],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			void ctx
			return { ok: args.name.length > 0 }
		},
	},
)
```

```ts
// example/domain.ts
import { defineDomain } from '../define-domain.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'
import { exampleCapability } from './example-action.ts'

export const exampleDomain = defineDomain({
	name: capabilityDomainNames.example,
	description: 'Example domain for docs and experiments.',
	capabilities: [exampleCapability],
})
```

## Handler guidance

Keep handlers focused on host-side work. The sandboxed model code should only
orchestrate capability calls; it should not hold credentials or perform raw
network access.

For secret-aware outbound requests, treat host approval as admin-only policy. Do
not add MCP-side or execute-time mutation paths for a secret's allowed hosts.
Only the authenticated account admin UI may widen that policy.

`CapabilityContext` provides:

- `env`: access to Cloudflare bindings such as D1, KV, R2, AI, and Worker
  Loader-backed integrations
- `callerContext`: request/user metadata from the MCP request handler

Use handlers for things like:

- D1 reads, writes, and migrations
- R2 object operations
- third-party API calls with secrets from env
- Cloudflare product APIs
- containers or sandbox orchestration

If a capability surfaces secret metadata or secret-using network behavior, make
the description explicit about the approval model:

- secret save/update does not authorize outbound use
- a blocked host must be approved through the account admin UI
- the agent should stop and surface the approval link instead of retrying

## Testing

Public MCP behavior should be verified through the compact tool surface:

- use `search` with a **query** string to confirm the capability surfaces in
  ranked results
- use `execute` to confirm the capability runs correctly

Prefer `*.node.test.ts` and `*.workers.test.ts` for capability behavior. Reserve
`packages/worker/src/mcp/*.mcp-e2e.test.ts` for a very small number of real MCP
contract smoke tests. See the
[test flavor decision matrix](./test-runners.md#test-flavor-decision-matrix) for
when each flavor is appropriate.

Registry invariants (duplicate capability names, domain/capability mismatches,
duplicate domain registration) are covered in
`packages/worker/src/mcp/capabilities/build-capability-registry.node.test.ts`.

Use filename suffixes to choose the Vitest project:

- `*.node.test.ts`: runs in the Node unit project
- `*.workers.test.ts`: runs in the Cloudflare Workers unit project
- `*.mcp-e2e.test.ts`: runs in the dedicated MCP E2E project

## Naming

- Use camelCase JavaScript-identifier capability names so they can be called as
  `kody.packageGet(...)`. `defineCapability` rejects non-identifiers, reserved
  words, and snake_case for builtin names. MCP-synthesized tools keep their
  upstream names and are called as `kody.mcp["server"].tool_name(...)`.
- Prefer `<domain><Noun><Verb>` or `<domain><Verb>` names for new capabilities.
  Keep the domain prefix unless the capability is one of the intentionally tiny
  public/meta primitives (`search`, `execute`) where the short name is already
  part of the contract.
- Keep names action-oriented, specific, and boring. Avoid temporary project
  names, implementation details, brand names, or current product UI labels
  unless those terms are the stable user-facing concept forever.
- Use singular nouns for single-entity operations (`packageGet`) and plural
  nouns only when the object being manipulated is itself plural.
- Treat capability names as persisted contracts. Real users can reference them
  from saved packages, jobs, and secret allowlists.
- Avoid introducing new public MCP tool names for individual capabilities.

## Compatibility and versioning policy

Capability names, input field names, output field names, domain ids, and MCP
synthesized names are compatibility contracts once real users can reference
them. Treat every change as if it might affect saved user code. Do not add
alias/deprecation machinery for a cleanup pass.

- Inputs are additive-only. Add optional fields first; never make an existing
  optional field required for an existing capability name.
- Outputs are additive-only. Never remove or rename an output field, even if the
  field looks awkward or inconsistently cased.
- Capability renames need an explicit compatibility plan before implementation.
  Do not straddle old and new names during a cleanup pass.
- Raw JSON Schema inputs are an escape hatch. If a capability cannot use Zod,
  the handler must validate the args explicitly before reading them.
- MCP server capability entity ids use `mcp:<name>:<tool>` (for example
  `mcp:home:set_pin`). The connected server itself is
  `search({ entity: "mcp-server:<name>" })` (for example `mcp-server:home`).
  Unscoped search ranks that server, not every discovered tool. In
  execute/runtime code, MCP tools are not flat functions. Use
  `kody.mcp["<name>"].<tool>(input)`, for example
  `kody.mcp["home"].set_pin({ pin })`.
- MCP server descriptions, keywords, schemas, and annotations cross a trust
  boundary from the remote server into Kody search and execute. Keep them
  concise, non-secret, and stable; Kody records MCP server provenance on
  synthesized capability metadata so hosts and logs can distinguish built-ins
  from server-provided actions.
