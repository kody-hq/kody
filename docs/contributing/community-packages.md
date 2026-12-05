# Public packages

**Public / private** is repo visibility. **Community** is the catalog place
(`/community`, MCP `community` domain), not a package kind. A listing is the
catalog row. See [0046](./decisions/0046-community-is-the-catalog.md).

Community listings let users on the same deployment share **pinned snapshots**
of published saved packages. Listings are public read; forks stay **inert**
until the forker publishes through a repo session. See
[Public packages (usage)](../use/community-packages.md) for agent-facing
workflows.

For implementation details, see [Storage](#storage) or
[Public response shapes and install prompts](#public-response-shapes).

## Architecture overview

```
Owner sets visibility public (packageUpdate)
        │
        ▼
D1 saved_packages.is_private = 0 + community_listings row
        │              KV source snapshot keyed by SHA
        ▼
Public /community + /@username/:name + /tree/:ref + /settings
        │
        │   also: /@username/:name.git  (read-only smart HTTP → Artifacts)
        ▼
Visitor forks ──► communityFork ──► entity_sources (no saved_packages row)
        │                              copy of HEAD, inert until publish
        ▼
repoOpenSession → review → fix imports → repoPublishSession
        │                              (optional absorbed_upstream_commit)
        ▼
Live saved package in forker's account
```

Community search and capabilities live in the **`community`** MCP domain. They
are intentionally **not** merged into the general MCP `search` tool or saved
package vector indexes.

## Storage

### D1 tables

The squashed baseline (`packages/worker/migrations/0001-squashed-init.sql`)
defines the community tables and profile columns.

| Table                | Purpose                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `community_listings` | Listing metadata, pinned commit, optional `package_version` (`package.json#version`), browse `category`, status (`active` / `delisted`) |
| `community_forks`    | Fork records linking listing, forker, and inert `source_id`                                                                             |
| `community_ratings`  | Per-user ratings (upsert on `listing_id` + `user_id`)                                                                                   |
| `community_reports`  | Reports with denormalized `listing_name` / `listing_owner_user_id`                                                                      |
| `community_bans`     | Community-wide bans (publish, fork, rate, report)                                                                                       |

| Table / column                    | Purpose                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `users.display_name`, `users.bio` | Optional public profile fields                                                   |
| `users.profile_visibility`        | `public` (default) or `private`                                                  |
| `saved_packages.is_private`       | Repo visibility (`0` public / catalog, `1` private). Not `package.json#private`. |
| `user_repos.is_private`           | Same visibility flag on plain repos (default private).                           |
| `community_activity_events`       | Stored `listing_published` / `listing_updated` events only                       |

Activity actor columns store the MCP **stable user id**
(`users.stable_user_id`), matching other community ownership columns such as
`community_listings.owner_user_id`.

`saved_packages.is_private` defaults to `1`. **Source sharing** is a repo
setting (`packageUpdate` / `repoUpdate`), shown on Settings separately from app
**Visibility** (internet-visible), not a `package.json#private` projection.
Active community listings backfill to public; leftover `"private": false`
teasers stay private.

### Public `.git` smart HTTP

`/@owner/kody-id.git` is a **read-only** Git smart HTTP proxy for active public
listings (`packages/worker/src/repo/public-package-git-http.ts`). The origin
Worker handles it before the anonymous HTML edge cache and Start. Flow:

1. Resolve the listing via `resolveCommunityPackageUrl` (404 when missing /
   private / delisted — same non-leak posture as package pages).
2. Load `entity_sources` + mint an Artifacts **read** token server-side.
3. Advertise only the immutable published snapshot commit (`published_commit`,
   else listing `pinned_commit`) on `HEAD` / `refs/heads/<defaultBranch>`.
4. Proxy `git-upload-pack` to Artifacts with `Authorization: Bearer …`. Strip
   `Location` / `WWW-Authenticate` / `Set-Cookie` so the Artifacts host and
   credentials never reach the client.
5. Anonymous `git-receive-pack` / `?service=git-receive-pack` → `401`
   (credential challenge). For authenticated package writes, the proxy reads the
   [pkt-line command prefix](../../packages/worker/src/repo/git-pkt-line.ts)
   before forwarding the pack and returns a Git report-status rejection for
   refused refs. See
   [Git push semantics](../guides/auth-setup-git.md#push-semantics).

Signed-in owners can use `packageGetGitRemote` to set up Git access. See
[Public packages (usage)](../use/community-packages.md#clone-a-public-package-read-only-git).

Profile activity reads stored `community_activity_events` plus public forks from
`community_forks`. Forks appear only while the forker's saved package copy has
`is_private = 0`. Ratings are never projected into profile activity.

The [profile service](../../packages/worker/src/community/profile-service.ts)
can resolve a username to a profile before loading its details. Package and
repository lists can defer job and webhook counts; the separate count reader
returns those counts by package ID.

`fork_count` (catalog cards, listing detail, OG image, MCP) counts **public**
forks only: the fork's saved package is live, `is_private = 0`, `hidden = 0`,
and its org is active. Inert forks never count. `/@owner/kody-id/forks` lists
those plus private or hidden forks the viewer can `package:read`
(`src/app/community-forks-data.ts`); the package page adds the same private
forks to its Forks count, so the count and the list always agree.

`community_forks.origin_commit` is the origin SHA the fork last absorbed. It
starts as HEAD copied at fork time. When that SHA and the listing pin differ,
the platform walks the **listing origin** Artifacts repo from the absorb marker.
The fork is a new repo and does not contain origin SHAs. `listing_ahead`
/`listingAhead` are true only when the listing pin is **not** an ancestor of
that absorb marker (behind or diverged). If the pin is an ancestor — or ancestry
cannot be proven — the relation is **ahead**: catalog cards, the owner profile,
and listing detail show a **Fork ahead** badge linking to the listing files at
the pin, and MCP search / `packageGet` / `packageList` omit any ahead flag or
next step. When the fork is behind, catalog cards and the owner profile show a
yellow **Fork outdated** copy-prompt control (linked to that listing tree);
listing detail uses a link-break icon for the same action. Clearing an outdated
banner is done by publishing with `repoPublishSession` and
`absorbed_upstream_commit`; that does not copy files.

An explicit absorb commit (`absorbed_upstream_commit`, or `originCommit` on
`absorbCommunityForkUpstream`) for a listing fork must be the listing pin or an
ancestor of it in the listing origin repo. Anything else, or a commit whose
ancestry cannot be read, is rejected, so `origin_commit` always names a commit
that a plain `git fetch` of the listing's public remote brings down with the
pin. The owner can then run `git diff <origin_commit> <listing_pinned_commit>`
to see what changed upstream since the last absorb.

The public remote serves only the published snapshot commit, together with the
history behind it. Codemod applies before the parent fix (`codemodParentFixAt`)
published with no parent, which cut that history, so older pins and absorb
markers were no longer fetchable. `adminPackageHistoryRepair` reconnects it: for
each publicly listed package whose listing predates the pre-fix codemod write,
it publishes one merge commit with the current published commit as first parent
and each cut-off served commit as another parent. Files are unchanged and no
commit is rewritten. Unpublishing a listing deletes it and makes the package
private, so a listing older than the codemod proves the cut history was already
public. Private, hidden, or later-relisted packages are not repaired, and
history an owner replaced with a confirmed destructive overwrite stays cut
because the walk stops at that parentless owner root. Locked packages get a
`kody/codemod-history-repair` merge request instead. Packages opted out of Kody
migrations, and packages whose owner rejected that merge request, are skipped.
See [Package codemods](./package-codemods.md#mcp--fleet-admin-domain).

`community_listings` enforces one listing per `(owner_user_id, package_id)`.
Admin **delist** sets `status = 'delisted'`, blocks owner re-publish, and blocks
owner unpublish. **Hard delete** (admin report action) removes the listing row,
KV snapshot, and ratings.

There is no trusted-listing mark. Public listing records expose
`trusted: false`. `POST /community/:listingId/trust.json` returns 410.

Admin **featured** marks live in `featured_at`. Featured is editorial placement
on `/community` and listing detail (`featured_at IS NOT NULL`), not a safety
badge and not a wizard step. Operators publish starters from the `@kody` org, an
ordinary org they belong to, by binding the connection to it like any other org.
Surfaces: the `Featured` badge on the detail page, the admin-only toggle
(`POST /community/:listingId/feature.json`, audited), and the admin-only
`communitySetFeatured` capability. `communityGet` exposes the `featured` flag.

`listFeaturedCommunityListings` also loads up to 12 slim
`OnboardingFeaturedListing` shapes into the signed-in onboarding payload so
persist-prompt copy can name an already-installed example. The `/onboarding`
wizard itself is connect an agent, make something useful (one prompt), then
connect a second agent — see [Onboarding process](./architecture/onboarding.md).
`@kody/*` listings are ordinary community packages from the `@kody` org: an org
forks them and runs its own copy. One-click install on listing detail puts a
fork icon beside the name. `pressFork` (`start/fork-target.ts`) forks straight
into the only forkable org, or opens `ForkTargetDialog` (a native modal
`<dialog>`) when `loadCommunityInstallOrgs` returns more than one. The fork
request sends `acknowledged: true` after the target is determined (the endpoint
responds `409` without the flag; cancelling the dialog sends nothing).
User-facing install UX:
[Public packages](../use/community-packages.md#one-click-install). `/community`
cards overlay a per-request `viewerInstall` when the viewer already has a
matching slug saved package or a `community_forks` row, so those cards show
**Installed** / **Forked** / **Fork outdated** / **Fork ahead**. Listing detail
uses title-slot icons for install, an open icon for a current fork, a link-break
icon for an outdated fork, a clipboard when a setup prompt exists, and a **Fork
ahead** badge when the pin is already in the fork history. An installed fork
offers **Use in agent** under the listing.

Reports survive listing deletion via denormalized listing name and owner on the
report row.

### Public response shapes

The website uses explicit public response types for profiles, packages,
activity, and listings.

- [Response mappers](../../packages/worker/src/app/community-public.ts) select
  fields from the stored records. For example, the profile mapper returns the
  username instead of the stable user ID.
- [Install prompts](../../packages/worker/universal/community-install-prompts.ts)
  are shared with the client: a successful publish gets setup instructions, and
  an unpublished fork that needs adaptation gets a review-and-publish prompt.

### KV snapshots

A listing's pinned file tree is the owner package's SHA-keyed source snapshot,
`source-snapshot:v1:{sourceId}:{pinnedCommit}` in `BUNDLE_ARTIFACTS_KV`. Bundle
retention keeps that snapshot while an active listing pins the commit. Fork
preparation, the public `/@owner/kody-id/tree/:ref` explorer, README assets, and
the listing version read it when the published-commit snapshot and Artifacts
miss. Community icons read Artifacts at the icon commit.

`community-snapshot:v1:{listingId}` is retained only for unpublish, hard delete,
account export, and account deletion. Unpublish and hard delete remove it before
the listing row, because the row is the only handle a retry or export has on the
key. Live listing trees use the SHA-keyed source snapshot
(`packages/worker/src/community/snapshot.ts`). Leftover `/files` URLs 301 to
`/tree/{defaultBranch}`.

### Community icon cache

Community listing icons are derived lazily from the listing's **icon commit**:
the owner package's current `entity_sources.published_commit` (falling back to
the listing's pinned commit when the source row is gone). Listing reads join the
entity source, so a plain package publish moves the icon commit forward — and
with it the icon URL — without a community republish. `@epic-web/cachified`
stores a small descriptor in `BUNDLE_ARTIFACTS_KV` under
`derived-cache:v1:community-icon:v3:{listingId}:{commit}`. The processed bytes
live in the private `COMMUNITY_ASSETS` R2 bucket under
`community-icon:v3/{listingId}/{commit}/asset`.

On a descriptor cache miss, the icon service resolves the identity-mark path
(from the pinned snapshot when serving the pinned commit, otherwise by probing
the Artifacts git repo at the icon commit), reads the bytes, validates them, and
writes the derived asset to R2 before returning the descriptor. The taught file
is `.kody/icon.png` (also `.svg`, `.webp`, `.jpg`, `.jpeg`). Root `icon.*` and
`community-icon.*` are permanent aliases; package apps can also use
`icons/icon-192.png`. A dangling descriptor is deleted and regenerated once.
Packages without an icon receive a generated fallback: a deterministic swirl
from the package name
(`packages/worker/src/community/community-icon-fallback.ts`). Every accepted
source (SVG rasterized first, then PNG, WebP, and JPEG) is fitted through the
Cloudflare Images binding to a 256-pixel WebP (`fit: scale-down`, quality 90).
Publish and account-deletion cleanup also remove leftover `community-icon:v1`
and `community-icon:v2` keys.

Repo- and package-scoped list marks (including unpublished packages and plain
repos) use the same path contract and ingest fit, stored under
`identity-icon:v1/{repoId}/{commit}/asset` and
`derived-cache:v1:identity-icon:v1:{repoId}:{commit}`. Package URLs are
`/@:username/:kodyId/icon/:iconCommit`. Owner-only repo URLs are
`/account/repos/:repoId/icon/:iconCommit`. Publish and default-branch push prune
superseded identity-icon revisions. List UIs (`/@username`, `/community`,
community detail) render `IdentityIconMark`; `repoList` returns `icon_url`.

The icon route serves only the current icon commit and the pinned commit; stale
commit URLs 404. Package publish (`finalizePublishedEntitySource`) calls
`refreshIdentityIconForSource` (repo-keyed list mark) and
`refreshCommunityIconForPackagePublish` (listing-scoped catalog mark). The
community hook prunes superseded KV/R2 icon entries by listing prefix and
invalidates the public listing data cache. Community republish, unpublish, admin
hard delete, and account deletion remove icon entries for the listing. Account
deletion also prefix-deletes `identity-icon:v1/{repoId}/` for every owned
source.

## Service layer

Core logic: `packages/worker/src/community/`

| Module                  | Role                                                                              |
| ----------------------- | --------------------------------------------------------------------------------- |
| `service.ts`            | Publish, unpublish, search, fork, rate, report, admin resolution                  |
| `allocate-fork-leaf.ts` | Next free `leaf-N` when the default listing leaf is taken by an unrelated package |
| `profile-service.ts`    | Profiles, profile activity, public package lists                                  |
| `profile-repo.ts`       | D1 for profiles, activity events, and public package lists                        |
| `install.ts`            | One-click install: fork + publish checks + projection publish                     |
| `repo.ts`               | D1 queries                                                                        |
| `activity-*`            | Admin activity feed and durable admin subscription dispatch                       |
| `snapshot.ts`           | KV snapshot I/O                                                                   |
| `fork-scan.ts`          | Manifest + emits-topic rewrite, cross-scope `kody:@…` / `kody.dependencies` scan  |
| `og-image.ts`           | Community listing 1200×630 PNG on the shared `#worker/og` pipeline                |
| `types.ts`              | Shared record types                                                               |

`publishCommunityListing` has no MIT, logo, Intent, or personal-content gates.
Visibility is separate from package publish checks, which require non-empty root
`README.md` and `AGENTS.md` before a new version can publish. Agents follow a
hygiene pass in `package_authoring` before flipping public; the Worker does not
scan or block on that review. It requires a published commit and that the owner
is not community-banned. It upserts D1 metadata including optional browse
`category` from `package.json#kody.category` or well-known tags, and writes a
SHA-keyed source snapshot.

### Fork rewrite and scan

Fork preparation renames self-references and reports references that need
review. See
[what a fork changes](../use/community-packages.md#forking-a-listing) for the
user-facing workflow.

[`fork-scan.ts`](../../packages/worker/src/community/fork-scan.ts) rewrites the
manifest name, sets `private: true`, and drops authored `kody.id`. It rewrites
whole package self-references and renamed emits-topic references in text files,
skipping byte snapshots. The cross-scope scan reports textual `kody:@scope/`
matches and manifest Kody dependencies; it does not resolve imports.

Forking rewrites known spellings, then
[reports leftover origin references](../../packages/worker/src/community/service.ts)
without rejecting the fork for those matches.

[`rewriteScopedReferences`](../../packages/worker/src/community/fork-scan.ts)
follows a fixed set of spellings and keeps the one it found: `@` or `%40`, then
`/`, `\/`, `\\/`, `%2F`, or `%2f`. It does not decode anything else.
`scanLeftoverOriginReferences` runs on the rewritten tree with a looser pattern
(any number of backslashes, `\u0040`, `\x40`, `\u002f`, `\x2f`) and returns the
lines that still name the origin package, plus escaped or encoded references to
the origin scope. A plain `@origin-scope/other` is an ordinary dependency and
belongs to the cross-scope scan. The result is `leftoverOriginReferences` on the
fork result, `leftover_origin_references` on `communityFork` and `packageFork`,
and `leftoverOriginReferences` plus a sentence in `agentPrompt` on the one-click
install response.

#### Which tree is scanned

When the storage-layer copy lands on a dest HEAD that differs from the prepared
commit, `persistForkedArtifactRepoContents` re-derives the rewrite from that
HEAD rather than applying edits that could revert origin changes. If the package
name changes, it reads the whole tree, rewrites the package self-references and
any renamed emits topics, and replaces the preparation scan. If the tree cannot
be read, it rewrites only `package.json` and keeps the preparation scan. If the
name does not change, it needs neither a whole-tree rewrite nor a scan.

`forkCommunityListing` reads the KV snapshot for rewrite/scan (Worker), then
copies the origin Artifacts repo with `POST .../repos/{source}/fork` so the tree
never enters a RepoSession isolate as `Record<path, string>` edits. When the
caller omits an explicit leaf and the listing leaf is already taken by an
unrelated saved package (no `community_forks` row for this listing at that
leaf), it picks the next free `leaf-N` (`allocate-fork-leaf.ts`). An explicit
leaf errors if that name is taken. A repeat fork of the same listing errors with
the existing fork instead of allocating another leaf. Persist stamps dest
`published_commit` to dest HEAD (the default-branch tip the fork copied) and
records that SHA on `community_forks.origin_commit`. When dest HEAD matches the
listing pin used in prepare, only rewritten files (`package.json`,
self-reference text, and renamed `kody.emits` topic references) are applied.
When the origin Artifacts repo is missing, persist falls back to the full-tree
snapshot sync. Isolate memory / Artifacts `MEMORY_LIMIT` failures surface as
`CommunityForkResourceLimitError` (honest UI/MCP copy; fork count does not
increment). Records `community_forks` — **without** inserting `saved_packages`.
Failed persist cleanup deletes the dest Artifacts repo, the inert entity source,
any slug redirects for the allocated package id, and the matching
`community_forks` row so a leftover metadata row cannot inflate `fork_count` or
block a retry.

`communityFork` returns request-scoped `serverTiming` entries
(`{ name, durationMs }`), the same shape as `execute`. They are not written to
D1 or Analytics Engine. The storage-layer path records `artifacts-fork`. The
full-tree fallback may include nested `bootstrap-*` phases from the RepoSession
Durable Object; `bootstrap-source` is the RPC wall clock, including isolate
startup. Subtract the nested bootstrap phases from `bootstrap-source` to
estimate cold start. `Date.now()` in Workers only advances across I/O, so
CPU-only steps may report `0`.

`rateCommunityListing` requires a prior fork row for the rater and rejects
ratings from the listing owner. `reportCommunityListing` stores denormalized
listing metadata for the admin queue.

`listCommunityActivityForAdmin` exposes a role-gated metadata projection over
forks and ratings. Rows contain public listing identity, acting username,
timestamp, and rating scores; they omit rating notes, forked source/package ids,
stable user ids, and package source. Rating rows use `updated_at`, so the feed
shows the latest value for each user/listing rating. Since one-click install and
agent fork both persist through `community_forks`, historical data cannot
distinguish them and reports both as `fork`. Fork writes snapshot the public
listing name and package name leaf, preserving readable fork provenance after a
later hard delete. Rows without recoverable listing identity use explicit
deleted/unknown placeholders. Actor usernames resolve through the unique
`users.stable_user_id` index; neither email nor stable user id enters the feed
or event.

`installCommunityListing` (one-click install) composes `forkCommunityListing`
with `runRepoChecks` over the fork's rewritten snapshot files and, when checks
pass, `refreshSavedPackageProjection` — the same projection step
`repoPublishSession` ends with, so declared jobs are scheduled immediately. When
checks fail (typically cross-scope imports), the fork stays inert and the
failing checks are returned for agent follow-up. The HTTP surface is
`POST /community/:listingId/install.json` (authenticated). Listings from another
account (including `@kody/*`) must send `acknowledged: true` or the handler
responds `409`. There is intentionally **no** MCP capability for install: agents
must go through `communityFork` + repo-session review, so a prompt-injected
agent cannot silently activate community code.

## MCP capabilities

Domain module: `packages/worker/src/mcp/capabilities/community/`

Capabilities:

- `communityPublish`
- `communityUnpublish`
- `communitySearch`
- `communityGet`
- `communityFork`
- `communityForkAdopt` (read-only: returns the website adoption link; only the
  signed-in account session adopts via `POST /account/packages.json`)
- `communityRate`
- `communityProfileGet` / `communityProfileUpdate`
- `communityReport`
- `communitySetFeatured` (admin-only via `requiredRole`)

The admin domain also exposes `adminCommunityActivityList`, guarded by
`requiredRole: 'admin'`, for the narrow operator activity feed, and
`adminCommunityOrphanForksCleanup` for leftover `community_forks` rows whose
inert entity source and saved package are both gone. Healthy community forks
stay inert (no `saved_packages` row) and keep an `entity_sources` row, so a
missing package alone is not an orphan. `apply` defaults to false (preview);
optional `fork_ids` still skip any row that still has a source or package.

Register the domain in `builtinDomains` and `capabilityDomainNames` like other
builtin domains (see [Adding capabilities](./adding-capabilities.md)). Do not
surface community listings through the general capability/package search path.

## Public routes and Open Graph images

App handlers: `packages/worker/src/app/handlers/community*` (index, detail,
og:image).

Client pages: `packages/worker/start/pages/community*`

- `/community` — searchable index of active listings, grouped by category on the
  unfiltered browse page (`?category=` filters to one category). Empty
  categories omit their chip; an empty catalog hides the facet and sort row.
- `/@:username/:kodyId` — the canonical package page, resolved from the owner
  plus the package slug (the saved package by name leaf, then its listing by
  `package_id`; JSON companion: `/profiles/:username/packages/:kodyId.json`).
  The listing slug stays the public pair until republish.
  `package_slug_redirects` maps prior package slugs to a redirect at that URL
  (usernames are permanent, so there is no username redirect)
- `/@:username/:kodyId/tree/:ref(/*relativePath)` — GitHub-lite source explorer
  (default-branch name from git, SHA, or another branch). `HEAD` and leftover
  `/files` URLs 301 to `/tree/{defaultBranch}` (`main` when lookup misses).
  Allowlisted images, video, and audio preview in the blob pane via a
  same-origin `/raw/` route (`<img>` / `<video>` / `<audio>`). SVG is served
  only as `image/svg+xml` for `<img src>` — markup is never injected. Other
  binaries show a non-preview message instead of a latin1 code dump.
- `/@:username/:kodyId/raw/:ref(/*relativePath)` — GitHub-style raw bytes for
  any file the viewer can open in the explorer (same authz and tree resolution;
  the file view links it as **Raw**). Every denial, including private,
  other-org, and signed-out reads, is a 404. Browsers use the session cookie;
  agents send `Authorization: Bearer kody_at_…` with `package:read` (a token
  without it reads like a signed-out visitor; an invalid token is 401). A hex
  ref that only falls back to the listing pin snapshot 404s, same as the tree.
  Listing-uuid fallback: `/community/:listingId/raw(/*relativePath)` (public
  listing tree only). Sniffed media (extension allowlist plus magic bytes) keeps
  its type for `<img>` / `<video>` previews; other text is
  `text/plain; charset=utf-8`, and binaries download as
  `application/octet-stream`. Every response is `nosniff` with
  `Content-Security-Policy: default-src 'none'; sandbox`, so HTML, SVG, and JS
  never run on the app origin.
- `/community/:listingId` — the same page by listing id; redirects to the
  canonical URL. Metadata, ratings, README, one-click install (login required;
  `pressFork` forks into the only org or opens `ForkTargetDialog` when there are
  several; `acknowledged: true` is sent after the target is determined, and
  cancelling the dialog sends nothing), fork prompt, and report link (report
  requires login)
- `/community/:listingId/icon/:iconCommit` — cached package icon or generated
  fallback; serves the current icon commit or the pinned snapshot commit, and
  rejects stale commit URLs

Shared OG rendering lives in `packages/worker/src/og/`: a light-mode palette
mirroring app design tokens, satori layout + resvg rasterization, Twemoji images
for emoji graphemes (`loadAdditionalAsset` — the Latin OG fonts have no color
emoji), and the `publicOgPages` registry. Static public pages serve generated
images from `/og/:page.png` (page ids such as `home`, `community`, `login`).
Community listing cards use `og-image.ts` on that same pipeline and are served
at `/community/:listingId/og.png` (package identity as the visual hero —
community icon, package name, and byline — with a truncated muted description as
supporting text, then star rating and fork count).

## Admin moderation

Handler: `packages/worker/src/app/handlers/admin-community-reports*`

Route: `/admin/community-reports` (admin role)

Queue shows reporter, reason, and listing metadata. Actions use double-confirm:

| Action                      | Effect                                                           |
| --------------------------- | ---------------------------------------------------------------- |
| Dismiss                     | Close report, listing unchanged                                  |
| Delist                      | `status = delisted`, blocks owner re-publish and unpublish       |
| Hard delete                 | Remove listing, KV snapshot, and ratings                         |
| Ban reporter / ban reportee | `community_bans` row; user cannot publish, fork, rate, or report |

`resolveCommunityReport` in `service.ts` implements dismiss, delist, and delete.
`banCommunityUser` / `unbanCommunityUser` manage community-wide bans.

Successful fork and rating writes enqueue `{ eventId, kind, activityId }` for
durable `community.activity.recorded` delivery. The Queue consumer reloads the
same metadata-only projection and uses the shared admin package-subscription
fan-out, which resolves admin package owners fresh for every attempt. The event
therefore reaches only admin-owned subscribed packages and is suitable for
operator notifications such as Discord.

The first successful listing publish enqueues `{ eventId, listingId }` for
durable `community.listing.published` delivery (same admin fan-out as activity
events). Republishes write `listing_updated` for profile activity but do not
enqueue this topic. Enqueue failures are logged and never fail
`communityPublish`. See
[the admin events guide](../guides/admin-events.md#communitylistingpublished-admins)
for the handler payload.

A republish whose pinned commit differs from the stored listing notifies follows
of that package (`follow.published`) and emits `community.fork.upstream_updated`
from that same pipeline, one event per fork still behind the new pin. Queue
consumers acknowledge leftover `{ kind: 'fork_upstream_updated' }` copies
without fan-out. Forking also creates a follow of the upstream. Watching without
a fork is `followAdd`. The alias payload is unchanged. Payload:
[Package subscriptions](../guides/package-subscriptions.md#communityforkupstream_updated).

## Inert fork mechanism

Forks create an **`entity_sources`** row and Artifacts snapshot but **no**
`saved_packages` row. Without a saved package row:

- package exports, jobs, subscriptions, and apps do not register
- `kody:@…` imports from the fork do not execute
- search and execute cannot treat the fork as a live saved package

Activation happens through two paths: the forker runs `repoPublishSession`, or a
one-click `installCommunityListing` whose publish checks pass — both end in the
same saved-package projection. Repo checks reject publishes that still contain
cross-scope static imports or foreign `kody.dependencies` entries
(`fork-scan.ts` surfaces these at fork time).

## Search ranking

`searchCommunityListings` ranks **active** listings only:

1. Build a search document from name, package name leaf, description, tags,
   search text, and a README snippet. Category filters apply after scoring.
2. Score query terms against that document (`scoreCommunityListingSearch`): an
   exact term counts 1, a term of 3+ characters inside a longer word counts 0.5,
   and relevance is the mean. Listings under 0.2 are dropped, so a query with no
   matching term returns no results. There is no vector component: the
   hash-based deterministic embedding is not semantic and let unrelated listings
   through for nonsense queries.
3. Multiply by a **Bayesian average** of star ratings:

   prior mean **3.25**, prior weight **5**

   `(5 × 3.25 + count × averageStars) / (5 + count)`

Empty queries sort by Bayesian score, then `publishedAt`. Pass `sort: "newest"`
(or `/community?sort=newest`) to order matching listings by `publishedAt`
descending instead. `published_at` is last community publish time: republishing
overwrites it. Pass `category` (or `/community?category=integrations`) to keep
only that browse category. Unfiltered `/community` browse groups the newest
candidates by category and shows a few cards in each section.

Public fork counts are live `COUNT(*)` aggregates over `community_forks`, joined
to live saved packages in active orgs and filtered to packages with
`is_private = 0` and `hidden = 0`. Detail, browse, and search counts use this
public-only aggregate for each materialized result, although unfiltered browse
intentionally ranks only the newest 500 candidates. A new fork starts private,
so it does not increment the public count until it becomes public. The package
page can add viewer-readable private forks through its viewer-specific overlay.
Failed fork cleanup and `packageDelete` of the forked copy remove the matching
`community_forks` row (application delete plus D1 `AFTER DELETE` triggers on
`saved_packages` and `entity_sources` in
`0061-community-forks-package-delete-cascade.sql`), so the live count drops
without a separate recount and the viewer overlay cannot keep showing **Fork
outdated** for a package that is gone. Healthy inert forks keep their
`entity_sources` row and are not dropped. `adminCommunityOrphanForksCleanup`
remains a backstop for leftover rows whose source and saved package are both
already gone.

`computeCommunityBayesianScore` in `service.ts` implements the prior so a few
5-star ratings do not beat many good ratings.

## Isolation invariants

- Forks are copies; **no cross-user `kody:@…` import ever resolves**.
- Deliberate cross-user data flows are public listing snapshots, aggregate
  ratings, and public profile / catalog surfaces.
- Private profiles and private packages (`profile_visibility = private`,
  `saved_packages.is_private = 1`) must not appear on public catalog reads.
- Package name scope and public profiles reveal the owner's username by design;
  browsing does not require exposing a stable owner user id on every search hit.
- Community results stay out of general MCP `search` and per-user package vector
  indexes.

Account deletion and export cover community activity through
`accountUserDataTargets` (`community_activity_events` by actor and by owned
listing), matching the multi-column pattern used for `community_reports`.

## Related docs

- [Public packages (usage)](../use/community-packages.md) — catalog, profiles,
  and ratings
- [Packages and manifests](./packages-and-manifests.md) — saved package model
- [Repo-backed editing sessions](../use/repo-sessions.md) — fork activation path
- [Adding capabilities](./adding-capabilities.md) — domain registration
- [Primitives map](./architecture/primitives.yaml) — `community-listings`
  primitive entry
