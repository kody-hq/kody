---
id: provider_github
title: Connect GitHub
summary:
  Verified walkthrough for connecting GitHub to Kody: fine-grained personal
  access tokens, bring-your-own OAuth Apps, scope choices, prefilled connect
  links, and copy-paste smoke tests.
category: provider
provider: GitHub
lastVerified: 2026-11
---

# Connect GitHub

Start with a fine-grained personal access token for repository and pull request
access. Use your own OAuth app if you need account OAuth or notifications.

## Before you start

- Personal accounts are free; no review process applies to these lanes.
- If you need repositories in an organization with OAuth App access
  restrictions, an org owner must approve the OAuth App before it can see org
  data. Fine-grained tokens have their own per-org approval flow for org-owned
  repositories.
- The API rate limit is 5,000 requests per hour per authenticated user.

Open the next heading when you reach that step.
`search({ entity: "guide:provider_github#create-a-token" })`, then
`#save-the-token`, then `#confirm-the-call`. Pull-request readiness is
`#pull-request-readiness` once the call succeeds.

## Create a token

Open
[github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new)
(fine-grained). Classic tokens at
[github.com/settings/tokens/new](https://github.com/settings/tokens/new) also
work and grant coarser access.

On that page:

1. Name the token.
2. Set **Expiration** to the date GitHub offers that matches how long you want
   the token. 90 days is the usual fine-grained choice. That date lives at
   GitHub. Kody’s Expires field is separate and comes on the next step.
3. Choose **Only select repositories** (or all repositories).
4. Pick the repository permissions this task needs. Reporting starts with
   **Contents: Read-only** and **Pull requests: Read-only**. A readiness check
   also wants **Commit statuses: Read-only** and **Actions: Read-only**. There
   is no Checks permission for fine-grained tokens, so they can't read
   individual check runs; see [Pull request readiness](#pull-request-readiness).
   Add write permissions when the automation mutates.
5. Generate the token and copy it once.

When the token is copied, open
`search({ entity: "guide:provider_github#save-the-token" })`.

## Save the token

Send this page. The person pastes the token into **Secret value**:

```text
https://kody.codes/@<org-slug>/-/credentials/new?kind=secret&name=githubAccessToken&description=GitHub%20fine-grained%20personal%20access%20token&allowedHosts=api.github.com&scope=user
```

**Expires** on that page is optional. Leave it empty and Kody keeps the secret
until they delete it. That cutoff is Kody’s, separate from the expiration they
already set at GitHub. Fill it only when they want Kody to stop sending the
token on a chosen date.

The link already lists `api.github.com` under **Where this secret can be sent**.
Saving stores the token and that host. Set the Key's provider to `github` on its
credential page so the smoke test and `@kody/github` can select it.

When they confirm the save, open
`search({ entity: "guide:provider_github#confirm-the-call" })`.

## Confirm the call

Run this in `execute`:

```ts
import { credential } from 'kody:runtime'

export default async function main() {
	const github = await credential('github')
	const response = await github.fetch('https://api.github.com/user', {
		headers: {
			Accept: 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
		},
	})
	if (!response.ok) {
		throw new Error(
			`GitHub smoke test failed: ${response.status} ${await response.text()}`,
		)
	}
	const user = (await response.json()) as { login: string }
	return { login: user.login }
}
```

A login in the result means the secret and `api.github.com` line up. When the
error says the host is not approved, open
`/@<org-slug>/-/connect/secrets?name=githubAccessToken&hosts=api.github.com` and
run the call again after they approve it.

## Pull request readiness

Open this section when writing a readiness package, after the call above
succeeds.

The pull request page shows one combined list: check runs (posted by GitHub
Actions and other apps), commit statuses, and the pull request itself.
Fine-grained tokens can't read individual check runs. They have no Checks
permission, and `GET /repos/{owner}/{repo}/commits/{ref}/check-runs` answers
`403 Resource not accessible by personal access token`. Read each signal from a
call a fine-grained token can make:

- **CI verdict**: GraphQL
  `pullRequest.commits(last: 1).nodes.commit.statusCheckRollup.state`
  ([StatusCheckRollup](https://docs.github.com/en/graphql/reference/objects#statuscheckrollup)).
  It already combines every check run and commit status on the head commit:
  `SUCCESS`, `PENDING` or `EXPECTED`, `FAILURE` or `ERROR`. The reporting
  permissions above cover it. Ask for `contexts { totalCount }`, not
  `... on CheckRun` fields: each check run node comes back `null` with a
  `Resource not accessible by personal access token` error.
- **Commit statuses**: `GET /repos/{owner}/{repo}/commits/{ref}/status`
  ([combined status](https://docs.github.com/en/rest/commits/statuses#get-the-combined-status-for-a-specific-reference)).
  Names each status in its `context` field. Fine-grained permission: **Commit
  statuses: Read-only**.
- **GitHub Actions job names**:
  `GET /repos/{owner}/{repo}/actions/runs?head_sha={sha}`, then
  `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs` for each run
  ([workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository),
  [workflow jobs](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run)).
  Fine-grained permission: **Actions: Read-only**. This names GitHub Actions
  jobs only. Checks posted by other apps (code review bots, deploy previews)
  count in the rollup but stay unnamed.
- **Reviews** and the pull request **`mergeable`** field, from the pull request
  API. Fine-grained permission: **Pull requests: Read-only**.

The verdict query, run in `execute`:

```ts
import { credential } from 'kody:runtime'

export default async function main() {
	const github = await credential('github')
	const response = await github.fetch('https://api.github.com/graphql', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			query: `query ($owner: String!, $repo: String!, $number: Int!) {
				repository(owner: $owner, name: $repo) {
					pullRequest(number: $number) {
						commits(last: 1) {
							nodes {
								commit {
									oid
									statusCheckRollup { state contexts { totalCount } }
								}
							}
						}
					}
				}
			}`,
			variables: { owner: 'acme', repo: 'api', number: 42 },
		}),
	})
	type Rollup = { state: string; contexts: { totalCount: number } } | null
	type Commit = { oid: string; statusCheckRollup: Rollup }
	const body = (await response.json()) as {
		data?: {
			repository: {
				pullRequest: { commits: { nodes: Array<{ commit: Commit }> } }
			}
		}
		errors?: Array<{ message: string }>
	}
	if (!response.ok || body.errors?.length) {
		throw new Error(
			`GitHub GraphQL failed: ${response.status} ${JSON.stringify(body.errors)}`,
		)
	}
	const commit = body.data!.repository.pullRequest.commits.nodes[0]!.commit
	return {
		headSha: commit.oid,
		state: commit.statusCheckRollup?.state ?? 'NO_CHECKS',
		totalCount: commit.statusCheckRollup?.contexts.totalCount ?? 0,
	}
}
```

To name every check run, use a credential that can read checks:

- A classic token with the `repo` scope, or a GitHub OAuth App token with `repo`
  (see [Scopes](#scopes)). `repo` also grants write access to every private
  repository the account can reach.
- A GitHub App installation with **Checks: Read-only**.

Those credentials can also call **check runs**:
`GET /repos/{owner}/{repo}/commits/{ref}/check-runs`
([list check runs](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference)).
Read check runs and the combined commit status together: a green check-run list
can sit next to a failing commit status, and the reverse. The rollup `state`
already combines both. `mergeable` is its own field on the pull request.

## Bring-your-own OAuth App

1. Open [github.com/settings/developers](https://github.com/settings/developers)
   -> **OAuth Apps** -> **New OAuth App**.
2. Fill in the application name and homepage URL, and set the **Authorization
   callback URL** to `https://kody.codes/connect/oauth` (OAuth Apps accept one
   callback URL; a self-hosted deployment registers its own origin plus
   `/connect/oauth`).
3. After creating the app, click **Generate a new client secret** and copy the
   client ID and secret.

GitHub supports S256 PKCE and recommends it. The client secret stays required at
the token endpoint, so the Kody flow is `confidential`. OAuth App tokens have no
scheduled expiry and there are no refresh tokens, but GitHub revokes a token
after a year without use; revoke the grant from GitHub settings to kill one
sooner. Kody sees no refresh token and no expiry at connect, records the
connection as non-expiring, and does not ask you to reconnect for a missing
refresh token. If you later turn on token expiration for the app, reconnect so
Kody picks up the refresh token.

### Connect to Kody

```text
https://kody.codes/connect/oauth?provider=github&authorizeUrl=https%3A%2F%2Fgithub.com%2Flogin%2Foauth%2Fauthorize&tokenUrl=https%3A%2F%2Fgithub.com%2Flogin%2Foauth%2Faccess_token&flow=confidential&scopes=read%3Auser%20notifications&allowedHosts=api.github.com
```

For a team organization, add `&org=<team-slug>` so the app and connection are
saved there; without it they go to the personal organization (see
`guide:oauth`).

Decoded: authorize URL `https://github.com/login/oauth/authorize`, token URL
`https://github.com/login/oauth/access_token`, `flow=confidential`, scopes
`read:user notifications` (space-separated; adjust per the Scopes section), and
`allowedHosts=api.github.com`. Add `pkce=true` to layer S256 PKCE on top of the
confidential exchange. Paste the client ID and secret into the setup form, then
authorize.

## Verify

Use [the same `GET https://api.github.com/user` request](#confirm-the-call) for
a saved Key or OAuth connection. Map the intended ID if several credentials
match.

## Scopes

OAuth App scopes are space-delimited and coarse:

- Minimal read-mostly tier: `read:user`, `user:email`, `notifications`,
  `public_repo` (public repositories only), `read:org`.
- Fuller tier: `repo` grants full read/write on private repositories - there is
  no read-only scope for private repos, so requesting private access means
  accepting write access too. Add `gist` for gists.

Fine-grained tokens are the better tool when you want read-only access to
private repositories: their permissions are per-repository and per-capability.

## Troubleshooting

- `The redirect_uri MUST match the registered callback URL`: the callback must
  be exactly `https://kody.codes/connect/oauth`.
- Organization repositories missing from results: the org restricts OAuth App
  access. Request approval under the org's third-party access settings, or use a
  fine-grained token approved for that org.
- `401 Bad credentials` with a saved token: the token expired or its value has a
  stray space. Rotate it at the token settings page and update the secret.
- `403` with `X-RateLimit-Remaining: 0`: the 5,000 req/hr per-user limit. Wait
  for the reset or batch queries with the GraphQL API.
- Token exchange fails on the OAuth lane: the client secret is required even
  with PKCE. Regenerate the secret and reconnect.

## Use the `@kody/github` package and verify

Install or fork `@kody/github` for REST, GraphQL, pagination, and PR helpers.
Its untyped `github` need accepts a Key with provider `github` or GitHub OAuth.
Set a [credential mapping](../credentials.md#picking-a-credential) on the entry
package. Helpers do not take `secretName`, `integrationName`, or `account`.
Invoke `kody:@<your-org>/github/get-viewer` and confirm the returned login and
`auth` label.
