# Plain repos

Plain repos are Kody's base Artifacts-backed storage (`entity_sources` with
`entity_kind = 'repo'`). They are **live at HEAD**: pushes and session publishes
land on the default branch with no `published_commit` and no publish reconcile.
A package is an explicit extension (`entity_kind = 'package'` plus a
`saved_packages` row); a root `package.json` alone never makes one. Use
`repoPromoteToPackage` for exports, apps, jobs or webhooks.

## Capabilities

| Capability                       | Purpose                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `repoCreate`                     | `user_repos` row and Artifacts repo (`repos` entitlement)                              |
| `repoList`                       | Repos from D1, no Artifacts reads; the only discovery (no search index)                |
| `repoGet`                        | By id or name, with live HEAD and `package_shaped` hint                                |
| `repoDelete`                     | Deletes `user_repos`, `entity_sources`, Artifacts repo (best effort)                   |
| `repoGetGitRemote`               | Short-lived remote ([Git lane](#git-lane))                                             |
| `repoPromoteToPackage`           | Full publish checks and package projection ([Promote flow](#promote-flow))             |
| `repoOpenSession` + session lane | File edits with `target: { kind: "repo", name }` ([Repo sessions](./repo-sessions.md)) |

**Icons.** `repoList` returns `icon_url` once a commit is indexed. Use
`.kody/icon.png` (or `.svg`, `.webp`, `.jpg`, `.jpeg`; root `icon.*` and
`community-icon.*` alias it; order in
[Package icon](../guides/package-authoring.md#package-icon)). Pushes re-index
it. Web marks use `/@:owner/:name/icon/:iconCommit`; the owner MCP lane uses
`/account/repos/:repoId/icon/:iconCommit`. No file: a monogram.

## Git lane

`repoGetGitRemote` (exactly one of `repo_id` or `name`) mints a remote on Kody's
smart-HTTP proxy (`/git/sources/{source_id}.git`). `scope` defaults to **write**
with org-wide write access, else **read**; write without access is denied. Read
remotes reject push with `this remote is read-only; request scope: 'write'`.
Open API: `POST /v1/repos/git-remote` with `name` or `repo_id` (alias
`POST /v1/repos/{repo_id}/git-remote` takes a UUID or name). The result has
`git_author` and setup commands that set `user.email` / `user.name`; never
invent an identity.

**Push queue.** Every push (including `kody.codes/@owner/name.git` from
`kody auth setup-git`) goes through a per-repo Durable Object queue that serves
them one at a time with a **90s** budget, retrying Artifacts
`artifacts_git_receive_pack_busy`. Over budget, full or unavailable: **503**
with `Retry-After: 2`.

| Header                     | Meaning                                       |
| -------------------------- | --------------------------------------------- |
| `Kody-Push-Queue`          | `v1`                                          |
| `Kody-Push-Queue-Position` | Pushes ahead on arrival                       |
| `Kody-Push-Queue-Depth`    | Pushes already queued on arrival              |
| `Kody-Push-Queue-Wait-Ms`  | Wait before send                              |
| `Kody-Push-Queue-Wall-Ms`  | Time in the queue including send              |
| `Kody-Push-Queue-Attempts` | Artifacts sends (`>1` means busy was retried) |
| `Kody-Push-Queue-Outcome`  | On 503: `timeout`, `full`, or `unavailable`   |

For overlapping pushes that request report-status, when every command’s old-oid
is a tip the queue just replaced, it answers `ng <ref> fetch first` without
calling Artifacts. Other contention returns git's normal rejection.

**Size.** The **10 MiB** per-file gate applies to session writes and
`repoPromoteToPackage`. Git pushes use the
[Artifacts limits](https://developers.cloudflare.com/artifacts/platform/limits/)
of **64 MiB** and **50,000 objects** per push and **32 MiB** per file. The push
queue stores large requests in chunks for retries. A request body over 64 MiB
returns HTTP 413.

## Sessions

`repoOpenSession` with `target: { kind: "repo", name }` or `source_id` bases on
default-branch HEAD. An empty repo opens an empty tree; the first
`repoPublishSession` is its initial commit. `conversation_id` resumes; omitting
it always mints a new session. Publishing a plain repo runs only the size walk
and returns `package_shaped: true` plus a promote notice when root
`package.json` exists.

## Promote flow

With `package.json` at HEAD, `repoGet` and publish results show
`package_shaped`, `activated: false` and a promote notice.
`repoPromoteToPackage` enforces the `saved_packages` entitlement, runs full
publish checks, creates the package row, flips `entity_sources` to `package`
with `published_commit` seeded from HEAD, and deletes the `user_repos` row.

## Package subscriptions for repo lifecycle

| Topic          | Cloudflare event            | When                      |
| -------------- | --------------------------- | ------------------------- |
| `repo.pushed`  | `cf.artifacts.repo.pushed`  | Commits land on a repo    |
| `repo.created` | `cf.artifacts.repo.created` | A managed repo is created |
| `repo.deleted` | `cf.artifacts.repo.deleted` | A managed repo is deleted |

Delivery is same-user only. Session forks, `sessions/<id>` pushes,
`kody-published` codemod tips and `refs/notes/commits` never fan out. For
packages, a push moves HEAD but not `published_commit`. Payloads:
[`repo.pushed`](../guides/package-subscriptions.md#repopushed).
