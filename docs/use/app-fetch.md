# App fetch

`appFetch` sends an HTTP request to a hosted package app as the signed-in person
and follows the app's own redirects. Find the address with
[`appList`](#list-apps), then [call it](#call-shape). Walkthrough:
[Using apps as an agent](../guides/agent-apps.md). **Requests, including
synthetic ones, have real side effects.**

## List apps

`appList` lists apps passing the caller's `app:execute` check in orgs they
belong to or have a grant in (not the public catalog); filter with
`{ "owner": "acme" }`. Results: `app` (`@org/app`), `package_id`, `owner`,
`hosted_url`, `visibility`, and `shared: true` when the person has no role in
the owner org. Sorted by address, 100 per page (max 200); pass `next_cursor` as
`cursor` until `null`.

## Who may call it

- Interactive MCP, `execute`, Open API (`POST /v1/apps/fetch`), CLI
  (`kody app fetch`). Not code inside apps, jobs or triggers.
- Needs `app:execute` on the app in its owner org. Profile tokens also need the
  grant on every chain layer and the `app:execute` scope.

## Call shape

```json
{
	"app": "@acme/board"
}
```

| Field        | Default            | Meaning                                                               |
| ------------ | ------------------ | --------------------------------------------------------------------- |
| `app`        |                    | `@org/app`, or the app's hosted URL. `appList` returns it             |
| `package_id` |                    | The app's package id, instead of `app`                                |
| `path`       | App address or `/` | Path **after** the app mount (what the handler sees)                  |
| `method`     | `GET`              | HTTP method                                                           |
| `headers`    | `{}`               | Extra request headers (safe subset)                                   |
| `body`       | omitted            | Raw request body string for `POST` / `PUT` / `PATCH`, up to 100 KB    |
| `synthetic`  | `false`            | `true` marks a smoke test with the `Kody-Synthetic: true` header      |
| `redirect`   | `follow`           | `manual` returns the first response, so a 3xx keeps its `Location`    |
| `max_bytes`  | 102400             | Most response bytes to return. Up to 10485760 on the Open API and CLI |

Pass `app` or `package_id`. Lookup uses the org in the address (not the bound
org), so shared apps in other orgs work. `path` defaults to the address path or
`/`. Websocket upgrades are rejected.

For forwarded headers, use HTTP token names such as `X-Request-Id`. A NUL
anywhere in the value or a line break within its content returns
`invalid_request`; leading and trailing HTTP whitespace is trimmed by `Headers`.
The error identifies the header without showing its value
([header validation tests](../../packages/worker/src/mcp/capabilities/packages/app-fetch.node.test.ts)).

```json
{
	"app": "@acme/board",
	"path": "/api/items",
	"method": "POST",
	"headers": { "content-type": "application/json" },
	"body": "{\"name\":\"smoke\"}"
}
```

```sh
kody app fetch @acme/board /api/items --method POST \
  --header "content-type: application/json" --body @item.json
kody app fetch https://board--acme.kody.run/export.csv --out export.csv
```

The [CLI calls the Open API](../../packages/cli/src/cli.ts), passing a hosted
URL as an app address. With `@org/app`, `--org` must match; omit `--org` with a
hosted URL. `KODY_ORG` and the active org do not choose the owner org.

## Response

| Field           | Meaning                                                   |
| --------------- | --------------------------------------------------------- |
| `status`        | HTTP status code                                          |
| `headers`       | Response headers (safe allowlisted subset)                |
| `body`          | Response body text, or base64 for binary content          |
| `body_encoding` | `text` or `base64`                                        |
| `truncated`     | `true` when the body was cut to fit the response size cap |
| `redirected`    | `true` when `appFetch` followed at least one redirect     |
| `url`           | Hosted URL of the request that returned this response     |
| `redirects`     | Each redirect followed: `status`, `url`, and `location`   |

## Redirects

Same-app 301, 302, 303, 307 and 308 are followed as new requests, up to 10. A
303 (and 301/302 after `POST`) becomes a bodiless `GET`; 307/308 keep method and
body. Redirects to another site or app return the 3xx with `Location`.

```json
{
	"status": 200,
	"redirected": true,
	"url": "https://board--acme.kody.run/done",
	"redirects": [
		{
			"status": 303,
			"url": "https://board--acme.kody.run/save",
			"location": "https://board--acme.kody.run/done"
		}
	]
}
```

`"redirect": "manual"` (CLI `--redirect manual`) returns the 3xx. The CLI status
line reads like
`HTTP 200 after redirect 303 to https://board--acme.kody.run/done`.

**Size.** MCP OAuth calls cap the body at 102,400 bytes whatever `max_bytes`
says; the Open API honors up to 10,485,760, and `--out <file>` requests that and
decodes base64.

**Host setup.** A 500 `Package app could not be prepared` includes the platform
error in `cause` with `synthetic: true` (`--synthetic`). It happens before the
isolate, so no `app_fetch` run error exists.

## Identity

`metaGetCurrentUser()` returns the person's stable `user_id` (`userId` in the
platform-set `X-Kody-Visitor` header), plus `profile: { id, name }` for a
profile credential or `profile: null` otherwise. Use `profile.id` to distinguish
the acting profile from the person behind it. The run record and Visitors list
show the profile. [Open links](#open-link) preserve the same identity, and the
browser's `GET /-/auth/me` returns `userId` and `profile` from the visit
session. Visitor-need credentials (`credential.visitor()`, `visitorNeed`) use
the caller's narrowing; a profile reaches one only if its chain has Use on it.

## Consent

Outside visitors approve "Run as me" once per app; the
[serve path](../../packages/worker/src/package-runtime/package-app-serve.ts)
rechecks it (browser GETs redirect to confirm; trusted dispatch gets 403).
`appFetch` returns:

```json
{
	"error": {
		"code": "app_consent_required",
		"message": "...",
		"details": {
			"consent": "run_as_me",
			"consent_url": "https://kody.codes/..."
		}
	}
}
```

`consent` is `run_as_me` or `visitor_need` (with `need`). The person approves at
`consent_url`, then retry; the call never records approval. A consented person
whose profile lacks Use gets a successful call with `status: 403` and
`app_profile_credential_required` in `body`, so check `status`.

## Open link

`appOpenLink` returns a link that opens the app in the caller's browser (use
`appFetch` for programmatic calls). Same callers, `app:execute` check and
[target resolution](../../packages/worker/src/mcp/capabilities/packages/app-visit-target.ts);
Open API `POST /v1/apps/open-link`, CLI `kody app open-link`. Input: `app` or
`package_id`, optional `path`. Result: `url`, `app`, `expires_at`,
`expires_in_seconds` (300), `session_seconds` (3600).

