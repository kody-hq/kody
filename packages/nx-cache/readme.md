# kody Nx remote cache

Self-hosted Nx HTTP remote cache for this repository. Agents and GitHub Actions
share task artifacts so CI does not rerun work the agent already completed.

The worker implements the
[Nx self-hosted cache OpenAPI spec](https://nx.dev/docs/kb/self-hosted-caching):
`GET`/`PUT /v1/cache/{hash}` with bearer auth, `409` on overwrite, `403` when a
read-only token PUTs, and artifacts stored in R2. `neverConnectToCloud` stays on
so Nx does not prompt for Nx Cloud. Approved agents and trusted same-repo
validation jobs can write. Forks and merge groups get at most a reader. With no
reader they run locally.

Public URL: `https://nx-cache.kody.codes`.

## Clients

Use [the preparation commands](../../docs/contributing/fast-deploys.md) to share
checks from a trusted agent. Sign in to the Kody CLI with Use access to the Kody
org's `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` Key. Restrict that Key to
`nx-cache.kody.codes` and leave **Local reads** off. Grant Use only to trusted
writers. The Key's host permission also allows direct requests through Kody.

The [coordinator](../../tools/ci/kody-cache-grants.ts) uses `credential.named`
to send `POST /v1/grants` through Kody. Kody attaches the writer on the server.
The [Worker](./grants.node.test.ts) accepts only a writer for this request. Each
grant lasts 90 seconds and covers one Nx task hash and one method. The
coordinator requests up to 32 grants at a time. The [limit](./wrangler.jsonc) of
120 requests per minute per source IP at each Cloudflare location applies only
to the exchange.

The [coordinator](../../tools/ci/agent-cache.ts) sends each grant directly to
the cache. Test processes get a loopback token. If the exchange fails, checks
continue locally without reading the Key. After checking the head, base and
checkout, the coordinator requests upload grants for
[successful tasks with no retries](../../tools/ci/prepare.node.test.ts). Each
upload grant includes the SHA-256 digest of the staged bytes.
[R2 checks the digest and refuses overwrites](../../tools/ci/kody-cache-grants.node.test.ts).

Direct clients in trusted CI use `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` and
`NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`. Leave both unset to use local
caching. The repository scripts normalize test inputs to `CI=1`. Typechecks can
cross operating systems on matching Node versions. Test hashes separate
platforms, runtime versions, suite settings and shard numbers.

`tools/nx-remote-cache-probe.ts` checks the server. GitHub sets the server URL
after `GET /health` succeeds and an authorized `GET /v1/cache/{hash}` returns
200 or 404. Nx fails the job if the host is configured but unreachable or
unauthorized, so validate can still pass before the worker exists or after a
token rotation that has not been synced yet. The same probe then `PUT`s a fixed
non-hash key (`00000000000000000000000000000001`): 200 or 409 means the token
writes, 403 means it is read-only. Nx prints nothing when a `PUT` is rejected,
so every cached script ends with one line next to Nx's own hit count, for
example
`Nx remote cache enabled (https://nx-cache.kody.codes) READ-ONLY: PUT returned 403 ... Cache: 0/12 hit (0%)`.
A read-only or failed write never fails the run; it is the signal that the token
or the worker secret needs fixing before any hit can happen. Cached pnpm scripts
(`test:node`, `test:workers`, `test:e2e:run`, `test:mcp`, `test`, and
`typecheck`) run through `tools/run-nx.ts`. Before Nx starts, that wrapper
probes the cache the same way CI does and unsets
`NX_SELF_HOSTED_REMOTE_CACHE_SERVER` when the token cannot read, so a stale or
rotated token degrades to the local cache with a warning. A transport error
talking to `/v1/cache/{hash}`, or Nx's `Misconfigured remote cache endpoint` /
`Unauthorized` cache error, after Nx already printed `Successfully ran target`,
a `✔ nx run` success mark, or Playwright's all-pass summary for `:test-e2e`
(passed, with no failed, interrupted, did-not-run, or run-level error lines), is
treated as success even when Nx then lists that task under `Failed tasks`. The
same failure before tasks finish retries once with `--skipRemoteCache` and
without `NX_SELF_HOSTED_REMOTE_CACHE_SERVER`.

`pnpm run nx-cache:smoke` (also part of `test:node`) starts a local HTTP cache,
runs `nx-cache:smoke-probe` twice with an isolated local cache wiped in between,
and asserts the second run is a `[remote cache]` hit that restores outputs
without re-running the command.

## Interpreting hit rates

A PR that **introduces or renames Nx tasks** (or expands their `inputs`) makes
those tasks' hashes cold. Nx checks each task hash independently, so unaffected
tasks can still hit. You only see `Cache: 0/N` when every counted task misses
(for example a first run where all N hashes are new). Same-repo validate uses
the write token (decision 0040), so that first run **PUTs**; the next identical
tree on `main` or another PR should show `[remote cache]` hits. Example after
parallel typecheck (#3209): the PR logged `0/12`, and the following `main`
validate logged `12/12`.

Do **not** treat a cold `0/N` alone as a token, Nx Cloud, or `--skip-nx-cache`
bug. Check the setup step for
`Nx remote cache enabled (https://nx-cache.kody.codes)` first. Fork PRs use the
read token only and cannot populate new hashes. Suite targets that hash
`{workspaceRoot}/**/*` (notably `test-node` after #3207) miss whenever any
non-gitignored workspace file matched by the input changes — that is intentional
correctness, not a transport failure. Nx leaves `.gitignore`d paths out of
fileset inputs unless a fileset sets `includeIgnored: true`.

## Retention

R2 expires `v1/` objects 14 days after they are written and aborts incomplete
multipart uploads after 1 day. Production deploy reapplies that lifecycle when
it ensures the bucket. First PUT wins (`409` on overwrite), so expiry is also
the window after which a poisoned hash can be replaced.

## Deploy

Production deploy (`.github/workflows/deploy.yml`) creates the `kody-nx-cache`
R2 bucket, applies the 14-day lifecycle, uploads the worker, and syncs
`CACHE_ACCESS_TOKEN` / `CACHE_READ_TOKEN` from the matching GitHub Actions
secrets when cache-related paths change or when that workflow is dispatched on
`main`. The job no-ops when the write secret is missing so a first merge does
not block production.

Deploy the Worker before relying on agent uploads. A Worker without `/v1/grants`
returns 404 and agents continue locally. After deployment, run
`pnpm run ci:prepare:kody` on a clean, trusted revision with an uncached task.
In the first `KODY_PREPARED` record, find a task with
`cacheStatus: "cache-miss"` and `uploads[hash].result` equal to `uploaded`. Run
the command again on the same head and base. Confirm that the same task ID and
hash now report `remote-cache-hit`. Two runs that only restore existing entries
leave the upload path untested.

If you rotate the GitHub writer, update the Kody Key too. The Worker rejects
grants signed with the previous writer as soon as its secret changes.

To redeploy only the cache worker (for example after rotating either token), run
**Actions → 🧊 Nx cache worker → Run workflow** on `main`
(`.github/workflows/nx-cache-deploy.yml`). That reuses the same job and does not
cancel an in-progress production deploy.
