# Manual preview testing

Test locally with [control-kody](./control-kody.md) first. Use a preview when
you need deployed behavior, and exercise the changed flow as a signed-in user
with the data it needs. A health or login smoke test does not replace that proof
or `npm run validate`.

- **Need a PR preview?** [Request it first](#when-a-preview-exists), then run
  [one command](#one-command) and
  [exercise the logged-in flow](#logged-in-data-and-ui-pass).
- **Need a specific account state?** See [seed login](#seed-login),
  [feature flags](#feature-flags-on-the-preview-seed), or
  [authorization checks](#authorization-checks).
- **Need site-admin access?** Use
  [local admin coverage or a branch rehearsal](#admin-testing).
- **Blocked?** Check [when a preview exists](#when-a-preview-exists) or
  [find the missing preview](#if-the-script-cannot-find-a-preview).

## When to use a preview

Use a preview for behavior you cannot exercise locally, such as Workers or
service bindings, Durable Objects, real OAuth or inbound webhooks, deployment
configuration, or the real Artifacts namespace (local `packageSave` and publish
use a mock). Medium or high risk recaps (`extends` / `adds` in
[the visual-recap skill](../../.agents/skills/visual-recap/SKILL.md)) need proof
of the changed flow.

## One command

On a pushed PR branch with `gh` authenticated, from the repo root:

```bash
npm run preview:manual-test
```

Equivalent: `node tools/preview-manual-test.ts` or
`npm run control-kody -- preview --pr <n>` (flags after `preview` pass through;
`--` optional). It signs in as the seed user, whose account starts **empty** (no
secrets, packages or jobs). Create the data and assert as that user:

```bash
npm run control-kody -- package-create --origin <preview> --package-name <leaf-or-@scope/leaf> [--head-ahead]
npm run control-kody -- execute --origin <preview> --code-file fixture.ts [--params-file params.json]
npm run control-kody -- search --origin <preview> --query "packageSave"
```

Use the CLI for MCP `execute` / `search` (fixtures, `jobRunNow`, probing
`kody:runtime`), not a throwaway OAuth script. Website reads and mutations go
through the browser (Start server functions); retained HTTP protocols cover
session and export checks:

```bash
npm run preview:manual-test -- \
  --request 'GET /session' \
  --check /onboarding/step-2
```

- **`--request`** is authenticated HTTP as the seed user:
  `METHOD /path [expected-status] [json-body] [--dump] [--contains <text>]`.
  Default success is any 2xx; negative example `--request 'GET /admin 403'`.
  `--dump` writes `.tmp/control-kody-body` (`-<n>` per request when several);
  `--contains` takes everything up to the next flag
  (`--request 'GET /pricing --dump --contains Worker compute'`) and may also
  follow as separate flags for the previous `--request`.
- **`GET /account/export.json`** is a manifest only
  (`X-Kody-Export-Completeness: manifest-only`): no D1 rows or secret names, so
  `--contains` on saved data fails even when export works. Assert shape at most
  (`--request 'GET /account/export.json --contains accountExportSection'`) and
  verify content with `accountExportSection`:

```bash
mkdir -p .tmp
cat > .tmp/export-secret-entries.ts <<'EOF'
import { kody } from 'kody:runtime'
export default async function main() {
  return await kody.accountExportSection({ section: 'd1_table', table: 'secret_entries' })
}
EOF
npm run control-kody -- execute --origin <preview> --code-file .tmp/export-secret-entries.ts
```

- `--json` adds session metadata. More HTTP: `control-kody request` with the
  same `--origin`. Never `cat` the session cookie into `curl` or Python.
- `--no-wait` fails if the preview is down. `--url` skips GitHub discovery (even
  with `--pr`) and accepts any healthy `/health` unless `--sha` gives the
  expected `commitSha`. `--help` lists the rest.
- Medium or high risk: the default smoke is not enough. Add `--request` /
  `--check` (or `control-kody request`) for the changed flows, then a UI pass.

## When a preview exists

Previews are optional. Add the `preview` label to a ready-for-review PR on this
repo (not a fork), or run the Preview workflow with `action=deploy`, `target=pr`
and the PR number. A draft can carry the label but does not deploy until it is
ready for review. The PR invitation recommends a preview based on the changed
files but does not require one.

A requested preview gets `kody-pr-<n>` plus `kody-pr-<n>-platform`, `-runtime`,
`-jobs`, isolated app/audit/jobs D1, Vectorize, KV, mock workers and a seeded
login; the workflow comments the URL. Resource names and cleanup:
[preview deploys](./setup/preview-deploys.md).

`/health` `commitSha` is the deployed commit. For a `pull_request` run, it is
the PR merge commit (`github.sha`). For a manual dispatch targeting a PR, it is
the PR head, even if the workflow was dispatched from `main`. With no per-PR
GitHub Environment, the script accepts the PR head (or `--sha`) or a merge
commit with that head as a parent.

## DR backup control plane

Previews never run `kody-production-d1-backups`
(`packages/backup-control-plane/`, UI `https://kody-dr.kentcdodds.com`);
`POST /actions/seal-day` and other control-plane routes are not on
`kody-pr-<n>`. `.github/workflows/preview.yml` never deploys it;
`.github/workflows/deploy.yml` deploys it from `main` in
`deploy-backup-control-plane` when the 15-commit path filter matches
`packages/backup-control-plane/`, `packages/shared/src/backup-*`,
`tools/ci/backup-resources` or `deploy.yml` (manual Deploy dispatch forces it).
Shared helpers imported by origin still run on previews. For control-plane-only
behavior, proof is the Node tests
(`packages/backup-control-plane/**/*.node.test.ts` via `npm run test:node`),
`npm run backup:build` (Wrangler dry-run) and, after merge, the
`deploy-backup-control-plane` job ([disaster recovery](./disaster-recovery.md)).

## Seed login

| Account                 | Credentials                                                  | Notes                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Seed user (non-admin)   | `me@kentcdodds.com` / `ilikecode`, `user-me`                 | Local `jane` is not seeded remotely.                                                                                                                                                             |
| Member (always seeded)  | `preview-member@example.com` / `ilikecode`, `preview-member` | Not in the seed's personal org: the outside account for consent, sharing and refusal checks.                                                                                                     |
| Team org `preview-team` | label `preview-seed:team-org`                                | Seed is Owner, member is a Member on team `members`. A second org makes MCP OAuth ask, so pass `--org preview-team` (or `--org user-me`) to `control-kody execute`. Label removal keeps the org. |

- **`preview-seed:first-party-packages`** label installs the first-party
  integration packages (17 packages listed in
  `tools/preview-seed-first-party-packages.ts`) for search ranking and
  fresh-account `packageSave` checks: cloned from `kody.codes/@kody/<name>.git`,
  renamed `@user-me/<name>`, saved with `packageSave` once healthy, updated each
  push, kept after label removal (each must pass current publish checks).
- **Sign in:** the script uses `POST /auth` (Turnstile off). Member:
  `npm run control-kody -- login --origin <preview> --email preview-member@example.com --password ilikecode`.
  Browser: `/login`, Email + Password, **Sign in**; prefer
  `/login?redirectTo=%2F%40user-me%2Fyour-pkg`, or skip typing with
  `npm run control-kody -- browse --origin <preview> --path <path>` (reuses
  `.tmp/control-kody-cookie`).
- **Creating data:** never seed preview D1 from the VM with
  `tools/ci/preview-resources.ts` unless you are an operator with Cloudflare
  credentials. Use MCP via `control-kody execute` / `search`, the browser, or
  `package-create` (`packageGetGitRemote({ create: true, name })` with leaf or
  `@owner/leaf`). Website actions are Start server functions, not public JSON
  URLs; `/session`, `/auth` and `/account/export.json` stay HTTP. Use
  `control-kody` login, not your own auth.
- `/mcp` is OAuth-protected (unauthenticated GET 401 by design); the CLI does
  the OAuth dance.
- **`emailSend`** stores the mailbox row (readable via `emailMessageGet` and the
  email page) but delivery fails with
  `could not find domain config of sending domain` because
  `user-me@inbox.kody-pr-<n>.…workers.dev` is not a sending domain. Expect
  `status: "failed"` with that error; production and local mock/REST deliver.
- **Locked-secret denial:** two `packageSave` packages on the seed are both
  self-authored and share implicit secret read, so that is not a denial test.
  Instead publish a listing, install or `communityFork` it under another
  `kody_id`, skip adoption (`community_forks.adopted_at` null), lock the secret
  to the original, run the fork. `package-secret-authority.workers.test.ts` is
  authoritative
  ([package approval](../use/secrets-and-values.md#package-approval)).

## Admin testing

The [standard preview seed](../../.github/workflows/preview.yml) uses non-admin
accounts (see the [`--admin` default](../../tools/seed-test-data.ts)). For
admin-only states such as suspension or fleet flags, use the local admin seed
(`kody@example.com` / `ilikecode`) and targeted Workers or unit tests rather
than direct D1 writes.

For a deployed admin capability smoke test, deploy your PR branch with
`preview.yml` (`action=deploy target=branch preview_name=<slug>`). Follow the
[rehearsal setup](./preview-migration-rehearsal.md#the-run-in-order) to make a
key pair and seed the branch preview, then use the
[`credentials` action and sealed artifact](./preview-migration-rehearsal.md#credentials)
to sign in as `rh-admin` or use its CLI token. The
[rehearsal workflow](../../.github/workflows/preview-rehearsal.yml) accepts
branch previews and rejects PR preview names. Agents dispatch these workflows as
kody-bot through the `@kentcdodds/github` Kody package.

## Feature flags on the preview seed

On a requested preview, experimenter flags stay off until a PR adds a
`preview-flag:<key>` label whose key is in
`tools/preview-seed-flag-allowlist.ts` (currently includes `execution-contexts`
and `mcp-events-extension`), then 🔎 Preview runs (push, ready for review, label
change, or re-run). Unknown keys fail the seed step; `--enable-flag` with
`--remote` refuses every wrangler env except `preview`. Label changes on closed
PRs do not deploy.

- The label runs the matching `--enable-flag`, also for each
  `ec-e2e-<runner>@example.com` account
  ([execution context e2e](./execution-context-e2e.md), `--extra-email`).
  Equivalent seed and check:

```bash
node tools/seed-test-data.ts --remote --config "$WRANGLER_CONFIG" \
  --email me@kentcdodds.com --password ilikecode \
  --enable-flag execution-contexts
npm run control-kody -- browse --origin <preview> --path /@user-me/-/execution-contexts
```

- It also writes org rows for `user-me` and, with `preview-seed:team-org`,
  `preview-team`. Org-scoped checks (for example `filePublicLinkSet`) read the
  org row, then the global flag, ignoring user overrides; with global
  `files-workspace` off, Links need `preview-flag:files-workspace`.
- Without the label, the next seed deletes those overrides and org rows.

## Paid plan on the preview seed

`preview-plan:<plan>` (`standard`, `pro`, `max`) seeds that plan instead of
`free`; removal resets to `free`; unknown or multiple plan labels fail the seed.
It sets `orgs.plan` only (no Stripe customer, subscription or credits), so
checkout and billing webhooks need local or E2E coverage. `--plan` with
`--remote` refuses every env except `preview`.

## Mock OAuth provider

Each preview deploys `<preview>-mock-oauth` (URL in the preview comment), a
stateless provider that approves every grant: `POST /device/code`, `POST /token`
(device code, authorization code, refresh token), `GET /authorize`,
`GET /userinfo` (Bearer from `/token`). A `client_id` containing `deny` gets
`access_denied`. Use it with `integrationDeviceConnectStart`, any client id and
secret, `deviceAuthorizationUrl: <mock>/device/code`, `tokenUrl: <mock>/token`.
Never send real provider credentials.

## Authorization checks

Preview is advised for owner and member permission fixes (no production test
accounts or post-deploy check). For that test, add `preview-seed:team-org` and
request the preview separately with the `preview` label or a manual dispatch.
Sign in as the seed (Owner of `preview-team`), create the resource there, grant
the member Use and confirm the write is refused, then grant Write and confirm it
succeeds. Record commands and results on the PR. Fixes touching migrations or
existing grant data also get a read-only production data check after deploy.

## Logged-in data and UI pass

1. Run the script with `--request` (and `--check` for HTML) covering the change;
   continue with `control-kody request` for longer sessions.
2. Prefer `execute` / API proof; open a browser only when UI is under test, via
   `npm run control-kody -- browse --origin <preview> --path <path>` (optional
   `--record` / `--screenshot <path>`). No `file://` `renderToString` dumps as
   evidence. Cursor `computerUse` cannot drive that window: open
   `/login?redirectTo=<path>` with seed credentials and stay on the preview
   origin (do not follow package-app handoff into production).
3. Record what you saw in the PR.

Never point the repo E2E suite at a preview; `npm run test:e2e:run` boots its
own worker on `.wrangler/state/e2e`. `control-kody browse` is the headed
exception for preview demos.

## Query preview Worker logs

`adminPreviewWorkerLogsQuery` with `{ scriptName: "kody-pr-42" }`: last 15
minutes, up to 100 events; narrow with `windowMinutes` (1–180), `limit` (1–200),
`messageContains`, `level`. Admin only, script names `^kody-pr-\d+$`
([tests](../../packages/worker/src/mcp/capabilities/admin/admin-preview-worker-logs-query.node.test.ts));
needs `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_OBSERVABILITY_READ_TOKEN`
(Account > Workers Observability: Read).

## If the script cannot find a preview

- **Draft PR:** mark ready and request a preview.
- **Fork PR:** forks can receive labels from someone with labeling permission,
  but the workflow will not deploy them.
- **Not requested:** add the `preview` label, or dispatch the Preview workflow
  with the PR number.
- **Still running:** default mode waits 15 minutes; watch the printed run URL.
- **Failed:** open the run, fix, push, re-run.
- **Stale URL after a push:** the script waits for this head's run to be
  `completed`/`success` (unless `--url`) and `/health` to match (head, a merge
  commit with it as parent, or `--sha`). With `--url` and no `--sha`, any
  healthy `/health` passes, so do not assume the new commit.

A manual `target=pr` dispatch deploys the PR head, not the workflow ref. Branch
dispatches (`target=branch`) still deploy the selected workflow ref for
rehearsals.

## Resource reset

Full delete/recreate is the operator path in
[seeding](./setup/seeding.md#reset-re-migrate-then-seed); this script never
creates or destroys Cloudflare resources.
