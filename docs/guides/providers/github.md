---
id: provider_github
title: Connect GitHub
summary:
  Connect through Kody's GitHub app, use a fine-grained token for selected
  repositories, or register your own OAuth App. Check permissions and test a
  read.
category: provider
provider: GitHub
lastVerified: 2026-11
---

# Connect GitHub

Open
[Connect GitHub](https://kody.codes/connect/oauth?provider=github-platform&platform=github-platform)
to use Kody's built-in OAuth app. Choose your Kody workspace, review the
permissions, then authorize the intended account on GitHub. You can
[verify the connection](#verify) without creating your own OAuth App.

If you see **Reconnect**, check the account before continuing. To keep that
connection and add a new one, [use an unused connection name](../oauth.md).

The built-in link works when Kody has published and enabled the GitHub app. If
you see a form for a client ID, use the fine-grained token or your own OAuth App
instead.

Check the `repo` permission carefully. It includes write access to private
repositories. For read-only access or a specific set of repositories,
[create a fine-grained token](#create-a-token). You can also
[register your own OAuth App](#bring-your-own-oauth-app).

## Before you start

- Personal accounts are free; no review process applies to these lanes.
- If you need repositories in an organization with OAuth App access
  restrictions, an org owner must approve the OAuth App before it can see org
  data. Fine-grained tokens have their own per-org approval flow for org-owned
  repositories.
- The API rate limit is 5,000 requests per hour per authenticated user.

For the token setup, open each heading as you reach that step.
`search({ entity: "guide:provider_github#create-a-token" })`, then
`#save-the-token`, then `#confirm-the-call`. Pull-request readiness is
`#pull-request-readiness` once the call succeeds.

## Create a token

Open
[github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new)
(fine-grained). Classic tokens at
[github.com/settings/tokens/new](https://github.com/settings/tokens/new) also
work and grant coarser access.

Select repositories, set a GitHub expiry (typically 90 days for fine-grained),
and copy the token once. Reporting needs **Contents** and **Pull requests**
read; readiness also needs **Commit statuses** and **Actions** read. Add write
only for mutations. Fine-grained tokens cannot list check runs.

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
error says the host is not approved, share the approval URL Kody returns and run
the call again after the user approves it.

## Pull request readiness

Fine-grained PATs get `403 Resource not accessible by personal access token`
from the check-runs API. Read PR readiness with:

| Signal                  | Call                                                                                                                 | Read permission        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Combined verdict        | GraphQL `statusCheckRollup.state` and `contexts { totalCount }`; individual `CheckRun` nodes are null                | Reporting scopes above |
| Commit status names     | `GET /repos/{owner}/{repo}/commits/{ref}/status`                                                                     | Commit statuses        |
| Actions jobs            | `GET /repos/{owner}/{repo}/actions/runs?head_sha={sha}`, then `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs` | Actions                |
| Reviews and `mergeable` | Pull request API                                                                                                     | Pull requests          |

Other apps' checks count in the verdict but are unnamed. Rollup states include
`SUCCESS`, `PENDING`, `EXPECTED`, `FAILURE`, and `ERROR`.

POST this query to `https://api.github.com/graphql` with the GitHub credential.
Check HTTP status and GraphQL `errors`. A null rollup means no checks.

```graphql
query ($owner: String!, $repo: String!, $number: Int!) {
	repository(owner: $owner, name: $repo) {
		pullRequest(number: $number) {
			commits(last: 1) {
				nodes {
					commit {
						oid
						statusCheckRollup {
							state
							contexts {
								totalCount
							}
						}
					}
				}
			}
		}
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

For team setup add `&org=<team-slug>`
([org selection](../oauth.md#choosing-the-organization-org)).

Add `pkce=true` to layer S256 PKCE on top of the confidential exchange. Paste
the client ID and secret into the setup form, then authorize.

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
