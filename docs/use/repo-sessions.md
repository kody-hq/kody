# Repo-backed editing sessions

A saved package's repo is the source of truth for edits and publishes. Two lanes
([choose](../guides/package-lifecycle.md#choose-an-authoring-lane)):

- **Repo sessions** (`repoOpenSession` plus file-level `repo*` capabilities) for
  tool-only agents or structured edits in an isolated workspace. Jobs live in
  the package repo; open the package.
- **Git remote** (`packageGetGitRemote`, then `packagePublishExternalPush`) when
  you have a filesystem and git. Saved packages only; commit as `git_author`.

**Reading.** Search `package:{id}#{subpath}` returns one export contract;
`packageGet` returns all exports plus secret FYI; `jobGet` with
`includeCode: true` returns a job's entry source. For other files,
`repoReadFile` (or `search({ entity: "package:{id}#{path}" })`) accepts
fragments: `#L165` (line plus context), `#L165-L180` (inclusive), or a heading
slug like `README.md#export-jsdoc`; a missing anchor fails. Discard one-shot
sessions.

## File-level session API

No git commands (branch, checkout, fetch, pull, push, remotes); use the git
remote for those. `repoRebaseSession` commits pending edits and merges the
latest source when the base moves.

### Rebase conflicts

On a conflict the session keeps your commits at the old base: open a new session
on the latest source and reapply. If untracked files would be overwritten, move
or delete them with `repoEditFiles` and retry.

### Core edit and git-inspection capabilities

| Capability           | Purpose                                                                           |
| -------------------- | --------------------------------------------------------------------------------- |
| `repoEditFiles`      | Batch `write`, `replace`, `writeJson`, `delete`, `move` (10 MiB per changed file) |
| `repoApplyPatch`     | Unified diff, all-or-nothing                                                      |
| `repoStatus`         | Workspace status                                                                  |
| `repoDiff`           | Uncommitted diff                                                                  |
| `repoLog`            | History (`depth` optional)                                                        |
| `repoCommit`         | Stage all and commit                                                              |
| `repoRestore`        | Restore paths at a commit (default session base)                                  |
| `repoRunChecks`      | Tool-only pre-publish validation (manifest, typecheck, bundle, credentials, …)    |
| `repoPublishSession` | Publish after checks; closes the session                                          |

Same-path `write`, `replace` and `writeJson` edits in one call apply in order.
`write` replaces a whole file and returns a diff and `changed`; prefer it over
hand-built hunks when you have the full body.

### Unified-diff patch format

Each file patch needs `--- a/<path>` and `+++ b/<path>` (`/dev/null` to create
or delete), one or more `@@ -<old>,<n> +<new>,<n> @@` hunks, and ` `, `-`, `+`
lines. Stack several file patches in one string.

## Opening by package identity

```json
{ "target": { "kind": "package", "kody_id": "@owner/leaf" } }
```

`kody_id` also takes the leaf. Use `{ "package_id": "…" }` only when the name is
unknown or for a stable ref; `source_id` works if you have it. `conversation_id`
resumes that conversation's active session; omitting it always mints a new one
(concurrent callers must not share an uncheckpointed workspace).

## Structured repair detail

| Result                           | Meaning and repair                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checks_outdated`                | Session changed after the last passing check; re-run checks                                                                                       |
| `base_moved`                     | `repair_hint: "repoRebaseSession"`, with session base and current published commit                                                                |
| `locked`                         | `approval_url` (full 40-character SHA-1 in `commit`); commit is on HEAD; approving one commit does not unlock                                     |
| `publish_not_applied` (HTTP 409) | Push did not land; nothing changed; `details`: `published: false`, `retry_safe: true`, `ref`, `expected_commit`, `observed_commit`. Retry is safe |

After an error or dropped connection, `repoGetSession` `last_publish.state`:

| `state`         | Meaning                                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `running`       | In progress; check again                                                                                                                                                |
| `interrupted`   | Server restarted. Package: retry (finishes a moved publish). Plain repo: check the source ref first (retry may get `base_moved` or refusal)                             |
| `published`     | `published_commit` went live                                                                                                                                            |
| `pushed`        | `promotePublished: false`; live commit unchanged                                                                                                                        |
| `not_published` | `result_status` says why (`base_moved`, `checks_outdated`)                                                                                                              |
| `failed`        | `error_name`; `error_message` for `publish_not_applied` (retry safe) and unknown push outcome (`ref_state: unknown`; check the ref). Otherwise check `published_commit` |

Package publishes are idempotent and resumable without duplicates. Plain repos
do not track the push in `published_commit`; check the source ref.

## When to use other repo capabilities

- `repoListSessions`: active sessions by default; filter `status`, `source_id`.
- `repoTree`, `repoReadFile` (fragments above), `repoSearch`.
- `repoGetCheckStatus`, `repoRebaseSession`.
- `repoDiscardSession({ session_id })` closes one; helpers should discard in a
  `finally` (sessions count against the `repo_sessions` entitlement).

**Sweeps.** Never-checkpointed sessions and abandoned `packageSave` sessions: 30
minutes idle. Checkpointed: 7 days idle.

**Storage.** Active session scratch (Durable Object SQLite plus
`REPO_SESSION_BLOBS`) counts toward `storage_bytes`; open does not pre-check,
the next write does. A successful publish releases it; the row stays `published`
for 14 days unless discarded.

**Closed after publish.** `repoGetSession` still reads it; every other operation
returns 400 telling you to `repoOpenSession`.

## Example

```ts
const session = await kody.repoOpenSession({
	target: { kind: 'package', kody_id: '@owner/leaf' },
})

await kody.repoEditFiles({
	session_id: session.id,
	edits: [
		{
			kind: 'replace',
			path: 'src/index.ts',
			search: 'return { status: "todo" }',
			replacement: 'return { status: "done" }',
		},
	],
})

await kody.repoDiff({ session_id: session.id })
await kody.repoCommit({
	session_id: session.id,
	message: 'Mark triage complete',
})
await kody.repoRunChecks({ session_id: session.id })
await kody.repoPublishSession({ session_id: session.id })
```
