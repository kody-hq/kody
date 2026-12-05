# Manual preview testing

Prefer local [control-kody](./control-kody.md) proof (`dev` / `login` /
`request` / `browse` / `execute`). Use a PR preview only when local cannot
exercise the change: Workers or service bindings, Durable Objects, real OAuth or
inbound webhooks, deploy / wrangler / config, the real Artifacts namespace
(local `packageSave` / publish use the mock), or isolated preview workers and
mocks with a **logged-in user holding the data the change cares about**. Medium
or high risk recaps (`extends` / `adds` in
[`.agents/skills/visual-recap/SKILL.md`](../../.agents/skills/visual-recap/SKILL.md))
need that proof. None of this replaces `npm run validate`; a green health/login
smoke is not evidence for an untested flow.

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

Ready-for-review PRs on this repo (not forks or drafts) get `kody-pr-<n>` plus
`kody-pr-<n>-platform`, `-runtime`, `-jobs`, isolated app/audit/jobs D1,
Vectorize, KV, mock workers and a seeded login; the workflow comments the URL.
Resource names and cleanup: [preview deploys](./setup/preview-deploys.md).

`/health` `commitSha` is the run's `github.sha`, which on `pull_request` is the
merge commit, not `headRefOid`. With no per-PR GitHub Environment, the script is
ready when `commitSha` equals the PR head (or `--sha`) **or** is a merge commit
with the head as a parent.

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

- **`preview-seed:first-party-packages`** label installs `cloudflare`, `github`,
  `stripe`, `notion`, `postmark`, `jira`, `telegram` for search ranking checks:
  cloned from `kody.codes/@kody/<name>.git`, renamed `@user-me/<name>`, saved
  with `packageSave` once healthy, updated each push, kept after label removal.
  List: `tools/preview-seed-first-party-packages.ts` (each must pass current
  publish checks).
- **Sign in:** the script uses `POST /auth` (Turnstile off). Member:
  `npm run control-kody -- login --origin <preview> --email preview-member@example.com --password ilikecode`.
  Browser: `/login`, Email + Password, **Sign in**; prefer
  `/login?redirectTo=%2F%40user-me%2Fyour-pkg`, or skip typing with
  `npm run control-kody -- browse --origin <preview> --path <path>` (reuses
  `.tmp/control-kody-cookie`).
- **No admin on previews** (public credentials; `/admin` is 403). Admin-only
  states (suspension, outbound-email pause, deletion kickoff, fleet flags) need
  the local admin seed (`kody@example.com` / `ilikecode`) plus targeted Workers
  or unit tests, never raw D1 writes. Only the operator/CI
  [migration rehearsal](./preview-migration-rehearsal.md) `seed` action creates
  an admin, on `kody-branch-*`, with credentials sealed to the operator's key.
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

## Feature flags on the preview seed

The preview seed user is non-admin, and experimenter flags stay off until a PR
opts in. Add a label whose name is `preview-flag:` plus a key from
`tools/preview-seed-flag-allowlist.ts`, then let 🔎 Preview run (push, mark
ready for review, add or remove a `preview-flag:` label, or re-run the
workflow). The seed step fails closed for any other key, and `--enable-flag`
with `--remote` refuses every wrangler env except `preview`.

`execution-contexts` and `mcp-events-extension` are on the allowlist. Label
`preview-flag:execution-contexts` or `preview-flag:mcp-events-extension` makes
the seed step run the matching `--enable-flag`. Every preview also seeds one
`ec-e2e-<runner>@example.com` account per
[execution context e2e](./execution-context-e2e.md) runner (`--extra-email`), so
a reseed after a label is removed clears its flag on those accounts too. For
execution contexts:

```bash
node tools/seed-test-data.ts --remote --config "$WRANGLER_CONFIG" \
  --email me@kentcdodds.com --password ilikecode \
  --enable-flag execution-contexts
```

After that deploy, open the execution contexts page as the seed user and verify
the flagged page:

```bash
npm run control-kody -- browse --origin <preview> --path /@user-me/-/execution-contexts
```

The label also writes an org row for the seed user's personal org (`user-me`)
and, with `preview-seed:team-org`, for `preview-team`. Org-scoped checks such as
Files sharing links (`filePublicLinkSet`) read the org row, then the global
flag, and ignore user overrides. While the global `files-workspace` flag is off,
a preview needs `preview-flag:files-workspace` to turn Links on.

Without the label, the next preview seed deletes those allowlisted overrides and
the org rows it wrote, and the flagged page does not appear. An unknown
`preview-flag:` label fails the seed step. Adding or removing the label on a
closed pull request does not deploy.

