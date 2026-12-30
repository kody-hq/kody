# Frozen storage contracts

[Data storage overview](./index.md)

## Frozen storage contract inventory

Identifiers and serialized shapes that are permanent unless a planned migration
says otherwise.

### D1 JSON shadow schemas

These columns hold JSON whose schema lives in TypeScript. Reads stay backward
compatible and writes additive unless a migration backfills. Migrations are in
`packages/worker/migrations/` (`0001` = `0001-squashed-init.sql`) unless noted.

**Jobs, packages and community**

- `jobs.params_json`, `schedule_json`, `caller_context_json`,
  `repo_check_policy_json` (`jobs-worker/migrations/0001-jobs-init.sql`,
  `shared/src/jobs/repo.ts`): parser compatibility. Package jobs store
  `storageContext.appId` (value scope) and `storageContext.packageId` (secret
  scope).
- `saved_packages.tags_json`, `community_listings.tags_json`: `string[]`.
  `community_listings.category` (`0022`) is closed: `integrations`, `examples`,
  `productivity`, `apps`, `utilities`, `other`. Publish copies `kody.category`;
  missing or `other` infers from tags (examples, integrations, productivity,
  apps) else `other`. Reads use the column.
- `published_bundle_artifacts.dependencies_json`: dependency pointers queried
  with SQLite JSON in `published-bundle-artifacts-repo.ts`.
- Keyed invocation replay is in the RunLog ledger
  ([run records](../run-records.md)); D1 has no `package_invocations` or
  `package_invocation_tokens`.
- `webhook_endpoints` (`0001`, `0057`, `0062`, `0072`, `0127`): minted URL state
  per `(user_id, package_id, webhook_name)`. On/off lives only in `enablements`
  (`enabled` dropped in `0242`). URL secrets: SHA-256 for ingress plus AES-GCM
  `url_secret_encrypted` for apply. Package-owned HMAC is
  `hmac_secret_encrypted` (without `verification.secretName`); declared-secret
  rotation tracks `hmac_secret_name` and `hmac_verification_secret_encrypted`;
  `previous_hmac_secret_*` gives 24 h grace. Plaintext URL and HMAC are never
  returned; deliveries are `webhook` run records ([webhooks](../webhooks.md)).
- `system_email_daily_counters`: operator system-inbox receive counters, not
  entitlements, pruned by system-email retention.
- `mcp_memories.tags_json`, `source_uris_json`: search and provenance.

**Secrets and credentials**

- `secret_entries.expires_at` (`0023`): optional per-entry expiry; bucket
  lifetime stays on `secret_buckets.expires_at`; effective TTL is the earlier.
  Expired entries resolve as missing but stay listed for rotation.
- `secret_entries.allowed_hosts`, `allowed_packages` (`0032`): security policy
  lists; tightening parse errors needs compatibility review. `allowed_packages`
  applies to user-scoped secrets: unadopted community forks
  (`community_forks.forked_package_id` + `forker_user_id`) need it for every
  read and use; self-authored and adopted forks skip it for read and use only.
  Package-code `secretSet` / `secretDelete` always need it. Only the owner adds
  packages (editor or `/@<slug>/-/secrets/approve`);
  `resourceLock({ kind: 'secret', name, package_id })` only returns an approval
  URL; removal is website-only.
- `secret_provider_bindings`, `secret_provider_grants` (`0064`): bind one
  package plus door-key name to a provider id and grant packages a canonical
  `(provider, ref)`. Declaring `kody.secretProvider` is not a binding; unbind or
  rebind cascades grants ([secret providers](../../secret-providers.md)).
  Authorship and adoption never imply hosts; package-scoped secrets belong only
  to their bucket's package.
- `user_oauth_apps.extra_authorize_params_json` (string map),
  `user_integrations.scopes_json`, `required_hosts_json`,
  `allowed_packages_json` (`0026`, `src/integrations/`). Token ciphertexts on
  `user_integrations` and the user-lane client secret on `user_oauth_apps` are
  the only credential store (no `*_secret_name`, not in `secret_entries`);
  export redacts them.