### Link exchange and visit access

- The link is a
  [signed one-use token](../../packages/worker/src/app/package-app-open-link.node.test.ts)
  on the app's host, valid 5 minutes, refused on any other app or host.
- Opening it sets a host-only visit cookie for 60 minutes (person, credential
  scopes and profile chain; never a Kody session) and redirects without the
  token.
- Requests carrying the visit cookie rerun
  [the same access decision as `appFetch`](../../packages/worker/src/app/package-app-visit-authorization.ts).
  The session retains the scoped credential and profile chain, so inactive
  profiles or lost access can end the visit before the cookie expires. An API
  token behind the visit is also
  [checked for revocation and expiration](../../packages/worker/src/authorization/package-viewer-access.ts).
  MCP OAuth and CLI visits skip that token-record check, not the access check.
- Missing consent: the call returns `app_consent_required` and mints no link;
  later in the browser, a 403 naming `consent_url`.
- Refused links (expired, used, wrong app or host, access removed) get a 403
  page and no cookie, even on public apps.

## Synthetic smoke tests

Publish results include `test_hints.app` with an
`appFetch({ ..., synthetic: true })` call. The
[trusted dispatch](../../packages/worker/src/package-runtime/package-app-synthetic.node.test.ts)
adds `Kody-Synthetic: true` (caller copies are stripped). Side effects are real;
synthetic fetches are not visitor traffic.

## Semantics

- Strips `Cookie`, `Authorization` and internal `X-Kody-*` headers, like public
  ingress.
- `packageContext` (`hostedUrl`, `appBasePath`) comes from the owner org and
  package leaf; runtime, storage and secrets use the browser serve path.
- Runs record as `app_fetch` in [Activity](./activity.md); real visits count in
  Visitors.
- Bills like a browser visit (member: owner org; shared: visitor's org; public:
  publisher). Not counted toward activation milestones.
- `path: "/_assets/__version.json"` returns the current `clientModuleUrl` and
  `/_assets/<file>` serves `kody.app.assets` (including
  [immutable lookback](../guides/package-apps.md#static-asset-caching-and-rollbacks))
  without invoking the handler. A 404 on `__version.json` means the host does
  not serve client assets yet
  ([Troubleshooting](../guides/package-apps.md#troubleshooting)).

## Related

- [Using apps as an agent](../guides/agent-apps.md)
- [Packages](./packages.md): package apps and `hosted_app_url`
- [Profiles](./profiles.md): scoped identities and their grants
- [Synthetic event dispatch](./synthetic-event-dispatch.md): post-publish smoke
  test for one subscription handler
- [Package apps guide](../guides/package-apps.md): session handoff, asset URLs,
  lean forks
- Decision:
  [Synthetic package requests](../contributing/decisions/0013-synthetic-package-requests.md)
