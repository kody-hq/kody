# Files collaboration spike

The local Files spike demonstrates people and an agent editing a portable
Markdown document. The production Files implementation has its own storage and
access model.

- **Try the local spike:** [start it](#run-it), follow the
  [agent workflow](#agent-workflow), or run the [verification](#verification).
- **Understand the prototype:** see [storage](#storage),
  [what is authoritative](#what-is-authoritative), and
  [bounds and access](#bounds-and-access).
- **Work on production Files:** start with the
  [production foundation](#production-foundation), then see
  [live room access](#live-room-access) or
  [Pages and Presentations parity](#pages-and-presentations-parity-backlog).

## Run it

Node 26 and installed dependencies:

```sh
pnpm run files:spike
pnpm run files:spike:check
```

Open <http://127.0.0.1:13752/>, create a document as Alice, open its link in
another tab with `&person=bob` (public local fixtures, not Kody identities). The
Worker refuses non-loopback hosts; never deploy it or store private documents.
The check runs inside `pnpm run typecheck` (so `pnpm run validate`), with
separate browser and Worker tsconfigs. Build output goes to `.tmp/`; state
persists under `.wrangler/files-spike` across restarts.

## Agent workflow

The agent fixture can edit documents in the local team:

```sh
pnpm run files:spike:agent --create "Team notes"
pnpm run files:spike:agent --file <file-id>
pnpm run files:spike:agent --file <file-id> --patch patch.json
pnpm run files:spike:agent --file <file-id> --checkpoint
pnpm run files:spike:agent --file <file-id> --export
```

```json
{
	"kind": "anchor",
	"quote": "Write the outline.",
	"replacement": "Write the outline, then review the examples."
}
```

An anchor must match exactly once; missing or ambiguous anchors return a
conflict without changes. Full replacements need `kind: "replace"`,
`baseVersion`, `base`, `content`; a stale one returns `base`, `current`,
`proposed` and the current version for a three-way retry. No semantic merging of
whole-document rewrites.

## Storage

Reads and writes use file IDs. The default external destination is a second
local R2 bucket labeled as a simulation (proves adapter switching only). For a
real S3-compatible endpoint, set `S3_CONFIGURATION` in a local `.dev.vars`
beside the spike Wrangler config: JSON with `endpoint`, `bucket`, `accessKeyId`,
`secretAccessKey`, `region` (`"auto"` for R2). Never commit it or paste
credentials into documents, patches or chat. HTTPS only, except loopback HTTP
for the local S3 test.

- Paths are scoped by workspace and file ID. The adapter signs requests, follows
  no redirects, and verifies copies by SHA-256 before switching location.
- A durable migration intent tracks interrupted copies; retries copy the same
  immutable keys. The previous store stays a recovery copy until the owner
  finishes the move. Purge covers current, previous, interrupted-migration and
  pending-checkpoint objects.
- A missing or revoked connection makes the document read only (live text still
  readable from the DO; full history export needs the revisions); reconnecting
  restores editing on the same file.
- The S3 test uses a local signing-checking server; it does not prove live
  provider interoperability.

## What is authoritative

| Fact                                                                | Authority                                        |
| ------------------------------------------------------------------- | ------------------------------------------------ |
| Workspace file list                                                 | Workspace-scoped directory Durable Object        |
| ID, name, owner, direct grants, revision manifest, current location | File Durable Object record                       |
| Live acknowledged text                                              | Yjs state in that same durable record            |
| Portable history                                                    | Immutable Markdown checkpoints in object storage |
| Connected participants                                              | WebSocket connections, not history               |

Edits apply to a candidate first; size and access checks run before the record
changes, and the candidate persists before broadcast or acknowledgment. On
reconnect the browser merges server state and resends pending changes; errors
keep the local draft and offer export. One session serializes edits,
checkpoints, grants and moves (edits queue briefly during small copies; no
long-running migration job). Markdown checkpoints are independent of Yjs so
history outlives the editor. No comments, suggestions, rich blocks or binaries.

## Bounds and access

Harness caps (not plan allowances): 10 files per workspace, 64 KiB UTF-8 and 256
KiB collaboration state per document, 20 checkpoints or 1 MiB history, plus
connection and edit-rate caps. History-limit failures keep live text, reads and
export; no automatic pruning.

Alice owns; Bob and the agent edit; the viewer reads; the other-workspace
participant cannot read. Grant changes (including downgrade to view) close Bob's
sockets, and every edit rechecks live grants. Fixtures are not Kody's access
model: production uses `authorize`, credential scopes, profile chains and grants
([Authorization](./authorization.md)).

## Verification

Automated checks: two human replicas plus an agent patch converge; stale
replacements and bad anchors conflict; cross-workspace reads, viewer edits and
revoked grants are denied; malformed updates, quota and failed durable writes
keep the last acknowledged state; real workerd recovers WebSocket edits after
dispose and recreate on the same persistence dir; revocation closes a live
socket; moves preserve IDs, grants, history and text; failed moves keep the
source authoritative and are retryable or purgeable; signed S3, integrity and
revocation work through the real runtime. Manual checks use the spike origin;
control-kody applies only to real app routes.

## Production integration still required

1. File resource family through shared org permissions, grant presets, invite
   lookup, profile grants and app capability declarations, using the one access
   and attribution path (no fixture auth).
2. Durable creation/deletion workflow across catalog, session and blobs,
   including account export and deletion, team-org deletion, recovery copies and
   abandoned uploads.
3. Org-wide quota reservation and usage metering; Free eligibility, allowances,
   retention and processing limits decided with Kent.
4. BYO credentials via Kody's credential boundary and a forkable setup package;
   store references, never raw credentials; scope to a managed prefix.
5. Start UI plus discoverable capabilities and CLI (the spike surface is local).
6. Opaque stable viewer routes, signed transfers, multipart uploads, binary
   revisions and provider CORS (the spike proves nothing about direct large-file
   costs).
7. Isolated HTML previews and format viewers; design inherited folder access and
   anonymous publishing first.
8. Draft durability across browser crashes, editor undo/cursors, comments and
   suggestions, migration workers, checkpoint and CRDT compaction policy before
   general release.

## Production foundation

`packages/worker/src/files/` adds the org-owned `FileStore` DO: catalog,
revision manifests, upload intents, deleted-id tombstones and quota decisions.
Immutable content lives in `FILE_BLOBS` R2 by default or a configured external
S3-compatible bucket. `/@org/-/files`, `fileList`, `fileGet`, `fileCreate`,
`fileWrite`, `pagePatch`, `fileDelete` and `/v1/files` share one authorization
service. `fileTreeAccess` intersects restrictions down the ancestry (missing
file or parent is not-found; denials carry the authorizer's error); file grants
work in profile snapshots. Pages (`application/vnd.kody.page+json`) store typed
blocks (text, numbered lists, callouts, Mermaid, collapse, contents, links,
tables, file embeds), edited by stable block ID with
[`pagePatch`](../../guides/open-api.md#edit-a-files-page-pagepatch).

- **Catalog and quota.** The file list reads 100 headers at a time plus
  ancestors, with an opaque cursor bound to the workspace and filters. Directory
  pages sort by name. The signed-in and public readers check permissions on
  every page. Folder queries use a parent and trash index. Filename searches of
  at least three characters use an FTS5 trigram index to find rare matches.
  Common and shorter terms use the recent index. The visibility and permission
  checks apply to both paths. Older catalogs import in transactions of 32 files.
  SQLite triggers maintain totals for Kody storage, including Trash, older
  revisions and live editing checkpoints. Upload reservations also count at
  admission. Transfers count once at cutover. External bytes do not use the
  workspace allowance.
  [The allowance](../../../packages/worker/src/files/quota.ts) starts with the
  Admin → Organizations default or `FILES_INCLUDED_BYTES`. A custom workspace
  override wins. A zero allowance blocks new writes to Kody storage and leaves
  reads, exports and deletion available.
  [Used bytes require workspace-wide `file:read`](../../../packages/worker/src/files/service.node.test.ts).
  With only individual file access, the meter returns `usedBytes: null`.
- **Cloudflare limits.** File contents go to object storage. The
  [catalog guard](../../../packages/worker/src/files/operation-limits.ts) stops
  new files and versions once the metadata database reaches 8 GB, leaving room
  for cleanup and exports below the
  [10 GB per-object limit](https://developers.cloudflare.com/durable-objects/platform/limits/).
  A storage purchase only adds room for file contents. Automated reads,
  automated writes and public link checks each allow a burst of 25,000 per
  workspace. Reads and public link checks each recover 1,250 per hour. Writes
  recover 100 per hour. These limits don't count signed-in browser uploads.
- **Upload bounds.** The browser streams Kody uploads in 8 MiB parts, up to 5 GB
  per file. The authenticated request worker sends each part to R2. The store
  tracks the reservation, acknowledged parts and a 24-hour expiry. The request
  worker checks the completed object's size and digest before committing the
  revision. Inline editable text stays at 64 KiB, and inline binary writes and
  uploads to connected storage stay at 16 MiB.
- **Storage settings.** A current workspace owner with `file:manage_access` can
  [connect a bucket or turn on cleanup](../../../packages/worker/src/files/storage-settings.ts).
  The default is to keep history and Trash. With cleanup on, an alarm retires
  eligible old versions and trashed files in batches after at least 30 days.
  External storage and earlier HTML versions are excluded.
  [Paid storage](./entitlements.md#file-storage) adds space to the workspace
  independently of members and monthly usage caps.
- **Writes** carry a unique id and expected base revision: same id and content
  returns the original revision, conflicting bases return both, deleted ids
  never reuse. Upload intents reserve capacity before R2 writes so interrupted
  commits recover.
  [`workbookPatch` and `presentationPatch`](../../../packages/worker/src/files/service.ts)
  edit the supplied base revision and use the same revision-aware write path.
- **Page backlinks:** `filePageBacklinks` returns Page names and IDs with a
  continuation cursor.
  [The service](../../../packages/worker/src/files/service.ts) checks read
  access to the target and filters out unreadable or trashed sources, including
  when access changes during the scan.
- **Access:** existing read, write, delete, manage-access permissions; the panel
  reuses `listResourceCollaborators` (profile grants stay package-only). Creator
  grants, profile intersection, audit events and account write leases apply to
  browser and agent alike; read-only grants hide controls and are
  server-enforced.
- **Lifecycle:** `collectAccountR2Inventory` lists FileStore keys (labeled
  `FILE_BLOBS`; `fileObjectReader` resolves providers). Account or org deletion
  calls `FileStore.purge`: external objects, then prefix-delete
  `files:v1/{ownerId}/` in `FILE_BLOBS`, then the catalog.
- **UI:** create, upload, source edit, Markdown and isolated HTML previews,
  downloads, immutable history, restore as new revision, conflict comparison,
  invites, confirmed deletion; failed saves keep the draft; pages autosave after
  900 ms, and history counts against included storage (no 20-revision cutoff).

```sh
FILES_INCLUDED_BYTES=1048576 PORT=3748 pnpm run dev

# In another terminal, apply pending migrations on every checkout:
pnpm run migrate:local
# Seed only when setting up a fresh database:
node tools/seed-test-data.ts --local
```

Open `http://localhost:3748/@jane/-/files` as `jane@example.com` / `ilikecode`
(1 MiB is local config, not a tier commitment). Use
`--origin http://localhost:3748` with `control-kody` to avoid another checkout's
server.

### Live room access

[`FileRoom`](../../../packages/worker/src/files/room.ts) rechecks access while
handling socket traffic; each pass shares session checks by session and
membership and flag lookups by person and org, and the next pass starts fresh.
[`fileCollaborationAccess`](../../../packages/worker/src/files/collaboration-access.ts)
derives read, write, comment and manage-access from file-tree permissions.

### Live edit path

Socket edits take a fast path with no D1 query or RPC per keystroke:

- The room keeps an in-memory Yjs document. An edit is applied to it, validated
  with the exact path's checks (Page structure, 64 KiB content, state cap),
  appended as one `room-log:` entry, relayed to the other sockets and
  acknowledged. The log write is not awaited; the output gate holds the relay
  and the ack until it is durable.
- Socket presence and edits reuse a session's verified access for up to 10
  seconds. The alarm runs a fresh pass every 5 seconds while sockets are open,
  closes revoked sockets and refreshes the reused results, so revocation still
  lands within one alarm interval. The account write lease is reused the same
  way and renewed by the commit below.
- A debounced commit (every 250 ms while people type) reserves quota, refreshes
  comment anchors, records recent activity and notifies revision observers. A
  refused reservation sends the next 30 seconds of edits through the exact path,
  which reserves and validates per update.
- Serial operations fold the log into the `room` record before reading it. They
  are ordered by an in-memory queue, not `blockConcurrencyWhile`, so a slow D1
  or FileStore call in a comment, checkpoint or alarm never stalls typing.

The browser client sends each local update once, resends unacknowledged updates
as one merged update after a reconnect, and writes its IndexedDB copy on a
one-second debounce.

### Lazy file previews

- Page loads carry metadata, never base64 bodies. `/file-assets/:org/:file`
  streams immutable revisions with byte ranges (HEAD, 416) under the same
  resource-grant authorization. Responses send `private, no-cache` with an
  `ETag`, so browsers revalidate each read and authorization still runs before
  a 304. Binary restore copies server-side.
- PDF, SVG, audio, video render natively; SVG stays in image context and direct
  SVG responses are sandboxed.
- DOCX, XLSX, PPTX use separate content-addressed scripts fetched per format,
  run in an opaque-origin iframe (CSP blocks external fetches, subframes, forms,
  inline scripts; bytes only to that frame; no Kody API bridge). Archive
  metadata is bounded before parsing; XLSX shows saved values with sheet tabs,
  capped at 1,000 rows by 200 columns per sheet; DOCX and PPTX are text/table
  previews with a notice (no layout, images, charts), reusing JSZip and the
  browser XML parser.
- A lazy read-only ZIP browser (folders, uncompressed sizes, no extraction)
  reuses the directory reader; encrypted, split, ZIP64 and oversized archives
  fall back to download.
- Embeds load near the viewport; editing, image controls, Markdown and viewer
  shells are separate lazy imports. `pnpm run viewers:measure` reports
  compressed renderer sizes.

### Authoring workspace presentations

Create a deck with `fileCreate` and the media type
`application/vnd.kody.presentation+json`. The document contains `version: 1` and
`slides`. Give each slide a UUID, a title, and its own HTML. A slide can have
multiple reveal stops. Assign each stop a stable UUID in `revealIds` and give
`fragments` a matching number of entries. Use `presentationPatch` with the
current file revision to make edits while the deck is open. Keep the same IDs
for slides and reveals that already exist.

Custom HTML can read `globalThis.kodyPresentationPosition` for the current
`slideId`, `revealId`, `index`, and `fragment`. Listen for
`kody-presentation-position` to update the slide on each reveal. Read
`globalThis.kodyPresentationData` for named JSON values and listen for
`kody-presentation-data` to react to changes. Declare those names in
`presentationPatch.data_sources`. Signed-in playback can resolve live values
through the viewer's file access. The
[public reader](../../../packages/worker/src/files/public-links.ts) uses
approved audience data for the published revision, not the underlying source
files. A [live invitation](../../../packages/worker/src/files/room.ts) uses the
session's pinned revision and audience snapshot.

Use `presentationImportHyperFrames` for an existing deck with a shared animation
timeline. Supply its HTML and assets, then review `importDiagnostics` before
sharing. See [HyperFrames import](./hyperframes-import.md) for bundle and
timeline details.

See the [workbook parity backlog](./workbook-parity.md) for Google Sheets gaps
to revisit when users ask.

### Pages and Presentations parity backlog

- Page tabs, headers, footers, and page numbering need examples of the Word
  documents people want to keep in Kody. Take those examples through import,
  editing, printing, and export before choosing the Page format changes.
- Word import reads the accepted text from tracked revisions. Keep the original
  Word file when the review history matters. Revisit editable tracked-change
  round trips when users need to continue a review in Word.
- Notion-style databases need a separate decision about how records, views, and
  permissions relate to Pages and linked workbooks.
- Native slides export editable objects. Custom slides export still frames with
  separate speaker notes. Revisit editable PowerPoint export for custom decks
  when users bring a deck with objects they need to edit in PowerPoint.
- The React Summit capture was verified against a local Kody server. Verify the
  Cloudflare browser binding on a deployed preview before relying on hosted
  capture for release validation.

### Reordering blocks in a shared Page

The shared Page keeps text in its original Yjs XML nodes and stores block ranks
by block ID. The editor and saved Page content display blocks in rank order. The
editor translates displayed positions back to their original text nodes for
typing, selections, carets, comments, and suggestions.

[`rankedPageBinding`](../../../packages/worker/start/pages/workspace-page-binding.ts)
reuses projected ProseMirror nodes for unchanged Yjs content. It replaces the
changed range of top-level editor blocks, with a full content replacement if the
schema reshapes the partial edit. `rankedPageOf` lets editor position helpers
reuse the binding's projection rather than decoding the document again.

Keyboard shortcuts, block actions, and drag handles update ranks in the editor.
Agent edits through `pagePatch` keep the existing XML sequence and change only
the ranks needed to express the requested order. When two peers insert into the
same gap and get the same rank, block ID resolves the tie. Local undo tracks
typing and moves while preserving remote edits.

The Files room initializes ranks from the original XML sequence when opening an
older Page and assigns ranks to new blocks as it accepts edits. Reading an older
revision without ranks still uses XML order.