- `provider`, `inject_json`, `source_json` on `secret_entries`,
  `user_integrations`, `mcp_server_settings`, `secret_provider_bindings`
  (`0111`,
  [ADR 0068](../../decisions/0068-credentials-own-placement-scoped-clients.md)):
  `inject_json` is header, basic or query (default
  `Authorization: Bearer {value}`); `source_json` is `"stored"` or
  `{"vault": "<provider>"}`. Placement still comes from placeholders.
- `secret_entries.kind` (`0117`): `secret` (default), `url`, `login`, `signing`;
  placeholders fill only `secret`. A `url` value goes to the gateway only for an
  `allowed_hosts` host; code sends a relative path.
- `secret_entries.config_json` (`0118`): a `login` exchange (HTTPS URL on an
  allowed host, body template, token path); NULL otherwise.
- `login_credential_sessions` (`0206`, `0216`, `login-session-store.ts`): one
  encrypted session per `login` credential (purpose `login-credential-session`,
  AAD owner, id and revision = digest of ciphertext, `config_json`,
  `allowed_hosts`, `inject_json`, so edits strand it). `lease_id` /
  `lease_expires_at` is a 60 s single-exchange lease. Failure columns make
  callers fail fast until `retry_after` (30 s to 15 min); `needs_reconnect`
  (`invalid_grant`) holds until a new revision; `rejected` backs off the 401
  retry. Never code-readable or in output, logs, errors or audit; deleted with
  the owning org; not exported.
- `credential_inventory_runs`, `credential_inventory_items` (`0112`):
  `adminCredentialInventoryScan` results (ids, placement shapes, slot providers,
  counts, never names or values; failures hold only load errors). Its
  [request-placement summary](../../../../packages/worker/src/credentials/credential-inventory.ts)
  counts packages with references in the body, query, path, or URL (including
  URL-host references). These counts describe source usage, not publish
  decisions or credential approvals. `adminCredentialBackfill` needs a complete
  run without failures (or exact `acknowledgedFailedPackageIds`) and only fills
  unset `provider` (all slots agree) and `inject_json` (one identical header or
  query placement).
- `credential_org_grants` (`0116`): personal credential to org; hard-deleted
  when the owner leaves.
- `credential_mappings` (`0134`): `credential_ids_json` ordered ids (`[]` = none
  on purpose) for target `org`, `mine` (`person_user_id`) or `enablement`
  (`enablement_id`, enabler).
- `credential_mapping_proposals` (`0137`): approvable proposals per agent
  (`person_user_id`, `agent_credential_kind`, `agent_credential_id`);
  `approved_picks_json` bounds `credentialTriggerPickSet`. Unapproved rows over
  30 days drop on the agent's next proposal.
- `approval_bundles`, `approval_bundle_decisions` (`0144`, `0145`): agent
  prefilled pages with `items_json` keys (`publish:<requestId>`,
  `capabilities:<packageId>`, `credential-picks:<proposalId>`); state is read
  live from item tables. A decision row is a claim until `finalized_at` (expires
  after 10 min); first finalized wins; denying changes nothing. Bundles open 30
  days.
- Mappings, proposals and bundles are ids only and hard-deleted when the person
  leaves the org or deletes their account.

### Durable Object id contracts

`idFromName` inputs are Durable Object identity. Changing any of these strings
or tuple layouts creates new objects and strands existing object storage. All
builders are centralized in
`packages/worker/src/user-scoped-durable-object-name.ts` (plus
`durableObjectNameFromParts` in user-scoped Durable Object naming helpers, which
to `durableObjectNameFromParts`).

- `JobManager`: `idFromName(userId)` (no trim).
- `RunLog`: `idFromName(userId)` (no trim); one execution-history DO per user.
- `UserMeter`: `idFromName(userId)` (no trim); one daily-entitlement meter DO
  per user, plus authoritative schema-v4 storage-byte state.
- `StripePlanRefresh`: `idFromName(userId)` (no trim); one ephemeral billing
  reconciliation alarm DO per user.
- `Mailbox`: `idFromName(userId)` (no trim); one email-metadata DO per user.
- `RepoSessionIndex`: `idFromName(userId)` (no trim); one session-catalog DO per
  user.
- `McpClientHub`: `idFromName(userId.trim())`.
- `StorageRunner`: `idFromName(JSON.stringify([userId, storageId]))`.
- `RepoSession`: `idFromName(sessionId)`; the key is not user-prefixed, so every
  RPC must keep validating the catalog row's `user_id`.
