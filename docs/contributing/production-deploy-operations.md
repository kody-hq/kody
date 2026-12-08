# Production deploy operations

Operational reference for the tested Worker release pipeline, deploy probe
credentials, production reconciliation cache, and approved production Worker
dispatches. For incident response and manual version rollback, see
[Production rollback](./rollback.md).

Load only the section you need:

- [Candidate gate and release rehearsal](#candidate-gate-and-release-rehearsal)
  — `kody-release-candidate` stack, pre-merge rehearsal labels, and live probe
  re-promotion (`tools/ci/worker-release-bundles.ts`)
- [Provisioning deploy probe credentials](#provisioning-deploy-probe-credentials)
  — minting probe tokens, initial OAuth consent, and `--replace-oauth` rotation
  (`tools/ci/provision-deploy-probe-oauth.ts`)
- [Production reconciliation and drift audit](#production-reconciliation-and-drift-audit)
  — encrypted `deploy-state/reconcile-*` cache and daily secret binding audit
  (`tools/ci/reconcile-inputs.ts`)
- [Approved Worker operations and release ledger](#approved-worker-operations-and-release-ledger)
  — `rollback`, `bootstrap`, `migrate-platform`, `migrate-runtime`, and
  `refs/heads/deploy-state/production`

## Candidate gate and release rehearsal

`tools/ci/worker-release-bundles.ts` deploys the verified release archive from
Validate without rebuilding. Before promoting production, the candidate gate
deploys that archive to `kody-release-candidate` and its `-platform` and
`-runtime` siblings in a fixed preview stack in the CI Cloudflare account. It
uses the preview generators to provision separate data and service bindings and
to bind the candidate API edge to the candidate origin's `KodyApi` entrypoint.
Each run seeds the synthetic org and packages, then mints an MCP OAuth
credential and a short-lived API credential scoped to executing the saved
packages.

Candidate and rehearsal Workers use the same repository Cloudflare credential as
PR previews for Artifacts REST unless the repository supplies a narrower
`CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN`. Keep the preview credential out of the
production environment and do not attach the rehearsal job to it. The
[Artifacts-only token follow-up](https://factory.kody.build/c/wi_d3c9b031750c422a)
tracks removing the deploy-token fallback for both PR previews and release
stacks.

On two consecutive live probe failures after promotion, Deploy sets
`refs/heads/deploy-state/merge-freeze` and re-promotes the changed workers to
the exact versions read at the start of that run
(`tools/ci/worker-promotion.ts`). The required
[merge queue check](./merge-queue.md#merge-freeze) reads this same ref. Restrict
writes to deployment automation and approved operators. Remove the ref only
after verifying production and reviewing the failed deployment.

### Pre-merge release rehearsal

Before merging, add one label at a time to a same-repository PR:

- `release-rehearsal:normal:<validate-run-id>` — run first to establish a live
  rehearsal baseline on the dedicated rehearsal gate stack
- `release-rehearsal:broken-package:<validate-run-id>` — exercises package probe
  failure (refuses to bootstrap a missing baseline)
- `release-rehearsal:rollback:<validate-run-id>` — exercises rollback and sets a
  rehearsal-only freeze ref (refuses to bootstrap a missing baseline)
- `release-rehearsal:human-rollback:<normal-rehearsal-run-id>:yes` — rehearses
  human rollback back to the normal run's starting tuple (`yes` is the typed
  approval; the normal run records its Validate run ID so the label fits
  GitHub's 50-character limit and verifies the normal run's checked-out tree
  even if the PR advances)

Use the run ID for a passing Validate run for that exact PR tree. Where workflow
dispatch is available, select the non-main branch instead of using a label; for
human rollback, select `human-rollback`, provide the successful normal rehearsal
run ID, and type `rollback-candidate` to confirm.

## Provisioning deploy probe credentials

`tools/ci/provision-deploy-probe-oauth.ts` provisions the GitHub `production`
environment secrets used by Deploy and the scheduled package probe measurement.
The saved importer must import a second saved package and return
`kody-deploy-probe-import-ok`.

Run from the PR or checkout branch with two separate saved CLI logins:

1. A `kody` org account granted Execute on `@kody/github` and Use on the
   `github-kody-bot` OAuth credential (with GitHub access to manage
   `kody-hq/kody` production Actions settings).
2. **publishtest**, Owner of `release-probe-7c25`.

```sh
npm ci
unset KODY_API_TOKEN DEPLOY_KODY_API_TOKEN
node --import tsx packages/cli/src/bin.ts login --org kody --lifetime long
node --import tsx packages/cli/src/bin.ts login --org release-probe-7c25 --lifetime long
node tools/ci/provision-deploy-probe-oauth.ts --skip-oauth \
  --package-import kody:@release-probe-7c25/probe-importer
```

The helper mints separate org-bound tokens via `POST /v1/tokens?org=…`:

- `DEPLOY_PROBE_API_TOKEN`: the synthetic org Owner's token, with `org:execute`,
  `package:read`, and `package:execute`.
- `DEPLOY_KODY_API_TOKEN`: the `kody` org operator's token, with `org:execute`,
  `package:execute`, and `integration:use`. The helper verifies it can read the
  production environment's GitHub secret public key through `github-kody-bot`
  before storing it.

Tokens are minted with the `long` lifetime, bounded by the issuing credential's
expiry; replace them before expiry. The helper stores the import specifier as
`DEPLOY_PROBE_PACKAGE_IMPORT` and skips existing settings without overwriting
them. Pass `--start-measurement` to set `DEPLOY_PROBE_MEASUREMENT_START` to the
current UTC time for one week of hourly sampling (optional for deployment).

### Initial OAuth consent and rotation

For initial OAuth provisioning, omit `--skip-oauth`. When none of the OAuth
secrets exist, the helper dynamically registers **Kody production deployment
probe** for `https://kody.codes/mcp` with callback
`http://127.0.0.1:<local-port>/oauth/callback` and prints a one-time
`https://kody.codes/oauth/authorize` URL. Open it on the same machine, sign in
as `publishtest`, confirm **release-probe-7c25** under **Organization**, and
select **Approve connection**. Do not paste the URL, callback, or credentials
into chat or a PR.

If only some OAuth secrets exist, the helper stops rather than mixing grants. It
writes `DEPLOY_PROBE_MCP_CLIENT_ID`, `DEPLOY_PROBE_MCP_CLIENT_SECRET`, and
`DEPLOY_PROBE_MCP_REFRESH_TOKEN` via `kody:@kody/github/request` as
`github-kody-bot` (dry run, then confirmation), sealing secret values locally
without printing them.

The production measurement workflow
([`.github/workflows/deploy-package-probe.yml`](../../.github/workflows/deploy-package-probe.yml))
is gated to `refs/heads/main` and shares the `deploy-production` concurrency
queue (`cancel-in-progress: false`, `queue: max`) with Deploy, so pull request
code cannot reach production probe credentials and two jobs cannot consume and
overwrite the rotating refresh grant concurrently. Missing credentials fail with
the secret name; no static MCP bearer is accepted. If rotation storage fails,
restore bot access before retrying.

To replace a rejected grant or incomplete secret set, confirm no production
deployment or measurement is queued or running (GitHub updates the three secrets
individually), then run
`node tools/ci/provision-deploy-probe-oauth.ts --replace-oauth` with the same
logins and consent steps (`--replace-oauth` cannot be combined with
`--skip-oauth`). If a write fails partway through, repeat replacement before
resuming those workflows.

## Production reconciliation and drift audit

`tools/ci/reconcile-inputs.ts` caches production Cloudflare resource
reconciliation per lane (`origin`, `jobs`) in
`refs/heads/deploy-state/reconcile-*` and audits managed Worker secret bindings.

- Key derivation and storage: `productionStateKey()` derives a purpose-specific
  key from `DEPLOY_STATE_SECRET` (production `COOKIE_SECRET`) via HMAC-SHA256,
  and `sealState()` encrypts each ref payload with AES-256-GCM bound to the ref
  name as AAD (`tools/ci/reconcile-inputs.ts`). Refs store generated Wrangler
  configuration, keyed input fingerprints, and managed secret names—never Worker
  secret values.
- Rotating `COOKIE_SECRET` requires retiring the old `deploy-state/reconcile-*`
  refs with an approved operator before the next deploy seeds new state.
- Daily drift audit (`.github/workflows/production-reconcile.yml`): bypasses the
  resource cache (`--full`) and checks managed secret bindings (`secrets` lane)
  against the last sync. Drift fails the job so `@kody/ci-cards` opens a Factory
  card. Because Cloudflare does not expose deployed secret values, the audit
  detects missing managed bindings rather than out-of-band value changes; treat
  GitHub production secrets as the source of truth for rotations.

## Approved Worker operations and release ledger

After production release checks pass, Deploy appends the three live version IDs,
the checked-out commit, and the migration heads to
`refs/heads/deploy-state/production` (`tools/ci/production-worker-ledger.ts`).
Each state commit contains `release.json`; its first-parent history is the
ledger. Allow Deploy's token to fast-forward `deploy-state/production` without
allowing force pushes.

Manual production operations run through
[`.github/workflows/production-worker-operations.yml`](../../.github/workflows/production-worker-operations.yml)
(**Approved production Worker operation**) on `main` using the `production`
environment and Cloudflare deploy credential. The workflow requires
`inputs.operation == inputs.confirmation`, verifies that both `GITHUB_ACTOR` and
`GITHUB_TRIGGERING_ACTOR` have repository `maintain` or `admin` permission, and
checks that `GITHUB_SHA` equals `origin/main`:

- `rollback`: restores the newest recorded tuple other than the live tuple, in
  platform, runtime, origin order. Does not replay old triggers or roll back
  data; check migration compatibility before approving.
- `bootstrap`: initializes a fresh topology (`origin_deploy_mode == fresh`). Do
  not use `bootstrap` to recover an ambiguous partial transfer.
- `migrate-platform` / `migrate-runtime`: applies an approved Durable Object
  migration on a steady topology using classic `wrangler deploy`
  (`KODY_SPLIT_DEPLOY_TAG` unset). These operations can start serving before the
  usual release verdict—review bindings, secrets, and migrations before
  approval, and run normal Deploy afterward to verify and record the tuple.
