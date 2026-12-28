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
3. **`builtinDomainModuleLoaders`** (`builtin-domains.ts`) lists default domains
   in registry order. `loadBuiltinDomainModule(name)` loads and memoizes a
   domain's definitions and handlers per isolate.
4. **`manifest/`** holds the committed builtin data:
   - `index.generated.mjs` exports `capabilityManifestIndex` with non-admin
     metadata and precomputed field names. `admin-index.generated.mjs` exports
     `capabilityManifestAdminIndex` with the same shape for the admin domain.
   - Each `domain-<name>.generated.mjs` exports
     `capabilityManifestDomainDetails`, a map from capability names to input
     JSON Schemas and TypeScript type definitions and optional output
     counterparts.

   [`capability-manifest.generated.d.mts`](../../packages/worker/src/mcp/capabilities/capability-manifest.generated.d.mts)
   declares the index, detail and assembled manifest types.
   [`capability-manifest-module.ts`](../../packages/worker/src/capability-manifest-module.ts)
   loads the slices, and
   [`generated-capability-manifest.d.ts`](../../packages/worker/src/generated-capability-manifest.d.ts)
   declares their module exports. Run `pnpm run capabilities:manifest` after any
   builtin change; `capability-manifest.node.test.ts` fails on drift.

5. **`registry.ts`**: `getStaticCapabilityIndexRegistry()` memoizes the index
   registry per isolate. `getCapabilityRegistryForContext()` builds on that
   index, uses `buildCapabilityRegistryFromIndex()` to merge configured MCP
   client server capabilities, and applies
   [role, permission and flag filtering](../../packages/worker/src/mcp/capabilities/access-control.ts).
   Search loads schema and type details as needed with
   `loadBuiltinCapabilityDetail()`. Use `getStaticRegistry()` when full
   definitions are needed, for example to generate OpenAPI. It assembles the
   full registry via `loadBuiltinDomains()`. Both registries use handlers that
   load the implementation domain on dispatch.

Extra domains merge via
`buildCapabilityRegistryFromIndex(indexDomains, extraDomains)` or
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
  `created_at`, stored spelling, `deleted_at`, whether any matching holder
  remains, and whether account cleanup is incomplete. Not a public search path.
- **Hard-delete recovery:** `adminUserGet` returns deletion metadata separately
  from the live account record. If an admin hard delete started cleanup for that
  tombstone, use the same approval page to resume cleanup or call
  `adminUserAccountDelete` with its stable user id for a fresh approval. The
  approval response confirms whether cleanup completed and the account released
  its handle. `adminHandleGet` checks whether any matching holder currently
  remains.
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

Capability arguments never resolve secret placeholders
([0042](./decisions/0042-no-capability-input-secrets.md)). Look a saved secret
up by name with `resolveSecret` (package access applies) or have callers use
execute-time `fetch(...)` placeholders so host approval stays the egress
boundary ([secret host approval](./secret-host-approval.md)).

## Directory layout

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

Each domain folder has a `domain.ts` calling `defineDomain` and importing each
capability from its own file; consumers import from those files. Use an existing
domain when it fits; add one for a new system boundary (`calendar/`, `email/`,
`storage/`):

1. Add a key to `capabilityDomainNames` (`domain-metadata.ts`); this extends
   `BuiltinCapabilityDomain`, while `CapabilityDomain` stays `string` for
   runtime MCP domains.
2. Add `<name>/domain.ts` and capability files.
3. Add it to `builtinDomainModuleLoaders` and to the matching order and detail
   import in
   [`capability-manifest-module.ts`](../../packages/worker/src/capability-manifest-module.ts).
4. Add the detail module to
   [`generated-capability-manifest.d.ts`](../../packages/worker/src/generated-capability-manifest.d.ts)
   and the origin, platform and runtime Wrangler module allowlists. Add its
   filename to `committedGeneratedEsModuleNames` in
   [`tools/worker-additional-module-allowlist.ts`](../../tools/worker-additional-module-allowlist.ts)
   and run `pnpm run capabilities:manifest`.
5. Add the implementation module to the coverage map in
   [`builtin-domains-lazy.node.test.ts`](../../packages/worker/src/mcp/capabilities/builtin-domains-lazy.node.test.ts).

Routine additions never edit `registry.ts`.

## How to add one

1. Create the file in the domain folder and export
   `defineDomainCapability(capabilityDomainNames.<domain>, { ... })`, with
   `tags` / `keywords` when they help search.
2. Add it to `capabilities: [...]` in `domain.ts` and run
   `pnpm run capabilities:manifest`.
3. Test beside the implementation ([Testing](#testing)).
4. Name, description, keyword or schema changes refresh builtin vectors on
   production deploy via `POST /__maintenance/reindex-capabilities`
   `{ "phases": ["capabilities"] }`; user memory, job and package vectors upsert
   on write. Full rebuilds (model, pooling, dimensions, DR, Vectorize loss) use
   `{ "force": true }`; repeat with `{ "cursor": <response.cursor> }` (same
   `phases` / `force`) while `complete: false`
   ([Vectorize contract](./architecture/data-storage/contracts.md)).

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

Handlers do host-side work (D1, R2, third-party APIs with env secrets,
Cloudflare APIs, containers or sandboxes) with `CapabilityContext` (`env`
bindings and `callerContext`). Sandboxed code only orchestrates calls; it holds
no credentials and does no raw network access.

Secret host approval is admin-only policy: add no MCP or execute-time path that
widens a secret's allowed hosts. Capabilities touching secret metadata or
secret-using egress must say that saving does not authorize use, blocked hosts
are approved in the account UI, and agents should surface the approval link
instead of retrying.

## Testing

- Verify MCP behavior through `search` (a **query** surfaces it) and `execute`.
- Prefer `*.node.test.ts` (Node project) and `*.workers.test.ts` (Workers
  project); `*.mcp-e2e.test.ts` (MCP E2E project) only for a few real transport,
  OAuth handshake or hosted package-app session smokes
  ([test flavors](./test-runners.md#test-flavor-decision-matrix)).
- Registry invariants (duplicate names, domain mismatches, duplicate domains):
  `build-capability-registry.node.test.ts`.

## Naming

- camelCase identifiers callable as `kody.packageGet(...)`; `defineCapability`
  rejects non-identifiers, reserved words and snake_case for builtins. MCP tools
  keep upstream names: `kody.mcp["server"].$tools.tool_name(...)`.
- Prefer `<domain><Noun><Verb>` or `<domain><Verb>`; only tiny meta primitives
  (`search`, `execute`) drop the prefix.
- Action-oriented, specific, boring: no project names, implementation details,
  brands or UI labels unless they are permanent concepts. Singular nouns for
  single-entity operations (`packageGet`).
- Names are persisted contracts (saved packages, jobs, secret allowlists).

## Compatibility and versioning policy

Capability names, input and output fields, domain ids and MCP synthesized names
are compatibility contracts once users can reference them. No alias or
deprecation machinery for cleanup passes.

- Inputs and outputs are additive-only: never make an optional input required,
  never remove or rename an output field.
- Renames need an explicit compatibility plan first.
- Raw JSON Schema inputs must be validated explicitly in the handler.
- MCP tool entity ids are `mcp:<name>:<tool>` (`mcp:home:set_pin`); the server
  is `search({ entity: "mcp-server:<name>" })`, and unscoped search ranks the
  server, not every tool. Runtime calls are
  `kody.mcp["home"].$tools.set_pin({ pin })`.
- MCP server descriptions, keywords, schemas and annotations cross a trust
  boundary: keep them concise, non-secret and stable. Kody records server
  provenance on synthesized metadata.