- `PackageRealtimeSession`: `idFromName(JSON.stringify([userId, packageId]))`.
- `ChatRoom` uses the name `{orgId}:chat:{roomId}:v1` for each
  [room](../../../../packages/worker/src/chat/room.ts).
- `MCP`: session-keyed by the MCP SDK rather than by user id; OAuth caller
  context is the request-time ownership boundary and `mcp_agent_sessions`
  provides deletion-only enumeration by stable user id.

Storage ids are also stable strings. Changing a form strands the old bucket:

- `exec:{uuid}` — ad hoc execute storage bound on the call.
- `job:package-job:{packageId}:{encodeURIComponent(jobName)}` — package job run
  scratch (`job:{jobId}`; every job id is a package job id).
- `package:{encodeURIComponent(packageId)}` — package bucket behind
  `packageStorage()` / `buildPackageStorageId(packageId)`.
- `{packageId}:facet:{facetName}` — package-app facet StorageRunner buckets.
- `{packageId}:{exportName}:{name}` — package-app internal Durable Object
  namespace StorageRunner buckets.

### KV key contracts

`OAUTH_KV` is provider-owned by `@cloudflare/workers-oauth-provider`; do not put
app-owned keys in it. App-owned `BUNDLE_ARTIFACTS_KV` keys are:

- `source-snapshot:v1:{sourceId}:{publishedCommit}`.
- `source-manifest-snapshot:v1:{sourceId}:{publishedCommit}`.
- `bundle-artifact:v1:{sourceId}:{commit}:{kind}:{artifactName|_}:{entryPoint}`.
  Publish rebuild copies unchanged targets from the previous commit onto this
  new key (D1 identity row retargets) so a partial export bump does not leave
  the new `published_commit` missing artifacts. Stored JSON includes `modules`
  and optional `linkedArtifacts` prefixes whose module groups live under
  `linked-artifact:v1:…` instead of being inlined.
- `linked-artifact:v1:{sourceId}:{commit}:{sha256}`. The `kody:@` dependency
  modules an uploaded build links (`.__kody_linked__/artifacts/…`), stored once
  per commit and content hash. The commit's bundle artifacts list them under
  `linkedArtifacts` and get the modules back when they are read. Deleted with
  the commit's artifacts, the source, or the account.
- `community-snapshot:v1:{listingId}` — retained only for deletion, export, and
  account teardown; live listing trees use the SHA-keyed source snapshot.
- `package-skills-index:v1:{userId}:{packageId}:{publishedCommit}` — per-version
  Agent Skills index (frontmatter + digests, no file contents) written at
  publish; served by Skills-over-MCP to clients that declare the extension.
- `inbound-email-deferral:v1:{sha256}`: marks an inbound email whose storage
  already failed once. The hash covers the recipient and Message-ID (the sender
  and raw size for an email without one). The first failure is only logged; a
  later failure of the same email reaches Sentry, as does a failure whose marker
  cannot be read or written. Expires after five days.
- `derived-cache:v1:mcp-oauth-refresh-family:{userId}:{grantId}` and
  `derived-cache:v1:mcp-oauth-refresh-replay:{userId}:{grantId}:{tokenHash}` —
  encrypted MCP OAuth refresh-family snapshots used so concurrent hosts sharing
  one client can reuse the previous refresh token without invalidating siblings
  (`packages/worker/src/oauth-refresh-family.ts`). Written with KV
  `expirationTtl` (two hours / one hour). Registered as user-owned KV surfaces
  and prefix-deleted by account deletion; the TTL covers a refresh that races
  deletion.
- `derived-cache:v1:oauth-cimd-last-known-good:{sha256(clientIdUrl)}`: last
  known good Client ID Metadata Document (`{ document, storedAt }`) for a CIMD
  OAuth client, used on any client lookup when the live metadata fetch times
  out, errors, or returns 5xx/429, or 401/403/404 from a host known to refuse
  Worker fetches (`packages/worker/src/oauth-cimd-last-known-good.ts`). Public
  client metadata, not user-owned. Written only after a successful token
  response or approved authorization, with a 14-day KV `expirationTtl`, and
  rewritten at most daily while unchanged.
