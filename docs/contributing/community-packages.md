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
| `community_reports`  | Reports with denormalized `listing_name` / `listing_owner_user_id`; one open report per `listing_id` + `reporter_user_id`               |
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
- The [listing detail lookup](../../packages/worker/src/community/repo.ts) joins
  the committed artifact publication on source ID and pinned commit. The service
  uses its transfer ID when reading the pinned snapshot's package version.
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
- [Publish validates](../../packages/worker/src/community/community-service.node.test.ts)
  that `absorbed_upstream_commit` is the listing pin or its ancestor. When
  recording an absorb, the
  [service](../../packages/worker/src/community/service.ts) treats an already
  absorbed commit as a no-op and rejects a divergent one. The
  [write](../../packages/worker/src/community/repo.ts) checks that the fork's
  origin still matches the marker used for that ancestry check.
- **One-click install:** `@kody/*` listings are ordinary packages each org
  forks. `pressFork` (`start/fork-target.ts`) forks into the only forkable org
  or opens `ForkTargetDialog` when several are available or the link names an
  unavailable workspace, then sends `acknowledged: true` (409 without it; cancel
  sends nothing) ([UX](../use/community-packages.md#one-click-install)). Cards
  overlay a per-request `viewerInstall` (**Installed**, **Forked**, **Fork
  outdated**, **Fork ahead**); an installed fork offers **Use in agent**.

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
has). Old `/files` URLs 301 to `/tree/{defaultBranch}`. README images use the
[asset loader](../../packages/worker/src/community/package-readme-asset.ts) to
prefer Git blob bytes and fall back to the snapshot; the same module defines the
accepted image formats.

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

Domain `mcp/capabilities/community/`: `communityPublish`, `communityUnpublish`,
`communitySearch`, `communityGet`, `communityFork`, `communityForkAdopt`
(read-only; returns the website link, only the signed-in session adopts via
`POST /account/packages.json`), `communityRate`, `communityProfileGet` /
`communityProfileUpdate`, `communityReport`, and admin-only
`communitySetFeatured`. Admin domain: `adminCommunityActivityList` and
`adminCommunityOrphanForksCleanup` (rows whose inert source **and** package are
both gone; healthy forks have a source but no package; `apply` defaults false;
`fork_ids` still skip rows with a source or package).

Register in `builtinDomains` and `capabilityDomainNames`
([adding capabilities](./adding-capabilities.md)); never surface listings in
general search.

## Public routes and Open Graph images

Handlers `app/handlers/community*`; pages `start/pages/community*`.

| Route                                    | Contract                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/community`                             | Active listings grouped by category (`?category=`); empty categories omit chips, empty catalog hides facets                                                                                                                                                                                                                                                                                |
| `/@:username/:kodyId`                    | Canonical page (package by leaf, then listing by `package_id`; JSON `/profiles/:username/packages/:kodyId.json`). `package_slug_redirects` handles old slugs; usernames never change                                                                                                                                                                                                       |
| `/@:username/:kodyId/tree/:ref(/*path)`  | Source explorer; `HEAD` and `/files` 301 to `/tree/{defaultBranch}` (`main` on miss). Allowlisted media previews via `/raw/`; SVG only as `image/svg+xml` in `<img>`, never injected; other binaries get a message                                                                                                                                                                         |
| `/@:username/:kodyId/raw/:ref(/*path)`   | Raw bytes with explorer authorization. Agents use `Bearer kody_at_…` with `package:read`. The [saved-package access check](../../packages/worker/src/authorization/package-viewer-access.ts) applies token scopes and profiles and rejects tokens fixed to a different org. See the [raw handler](../../packages/worker/src/app/handlers/package-files-raw.ts) for ref and response rules. |
| `/community/:listingId`                  | Redirects to canonical; one-click install and report need login                                                                                                                                                                                                                                                                                                                            |
| `/community/:listingId/icon/:iconCommit` | Current or pinned icon commit only                                                                                                                                                                                                                                                                                                                                                         |

OG (`src/og/`): light palette from tokens, satori plus resvg, Twemoji via
`loadAdditionalAsset`, `publicOgPages` served at `/og/:page.png`; listing cards
at `/community/:listingId/og.png` (icon, name, byline hero; muted description;
stars and forks).

## Admin moderation

`/admin/community-reports` (admin, `admin-community-reports*`), double-confirm
actions:

| Action                      | Effect                                                           |
| --------------------------- | ---------------------------------------------------------------- |
| Dismiss                     | Close report, listing unchanged                                  |
| Delist                      | `status = delisted`, blocks owner re-publish and unpublish       |
| Hard delete                 | Remove listing, KV snapshot, and ratings                         |
| Ban reporter / ban reportee | `community_bans` row; user cannot publish, fork, rate, or report |

`resolveCommunityReport` implements the first three; `banCommunityUser` /
`unbanCommunityUser` manage bans.

**Events** (shared admin package-subscription fan-out, owners resolved per
attempt):

- Fork and rating writes enqueue `{ eventId, kind, activityId }` for
  `community.activity.recorded` (metadata-only projection).
- The **first** publish enqueues `{ eventId, listingId }` for
  `community.listing.published`; republishes only write `listing_updated`.
  Enqueue failures log and never fail `communityPublish`
  ([payload](../guides/admin-events.md#communitylistingpublished-admins)).
- A republish with a new pin notifies follows (`follow.published`) and emits
  `community.fork.upstream_updated` once per fork behind the pin; leftover
  `{ kind: 'fork_upstream_updated' }` queue copies ack without fan-out. Forking
  follows upstream; watching without forking is `followAdd`
  ([payload](../guides/package-subscriptions.md#communityforkupstream_updated)).

## Inert fork mechanism

Forks get `entity_sources` and an Artifacts snapshot but **no** `saved_packages`
row, so no exports, jobs, subscriptions or apps register, its `kody:@…` imports
never run, and search and execute ignore it. Activation is `repoPublishSession`
or a passing `installCommunityListing` (same projection). Repo checks reject
cross-scope static imports and foreign `kody.dependencies`.

## Search ranking

`searchCommunityListings` (active only):

The [command palette](../../packages/worker/start/server/command-search.ts) opts
into `excludeHiddenPackages`: the
[candidate query](../../packages/worker/src/community/repo.ts) skips listings
whose saved packages are hidden or soft-deleted.

1. Filter candidates by category when requested. Document = name, leaf,
   description, tags, search text, README snippet.
2. `scoreCommunityListingSearch`: exact term 1, 3+ char substring 0.5, mean;
   below 0.2 dropped, so nonsense returns nothing. No vector component (the hash
   embedding was not semantic).
3. Multiply by `computeCommunityBayesianScore`: prior mean **3.25**, weight
   **5**, `(5 × 3.25 + count × averageStars) / (5 + count)`.

Empty queries sort by score then `publishedAt` (last publish; republish
overwrites). `sort: "newest"` / `?sort=newest` orders by `publishedAt` desc;
unfiltered browse ranks only the newest 500 and groups by category.

Public fork counts are live `COUNT(*)` over public live forks (new forks start
private). Failed fork cleanup and `packageDelete` remove the fork row (app
delete plus `AFTER DELETE` triggers in
`0061-community-forks-package-delete-cascade.sql`), so counts and **Fork
outdated** overlays drop at once; orphan cleanup is the backstop.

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
- Account deletion and export cover `community_activity_events` by actor and
  owned listing through `accountUserDataTargets`.

Related: [usage](../use/community-packages.md),
[packages and manifests](./packages-and-manifests.md),
[repo sessions](../use/repo-sessions.md),
[primitives](./architecture/primitives.yaml) (`community-listings`).
