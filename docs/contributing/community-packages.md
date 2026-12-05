# Public packages

**Public / private** is repo visibility; **Community** is the catalog
(`/community`, MCP `community` domain), not a package kind; a listing is the
catalog row ([0046](./decisions/0046-community-is-the-catalog.md)). Listings
share **pinned snapshots** of published packages, are public read, and forks
stay **inert** until the forker publishes through a repo session. Usage:
[public packages](../use/community-packages.md).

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

Community search lives only in the `community` MCP domain, never in general
`search` or saved-package vectors.

## Storage

### D1 tables

Defined in `0001-squashed-init.sql`.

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

- Actor and owner columns store `users.stable_user_id`.
- `is_private` defaults to `1`. Source sharing (`packageUpdate` / `repoUpdate`)
  is separate from app **Visibility** and never projected from
  `package.json#private`.
- One listing per `(owner_user_id, package_id)`. Admin **delist**
  (`status = 'delisted'`) blocks owner republish and unpublish; **hard delete**
  removes the row, KV snapshot and ratings. Reports survive via denormalized
  name and owner.
- No trusted mark: records expose `trusted: false` and
  `POST /community/:listingId/trust.json` is 410.
- **Featured** (`featured_at`) is editorial placement, not a safety badge:
  audited admin toggle `POST /community/:listingId/feature.json` and
  `communitySetFeatured`; `communityGet` exposes `featured`. Starters publish
  from the ordinary `@kody` org. `listFeaturedCommunityListings` feeds up to 12
  `OnboardingFeaturedListing` shapes to onboarding
  ([onboarding](./architecture/onboarding.md)).

### Public `.git` smart HTTP

`/@owner/kody-id.git` is a read-only smart HTTP proxy for active public listings
(`repo/public-package-git-http.ts`), handled before the anonymous HTML cache and
Start:

1. Resolve via `resolveCommunityPackageUrl` (404 when missing, private or
   delisted, like package pages).
2. Load `entity_sources` and mint an Artifacts read token server-side.
3. Advertise only the published snapshot (`published_commit`, else
   `pinned_commit`) on `HEAD` / `refs/heads/<defaultBranch>`.
4. Proxy `git-upload-pack` with `Authorization: Bearer …`, stripping `Location`,
   `WWW-Authenticate` and `Set-Cookie` so the Artifacts host and credentials
   never leak.