- `derived-cache:v1:usage-rollups:user:{userId}:asof:{YYYY-MM}` — derived
  per-user usage read model written with KV `expirationTtl`; retention is five
  minutes, so immediate account-deletion cleanup is not required.
- `derived-cache:v1:community-icon:v3:{listingId}:...` — derived community
  listing icon cache; registered as a user-owned KV surface and deleted for a
  user's listings during account deletion (including leftover
  `community-icon:v1` and `community-icon:v2` prefixes).
- `derived-cache:v1:identity-icon:v1:{repoId}:...` — derived repo/package list
  mark cache; registered as a user-owned KV surface and deleted for every
  `entity_sources.repo_id` during account deletion.
- `derived-cache:v1:artifact-head:v1:{namespace}:{repoId}` — default-branch HEAD
  (`{ branch, commit }`) of an Artifacts repo, read by package home, tree, and
  file pages instead of a live binding + REST + git `info/refs` chain
  (`packages/worker/src/repo/artifact-head-cache.ts`). Filled only by a page
  view (5 minute TTL, 1 hour stale-while-revalidate, 60 second TTL when HEAD is
  unresolved); a `cf.artifacts.repo.pushed` event to the cached default branch
  rewrites the commit from the payload, and a push to an unviewed repo writes
  nothing. Retention is the KV `expirationTtl`, so account deletion does not
  clean it up.
- `webhook-dispatch-payload:v1:{userId}:{deliveryId}` — ephemeral ack-mode
  webhook body spill written with KV `expirationTtl` (24 hours) when the
  serialized queue message would exceed 120 KB. Immediate account-deletion
  cleanup is not required because KV enforces the TTL; the queue consumer
  deletes the key after a terminal delivery.
- `platform-settings:v1:reserved-usernames` — platform-owned runtime reserved
  username override (`{ added, removed, updatedAt, updatedBy }`, where
  `updatedBy` is a stable user id). Not scoped by user id; account deletion must
  not remove it. The effective reserved token set is
  `(builtIn ∪ added) − removed`. `removed` cannot unreserve system-email locals
  or `kody`-prefixed built-in names. New username claims match that set
  case-insensitively by exact token or hyphen/underscore-stripped equality;
  compact substrings apply only to built-in brand/system roots (see
  [Security](../../security.md)). When the key is missing or unreadable,
  signup-facing checks fail closed to the code-defined built-in list. Admins
  manage it from `/admin/reserved-usernames` and the `adminReservedUsernameList`
  / `adminReservedUsernameAdd` / `adminReservedUsernameRemove` capabilities.

Account deletion derives these keys from D1 rows and package ids before deleting
D1 projections.

### R2 key contracts

| Key                                                                | Contents and deletion                                                                                                                                                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `community-icon:v3/{listingId}/{commit}/asset`                     | Public 256px WebP listing icon; deletion strictly purges each owned listing prefix, including `v1/` and `v2/`                                                                                                   |
| `identity-icon:v1/{repoId}/{commit}/asset`                         | 256px WebP package or repo mark; deletion purges each owned `repo_id` prefix                                                                                                                                    |
| `user-avatars/{stableUserId}/{uploadId}-{contentHash}.{extension}` | Each upload has its own object. The filename is also the public cache key. Uploading identical bytes again gives a new URL. Owner deletion purges the whole prefix, including legacy keys without an upload ID. |
| `org-avatars/{orgId}/{uploadId}-{contentHash}.{extension}`         | Organization avatars use the same upload, public URL and cleanup rules as user avatars.                                                                                                                         |
| `email-raw:v1:{userId}/{messageId}`                                | Raw MIME named by `email_messages.raw_mime_key` (`emailRawMimeKey`, `email/blob-keys.ts`); `userId` prefix is the isolation contract                                                                            |
| `email-attachment:v1:{userId}/{messageId}/{attachmentId}`          | External attachments (`emailAttachmentBlobKey`); same isolation and deletion                                                                                                                                    |
| `files:v1/{ownerId}/{fileId}/{revisionId}` (+ `{key}/yjs`)         | Immutable org-file revisions in `FILE_BLOBS` or an external provider (`fileBlobKey`); inventory from `FileStore.inventory`; `FileStore.purge` deletes external objects, then the prefix, then catalog           |
| `chat:v1/{ownerId}/{roomId}/{attachmentId}/{offset}`               | Chat media chunks in `FILE_BLOBS`. The decimal byte offset has ten digits. `ChatRoom.purge` deletes pending and published chunks before releasing quota.                                                        |
| `repo-session:{durableObjectId}/…`                                 | Ephemeral RepoSession spill in `REPO_SESSION_BLOBS`, purged through each session DO, never exported                                                                                                             |
| `org-resource-transfers/{fromOrgId}/{toOrgId}/{stamp}-{uuid}.json` | `OPERATOR_BACKUPS` rollback snapshot from [org resource transfer](../../org-resource-transfer.md) (ciphertext stays sealed); deleted with either org, not exported                                              |

