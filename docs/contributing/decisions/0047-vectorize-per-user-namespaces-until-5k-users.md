# 0047: One Vectorize index with per-user namespaces until 5,000 users

- **Status:** accepted
- **Date:** 2026-09-02

## Context

Every user-owned vector (memories, jobs, saved packages) lives in one Vectorize
index, `CAPABILITY_VECTOR_INDEX`, inside a namespace named by the account's
64-character `stable_user_id`
(`packages/worker/src/vectorize/vector-namespaces.ts`). Builtin capability
vectors use the reserved `__kody_builtin__` namespace. Namespace filtering is
the primary isolation boundary and the `userId` metadata filter is defense in
depth (see
[Data storage](../architecture/data-storage.md#vectorize-metadata-contracts)).

Cloudflare caps a Vectorize index at 50,000 namespaces on Workers Paid
(https://developers.cloudflare.com/vectorize/platform/limits/). With one
namespace per account, the 50,001st user's first embedding upsert fails. That
failure is silent today: it surfaces as `saved_package_search_index_debt`
accumulating and the reindex lane retrying forever, not as an alert.

The 2026-09-01 launch audit flagged the ceiling. The account count at the time
was 172, and the next agent to touch search would otherwise propose a sharding
scheme (or a switch to metadata-only filtering) as part of an unrelated change.

## Decision

Keep one index with one namespace per user, and do not shard, split, or move to
metadata-only filtering before the platform reaches 5,000 person accounts.

When sharding becomes necessary, the shape is fixed now so it is not re-derived:
N indexes bound as `CAPABILITY_VECTOR_INDEX_0..N-1`, an account's index chosen
by the first hex byte of `stable_user_id` modulo N, the same per-user namespace
inside the chosen index, and `__kody_builtin__` duplicated into every index so a
single search still hits builtins plus the caller's namespace with one query per
index. Existing accounts migrate by reindex
(`POST /__maintenance/reindex-capabilities` with `force: true`), which is
already the recovery path for Vectorize data loss. Do not drop namespace
isolation in favour of a shared namespace with `userId` metadata: namespace
filtering is applied before the similarity search and is the isolation boundary
the security model relies on.

## Consequences

- Search stays one Vectorize query per call, and account deletion stays one
  `deleteByIds` per user.
- Nothing warns as the namespace count grows. `adminUserList.total` is the
  proxy; the reviewer of any PR that adds a new per-user vector kind checks it.
- Revisit when `adminUserList` reports 5,000 person accounts, or earlier if
  Cloudflare lowers the per-index namespace limit or an upsert fails with a
  namespace-limit error. At that point implement the shape above; the budget for
  the change is one migration lane plus one reindex pass, not a redesign.

## Addendum (2026-11-30): split built, off by default

The shape above is implemented and ships switched off. Nothing changes for
production until a PR flips the layout.

- **N = 16.** Stable user ids are uniform hex hashes, so the first byte modulo
  16 spreads accounts evenly: 16 indexes hold 800,000 namespaces, about 160
  times the 5,000-account trigger. Builtins are duplicated into every index, so
  N also multiplies builtin writes and preview provisioning; 32 doubles both
  with no capacity need before roughly 400,000 accounts. Changing N moves most
  owners to a new index, so it uses the same backfill procedure below.
- **One resolver.** `packages/worker/src/vectorize/vector-index-resolver.ts` is
  the only code that picks an index. `CAPABILITY_VECTOR_INDEX_LAYOUT` (worker
  vars, default `single`) chooses the index set:

  | Layout     | Reads                             | Writes and deletes                                    |
  | ---------- | --------------------------------- | ----------------------------------------------------- |
  | `single`   | `CAPABILITY_VECTOR_INDEX`         | `CAPABILITY_VECTOR_INDEX`                             |
  | `backfill` | `CAPABILITY_VECTOR_INDEX`         | `CAPABILITY_VECTOR_INDEX` and the owner's split index |
  | `split`    | `CAPABILITY_VECTOR_INDEX_<shard>` | `CAPABILITY_VECTOR_INDEX_<shard>`                     |

  `shard` is `parseInt(stable_user_id.slice(0, 2), 16) % 16`. Builtin writes go
  to every index of the set; a builtin read uses the caller's index (index 0
  when there is no caller), so a search is still one query per kind.

- **Bindings.** `CAPABILITY_VECTOR_INDEX_0..15` are declared in the worker,
  runtime-worker, and platform-worker `wrangler.jsonc` for production and
  preview. Deploy tooling drops them from the generated config while the layout
  is `single`, so no extra index exists until the layout changes.
  `tools/ci/production-resources.ts` creates the split indexes (same dimensions
  and metadata indexes) when the committed layout is not `single` and then
  requests the forced reindex. A preview creates them only for a PR labelled
  `preview-vectorize-split`, which also sets the preview layout to `split`.
- **Alerts** (`ops.alert`, one card per key, no person paged):
  `vectorize_accounts` (hourly lane `vectorize_account_alert`, counts
  `adminUserList.total` live person accounts) files a P2 warning at 2,500 and a
  P1 at 5,000, re-sent at most weekly per level. `vectorize_namespace_limit`
  files a P1 when any upsert fails with a namespace-limit error (one card per
  UTC day, 6-hour cooldown); the upsert still throws.

### Switch-on runbook

**Condition.** Switch on when the `vectorize_accounts` P1 fires (5,000 live
person accounts), when any `vectorize_namespace_limit` alert fires, or when
Cloudflare lowers the per-index namespace cap, whichever comes first. Rehearse
on a preview when the 2,500 warning fires.

1. **Preview rehearsal.** Label a PR `preview-vectorize-split`. The preview
   deploys with layout `split` and 16 indexes. Run
   `POST /__maintenance/reindex-capabilities` with `{"force": true}` against the
   preview until it reports `complete`, then run the checklist.
2. **Backfill.** Open a PR that sets `CAPABILITY_VECTOR_INDEX_LAYOUT` to
   `backfill` in the production vars of `packages/worker/wrangler.jsonc`. The
   deploy creates the 16 indexes and requests the reindex. Reads stay on
   `CAPABILITY_VECTOR_INDEX`, so search loses nothing; new writes land in both.
   When the legacy index is already out of namespaces, the write still lands in
   the split index (the legacy rejection files the alert and is not a failure),
   so the reindex can finish with no failures; those owners search again once
   the layout is `split`.
3. **Reindex.** Run `POST /__maintenance/reindex-capabilities` with
   `{"force": true}`, following the returned cursor (capabilities, memories,
   jobs, packages) until `complete` with no failures. This copies every existing
   account into its split index and builtins into all 16.
4. **Verify** (checklist below) while still in `backfill`.
5. **Split.** Open a PR that sets the production layout to `split`. Reads and
   writes move to the split indexes; the legacy index stops receiving writes.
6. **Clean up.** After 14 days on `split` with no alert, a follow-up PR removes
   the `single` and `backfill` layouts and the `CAPABILITY_VECTOR_INDEX`
   binding, then deletes the legacy index. Migrations do not keep dual-write.

**Verification checklist.**

- `wrangler vectorize list` shows all 16 split indexes with the legacy
  dimensions; `wrangler vectorize list-metadata-index` matches the legacy index.
- The forced reindex reports `complete` with `failed: 0`, and
  `saved_package_search_index_debt` is flat.
- `wrangler vectorize info` vector counts across the 16 indexes add up to the
  legacy count plus 15 extra copies of the builtin capabilities.
- On the preview, accounts whose ids land in different shards each find their
  own memory, package, and job and a builtin capability through search, and
  cannot see each other's results.
- Deleting a test account on the preview removes its vectors from its shard.
- No `vectorize_namespace_limit` alert during or after the reindex.

**Rollback.** From `backfill`, set the layout back to `single`: the legacy index
never stopped receiving writes, so nothing is lost. From `split`, set the layout
to `backfill` (reads return to the legacy index) and run the forced reindex once
so writes made during `split` reach the legacy index.