5. Anonymous `git-receive-pack` is `401`. Authenticated package writes read the
   [pkt-line prefix](../../packages/worker/src/repo/git-pkt-line.ts) and return
   report-status rejections for refused refs
   ([push semantics](../guides/auth-setup-git.md#push-semantics)).

Owners set up Git with `packageGetGitRemote`
([clone](../use/community-packages.md#clone-a-public-package-read-only-git)).

**History repair:** codemod applies before `codemodParentFixAt` published
parentless commits, cutting fetchable history. `adminPackageHistoryRepair`
publishes, for each public listing predating that write, one merge commit
(current published first parent plus each cut served commit; files unchanged).
Private, hidden, relisted and owner-overwritten (parentless owner root) packages
are skipped; locked packages get a `kody/codemod-history-repair` merge request;
opted-out or rejecting owners are skipped
([codemods](./package-codemods.md#mcp--fleet-admin-domain)).

### Profiles, forks and install state

- Profile activity is stored events plus public forks (forker copy
  `is_private = 0`); ratings never appear. The
  [profile service](../../packages/worker/src/community/profile-service.ts) can
  resolve a profile before details and defer job and webhook counts.
- `fork_count` counts only public forks (live, `is_private = 0`, `hidden = 0`,
  active org). `/@owner/kody-id/forks` (`community-forks-data.ts`) adds private
  or hidden forks the viewer can `package:read`, and the page count matches.
- **Upstream relation:** `community_forks.origin_commit` is the last absorbed
  origin SHA (HEAD at fork). The platform walks the listing origin repo (the
  fork lacks origin SHAs). `listing_ahead` / `listingAhead` is true only when
  the pin is not an ancestor of the marker; otherwise (or unprovable) the fork
  is **ahead**, shown as a **Fork ahead** badge with no MCP next step. Behind
  shows **Fork outdated** (copy prompt; link-break icon on detail), cleared by
  `repoPublishSession` with `absorbed_upstream_commit` (copies no files).
- An explicit absorb (`absorbed_upstream_commit`, or `originCommit` on
  `absorbCommunityForkUpstream`) must be the pin or its ancestor in the origin
  repo, else rejected, so `git diff <origin_commit> <listing_pinned_commit>`
  after a plain fetch always works.
- **One-click install:** `@kody/*` listings are ordinary packages each org
  forks. `pressFork` (`start/fork-target.ts`) forks into the only forkable org
  or opens `ForkTargetDialog` when `loadCommunityInstallOrgs` returns several,
  then sends `acknowledged: true` (409 without it; cancel sends nothing)
  ([UX](../use/community-packages.md#one-click-install)). Cards overlay a
  per-request `viewerInstall` (**Installed**, **Forked**, **Fork outdated**,
  **Fork ahead**); an installed fork offers **Use in agent**.

### Public response shapes

Explicit public types for profiles, packages, activity and listings:
[response mappers](../../packages/worker/src/app/community-public.ts) select
stored fields (usernames, never stable ids), and shared
[install prompts](../../packages/worker/universal/community-install-prompts.ts)
give setup instructions after publish or a review-and-publish prompt for forks
needing adaptation.

### KV snapshots

A listing's tree is `source-snapshot:v1:{sourceId}:{pinnedCommit}` in
`BUNDLE_ARTIFACTS_KV`, kept while an active listing pins it, and read by fork
preparation, `/@owner/kody-id/tree/:ref`, README assets and listing version when
the published snapshot and Artifacts miss. `community-snapshot:v1:{listingId}`
is kept only for unpublish, hard delete, export and account deletion; unpublish
and hard delete remove it **before** the row (the row is the only handle a retry
has). Old `/files` URLs 301 to `/tree/{defaultBranch}`.

### Community icon cache

- **Icon commit** = owner's `entity_sources.published_commit` (else pin), so a
  plain publish moves the icon without republishing the listing. Descriptor via
  `@epic-web/cachified` at
  `derived-cache:v1:community-icon:v3:{listingId}:{commit}`; bytes in private
  `COMMUNITY_ASSETS` at `community-icon:v3/{listingId}/{commit}/asset`.
- On miss, resolve the mark (pinned snapshot, else Artifacts at the commit),
  validate, write R2, return. Taught file `.kody/icon.png` (`.svg`, `.webp`,
  `.jpg`, `.jpeg`); root `icon.*` and `community-icon.*` are permanent aliases;
  apps may use `icons/icon-192.png`. Dangling descriptors regenerate once.
  Missing icons get a deterministic swirl (`community-icon-fallback.ts`). All
  sources fit to 256px WebP via Images (`fit: scale-down`, quality 90).
- Repo and package list marks share the contract under
  `identity-icon:v1/{repoId}/{commit}/asset` and
  `derived-cache:v1:identity-icon:v1:{repoId}:{commit}`; URLs
  `/@:username/:kodyId/icon/:iconCommit` and owner-only
  `/account/repos/:repoId/icon/:iconCommit`; UIs render `IdentityIconMark`,
  `repoList` returns `icon_url`.
- Routes serve only the current and pinned commits (else 404).
  `finalizePublishedEntitySource` calls `refreshIdentityIconForSource` and
  `refreshCommunityIconForPackagePublish`, which prunes superseded entries and
  invalidates listing data. Republish, unpublish, hard delete and account
  deletion (plus `identity-icon:v1/{repoId}/` prefixes and old `v1` / `v2` keys)
  remove icons.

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

`publishCommunityListing` needs a published commit and an unbanned owner, has no
MIT, logo, Intent or personal-content gate (the `package_authoring` hygiene pass
is agent guidance; publish checks separately require root `README.md` and
`AGENTS.md`), upserts metadata with `category`, and writes the SHA-keyed
snapshot.

### Fork rewrite and scan

[`fork-scan.ts`](../../packages/worker/src/community/fork-scan.ts) rewrites the
manifest name, sets `private: true`, drops authored `kody.id`, and rewrites
whole self-references and renamed emits topics in text files (not byte
snapshots) ([user view](../use/community-packages.md#forking-a-listing)). The
cross-scope scan reports textual `kody:@scope/` and manifest dependencies
without resolving imports.

`rewriteScopedReferences` matches only `@` or `%40` then `/`, `\/`, `\\/`, `%2F`
or `%2f`, preserving the spelling. `scanLeftoverOriginReferences` then uses a
looser pattern (any backslashes, `\u0040`, `\x40`, `\u002f`, `\x2f`) to report
lines still naming the origin package or escaped origin-scope refs, without
rejecting the fork. Output: `leftoverOriginReferences` (fork result and install
response, plus an `agentPrompt` sentence) and `leftover_origin_references`
(`communityFork`, `packageFork`).

#### Which tree is scanned

If the storage copy lands on a HEAD other than the prepared commit,
`persistForkedArtifactRepoContents` re-derives from that HEAD (never reverting
origin changes): with a name change it rewrites the whole tree and replaces the
scan, or only `package.json` if unreadable; without one, nothing.

`forkCommunityListing` scans the KV snapshot, then copies Artifacts with
`POST .../repos/{source}/fork` so the tree never enters a RepoSession isolate.

- Leaf: implicit taken leaf (unrelated package) gets `leaf-N`; explicit taken
  leaf errors; repeat fork of the listing returns the existing fork error.
- Persist stamps dest `published_commit` and `community_forks.origin_commit` to
  the copied HEAD; when HEAD equals the pin only rewritten files apply; missing
  origin repo falls back to full snapshot sync. Records `community_forks` only,
  never `saved_packages`.
- `MEMORY_LIMIT` failures are `CommunityForkResourceLimitError` (count
  unchanged). Failed persist deletes the dest repo, inert source, slug redirects
  and fork row so retries work and counts stay honest.
- `serverTiming` (`{ name, durationMs }`, request-scoped only) includes
  `artifacts-fork` or nested `bootstrap-*`; subtract them from
  `bootstrap-source` to estimate cold start. CPU-only steps may read `0`.

**Ratings, reports, activity:** rating needs the rater's fork and refuses the
owner; reports denormalize metadata. `listCommunityActivityForAdmin` is a
role-gated projection (listing identity, username, time, scores; never notes,
source or package ids, stable ids or source). Ratings use `updated_at`; install
and agent forks both read `fork`; fork rows snapshot listing name and leaf for
provenance, with deleted or unknown placeholders.

**Install:** `installCommunityListing` = `forkCommunityListing` +
`runRepoChecks` + `refreshSavedPackageProjection` (jobs schedule at once);
failing checks leave the fork inert and are returned.
`POST /community/:listingId/install.json` needs `acknowledged: true` for other
accounts' listings (else 409). **No MCP install capability**: agents must use
`communityFork` plus repo-session review so injected prompts cannot activate
community code.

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