New R2 or KV prefixes need account-deletion coverage or a deliberate retention
note. `EMAIL_BLOBS`, `COMMUNITY_ASSETS` and `FILE_BLOBS` export through the
bounded `r2_object` section, with inventory derived from the same D1 or Mailbox
rows deletion uses.

### Vectorize metadata contracts

Changing ids, namespaces or metadata requires a reindex.

- **Isolation:** user vectors live in namespace = 64-char stable user id
  (filtered before search) and every user query also filters `userId` metadata.
  Builtins use `__kody_builtin__`, which cannot collide with lowercase SHA-256
  hex.
- **Ids** fit Vectorize's 64-byte limit (UTF-8 bytes): passthrough when it fits,
  else deterministic `{prefix}_sha256:{truncatedHexDigest}`.

| Kind          | Id                                                                    | Metadata                                        |
| ------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Memory        | `memory_{memoryId}` (only passthrough parsed)                         | `{ kind: 'memory', userId, status, category? }` |
| Job           | `job_{jobId}` or `job_sha256:{digest}` (package-job ids often digest) | `{ kind: 'job', userId }`                       |
| Saved package | `package_{packageId}` or `package_sha256:{digest}`                    | `{ kind: 'package', userId }`                   |
| Builtin       | capability name                                                       | `{ kind: 'builtin', domain }`                   |

- Vectors derive from D1 and upsert on write; saved packages also mark
  `saved_package_search_index_debt` and reconcile after the response.
- `vector_embed_fingerprints` stores SHA-256 of model, dimensions,
  `vectorEmbedFingerprintVersion`, truncated text and metadata; an equal hash
  skips Workers AI and Vectorize. Bump the version when the metadata contract
  changes. `force: true` ignores fingerprints and is required after Vectorize
  data loss (D1 restore keeps skip rows) and pooling-only changes (pooling is
  not hashed).
- `POST /__maintenance/reindex-capabilities` rebuilds `phases` (omit for all),
  keyset-paging rows; repeat with `cursor` until `complete: true`. Deploy CI
  sends `{ "phases": ["capabilities"] }` after each production ship; model or
  metadata changes run a full sweep; DR sends `{ "force": true }`.

### `entity_sources` and package import contracts

`entity_sources` is the durable repo pointer table:
`(user_id, entity_kind, entity_id) -> source_id`. Child tables store
`source_id = entity_sources.id`; KV snapshots use that same source id plus the
published commit. `entity_kind` accepts `package` and `repo`. `manifest_path`,
`source_root`, `published_commit`, `indexed_commit`, and
`last_external_check_at` are part of the repo-source synchronization contract
for packages; plain `repo` sources are live-at-HEAD, have no manifest
requirement, and are skipped by the external-push reconcile lane. Package-owned
jobs live in the package repo.

Combined app admission reads use the same row mappers as the standalone registry
and source reads:
[`mapSavedPackageRow`](../../../../packages/worker/src/package-registry/repo.ts)
and
[`mapEntitySourceRow`](../../../../packages/worker/src/repo/entity-sources.ts).

On the app-front Worker, eligible custom-hostname reads use a D1 admission
record keyed by the
[handle, app slug and optional bound package ID](../../../../packages/worker/src/package-runtime/package-app-admission-invalidation.ts).
The [primary read](../../../../packages/worker/src/app/package-app-admission.ts)
can reuse a valid record for saved-package and source metadata and projects live
artifact data from the source tables. Invalidated D1 records are skipped on
reads and pruned on expiry; the KV invalidation flush handles only KV snapshots.