## Paid plan on the preview seed

The seed user's personal org is on `free` by default. Label the PR
`preview-plan:<plan>` (`standard`, `pro`, or `max`) and let 🔎 Preview run to
seed that plan instead. Removing the label resets the plan to `free` on the next
seed, and an unknown plan or two plan labels fail the seed step. This sets
`orgs.plan` only; it creates no Stripe customer, subscription, or credits, so
checkout and billing webhooks still need local or E2E coverage. `--plan` with
`--remote` refuses every wrangler env except `preview`.

## Mock OAuth provider

Each preview deploys `<preview>-mock-oauth` next to the mock Cloudflare API (the
URL is in the preview comment). It is a stateless stand-in provider that
approves every grant at once: `POST /device/code`, `POST /token` (device code,
authorization code, refresh token), `GET /authorize`, and `GET /userinfo`
(Bearer token from `/token`). A `client_id` containing `deny` gets
`access_denied`. Point `integrationDeviceConnectStart` at it with any client id
and secret, `deviceAuthorizationUrl: <mock>/device/code`, and
`tokenUrl: <mock>/token`. Never send real provider credentials to it.

## Authorization checks

Preview, not production, is the required check for owner and member permission
fixes. Label the PR `preview-seed:team-org`, then on its preview sign in as the
seed user (Owner of `preview-team`), create the resource in `preview-team`,
grant the member account Use, and confirm the member is refused the write. Then
grant Write and confirm the member succeeds. Record the commands and results on
the PR. No production test accounts or post-deploy authorization check are
needed. The one exception: fixes that touch migrations or existing grant data
also get a read-only production data check after deploy.

## Logged-in data and UI pass

1. Run the script with `--request` (and `--check` for HTML) covering the change.
2. If you need a longer session, keep using `control-kody request` (or more
   `--request` flags) against the same origin. Do not `cat` the cookie into
   `curl` or Python.
3. Prefer MCP/API/`control-kody` `execute` for proof. Open a browser only when
   UI is under test.
4. When UI is under test, open already signed in with
   `npm run control-kody -- browse --origin <preview> --path <path>` (optional
   `--record` / `--screenshot <path>`). Do not attach `file://` `renderToString`
   dumps as walkthrough evidence. Cursor `computerUse` cannot drive that
   Playwright window — for computerUse, open `/login?redirectTo=<path>` with the
   seed credentials and stay on the preview origin (do not follow package-app
   handoff into production).
5. Record what you saw in the PR.

Do not point Playwright at the preview for the repo E2E suite. Local E2E
(`npm run test:e2e:run`) boots its own worker against `.wrangler/state/e2e`.
`control-kody browse` is the intentional headed exception for preview UI demos.

## Query preview Worker logs

Use `adminPreviewWorkerLogsQuery` to inspect recent Cloudflare Workers
Observability events for a PR preview. Start with
`{ scriptName: "kody-pr-42" }`.

The default is the last 15 minutes and up to 100 events. Set `windowMinutes`
(1–180), `limit` (1–200), `messageContains`, or `level` to narrow the results.
The
[query tests](../../packages/worker/src/mcp/capabilities/admin/admin-preview-worker-logs-query.node.test.ts)
verify that the capability requires the admin role and accepts only script names
matching `^kody-pr-\d+$`. The query requires `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_OBSERVABILITY_READ_TOKEN` (Account > Workers Observability: Read).

## If the script cannot find a preview

- **Draft PR** — preview jobs skip drafts. Mark the PR ready for review, wait
  for 🔎 Preview, then re-run.
- **Fork PR** — the workflow skips forks.
- **Workflow still running** — default mode waits (15 minutes). Watch the run
  URL the script prints.
- **Workflow failed** — open the run, fix the deploy, push, re-run the script.
- **Stale URL after a push** — `/health` can still report the previous commit
  until the new 🔎 Preview deploy finishes. The script waits until the workflow
  run for this PR head is `completed`/`success` (unless you pass `--url`) and
  `/health` matches the expected SHA (PR head, or a merge commit that has that
  head as a parent, or `--sha`). With `--url` and no `--sha`, any healthy
  `/health` is accepted. Do not treat a healthy worker as the new commit until
  that happens.

Do not `gh workflow run preview.yml` with `target=pr` to "force" a PR preview.
That dispatch checks out the workflow's ref (usually `main`), not the PR head.
Pushing to the PR (or marking it ready) is the deploy trigger.

## Resource reset

Full preview resource delete/recreate remains the operator path in
[`seeding`](./setup/seeding.md#reset-re-migrate-then-seed). The manual-test
script does not create or destroy Cloudflare resources.
