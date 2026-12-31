# Account storage lifecycle

[Data storage overview](./index.md)

## Account deletion inventory

`packages/worker/src/app/account-deletion.ts`, inventory driven. Order:

1. **Mark:** durably set `users.deleting_at`. Browser, MCP, package-invocation
   and job mutation boundaries reject writes; the deletion route still
   authenticates the account for retry.
2. **Settle billing** before anything destructive. `active` / `trialing`: refund
   the unused period, then cancel. `past_due`, `unpaid`, `paused`, `incomplete`:
   cancel, no refund.
3. **Cleanup:** idempotent out-of-band and OAuth cleanup. A critical failure
   keeps D1, the marker and the user row for retry.
4. **Finalize:** one atomic D1 batch deletes or clears all user rows and the
   `users` row. Each step records deleted counts, cleared-reference counts and
   warnings for the HTTP response. Re-runs treat missing rows, KV keys, vectors,
   Artifacts repos and cleared DOs as no-ops or warnings. Stripe customer
   deletion is a best-effort warning after cleanup.

**Refund math** (see
[`entitlements.md`](../entitlements.md#account-deletion-refunds)):

- Walk the subscription's ten newest paid invoices newest first to the first
  that took money and has a positive line whose `period` covers `now` (the
  newest can be a $0 downgrade proration).
- Per such line, credit
  `floor(lineAmount * (period.end - now) / (period.end - period.start))` minor
  units, in one Stripe credit note: a `lines[n]` entry per line, `refund_amount`
  = previewed total, `reason=order_change`, memo
  `Prorated refund for unused time after account deletion`,
  `metadata.kody_account_deletion=1`, `metadata.kody_subscription_id`. Line
  `amount` is gross; Stripe prorates discounts and tax, so the preview total is
  what the customer gets.
- **Cap:** `amount_paid` minus every issued credit note on the invoice (any
  issuer, fully paginated), since upgrade invoices net new against old plan
  lines. Over-cap previews scale by `cap / previewedTotal` and re-preview, up to
  six times.
- **No refund** when no paid invoice covers the period (unconverted trial, past
  periods), amounts floor to zero, cap ≤ 0, preview is zero, or Stripe reports
  the charge fully refunded.
- **Skip without blocking**, audited `account` /
  `account_deletion_refund_skipped` / `failure`: still over cap after all passes
  (reason `unfittable:${currency}:${cap}`, log
  `account_deletion_refund_unfittable`), or a credit-note listing too long to
  trust (reason `credit_notes_incomplete:${invoiceId}`, log
  `account_deletion_refund_credit_notes_incomplete`; undercounting would
  over-refund).
- **Any other Stripe rejection** (including "exceeds creditable", meaning Kody's
  math disagrees) raises `AccountDeletionBillingError` like a failed cancel:
  marker released, account retained, so nobody is billed for a deleted account
  or silently loses a refund.
- **Retries:** canceled or missing subscriptions count as canceled; an invoice
  with an issued note carrying `kody_account_deletion=1` (memo alone never
  counts) is reported, not refunded again. New refunds audit `account` /
  `account_deletion_refund` with `${currency}:${amountMinor}` (hashed email
  only). The result's `stripeRefunds` (`subscriptionId`, `amountMinor`,
  `currency`, `invoiceId`, `creditNoteId`) also lists Kody-marked notes from
  earlier attempts, read after cancelling.

**Not deleted with the account:** the four `system_email_*` tables
(operator-owned mail; the system-email lane applies 90-day age, 5,000-message
cap and blob-before-row deletion). Platform feedback: the submitter's rows are
deleted; a deleted admin reviewer reference on someone else's row is cleared.

Surfaces deletion must cover:

- **D1:** every live table with `user_id` / `*_user_id`, transitive children
  (`secret_entries`) and listing children of community listings.
  `packages/worker/src/account/data-targets.node.test.ts` applies live
  migrations to SQLite and fails on an uncovered user-owned column or a stale
  target.
- **Durable Objects:** `JobManager`, `StorageRunner`, `RepoSession`,
  `RepoSessionIndex`, `PackageRealtimeSession`, `McpClientHub`, `RunLog`,
  `UserMeter`, `StripePlanRefresh`, `Mailbox`, `FileStore`, `ChatRoom` via
  deletion RPCs (the per-user ones, `RunLog`, `UserMeter`, `StripePlanRefresh`,
  `Mailbox`, `RepoSessionIndex`, `FileStore`, need no D1 id scan). `MCP` objects
  are SDK session-keyed; `mcp_agent_sessions` maps DO ids to stable user id so
  props, conversation, raw-fetch and transport state purge before OAuth grants
  are revoked.
- **Mailbox + `EMAIL_BLOBS`:** first `Mailbox.listBlobReferences` (raw keys from
  owner/message ids, canonical external attachment keys), delete those keys plus
  defensive prefixes `email-raw:v1:{userId}/` and
  `email-attachment:v1:{userId}/`, then `Mailbox.purge()` (DO SQLite only, never
  R2; see [Mailbox](services.md#durable-objects-mailbox)). A failed inventory or
  delete aborts purge and finalization for retry. `system:email` blobs are not
  user data and leave via system-email retention.
- **File revisions in `FILE_BLOBS`.** When `FILE_STORE` is bound,
  `collectAccountR2Inventory` reads revision keys from `FileStore.inventory`.
  `FileStore.purge` deletes the `files:v1/{ownerId}/` prefix and clears the
  catalog.
- **Chat rooms and media.** The
  [deletion inventory](../../../../packages/worker/src/app/account-deletion.ts)
  lists every `chat_rooms.id` under the owner, including tombstones. Each
  `ChatRoom.purge` removes published and pending chunks from `FILE_BLOBS`,
  releases quota and clears the room before `UserMeter` and D1 cleanup. A
  failure preserves the meter and directory for retry. Org restore revives rooms
  marked by that deletion only. Deleting a person replaces their `created_by`
  and `direct_user_id` in surviving orgs with `deleted-user`. Permanent deletion
  removes that person's Chat grants and their permission rows, including grants
  held as an outside collaborator. Shared history and room-local participant
  records stay with the host org.
  [Direct conversations remain restricted to the surviving participant](../../../../packages/worker/src/chat/access.ts).
- **`REPO_SESSION_BLOBS`:** ephemeral scratch at
  `repo-session:{durableObjectId}/`; each enumerated session's `purgeSession`
  prefix-purges after `deleteAll`.
- **Vectorize:** memory, job and saved-package ids from D1 via `deleteByIds` per
  `accountUserOwnedVectorizeSurfaces`. Job ids come from the jobs worker over
  `JOBS` (`listJobIdsForUser`, live and archived; APP_DB has no `jobs`, ADR
  0016); inventory fails when `JOBS` is unbound. Matching
  `vector_embed_fingerprints` go with each write; leftovers clear by `user_id`.
- **KV (`BUNDLE_ARTIFACTS_KV`, before D1 projections):** published bundle
  artifacts, source/manifest snapshots, community listing snapshots,
  package-skills index, codemod revert keys, MCP OAuth refresh-family keys
  (`derived-cache:v1:mcp-oauth-refresh-{family,replay}:{userId}:`). OAuth
  token/grant KV belongs to the provider and leaves through grant revocation.
- **Cloudflare Artifacts:** repos referenced by `entity_sources` and the
  `RepoSessionIndex` catalog, via `packages/worker/src/repo/artifacts.ts`.

## Organizations a deleted person leaves behind

`deleteUserAccount` deletes the person's `org_memberships` and anonymizes
`orgs.created_by_user_id`; it never deletes an `orgs` row. Callers that
hard-delete a person must settle their orgs with the rules
`softDeleteUserAccount` (`packages/worker/src/orgs/soft-delete.ts`) applies:

| The person is                                             | What happens                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| the only member of a team org                             | the org is soft-deleted, then hard-purged, packages included       |
| the only Owner of a team org that still has other members | nothing is deleted; the deletion is refused or skipped and audited |
| a member of a team org that has another Owner             | only the membership is removed                                     |

- **Live-person hard deletes** (unverified-account purge, guest purge, guest
  claim into an existing account) call `hardDeleteLivePersonWithOrgs`
  (`orgs/hard-purge.ts`): table above, then the person, then the personal org
  row. Fenced retries use `finishLegacyUserDeletion` (same table). Admin
  hard-delete and the soft-delete purge lane settle team orgs in
  `softDeleteUserAccount` first and pass `purgeSoftDeleted`.
- **Refusal:** `UserDeleteBlockedSoleOwnerError` before any change, audited
  `sole_owner_with_other_members` (`unverified_account_purge_skipped`,
  `guest_account_purge_skipped`, `guest_account_claim_blocked`). The person
  stays until another Owner is promoted or members are removed.
- **Fail closed:** without `purgeSoftDeleted`, `deleteUserAccount` throws
  `PersonHardDeleteWouldOrphanTeamOrgError` if the person is the only member of
  a live team org.
- **Cleanup:** admin-only `adminMemberlessTeamOrgsCleanup` finds live orgs with
  no live members (non-personal with a creator, so it also lists personal org
  rows orphaned by hard-deleted people). `dryRun` defaults `true` (ids, slugs,
  package counts); `dryRun: false` soft-deletes and hard-purges them. Nothing
  runs it automatically.

## Admin lookup of a deleted account

[`adminUserGet`](../../../../packages/worker/src/mcp/capabilities/admin/admin-user-get.ts)
reports a surviving tombstone as `cleanup_incomplete` if
[the status lookup](../../../../packages/worker/src/admin/account-deletion-status.ts)
finds a cleanup receipt for its deletion timestamp or a matching original admin
deletion audit event. Otherwise it reports `soft_deleted`. The lookup returns
`handleReleased: false` for either status.

## Account export inventory

`packages/worker/src/account/export.ts` mirrors the deletion inventory.

- **Shared inventory:** D1 targets, kind→SQL matchers and redaction columns in
  `account/data-targets.ts` (`accountUserDataTargets`,
  `resolveUserScopedTargetTable`, `buildUserScopedTargetMatch`); out-of-band
  surfaces (DOs, KV schemes, R2, Vectorize, Artifacts) in
  `user-owned-surfaces.ts`; growth-table retention in
  `account-retention-dispositions.ts`. `export.node.test.ts` fails on any
  uncovered `user_id` / `*_user_id` column. Account export
  [uses the person id for OAuth grants and the personal org id for owner-scoped inventory](../../../../packages/worker/src/account/export.node.test.ts).
  D1 target matching can use both ids; for legacy accounts they are equal
  ([ADR 0063](../../decisions/0063-teams-expand-orgs.md)).
- **Org and person hard purge** share it via `hardPurgeDataTargets`
  (`orgs/data-targets.ts`; `person` = `accountUserDataTargets`). Team purge
  collects the owner's out-of-band keys (`purgeOwnerOutOfBandSurfaces`), deletes
  them, then D1 rows including owner-scoped tables without `deleted_at` (for
  example `published_bundle_artifacts`). The
  [`hardPurgeOrg` guard](../../../../packages/worker/src/orgs/hard-purge.ts)
  defers a soft-deleted person's personal org to the person purge, which runs
  account deletion first (Stripe customer from the personal org row, cancel,
  delete customer) and then the personal org graph
  ([ordering test](../../../../packages/worker/src/orgs/hard-purge.node.test.ts)).
- **Purge lane:** production `SOFT_DELETE_PURGE_ENABLED=true` hard-deletes
  soft-deleted rows past the 30-day window hourly; preview and test (`false`)
  only list candidates. Legacy deletions (`deleting_at` set, `deleted_at` null)
  finish regardless ([authentication](../authentication.md)). Fleet scans
  (published-commit ref repair, codemods) skip owners mid-deletion or deleted
  (`account/owner-deletion-state.ts`).
- **Omitted:** `system_email_*` rows (operator inbox), listed under
  `excludedD1Surfaces`. Daily counters live only in `UserMeter`, so they are in
  neither the D1 inventory nor that list.
- **Platform feedback:** only the exporter's own submissions, with status and
  `resolution_note` / `resolution_pr_urls`; `reviewed_by_user_id`,
  `reviewed_at`, `admin_note` are redacted. Never others' rows the exporter
  reviewed.

Export document (versioned JSON):

- `manifest.schemaVersion` `1`, `manifest.generatedAt` (UTC),
  `manifest.sections` (counts, warnings, redacted columns),
  `manifest.security.secretValuesExported` always `false`.
- `d1` (user-scoped rows by table; USER email only via the Mailbox section),
  `durableObjects` (durable, enumerable DO state), `oauthGrants` (metadata),
  `artifactRepos` (pointers from `entity_sources`), `kvKeys`.

**Secret values are never exported.** `secret_entries` carry name, description,
bucket, allowed hosts / kody / packages and timestamps; `encrypted_value` and
`lookup_hash` are omitted, as are password hashes and password/email reset token
hashes. Guest claim hashes and sealed codes follow the rule, but
`guest_accounts` is not a target so the manifest omits them. Redacted columns
are listed only for exported tables, so redacted exports are never mistaken for
secret backups.

**Interfaces:** `GET /account/export.json` downloads a bounded metadata manifest
naming the MCP capabilities for a full export; it never inlines rows, DO state
or R2 bytes. The `account` domain is the complete chunked interface:

- `accountExportManifest`: manifest, counts, warnings, chunking instructions.
  Each section has a `discovery` object with exact `accountExportSection`
  arguments: `d1.<table>` → `section: "d1_table"` + `table`; `storage_runners` →
  `durable_object_summaries` with `kind: "storage_runner"`; other keys
  (`artifact_repos`, `kv_keys`, `oauth_grants`, ...) are their own section.
  Wrong arguments (section passed as table, missing `table` / `storage_id` /
  `kind`, unknown storage id, malformed cursor) are caller errors naming the
  right call.
- `accountExportSection` pages one section:

| Section          | Source                                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `d1_table`       | Bounded `COUNT(*)` for manifests; rows keyset-paged by `rowid` after an opaque cursor with SQL `LIMIT`.                                                                                                                                                  |
| `storage_runner` | `storage_id` via `StorageRunner.exportStorage({ pageSize, startAfter })`, the primary DO migration surface.                                                                                                                                              |
| `user_meter`     | `UserMeter.exportCounters`, keyset by UTC `day` and `resource`; first page only (no `startAfter`) adds `storageBytesState`, sanitized `deletionState`, `inboundConnectionLastUsed` (`null` later), counted once.                                         |
| `mailbox`        | `Mailbox.exportMailbox` (prefixed cursors), counts via `countMailbox`. Sole USER email export; D1 has no duplicate graph. `email_message_retention_retries` excluded.                                                                                    |
| `run_records`    | `RunLog.exportRuns` pages runs, ledger rows, workflow projections, job-run observability, package run successes, activation milestones, skill reads and build events with one cursor. Build events include upload metadata and unexpired private output. |
| `file_store`     | `FileStore.exportMetadata`: catalog, revision manifests, collaboration and public-link state. No bytes.                                                                                                                                                  |
| `chat_rooms`     | The count is rooms. Each nonempty page contains one `{roomId, events}` item; the room limits pages to 100 events and can stop earlier on bytes. The cursor continues from the last event sequence or starts the next room.                               |
| `r2_object`      | Raw MIME, attachments, avatars, icons, file revisions and published chat media. Each call returns at most one 256 KiB `contentBase64` chunk plus an opaque cursor.                                                                                       |

- **Chat.** The
  [directory and history export](../../../../packages/worker/src/account/chat-export.ts)
  covers live rooms hosted by the personal org. Direct messages also require the
  exporting person to be one of the two participants. The `d1.chat_rooms`
  directory and Chat user grants redact other people's stable ids. The one-shot
  account file starts at the first event in each exported room and includes one
  bounded page per room. Its truncation warning gives the cursor for continuing
  with the `chat_rooms` export section. `ChatRoom.exportMediaPage` identifies
  published media chunks in Kody's `FILE_BLOBS` bucket. Temporary uploads stay
  private. Continue while `truncated` is true even if the page contains no
  media. The
  [lifecycle tests](../../../../packages/worker/src/account/chat-lifecycle.node.test.ts)
  cover visibility, pagination and purge retries. The
  [Workers test](../../../../packages/worker/src/account/chat-lifecycle.workers.test.ts)
  checks published and unsubmitted uploads against the room, bucket and meter.

- **`r2_object` rules:** email, avatar and icon use bounded `LIMIT 1` ownership
  queries; file revisions page `FileStore.inventory` and resolve through
  `fileObjectReader` (`FILE_BLOBS` or configured external R2/S3). Cursors bind
  source row, key, size and ETag; mutations and overwrites are reported, never
  mixed across generations; missing objects are explicit. Cursor version 1 is
  unsupported (translation could duplicate bytes): restart without `startAfter`.
  USER keys come from `Mailbox.listBlobReferences`.
- **Retention inside DOs:** RunLog ~30 days / 2,000 runs, ledger terminal rows
  90 days, terminal workflow projections 90 days, job and activation tables
  never pruned ([run records](../run-records.md)). UserMeter keeps fourteen UTC
  days of counters and inbound-delivery claims; storage bytes are not
  time-pruned ([UserMeter](../entitlements.md#usermeter)). D1 has no workflow,
  package-success or activation tables; restore bookmark for the schema before
  their removal (database `8c1014d1-6b41-4695-a0a2-159071f0f919`):
  `0000116d-000000d2-000050bd-c7ecd5892a189df7cda145af746bc9c9`. See
  [Mailbox](services.md#durable-objects-mailbox) and
  [R2](services.md#r2-community_assets-email_blobs-file_blobs-repo_session_blobs).
- **`JobManager`** exposes scheduler alarm/debug state through an export RPC.
- **Excluded DOs:** `MCP` (SDK session-keyed, not enumerable), `RepoSession`
  (ephemeral workspace, though its SQLite and spill count toward
  `storage_bytes`), `PackageRealtimeSession` (live sockets), `McpClientHub`
  (non-portable OAuth tokens and SDK registrations). Durable source and app
  state come via Artifacts pointers and StorageRunner.
- **Vectorize and `vector_embed_fingerprints`** are derived: rebuild by
  reindexing after import.

**Migrating to a new Cloudflare account:** run `accountExportManifest`, page the
sections, then fetch or clone every repo in `artifactRepos` (from
`entity_sources.repo_id` and `RepoSessionIndex` `source_repo_id`) and recreate
them in the destination before importing D1 projections or republishing.