Saved package imports in user code use `kody:@scope/name/export` specifiers:

1. `packages/worker/src/package-runtime/package-import-resolution.ts` parses the
   `kody:@` prefix, the `@scope/name` package name, and an optional export
   subpath (default `.`).
2. Resolution is scoped to the caller's org. Ad hoc execute and saved packages
   must `communityFork` a package from another org (for example `@kody/github`
   from the `@kody` org) into the caller's org before importing or invoking it.
   For a missing name in the caller's scope, the
   [resolver's tested guidance](../../../../packages/worker/src/package-runtime/package-import-resolution.node.test.ts)
   advises checking the name or saving it there; for another scope, it advises
   forking the package and importing the copy.
3. `packages/worker/src/package-registry/manifest.ts` normalizes export keys and
   resolves them through `package.json#exports`.
4. Static imports are pinned into bundle dependencies at publish time. Literal
   dynamic `import("kody:@...")` calls are permanently rejected by publish
   checks and rewritten to an actionable teaching error at runtime.

Do not change this grammar or static/dynamic distinction without a user-code
migration plan.

### Growth and retention policies

`packages/worker/src/app/retention.ts` runs the general retention job at the top
of each hour (own queue invocation in production, inline in preview and local).
It loops round-robin, one small batch per pending table per pass, until drained
or `retentionRunTimeBudgetMs` (~20 s) runs out; the first pass always completes.
A failed table is skipped for the rest of the run and failures are rethrown
(aggregated) at the end. Published-bundle scans advance a `(created_at, id)`
cursor past kept rows
([failure tests](../../../../packages/worker/src/scheduled/retention-oauth-purge-failures.node.test.ts)).
Each run logs one `retention-prune` line. `retention.node.test.ts` fails when a
growth-pattern D1 table has neither a policy nor a documented exemption.

| Table or store                                                     | Policy                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mcp_memory_conversation_suppressions`                             | Expired rows unseen 90 days (request-time prune may remove sooner)                                                                                                                                                                                                       |
| RunLog `workflow_projections`                                      | Terminal rows 90 days, in the DO ([run records](../run-records.md))                                                                                                                                                                                                      |
| `published_bundle_artifacts` + KV                                  | Older than 30 days, not current for any `entity_sources` row, not a listing `pinned_commit`, no active repo session; deletes the row, its blobs, `source-snapshot:v1`, `source-manifest-snapshot:v1` and `linked-artifact:v1` keys for that commit. Ambiguous cases kept |
| Mailbox USER `email_delivery_events`                               | 90 days (DO alarm or admin RPC)                                                                                                                                                                                                                                          |
| Mailbox USER messages, attachments, threads                        | 365 days; R2 objects before metadata with retry, then orphan threads; provider-index cleanup separately idempotent                                                                                                                                                       |
| System email (`system_email_*`, `alternate_cleanup`)               | Dedicated job: messages, attachments, raw MIME and events over 90 days, stale daily counters, cap 5,000 messages, orphan threads; R2 first, authority rows kept on failure                                                                                               |
| UserMeter daily counters                                           | 14 UTC days (`userMeterDailyCounterRetentionDays`)                                                                                                                                                                                                                       |
| `usage_rollups`                                                    | 24 months by `month`; raw Analytics Engine follows platform retention                                                                                                                                                                                                    |
| `usage_connection_daily`                                           | Hourly lane rewrites yesterday and today, prunes over 14 days; account-owned (`holder_user_id` is a person)                                                                                                                                                              |
| `durable_object_duration_daily` (+ fleet `_coverage_daily`)        | Current month plus 24 (`usageDailyRetentionMonths`)                                                                                                                                                                                                                      |
| `usage_attribution_daily`, `package_app_visitor_attribution_daily` | Current month plus 24; billing reads only the current month                                                                                                                                                                                                              |
| `credential_attribution_log`                                       | 31 days (`credentialAttributionLogRetentionDays`); only `adminCredentialAttributionLogReport` reads it                                                                                                                                                                   |
| `user_usage_campaigns` (+ `_sends`), `notification_preferences`    | Until account deletion. Campaign `ever_activated` and `cooling_terminal` are sticky; missing preferences mean catalog default and locked cells are never stored                                                                                                          |
| `browser_push_subscriptions`                                       | Until deletion or a push 404 or 410                                                                                                                                                                                                                                      |
| `app_push_devices`                                                 | Until sign-out on that phone, deletion, or Apple or Google reports the token gone                                                                                                                                                                                        |
| `credit_wallets`, `credit_ledger_entries`, `credit_debit_progress` | Until account deletion. Wallet per owner id in micro-USD; ledger append-only with unique `stripe_reference`; deleting an admin sets `granted_by_user_id` to `deleted-user`; debit progress keeps hourly debits idempotent                                                |
| `feature_flag_exposure_rollups`                                    | 90 days by `day` (matches production `FLAG_EXPOSURES`)                                                                                                                                                                                                                   |
| `platform_feedback`                                                | Open and triaged until reviewed; resolved and dismissed 365 days after `updated_at`; submitter deletion removes rest                                                                                                                                                     |
| `audit_events` (`AUDIT_DB` only)                                   | 180 days; not user-owned, outside deletion and export                                                                                                                                                                                                                    |
| `log_subject_links` (`AUDIT_DB` only)                              | Account deletion replaces the person's link, which an older personal org with the same id shares, with a hashed marker that blocks a new link. Other org links stay. Log lake rows hold only `log_id` ([0114](../../decisions/0114-log-lake.md))                         |
| `email_delivery_alert_events`                                      | 7 days (`emailDeliveryAlertEventRetentionDays`)                                                                                                                                                                                                                          |
| `community_activity_events`                                        | No age limit; removed with listing or actor, exported with actor                                                                                                                                                                                                         |
| `stripe_webhook_events`                                            | 30 days by `processed_at`; not user-owned                                                                                                                                                                                                                                |
| `agent_package_conversation_uses`                                  | 180 days by `last_used_at` (`agentPackagePopularityMaxAgeDays`), ordered `last_used_at`, `rowid`                                                                                                                                                                         |

The admin-only credential attribution report groups shared fetches by an
unverified sandbox-reported caller module, its loaded package revision, and
whether its manifest declares the requested credential key. If the module cannot
be mapped to a single package revision, the caller fields are null. If the exact
manifest is unavailable, the key-match result is null. No credential values or
raw request or stack data are stored. These fields do not affect authorization,
metering, or billing. The daily rollup and its caller breakdown
(`credential_attribution_callers`) are written in one database batch.
Observations without a breakdown entry, including historical rows, retain their
counts under null provenance and use the rollup's first and last seen bounds.
Pruning a daily rollup also deletes its caller breakdown.

Account-owned rows above (usage, campaigns, preferences, push, DO duration,
attribution, credits) are deleted and exported with the account.

**Unverified accounts:** the hourly `unverified_account_purge` lane deletes
password signups unverified for seven days with no `oauth_connections` row and
`deleted_at IS NULL`
([eligibility predicate](../../../../packages/worker/src/account/unverified-account-purge.ts)).
Batches take never-attempted rows, then oldest, skipping `deleting_at` backoff.
Each row is claimed atomically (restamp `deleting_at` while still eligible);
verify-email and social reclaim then refuse it. The fence is released only on
pre-cleanup failure; partial cleanup keeps it for retry. Best-effort
`unverified_account_purged` / `unverified_account_purge_failed` audit rows
(reason `<ErrorClassName>: <first warning or message>`, emails redacted, max 200
chars) plus Sentry; sink outages only log, so `adminUnverifiedAccountPurgeRun`
(one bounded pass, `dryRun` preview, per-account outcomes) is authoritative.
Sole Owners of team orgs with other members are `skipped_sole_owner`
([orgs left behind](./account-lifecycle.md#organizations-a-deleted-person-leaves-behind)).

Global time-column indexes (`created_at`, `day`, `month`, `started_at`) in the
baseline serve these ordered prunes; per-user composite indexes cannot.
Exemptions: `jobs` (removed by package sync, package deletion or account
deletion) and `mcp_memories` (user-curated, removed explicitly or with the
account).
