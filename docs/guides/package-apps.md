---
id: package_apps
title: Package apps
summary:
  Build a hosted Worker app on `*.kody.run`. Find the fetch-handler and browser
  contracts, app identity and approvals, realtime, and local and hosted testing.
category: platform
---

# Package apps

Before building or reviewing an app, read
[Build a well-made Kody app](/docs/agent-wiki-building-apps).

A package app is a Worker app hosted on `*.kody.run`. For a new app,
[fork a starter](./making-great-apps.md#fork-a-recommended-starter) or point
`kody.app.entry` at a [fetch handler](#fetch-handlers). Test with
[`kody dev`](#local-testing-with-kody-dev), then publish and open the hosted
URL.

- **Build:** [Fetch handlers](#fetch-handlers),
  [browser client and static assets](#browser-client-and-static-assets), or the
  [Remix recipe](#remix-recipe).
- **Test:** [Local testing with `kody dev`](#local-testing-with-kody-dev) or
  [smoke a published app with `appFetch`](#smoke-with-appfetch).
- **Access:** [Session handoff](#session-handoff) or
  [app identity and approvals](#who-the-app-runs-as); choose an
  [app credential recipe](./credentials.md#app-credential-recipes).
- **Realtime:** [Send from a package run](#realtime-from-package-runs),
  [connect a browser socket](#connect-a-browser-socket), or
  [configure public sockets](#anonymous-realtime).
- **Related guides:** [Package authoring](./package-authoring.md),
  [integration bootstrap](./integration-bootstrap.md), and
  [custom domains](./package-app-custom-domains.md).

Open just one section in search, for example
`search({ entity: "guide:package_apps#fetch-handlers" })`.

## Browse apps in the workspace

Open **Apps** (`/@<slug>/-/apps`) on the web, desktop or phone and choose an
app. Hosted apps you can run in the workspace open inside Kody. If you only have
access to an app’s public website, it opens in your browser. Use **Apps** to
switch back to the list. Kody keeps up to three apps open while you switch. Save
your work before leaving Apps or reloading the page.

- **Open in browser** opens a separate tab or your device’s browser. Choose
  **Always** when asked to remember that choice for this app in this workspace
  on this device. Dismissing the prompt keeps the current default.
- The menu next to each app lets you open it the other way once, change **Always
  open in browser**, or **Pin** the app for quick access.
- If an app needs a separate sign-in, blocks embedding or can’t use cookies
  inside Kody, choose **Open in browser**.

Search and filter the list, or switch between icons, cards and a list. **Library
→ All work** includes packages without an app.

> [!WATCH] https://www.youtube.com/watch?v=WjogtbCssZc Watch: Build a Software
> Pipeline: Help your agent help you

## After an integration smoke test

Once `integration_bootstrap` proves the integration (or its state is already
clear), build the app. Do not explore the local repo first unless you need its
conventions or a package to extend.

1. `search` integration and secret state. Read full metadata only for exact
   names, hosts or the API base URL.
2. Confirm the connection: OAuth integration name, hosts and API base URL, or
   secret names and allowed hosts.
3. Run one read-only authenticated call in `execute` (`GET /me`, `/viewer`,
   `/v1/me`).
4. Build a saved package with `package.json#kody.app`. Keep `README.md`
   (`## Intent`) and `AGENTS.md` aligned with the goal, and provider calls in
   package backend modules.
5. Before first publish: `kody dev` / `kody dev fetch` (mock, then
   `--target prod`) when the CLI is available; otherwise `repoRunChecks`.
6. Save (`packageSave` or the git lane), open the hosted URL and iterate there
   instead of pasting HTML into model context.

### Default app shape

- **entry**: `kody.app.entry`, a Worker fetch handler (mount stripped)
- **browser entry**: optional `kody.app.client`, bundled on publish
  ([Browser client and static assets](#browser-client-and-static-assets))
- **static assets**: optional `kody.app.assets` directory, served as-is
- **exports**: modules declared in `package.json#exports`
- **durable data**: `packageStorage()` (`storage_id: package:<packageId>`,
  URI-encoded, in `storageQuery` and `storageExport`). If the app entry graph
  only uses `readOnlyPackageStorage()`, approval asks for `package:read` and the
  app cannot write; jobs, webhooks and exports keep read and write
  ([Read-only package storage](../use/packages.md#read-only-package-storage))
- **backend modules, Durable Objects, facets**: realtime and coordination, not
  persistence

A one-file fetch handler is a complete app.

For an internet-visible app, set `"prewarm": true` inside `kody.app` in
`package.json`. It is off by default. Kody schedules a warm-up when an approved
publish starts serving, or when an eligible serving revision
[goes internet-visible](../../packages/worker/src/app/account-package-went-public.node.test.ts).
The [host handler](../../packages/worker/src/app/package-app-prewarm.ts) checks
that the requested revision is both approved and serving on the canonical Kody
hostname. The warm-up
[starts the wrapper without calling the app's fetch handler](../../packages/worker/src/package-runtime/package-app-serve-prewarm.node.test.ts).
It is best effort and targets the canonical Kody hostname, not custom domains or
every Cloudflare location.

## Several apps in one package

`kody.app` can be a hash of named apps instead of one app. Use it when the apps
are one product with shared state, such as a customer portal and its admin
console. Apps that share nothing belong in separate packages.

```json
{
	"kody": {
		"app": {
			"default": { "entry": "app/router.ts", "client": "app/client.ts" },
			"admin": {
				"entry": "admin/router.ts",
				"assets": "admin/public",
				"capabilities": ["emailSend"]
			},
			"board": { "type": "mcp", "client": "mcp/board.client.ts" }
		}
	}
}
```

- **App ids** are lowercase letters, digits, and single hyphens, up to 32
  characters. One server app must be named `default`: it answers at the
  package's existing URL. A single `kody.app` object, as every existing package
  has, is that `default` app and needs no change.
- **Per app**: `entry`, `client`, `assets`, `capabilities`, and every other
  `kody.app` field. Each app is built to its own bundle and can call only what
  its own `capabilities` list.
- **Shared client entry**: apps may point `client` at the same file. It is built
  once, so those apps must declare the same `client.externals`.
- **URLs**: `https://{app}--{package}--{username}.kody.run/` for a named app.
  The `default` app keeps `https://{package}--{username}.kody.run/`.
- **Address** a named app as `@org/package@app` in `appFetch`, `appOpenLink`,
  and `kody app fetch`, or pass `app_id`. The Apps library lists each app, and
  each installs as its own desktop app. Each also has its own browser preference
  and pin, so you can keep one in Kody and open another in your browser.
- **Custom domains** attach to one app: pass `app_id` when you add the hostname.
- **Sign-in, approvals, and consent are per app.** A session on one app is not a
  session on another. A visitor approves each app's scopes separately, and
  revoking one leaves the other connected. Run-as-me consent is recorded per
  app. [Session handoff](#session-handoff) signs a person in to the one app it
  was issued for.
- **`type: "mcp"`** apps are client only and render in an MCP host, not at a
  URL. See [Building MCP apps](./mcp-apps.md).

### What the apps share

One commit publishes every app in the package together, so they never run
against different versions of each other. That is what makes these shared parts
safe to depend on:

- **Data models and utilities**: every app imports the same package modules and
  exports. A schema or migration is written once and all apps run it.
- **Storage**: `packageStorage()` is one database for the whole package. A row
  the admin app writes is the row the portal reads.
  `packageStorage({ scope: 'app' })` is a separate database private to the
  calling app, for state the other apps must not see.
- **Events and realtime**: package events, jobs, webhooks, and realtime topics
  belong to the package. An event one app emits reaches subscribers and open
  sockets in every app.

## Publishes held for approval

`held_for_approval` means the commit is built but not live. Open the returned
`approval_url` ([Held publishes](../use/packages.md#held-publishes)).

## Session handoff

Production apps open at `https://{package-name}--{username}.kody.run/…`
(`username` is the personal username or team slug) or a verified custom domain.
`https://{username}.kody.run/<package-name>/…` and `/packages/<package-name>/…`
resolve until the
[path-mount cutover](../contributing/environment-variables.md#hosted-package-app-origin),
and remain for names without a valid per-app host label.
`https://kody.codes/@{username}/packages/…` is the package page, not the hosted
origin.

### Profile package: own your whole host

A package named `@{username}/{username}` is a profile package. Its app serves
the root of `https://{username}.kody.run/` and owns every path there except
Kody's reserved `/-/` paths. Nothing else is mounted or rewritten, so
`/newsletter/unsubscribe` arrives as `/newsletter/unsubscribe`. Same build,
sign-in, limits and `packageContext` as any app (`appBasePath` is `""`). Use it
for addresses that must keep answering in place (unsubscribe links already sent,
registered webhook URLs). Delete the package or its app to restore the default
host.

**Open app** goes to `/@{username}/packages/<name>/open` (and bare
`/@{username}/packages/<name>`) on kody.codes for visitors who may run the app.
For a browser visit, Kody mints a short-lived handoff token and redirects to the
hosted origin. Inside Kody, a sandboxed frame makes a separate visit to that
same origin. Both visits use the same app data, but the frame has its own
session. Approved internet-visible apps also open without a session. The hosted
origin never sees the kody.codes cookie. Use the OAuth helper below for in-app
sign-in.

Visitors with shared access from outside the owning org confirm **Run as me**
before the app first runs on their account; **Not now** ends the visit before
the app gets the request. Approval is remembered per app and account; remove it
in **Account > Connected apps**.

## Auth with Kody (OAuth)

Hosted packages need no client registration: the package identity (`owner/leaf`)
is the client. Consent and sign-in stay on kody.codes; code + PKCE sets a
per-app host-only `__Host-kody_pkg_session_<hash>` cookie on the app origin.
Shared hosts keep one cookie per leaf, so logging out of one app keeps siblings
signed in. Redirect URIs are limited to `/-/auth/callback` (and
`/_kody/auth/callback`) on those origins.
[Video: access from just you to the whole internet](https://www.youtube.com/watch?v=1P5AcX_BJSw).

```ts
import { packageContext } from 'kody:runtime'
import { createPackageAppAuth } from 'kody:@kentcdodds/package-app-kit/auth'

const auth = createPackageAppAuth({
	mode: 'optional', // or 'required'
	scopes: ['email'], // optional; email needs consent
	hostedUrl: packageContext?.hostedUrl,
})

export async function loader({ request }: { request: Request }) {
	const user = await auth.resolveUser(request)
	return {
		user,
		loginUrl: auth.loginUrl({ returnTo: '/notes', request }),
		logoutUrl: auth.logoutUrl({ returnTo: '/', request }),
	}
}
```

`mode: 'required'` plus private visibility makes a sign-in-only private app.
`mode` is the sign-in gate, not the permission check: the owner and people with
`app:execute` in the owning org can open a private app, and an Owner can grant
one person Use (`inviteCreate` with `kind: "grant"`, `resource_type: "app"`).
Anonymous direct visitors see a session-required page linking back to Kody (no
redirect loop); signed-in visitors without access see the no-access page. The
gate covers pages, `/_assets` and realtime (see
[Anonymous realtime](#anonymous-realtime)).

Platform routes at every app host root (also under `/_kody/auth/*`):

| Path                                       | Role                               |
| ------------------------------------------ | ---------------------------------- |
| `GET /-/auth/login?app={leaf}&return_to=…` | Start PKCE; redirect to kody.codes |
| `GET /-/auth/callback`                     | Exchange code; set per-app session |
| `GET\|POST /-/auth/logout?app={leaf}`      | Clear that app's session only      |
| `GET /-/auth/me?app={leaf}`                | Current user JSON                  |

### Visitors on limited browsers

Keep sending visitors to `/-/auth/login`; nothing changes for the app.

- Sign-in, two-factor and consent are plain HTML forms. The human check needs a
  small classic script, so JavaScript-off visitors use another device. Passkeys
  and social sign-in need JavaScript.
- E-reader browsers (Kindle, Silk) and engines older than the app bundle get
  plain pages (`?plain=1`).
- **Sign in on another device** appears when sign-in resumes an app (from
  `/-/auth/login` or **Open app**). The browser shows a code, QR code and
  `/device` URL; the visitor approves on a signed-in device and the browser
  continues on its own. Codes work once and expire after 10 minutes.

The result is the same per-app session and consent as a normal sign-in.

#### Cross-device sign-in from an embedded or headless client

Use a cookie jar that keeps cookies scoped to the host that sets them. You do
not need to load or parse the Kody sign-in page.

1. On the package-app host, request `GET /-/auth/login?app={leaf}` without
   following redirects. Keep the PKCE cookie for that host. Read the authorize
   URL from `Location` and keep its path and query.
2. Send `POST https://kody.codes/oauth/package-app/device` with
   `Accept: application/json`, `Origin: https://kody.codes` and an `authorize`
   field containing that path and query (not the full URL). Use
   `application/json` with a JSON object or `application/x-www-form-urlencoded`.
   The `201` response sets a device cookie on `kody.codes` and returns
   `status: "pending"`, `userCode`, `verificationUri`,
   `verificationUriComplete`, `expiresAt` (Unix seconds), and `intervalSeconds`.
3. Show the verification URL and code, or make a QR code from
   `verificationUriComplete`. The visitor opens the URL on another device, signs
   in to Kody, and approves the app's normal consent screen.
4. Poll `GET https://kody.codes/oauth/package-app/device` with the device cookie
   and `Accept: application/json`, waiting at least `intervalSeconds` between
   checks. A `200` response stays `pending` until it reports `approved`,
   `denied`, `expired`, or `none` (no usable request). Stop on any of those four
   statuses. An `approved` response includes a one-time `callbackUrl` and clears
   the device cookie.
5. Request `callbackUrl` on the app host with the PKCE cookie from step 1. The
   normal callback exchanges the code and sets the usual package-app session
   cookie. Keep that cookie for subsequent app requests.

Start errors are JSON: `400` (`invalid_request`), `403` (`forbidden`), `429`
(`rate_limited`), or `503` (`unavailable`). An approved request cannot be
completed by a cross-origin browser fetch. This is not the official CLI's OAuth
device grant, which cannot mint a package-app session.

### Who is visiting, from server code

The platform checks the session before app code runs, then forwards only cookies
prefixed with `packageContext.cookiePrefix` (including `__Host-` and `__Secure-`
forms) and strips `Authorization`, `Proxy-Authorization` and `X-Kody-*`. A
server-side `fetch` to `/-/auth/me` therefore always returns 401; that route is
for the browser. On the server call `kody.metaGetCurrentUser({})`:

```ts
import { kody } from 'kody:runtime'

export default {
	async fetch(request: Request) {
		let visitor: { user_id: string; username: string } | null = null
		try {
			const me = await kody.metaGetCurrentUser({})
			visitor = { user_id: me.user_id, username: me.username }
		} catch (error) {
			// Anonymous visitor of an internet-visible app: not signed in.
			const message = error instanceof Error ? error.message : ''
			if (!message.includes('Authenticated MCP user is required')) throw error
		}
		return Response.json({ signedIn: visitor !== null, visitor })
	},
}
```

- `user_id` (the person's stable key) and `username` are verified.
- `profile` is `{ id, name }` when a profile credential is acting for that
  person, including through `appFetch` and `appOpenLink`; otherwise it is
  `null`. Use `profile.id` when you need to distinguish the profile from the
  person.
- `role` is the visitor's role in the owning org, `null` for non-members.
- `org.slug` is the app's org, not the visitor's.
- `display_name` and `email` are the visitor's. `email` is set only with the
  `email` consent scope or in the visitor's own personal org, else `""`. Never
  the publisher's ([`kody.appPublisherGet`](#who-the-app-runs-as) for that).
- A signed-in visitor without `app:execute` (for example Sign in with Kody on an
  internet-visible app) gets identity only while their grant is live. Storage,
  credentials and permissioned capabilities fail closed, except an executor
  credential need, which uses the credential they picked at consent. Usage is
  still attributed to their user id.
- Signed out: the call throws "Authenticated MCP user is required".

The same identity arrives in the
[platform-set `X-Kody-Visitor` header](../../packages/worker/src/package-runtime/package-app-visitor-header.ts)
(JSON `userId`, `username`, `role`, `profile`, `scopes`; absent for anonymous).
Identity-only visits preserve the acting profile, if present, with `role: null`.
The OAuth helper's `getUser`, `requireUser` and `resolveUser` read it. Browser
requests to `/-/auth/me` use the visit cookie and also return `profile` (`null`
for non-profile sessions), with avatar and email when available and permitted.
Visitors share one isolate per commit per mount; the
[host binds identity and authority per request](../../packages/worker/src/package-runtime/package-app.ts)
using a visitor header and a signed visit ticket rather than putting visitor
identity in the cached build. The
[ticket verifier](../../packages/worker/src/package-runtime/package-app-visit-ticket.ts)
requires a matching app audience and checks liveness on the D1 primary. Eager
visits require a live nonce row. A
[lazy anonymous visit](../../packages/worker/src/package-runtime/package-app-visit-ticket.node.test.ts)
can pass the liveness check before its nonce row exists; opening a credential
client or registering tracked work activates the nonce. For signed-in HTTP
responses, the
[response rewriter](../../packages/worker/src/package-runtime/package-app-response-rewrite.ts)
removes shared-cache directives and sets `private` unless `no-store` is set.

For hosted apps, the runtime tracks background work registered via the handler's
`ctx.waitUntil()` or `waitUntil()` imported from `cloudflare:workers`. The
[response and work lifecycle tests](../../packages/worker/src/package-runtime/package-app-visit-ticket.node.test.ts)
verify that an activated visit with tracked work stays live until both the
response and tracked work finish, subject to the fixed visit lifetime cap.

Default claims: user id, name, avatar, access level; email only when requested
and consented. Consent is skipped for apps the user or their org can execute,
unless requesting `email` without a prior grant. A lapsed custom domain stops
being a redirect target. Access tickets (90s) still gate edge authorization.

### Who the app runs as

Capability calls run as a hidden profile derived from the app's last publisher.
Each needs a declaration (or a
[published-version allowance](#capability-allowances-for-published-versions)), a
profile grant and the publisher's live access. Visitor identity and consented
visitor needs bypass publisher authority
([dispatch](../../packages/worker/src/package-runtime/package-app.ts)). No
profile or no recorded publisher never falls back to a person. Nobody picks who
an app acts as: publish again as that person. Contracts:
[profile tests](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts),
[runs-as tests](../../packages/worker/src/package-runtime/package-app-authority.node.test.ts),
[ADR 0104](../contributing/decisions/0104-package-apps-act-as-a-publisher-profile.md).

- A literal `kody.mcp.<server>.$tools.<tool>(input)` counts as
  `mcp:<server>:<tool>`. In addition to the tool capability, the package needs a
  `kody.credentials` slot keyed by the server name (for example, `home` for
  `mcp:home:court_get_status`). Run-time server or tool names, unresolved
  package imports and computed `import()` make the scan uncertain
  (`kody dev check` counts each). Internet-visible apps use the publish's
  capability approval. An
  [uncertain private publish](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts)
  asks for review when it needs access its profile lacks. People with
  `package:publish` see an
  [`app-access-approval` waiting item](../../packages/worker/src/mcp/waiting/derive-waiting.ts)
  and can open the approval item.
  [Denying the review](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts)
  leaves the profile's existing grants in place.
- A call the profile does not cover gives Owners an `app-call-denied` waiting
  item and fails with a profile denial error. A `credential(key)` the profile
  lacks fails with `credential_denied`.
- The owning org pays (exceptions: [Who pays for visits](#who-pays-for-visits)).
  `packageGet` returns `app_runs_as_warning` when authority is unavailable.
- The
  [runs-as resolver](../../packages/worker/src/package-runtime/package-app-authority.ts)
  requires a live publisher account, a role in the owning org, and a ready
  publisher profile. Hosted requests prewarm its five-second cache. A reconciled
  Git publish uses the pusher or write-token attribution; a publish with no
  known person clears the publisher.

`kody.appPublisherGet({})` (no capability entry needed) returns
`{ user_id, username, email, display_name, org: { slug }, source: "publisher" }`
and throws the runs-as error when there is no one to run as. To check whether
the visitor is the publisher, compare `metaGetCurrentUser().user_id` with
`appPublisherGet().user_id`; org role does not identify the publisher.

**Declarations.** An app may call what `kody.app.capabilities` lists plus what
imported packages declared when the app was bundled (older bundles: only the
app's list). Publish and `kody dev check` warn about gaps
([declaration check](../../packages/worker/src/repo/capability-declaration-check.ts)).
If `@example/app` imports a helper that calls `kody.secretList` and
`kody.secretSet` and the helper does not declare them, the app lists them:

```json
{
	"name": "@example/app",
	"kody": {
		"dependencies": { "@example/helper": "*" },
		"app": {
			"entry": "src/index.ts",
			"capabilities": ["secretList", "secretSet"],
			"visitorNeeds": {
				"calendar": {
					"description": "Read your calendar to find a free slot",
					"credential": "google-calendar"
				}
			}
		}
	}
}
```

Otherwise the call throws `PackageAppCapabilityNotDeclaredError` naming the
capability, app and importing package; add it and republish. For
`credential.named`, declare the credential in `kody.credentials` and use
`credential(key)`. MCP tools are declared per tool:
`kody.mcp.home.$tools.court_get_status(input)` needs
`"mcp:home:court_get_status"` (`<server>`: lowercase letters, digits, `-`;
`<tool>`: as shown in `search`). There is no `mcp:<server>:*` wildcard, so new
server tools never inherit authority without a publish.
`createAuthenticatedFetch(name)` needs no entry.

### Read a Kody Files folder

To read workspace files as the app's publisher, declare the Files capabilities
you call and list the folders the app needs in `kody.app.files.readFolders`:

```json
{
	"kody": {
		"app": {
			"entry": "src/index.ts",
			"capabilities": ["fileGet", "fileList"],
			"files": {
				"readFolders": [
					{ "id": "c8ca5a9d-2409-414c-a708-773864db6a68", "name": "Resources" }
				]
			}
		}
	}
}
```

Use the folder's UUID in the app's owning org (for example, from `fileList`).
The manifest accepts up to 20 entries; duplicates count toward the limit before
Kody deduplicates by ID. The approval shows the folder ID and
[uses its current ancestry for the path](../../packages/worker/src/package-runtime/package-app-folders.ts),
falling back to the optional manifest `name` if no ancestry is available.
Declaring a capability like `fileGet` does not itself grant folder access.

After publishing, an org owner opens the capability approval link in the publish
result or opens **Review and approve** from the app's access item in Waiting.
Review the named folders and approve the app access.
[New folder grants require owner approval even for private apps](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts);
this approval does not make the app internet-visible.

Approval grants read access to the folder, not to a fixed list of files. It
covers files added later and nested files and folders that inherit access.
[Restricted files and folders still follow the Files access rules, and each read must also pass the publisher's own access check](../../packages/worker/src/files/tree-access.ts).
The
[folder access tests](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts)
cover inheritance and loss of access when the publisher loses access.
Republishing with the same publisher and folder retains the grant. To revoke it,
remove the folder declaration and publish a version that takes over serving. For
a public app, publishing alone does not revoke access if the new version is held
for approval: a
[held public publish keeps the serving version's folder grant until the replacement is approved](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts).

**Failures.** An authority failure as the runs-as person does not retry as the
visitor. Only `capability_not_declared` is a manifest fix. Unavailable runs-as
person, permission or credential refusals need that person's access fixed.
`PackageAppCapabilityUnavailableError` means the capability is not on this
server. Undeclared calls also log `package_app_authority_rejection` (table
`package_app_authority_rejections`); the
[0017 scan](../contributing/package-codemod-catalog.md#0017-detect-package-app-visitor-authority)
flags undeclared calls and modules with both a `metaGetCurrentUser` call and an
email-shaped read. It does not check whether a visitor granted consent.

### Capability allowances for published versions

So existing published versions keep working, Kody records the exact undeclared
capability names each version was seen calling, pinned to its commit
(`package_app_capability_allowances`). Those calls run as a declared capability
would; nothing else is loosened. A new publish needs declarations. The package
page (**Declare these capabilities before your next publish**) and publish /
`kody dev check` (`capabilities` warning "Action needed before this publish")
list the names to add.

**Visitor needs.** `kody.app.visitorNeeds` keys become consent scopes
`need:<key>` showing `description`. A need names one `kody.credentials` key or
one capability (run it with `kody.visitorNeed({ need: 'calendar', args })`).
Capability needs run as the visitor and re-read the live grant on every call.
For a credential need, start with the
[app credential recipes](./credentials.md#app-credential-recipes). A
`kody.app.visitorNeeds` entry can alias a declared executor need but is not
needed for the executor need's own consent scope. Revoking in **Account >
Connected apps** applies on the next call.

### See who signed in to your app

Manage on an app package shows a **Connected people** tab. It lists live Sign in
with Kody grants for the default and named apps, most recent first. A person
with grants to several apps can appear more than once. Each row shows the
person’s name and username, when they connected, when they last used the grant,
and what they approved. Deleted accounts are omitted, and the
[response includes no visitor credentials](../../packages/worker/src/package-app-connected-people.ts).
**Sign out** (confirm twice) revokes the selected app grant and records an audit
event. Agents: `packageAppConnectedPeopleList`,
`packageAppConnectedPersonRevoke` (Open API
`GET /v1/packages/{package_id}/connected-people`,
`DELETE /v1/packages/{package_id}/connected-people/{grant_id}`).

`appFetch` skips the browser session, so use it for handler smoke tests and the
handed-off URL for cookies, layout, redirects and websockets.

## Local testing with `kody dev`

Needs Node >=22.19 and `@kodycodes/cli`; otherwise use `repoRunChecks`, publish,
then [appFetch](#smoke-with-appfetch). Commands for every package surface:
[Local CLI testing](./package-lifecycle.md#local-cli-testing-when-the-host-can-run-code).
From the package directory the CLI serves `kody.app.entry` with hot reload at
the root of its own `*.localhost` origin (`packageContext.hostedUrl`), bundled
with the publish esbuild path.

```bash
cd ./my-package
npx @kodycodes/cli@latest dev                  # default --target mock
npx @kodycodes/cli@latest dev fetch /health    # agent-friendly probe
npx @kodycodes/cli@latest dev --target prod    # local app, real Kody
```

**`--target mock` runs Kody workers locally.** The published CLI installs
`@kodycodes/dev-runtime` using the `cli-v1` compatibility tag: the origin,
platform, runtime, jobs and highlight workers under Wrangler with local D1,
Durable Objects, KV, R2, queues, workflows and worker loaders. Each rebuild
syncs the working tree over loopback Git (no 5 MiB `POST /v1/packages` limit).
[Worker bindings use local state](../../packages/dev-runtime/src/index.ts). The
local runtime runs the hosted handlers for:

- `kody:runtime` and every bridge method: `packageStorage` (real StorageRunner
  SQLite Durable Object), `events`, `email`, `workflows`, `packages`,
  `realtime`, `kody.appRateLimit`, `kody.appSpendGet`, `kody.appPublisherGet`
- the capability registry (plan limits, validation, manifest checks)
- jobs, webhooks and subscriptions

**Mapped local deps** (`.kody/deps.json`, `package.json#kody.localDeps`, as
`kody execute` reads) that the package imports are saved first under their
mapped names and re-saved on edit. The save stops, naming the dep, when:

- a mapped dep is outside the app's scope (fork it into the scope and map that)
- a mapped dep imports a file outside its own folder (move the file in)
- an in-scope package is imported but not mapped (local Kody starts empty)

**State** (D1, Durable Objects, local account and API token) lives in
`<kody cache>/dev-state/<hash of the package root>` and survives restarts.
`--reset-storage` (on `kody dev` or `kody execute --target mock`) deletes it and
the mock session store, or refuses with `dev_state_in_use`.

**`--target prod`** and non-export mock execute code use a light working-tree
bridge: local workerd, `kody.*` sent through the CapabilityProxy.

| Command + target                                            | `packageStorage`                                                                                                            | `packageSecrets`                                   | Outbound network                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------- |
| `kody dev` **mock**                                         | Real StorageRunner, shared with mock execute package exports                                                                | Placeholders only                                  | `.kody/mocks.ts` (fail closed), else public hosts |
| `kody dev` **prod**                                         | Throws ([won't do](https://kody.codes/docs/package-apps#won-t-do-storage-secrets-email-events-and-packages-on-target-prod)) | Throws                                             | Real network                                      |
| `execute` **mock**                                          | Package exports share the `kody dev` store; other code has no state                                                         | Placeholders for package exports; otherwise throws | `.kody/mocks.ts` (fail closed), else public hosts |
| `execute` **prod**, working-tree entry and relative imports | Throws                                                                                                                      | Throws                                             | Real network                                      |

**Seed state** with `kody execute --target mock --invoke <export>` (or `--file`
for a declared export). Execute attaches to a running `kody dev --target mock`
for the package or starts a one-shot local Kody on the same store (one process
at a time, else `dev_state_in_use`). Results end with
`Ran on this machine, via running kody dev (pid <pid>).` or
`... via a one-shot local Kody.`; `ranOn` is
`{ kind: "local", id: "local", name: "this machine", via }`. No `usage`, no
hosted allowance. A one-shot call costs about 8 s on an 8-core Linux machine
(first call also installs the runtime and migrates), so keep
`kody dev --target mock` running for repeated calls.

### Boundary mocks in `kody dev`

The only swaps for mocks (CI fails if a hosted binding leaves the local stack
without an entry here):

- **Outbound fetch**: through the hosted fetch gateway to the CLI's
  `.kody/mocks.ts` gateway
  ([mocks](https://kody.codes/docs/package-lifecycle#mock-outbound-fetch-with-.kody-mocks.ts)).
  Without the file, public hosts are real.
- **Credentialed third-party services**: mock in `.kody/mocks.ts`; the mock
  never sees a real credential.
- **Email delivery**: [Email outbox](#email-outbox).
- **Artifacts**: a local mock Cloudflare worker and git server.
- **AI, Vectorize, Images**: dropped; search uses the offline ranker.
- **Analytics, billing, error reporting**: production-only vars never set.

### Mock package secrets

For new code, declare a need in `kody.credentials` and use
[`credential(key)`](./credentials.md#scoped-clients-credentialkey).

For older bundles, `packageSecrets.get(alias)` returns a placeholder naming the
alias and `has` returns `true`. The local runtime never reads the secret store
here, even with the local-read toggle on. Assert on the placeholder in
`.kody/mocks.ts`.

### Email outbox

`kody.emailSend` and `email` run hosted code (destination checks, limits) but
deliver to `GET /__kody/dev/outbox` on the `kody dev` server.
`<username>@kody.localhost` is verified by default.

### Jobs, webhooks and events under `kody dev`

`kody dev job`, `kody dev webhook` and `kody dev emit` call the real local
`jobRunNow`, `webhookSyntheticDispatch` and `packageSubscriptionDispatch`,
attaching to a running `kody dev` or starting a one-shot one. Subscriptions are
enabled on every save and `emit` validates topics against the manifest.
`email.message.received` stays off until you approve a sender through the
printed local link; later saves keep it. Jobs do not run on schedule unless
`kody dev --run-jobs`. `workflows.create` uses hosted plan and concurrency
limits.

### Realtime under `kody dev`

`/ws` and `/ws/{facet}` use the real realtime Durable Object (`broadcast`,
`emit`, `listSessions`, `disconnect`). Requests sign in as the local account (an
org member); send `x-kody-dev-visitor: anonymous` to act as a visitor with no
session. [Anonymous modes](#anonymous-realtime) need an internet-visible app and
run the same `packageUpdate`, audit and approval steps locally.

### Simulations

Approximations of Cloudflare scheduling:

- **Clock**: real locally; hosted only advances across I/O
  ([Server-Timing phases](../use/execute.md#server-timing-phases)).
  `--clock <iso|ms>` shifts `Date` in the app isolate.
- **Storage latency**: `--simulate-latency` adds 25 ms per `packageStorage()`
  call, `--latency-ms <n>` sets it
  ([Storage on a machine](./execution-contexts.md#storage-on-a-machine)).
- **Cold isolates**: `--cold` uses a fresh isolate per request.
- **CPU limit**: warns past 30 s wall time; `--cpu-limit-ms <n>`, `0` disables.
- **Memory**: not enforced; the 128 MB isolate limit only fails hosted.

### Won't do: storage, secrets, email, events and packages on `--target prod`

On `--target prod`, the working-tree runtime's `packageStorage()`,
`packageSecrets.get()`, and `packageSecrets.has()`
[throw](../../packages/cli/test/package-local-runtime-source.test.ts). Use
`--target mock` for scratch storage, or publish and call `appFetch`. `email` and
`packages` are `null` in the working-tree runtime, and `events.dispatch`
requires a published package binding. CI fails when a working-tree export is
nulled or refused without being listed as an open gap or a won't-do (none are
open).

This does not apply to code imported from a published package. It uses that
package's hosted storage for reads and writes and resolves its declared needs
through `credential(key)`, subject to the caller's permissions. See
[Running from a package checkout](./local-execute.md#running-from-a-package-checkout).

### Capabilities outside the guarded surface

The CI guard covers `kody:runtime` exports and bridge methods. The light
bridge's mock server (`execute --target mock`) answers only the `kody.*` calls
in `mock-supported.ts`; others return `not_implemented_in_mock`. Use `kody dev`,
which runs the whole registry.

**Addresses.** `kody dev` serves
`http://<package-name>--<scope>.localhost:<port>/` (`<scope>` is `dev` when
unscoped; profile packages `http://<name>.localhost:<port>/`), with
`appBasePath` `''`, so cookies (host-only, `Path=/`) and same-origin checks
match hosted. Scripts use `http://127.0.0.1:<port>/` (printed `local:`,
`localUrl` in `--ready-file`) because Node may not resolve `*.localhost`.
`--app-base-path /<package-name>` serves the old path address (the only path
accepted on mock).

**Behavior while running:**

- Requests during a rebuild wait for it (never a `503` or stale build).
- Build errors (`file:line:col` and code frame) and uncaught handler errors are
  dev-only `500` pages, printed and reported as `lastError` in
  `/__kody/dev/status`. Stacks map to `.ts` sources except on mock. Hosted never
  sends a stack.
- `console.*` streams to the terminal, tagged by request.
- Open HTML pages reload after each rebuild with a build-error overlay (no HMR;
  `--no-live-reload`).
- Client, `/_assets/` files and `/_assets/__version.json` use the published
  URLs; `packageContext.clientModuleUrl` points at the local bundle.
- Stable port per package, next free port when taken; `--port <n>` is exact.
  `kody dev fetch`, `kody app check` and `kody execute --target mock` attach to
  it. Mock allows one server per package (`dev_already_running`).
- Listens on `127.0.0.1`. `--host 0.0.0.0` (or `::`, or a LAN IP) opens it to
  the network with a warning; `hostedUrl` still names `*.localhost`, so use
  relative links. `--target prod` also needs `--expose-prod`
  ([other devices](../../packages/cli/README.md#testing-from-other-devices---host)).

**`package.json#kody.dev`** (ignored by publish): `prebuild` runs from the
package root before each serve rebuild with `KODY_DEV=1`, never for
`kody dev check` or publish. Commit any generated files your exports import. For
private and internet-visible apps, use `kody package publish` to upload your own
[assets outside Git](./publish-large-packages.md#app-assets-outside-git).
Provider and execution context asset builds require `build-providers`. `ignore`
lists path prefixes the watcher skips.

```json
{
	"kody": {
		"app": {
			"entry": "./app/router.ts",
			"client": "./app/client.ts",
			"assets": "./public"
		},
		"dev": {
			"prebuild": "node scripts/build-css.mjs",
			"ignore": ["public/generated"]
		}
	}
}
```

**Agents without a browser** use `kody dev fetch` (attaches or boots one-shot).
For a long-running server: `kody dev --json --ready-file .kody-dev.json` emits
`ready`, `rebuild_start`, `rebuild_ok`, `build_error`, `runtime_error` and `log`
events; `GET /__kody/dev/status` returns build id and last error. After mock and
prod look right, publish and prove it with `appFetch` and the handed-off URL.

### Check app quality with `kody app check`

`kody app check [./my-package]` renders the `kody dev` preview in Chromium at
desktop and mobile, light and dark, and runs axe-core and Lighthouse. It reuses
a running `kody dev` with the same `--target` and `--org` (including seeded
data), else starts its own. Output in `<package>/.kody/app-check/` (or
`--out <dir>`, gitignored by default):

- `app-check.md`: pass or fail and top issue, screenshot paths, axe violations
  by severity, Lighthouse scores, deduplicated console errors
- `app-check.json`: full results
- `desktop-light.png`, `desktop-dark.png`, `mobile-light.png`, `mobile-dark.png`

Pass or fail lives in the report. It exits non-zero only when the preview or
browser cannot start or the package does not build (then it prints the build
error and audits nothing). An audit that could not run is reported as not run.
The first run installs Playwright, axe-core, Lighthouse and Chromium
(`PLAYWRIGHT_BROWSERS_PATH` when set).

## Platform defaults

The `x-kody-default` response header marks a platform response or head rewrite.

### Page response defaults

- **`not-found`.** A non-HTML 404 on an HTML page visit (a `GET` or `HEAD`
  accepting HTML with `Sec-Fetch-Dest: document` or no such header) becomes a
  page linking home that keeps the app's cookies. Return your own HTML 404 to
  override.
- **`head`.** For HTML on successful `GET`s and HTML 404s, Kody fills missing
  viewport, title (unscoped package name), description and `og:description`
  (`kody.description`), `og:title` (page title) and favicon (generated icon;
  supply `<link rel="icon">` to override).

### Write requests and static assets

- **`rate-limit`.** 300 write requests per minute per app and visitor IP, then
  429 with `Retry-After`. `GET`, `HEAD`, `OPTIONS`, WebSocket upgrades and
  synthetic fetches bypass it. Use `kody.appRateLimit` for tighter limits
  ([implementation](../../packages/worker/src/package-runtime/package-app-default-rate-limit.ts)).
- **Dot-prefixed paths.** `kody.app.assets` rejects segments such as `.env` and
  `.git` except `.well-known`
  ([resolver](../../packages/worker/src/package-runtime/package-app-assets-directory.ts)).
  Secrets belong in `kody.credentials` via `credential(key)`.

### When a request answers 429, 500 or 503

Pages, API routes and `/_assets/*` use the same platform responses. Tell them
apart by status and headers:

| Response                                                     | Meaning and what to do                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `503` with `X-Kody-Transient-Overload: d1` and `Retry-After` | Kody's database was briefly unavailable. Wait the `Retry-After` seconds, then retry a `GET` or `HEAD`.                                |
| `429`                                                        | Too many write requests (`Retry-After` says when to retry), or the monthly include is used up. Asset reads never hit the write limit. |
| `503` without `X-Kody-Transient-Overload`                    | The published version cannot serve yet: not published, still building, or missing credential needs. The body names which.             |
| `500` "Package app could not be prepared"                    | Kody could not set up the app, and the failure is reported to Kody. Republish if it persists.                                         |

An app can also return these statuses itself. A browser does not retry a failed
module script, so reload the page after the first kind of `503`. `appFetch`
strips `X-Kody-*` response headers (keeping `retry-after`), so a missing
`X-Kody-Transient-Overload` header in `appFetch` output cannot rule out
overload.

## Smoke with appFetch

After publish, call `appFetch` with the path, method and body; check
`{ status, headers, body, truncated }` and storage effects. `synthetic: true`
sets `Kody-Synthetic: true` so the app can tell a test from a visit; synthetic
calls still have real side effects. Call shape:
[App fetch](../use/app-fetch.md).

```json
{
	"package_id": "550e8400-e29b-41d4-a716-446655440000",
	"path": "/",
	"synthetic": true
}
```

`truncated: true` only means the size cap was hit. Terminal:
`kody app fetch @org/app / --synthetic` (a hosted URL works as the address).
Browser sign-in link: `appOpenLink` or `kody app open-link @org/app`. Ordinary
agent visits: [Using apps as an agent](./agent-apps.md). Starting points:
`test_hints.app` on the publish result.

## Interactive UI QA

1. Open the app from the package page (**Open app**), or serve the published
   entry, HTML and assets locally with the same `appBasePath` / `hostedUrl`
   join.
2. Click, type and submit as a person would.
3. Confirm layout, redirects and websocket facets on that client.
4. Then ping the owner.

## Large binaries

For WASM, WAD, video or zip downloads, `curl` the handed-off or local URL (or
the streamed route) and confirm length, content-type and that the file opens.
`appFetch` only samples the body.

## Remix recipe

**Example A**, not a host mode. The host treats the entry as a fetch handler
(esbuild defaults, mount-stripped URLs); this recipe adds what Remix needs:
`tsconfig` JSX, per-file `@jsxImportSource`, a remount wrapper, named islands
with an explicit `kody:app#Name` id, and a browser registry.

- Declare `remix` (and `@remix-run/ui` for primitives) in
  `package.json#dependencies` and import `remix/<subpath>`; esbuild inlines your
  copy. No `esm.sh`, platform `node_modules/remix`, `client.externals` or import
  map. Pins in `devDependencies` only add editor types.
- Controllers read `context.get(KodyRuntime)` for `packageStorage()`,
  `packageSecrets`, `kody`, `createAuthenticatedFetch`, `workflows` and
  `packageContext` (`appBasePath`, `hostedUrl`, `assetBasePath`,
  `clientModuleUrl`) with no middleware.
- Keep the `create-package-app` layout: routes and router at the root of `app/`;
  controllers, middleware, data and UI in folders; browser entry in
  `app/assets/`; static files in `public/`
  ([scaffolder contract](#scaffolder-contract)).

### Recipe

`package.json` — declare `remix` in `dependencies` so publish installs it into
the package snapshot. There is no runtime field: the default export is the app.
When the app imports a `@remix-run/ui/<primitive>` module, add
`"@remix-run/ui": "0.12.1"` to `dependencies` too.

```json
{
	"name": "@you/notes",
	"exports": { ".": "./src/index.ts" },
	"dependencies": { "remix": "3.0.0" },
	"kody": {
		"description": "Notes with a hosted Remix app",
		"app": {
			"entry": "./app/router.ts",
			"client": "./app/assets/entry.ts",
			"assets": "./public"
		}
	}
}
```

`app/routes.ts` — the typed URL contract. Hosted apps live under a mount
(`/<package-name>` on the subdomain), so the contract is prefixed with
`packageContext.appBasePath`: every `href()`, redirect, and form action then
stays inside the mount, and the router matches the URL the browser requested.
This module is server-only (it imports `kody:runtime`); pass URLs to islands as
props instead of importing it from browser code.

```ts
import { packageContext } from 'kody:runtime'
import { form, route } from 'remix/routes'

export const routes = route(packageContext?.appBasePath ?? '', {
	home: '/',
	notes: form('notes'),
	health: '/healthz',
})
```

`tsconfig.json` — the host maps root `compilerOptions.jsx` / `jsxImportSource`
onto the esbuild bundle (no graph sniff). The editor reads the same file.

```json
{
	"compilerOptions": {
		"jsx": "react-jsx",
		"jsxImportSource": "remix/component",
		"allowImportingTsExtensions": true,
		"module": "esnext",
		"moduleResolution": "bundler",
		"target": "es2022",
		"strict": true,
		"noEmit": true
	}
}
```

`app/router.ts` — `kody.app.entry`. Default-export a fetch handler. The host
strips the mount, so remount the Request before `router.fetch` when the route
contract includes `appBasePath`. Do not default-export the router object:
`router.fetch` takes `(input, init?)`, and the Worker `env` is not
`RequestInit`.

```ts
import { packageContext } from 'kody:runtime'
import { createRouter } from 'remix/router'
import { formData } from 'remix/middleware/form-data'
import { requestId } from './middleware/request-id.ts'
import { routes } from './routes.ts'
import home from './controllers/home.tsx'
import notes from './controllers/notes.tsx'

const router = createRouter({ middleware: [requestId(), formData()] })

router.map(routes.home, home)
router.map(routes.notes, notes)
router.get(routes.health, () => Response.json({ ok: true }))

function remountRequest(request: Request) {
	const appBasePath = String(packageContext?.appBasePath ?? '').replace(
		/\/+$/,
		'',
	)
	if (!appBasePath) return request
	const url = new URL(request.url)
	url.pathname = url.pathname === '/' ? appBasePath : appBasePath + url.pathname
	return new Request(url, request)
}

export default {
	fetch(request: Request) {
		return router.fetch(remountRequest(request))
	},
}
```

`app/middleware/request-id.ts` — middleware sets typed context the usual Remix
way.

```ts
import { createContextKey, type Middleware } from 'remix/router'

export const RequestId = createContextKey<string>()

export function requestId(): Middleware {
	return async (context, next) => {
		context.set(RequestId, crypto.randomUUID())
		const response = await next()
		response.headers.set('x-request-id', context.get(RequestId) ?? '')
		return response
	}
}
```

`app/data/notes.ts` — durable data through `KodyRuntime`. `get(KodyRuntime)` is
the `kody:runtime` module for the current request; nothing installs it, it is
the key's default value.

```ts
import { KodyRuntime } from 'kody:runtime'
import type { RequestContext } from 'remix/router'

export type Note = { id: string; text: string }

export async function listNotes(context: RequestContext): Promise<Array<Note>> {
	const stored = await context.get(KodyRuntime).packageStorage().get('notes')
	return Array.isArray(stored) ? (stored as Array<Note>) : []
}

export async function addNote(context: RequestContext, text: string) {
	const storage = context.get(KodyRuntime).packageStorage()
	const notes = await listNotes(context)
	await storage.set('notes', [...notes, { id: crypto.randomUUID(), text }])
}
```

`app/controllers/notes.tsx` — a `form()` route: GET renders, POST validates with
`remix/data-schema`, persists, and redirects inside the mount. JSX needs no
pragma: the bundle compiles against `remix/component`. `context.get(FormData)`
uses the **global `FormData` constructor** as the context key — that is the key
the `formData()` middleware stores the parsed body under.
`remix/middleware/form-data` exports only `formData` and `FormDataParseError`;
an `import { FormData } from 'remix/middleware/form-data'` has no matching
export and fails publish.

```tsx
/** @jsxImportSource remix/component */
import type { Controller } from 'remix/router'
import * as s from 'remix/data-schema'
import * as f from 'remix/data-schema/form-data'
import { redirect } from 'remix/response/redirect'
import { addNote, listNotes } from '../data/notes.ts'
import { routes } from '../routes.ts'
import { render } from '../ui/render.tsx'

const noteSchema = f.object({ text: f.field(s.string()) })

export default {
	actions: {
		async index(context) {
			const notes = await listNotes(context)
			return render(
				context,
				<main>
					<ul>
						{notes.map((note) => (
							<li key={note.id}>{note.text}</li>
						))}
					</ul>
					<form method="post" action={routes.notes.action.href()}>
						<input name="text" />
						<button type="submit">Add</button>
					</form>
				</main>,
			)
		},
		async action(context) {
			const parsed = s.parseSafe(noteSchema, context.get(FormData))
			if (!parsed.success || parsed.value.text.trim() === '') {
				return render(context, <p>A note needs some text.</p>, { status: 400 })
			}
			await addNote(context, parsed.value.text.trim())
			return redirect(routes.notes.index.href(), 303)
		},
	},
} satisfies Controller<typeof routes.notes>
```

`app/controllers/home.tsx` — a page with a hydrated island. `packageContext`
comes from the same key.

```tsx
/** @jsxImportSource remix/component */
import type { BuildAction } from 'remix/router'
import { KodyRuntime } from 'kody:runtime'
import { listNotes } from '../data/notes.ts'
import { routes } from '../routes.ts'
import { Counter } from '../ui/counter.tsx'
import { render } from '../ui/render.tsx'

export default {
	async handler(context) {
		const { packageContext } = context.get(KodyRuntime)
		const notes = await listNotes(context)
		return render(
			context,
			<main>
				<h1>Notes at {packageContext?.appBasePath}</h1>
				<Counter initialCount={notes.length} label="Notes" />
				<a href={routes.notes.index.href()}>Add a note</a>
			</main>,
		)
	},
} satisfies BuildAction<'ANY', typeof routes.home>
```

`app/ui/render.tsx` — SSR through `remix/component/server`. The document renders
the platform module URL from `packageContext.clientModuleUrl`; no
`resolveClientEntry` is needed (see [Hydration](#hydration)).

```tsx
/** @jsxImportSource remix/component */
import type { RequestContext } from 'remix/router'
import { KodyRuntime } from 'kody:runtime'
import type { Handle, RemixNode } from 'remix/component'
import { renderToStream } from 'remix/component/server'
import { createHtmlResponse } from 'remix/response/html'

function Document(
	handle: Handle<{
		appBasePath: string
		assetBasePath: string
		clientModuleUrl: string | null
		children?: RemixNode
	}>,
) {
	return () => (
		<html lang="en" data-app-base={handle.props.appBasePath}>
			<head>
				<meta charset="utf-8" />
				<link
					rel="stylesheet"
					href={`${handle.props.assetBasePath}/styles.css`}
				/>
			</head>
			<body>
				{handle.props.children}
				{handle.props.clientModuleUrl ? (
					<script type="module" src={handle.props.clientModuleUrl}></script>
				) : null}
			</body>
		</html>
	)
}

export function render(
	context: RequestContext,
	children: RemixNode,
	init?: ResponseInit,
) {
	const { packageContext } = context.get(KodyRuntime)
	const stream = renderToStream(
		<Document
			appBasePath={packageContext?.appBasePath ?? ''}
			assetBasePath={packageContext?.assetBasePath ?? ''}
			clientModuleUrl={packageContext?.clientModuleUrl ?? null}
		>
			{children}
		</Document>,
		{ frameSrc: context.url.href },
	)
	return createHtmlResponse(stream, init)
}
```

`app/ui/counter.tsx` — a `clientEntry` island, shared by the server render and
the browser bundle. Use a **named** function and an explicit id
(`kody:app#Counter`): workerd leaves `import.meta.url` empty, and the host does
not pin it or keep export names.

```tsx
/** @jsxImportSource remix/component */
import { clientEntry, on, type Handle } from 'remix/component'

export const Counter = clientEntry(
	'kody:app#Counter',
	function Counter(handle: Handle<{ initialCount: number; label: string }>) {
		let count = handle.props.initialCount
		return () => (
			<button
				type="button"
				mix={on('click', () => {
					count += 1
					handle.update()
				})}
			>
				{handle.props.label}: {count}
			</button>
		)
	},
)
```

`app/assets/entry.ts` — `kody.app.client`. One browser module, so `loadModule`
resolves islands by export name from a registry instead of importing a URL.

```ts
import { run } from 'remix/component'
import { Counter } from '../ui/counter.tsx'

const clientEntries: Record<string, unknown> = { Counter }

const app = run({
	async loadModule(_moduleUrl, exportName) {
		const component = clientEntries[exportName]
		if (typeof component !== 'function') {
			throw new Error(`Unknown client entry "${exportName}"`)
		}
		return component
	},
})

void app.ready().then(() => {
	document.documentElement.dataset.hydrated = 'true'
})
```

`public/styles.css` — served as-is under `<appBasePath>/_assets/styles.css`.

Save with `packageSave`, open the hosted URL, add a note, and confirm the
counter increments after hydration (`<html data-hydrated="true">`). See
[how the Remix recipe works](#how-the-remix-recipe-works) for routing and
hydration.

## Realtime

### Realtime access ends with the visit

Kody
[rechecks the visit behind a member's socket](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts).
After a `1008` close with reason `session-expired`, `signed-out` or
`access-revoked`, wait until the visitor has access again before reconnecting.
Reopen an embedded app from Kody to start a new visit. If the
[access check](../contributing/security.md#member-realtime-re-authorization)
fails (`1011`, `access-check-failed`), retry with backoff.

### Realtime from package runs

Use `runtime.realtime.broadcast()` to notify open app tabs after a saved-package
run changes data. This example targets the `records` topic; see how to
[subscribe from the browser](#connect-a-browser-socket) and
[choose a runtime](#realtime-runtimes-and-permissions).

```ts
import runtime from 'kody:runtime'

await runtime.realtime.broadcast({
	topic: 'records',
	data: { type: 'records-changed' },
})
```

Omit `topic` to broadcast without
[filtering sockets by topic](../../packages/worker/src/package-runtime/realtime-session.ts).

The same helper supports `broadcast({ data, topic?, facet? })`,
`emit(sessionId, data)`, `listSessions({ topic?, facet? })`, and
`disconnect(sessionId, { code?, reason? })`. There is no package ID argument.

### Realtime runtimes and permissions

Use a hosted saved-package export, declared job, subscription or webhook
handler, or the local Workers runtime in `kody dev`. On
[execution contexts](./execution-contexts.md#what-changes-on-a-machine), jobs,
handlers, and workflow-invoked exports send through Kody cloud.

The
[hosted runtime binds the helper to the saved package's app](../../packages/worker/src/mcp/package-app-realtime.mcp-e2e.test.ts).
The
[host requires a declared app and authorizes each operation](../../packages/worker/src/package-runtime/package-run-realtime.ts):
`app:read` for listing and `app:execute` for sending or disconnecting. The
[run's profile and credential scopes still apply](../../packages/worker/src/package-runtime/realtime-session.workers.test.ts).

For machine runs, see the
[realtime binding checks](../use/execution-contexts.md#realtime-from-automations).
If verification fails on an execution context, pin the automation with
`execution: { context: "cloud" }`.

### Realtime hooks and topics

For member sockets on `/ws` (facet `main`) and `/ws/{facet}`, the app entry's
`handleRealtimeEvent` export or `onRealtimeEvent` method handles socket events.
Both receive `(payload, env, ctx)`. Kody looks for a facet class first, then the
named function, then a method on the default export (or module if there is no
default). Use a facet to select a handler or group at connection time, and
topics for subscriptions a socket can add or remove without reconnecting.

Every payload includes `facet`, `visitor`, `session`, `userId`, `packageId`,
`kodyId`, and `baseUrl`. The session is
`{ id, facet, topics, connectedAt, lastSeenAt, anonymous, visitor }`. `topics`
is an array of strings, the timestamps are ISO strings, and `anonymous` is a
boolean. `visitor` is `{ userId, username, role, profile? }` or `null` if not
signed in. `role` is `null` for signed-in visitors outside the owning org;
`profile`, if present, is `{ id, name }` or `null`.

The payload's `event` identifies the additional field:

- `'connect'`:
  `request: { url: string, method: string, headers: Record<string, string> }`
  describes the upgrade request.
- `'message'`:
  `message: { kind: 'text' | 'binary', text: string | null, json: unknown }`.
  Binary frames are decoded as UTF-8 (`text` is `null` if decoding fails), and
  `json` is `null` if parsing fails. Kody answers `kody:ping` with `kody:pong`
  without calling the hook.
- `'disconnect'`: `close: { code: number, reason: string, wasClean: boolean }`.
  [Delivery is best effort](#cleaning-up-after-a-socket-closes).

Return an array of actions, `{ actions: [...] }`, or nothing. Kody applies the
actions in order:

- `{ type: 'subscribe', topic }` or `{ type: 'unsubscribe', topic }` adds or
  removes that topic on the current socket. New sockets start with no topics.
- `{ type: 'send', data, coalesceKey? }` sends to the current socket;
  `{ type: 'emit', sessionId, data, coalesceKey? }` sends to a socket by ID.
- `{ type: 'broadcast', data, topic?, facet?, coalesceKey? }` sends to sockets
  matching the supplied filters, like `runtime.realtime.broadcast()`.
- `{ type: 'close', code?, reason? }` closes the current socket (defaults to
  `1000`, `'closed'`).

Set `coalesceKey` to a string for disposable state, such as a player's latest
position. Under backpressure, Kody keeps only the latest pending update per
receiving socket and key. Use distinct keys for independent streams, such as
different players. Leave the key unset for events that should not be replaced.
Kody bounds the outbound buffer for all sends: if a socket is buffered past 256
KiB, the next send attempt closes it with code `1008` and reason
`slow-consumer`.

In `kody.app.entry`, handle the
[browser's subscription message](#connect-a-browser-socket) and subscribe the
socket to the topic used by the [broadcast above](#realtime-from-package-runs):

```ts
export function handleRealtimeEvent(payload: {
	event: 'connect' | 'message' | 'disconnect'
	message?: { text: string | null }
}) {
	if (
		payload.event === 'message' &&
		payload.message?.text === 'watch-records'
	) {
		return [{ type: 'subscribe', topic: 'records' }]
	}
}
```

### Cleaning up after a socket closes

Kody
[removes the session and its topic subscriptions](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts)
before calling `disconnect`. For an app open inside Kody, the
[hook is skipped](../../packages/worker/src/package-runtime/realtime-session.ts)
if the visit ended, expired or can't be verified. Kody doesn't replay it later.

If your app tracks who's online, store one record per `payload.session.id` so
closing one tab leaves other tabs alone. Delete that record on `disconnect`. To
cover missed events, let the record expire unless the app sends regular messages
to renew it. Kody handles `kody:ping` without calling your hook. You can also
use a [package job](#realtime-from-package-runs) to compare your records with
the `session_id` values in `(await runtime.realtime.listSessions()).sessions`.

### Connect a browser socket

Open a WebSocket at the page origin plus `packageContext.appBasePath` and `/ws`
(or `/ws/{facet}`). Send a message when the socket opens if the
[app's hook](#realtime-hooks-and-topics) expects one to subscribe:

```ts
const appBasePath = document.documentElement.dataset.appBase ?? ''
const socketUrl = new URL(`${appBasePath}/ws`, location.origin)
socketUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
const socket = new WebSocket(socketUrl)
socket.addEventListener('open', () => socket.send('watch-records'))
socket.addEventListener('message', () => refreshRecords())
```

Each delivered broadcast, `send`, or `emit` is one text frame. Objects arrive as
JSON, and strings arrive unchanged. Send an opening message from your connect
hook if the browser needs one. Reconnect after a close when the page still needs
the socket. For access errors, see
[Realtime access ends with the visit](#realtime-access-ends-with-the-visit).

### Anonymous realtime

By default only owning-org members get `/ws` and `/ws/{facet}`; others get `403`
"Realtime features of this app are only available to members of the organization
that owns it." An internet-visible app can open sockets to them:

```json
{
	"kody": {
		"app": {
			"entry": "src/app.ts",
			"realtime": { "anonymous": "receive" }
		}
	}
}
```

- `"receive"`: broadcasts and `emit`s only; no app hooks run, facet comes from
  the URL. Inbound frames close with `1008` except text `kody:ping` (answered
  `kody:pong` without waking the app). For tallies and presence pushed from HTTP
  handlers (a vote POST then `realtime.broadcast`).
- `"two-way"`: visitor sockets run the same
  [realtime hooks](#realtime-hooks-and-topics) as member sockets.

Rules:

- Off by default; ignored unless the app is internet-visible.
- Part of the approved capability set: any change needs owner approval.
- Serves only the owner-approved public commit (ADR 0069), else `403`. Open
  public sockets close with `1012` when the app stops serving that commit.
- `listSessions()` includes `visitor` and `anonymous`.
- Runs with anonymous HTTP's publisher authority, billed to the owning org (ADR
  0095); one `realtime_session` usage event per closed socket, no extra credits.

Caps on public sockets (members are not capped):

| Cap                                                | Limit                         |
| -------------------------------------------------- | ----------------------------- |
| Open public sockets per app                        | 2,000 (`429`)                 |
| Open sockets per client IP per app                 | 20 (`429`)                    |
| Connects per client IP per app                     | 30 a minute (`429`)           |
| Session length                                     | 24 hours (closed with `1001`) |
| Inbound frame (two-way)                            | 64 KiB (closed with `1009`)   |
| Inbound messages per socket (two-way)              | 10/s, bursts of 20 (`1008`)   |
| `emit` / broadcast payload to a public socket      | 64 KiB (skipped)              |
| Broadcasts reaching public sockets (soft, per app) | about 20/s (skipped)          |

A skipped `emit` returns `{ delivered: false, reason: 'payload_too_large' }`; a
broadcast counts skipped public sockets in `limitedCount`. Client IPs are hashed
with the package id.

## How the Remix recipe works

### Kody in the request context

`KodyRuntime` is a frozen `{ defaultValue }`; `context.get(KodyRuntime)` returns
the `kody:runtime` module for the request
(`{ kody, packageStorage, packageSecrets, packageContext, createAuthenticatedFetch, workflows, events, packages, email }`
plus extras such as `realtime`), the same object as
`import runtime from 'kody:runtime'`. Modules from another saved package get
their own stamped key, so their `packageStorage()` is the declaring package's.

### Mount and URLs

The recipe remounts in `app/router.ts` so `context.url` matches the address bar
and `routes.x.href()` is mount-prefixed. A contract without the prefix, or a
missing remount, 404s every hosted path. `hostedUrl`, `appBasePath` and
`assetBasePath` never end with a slash; the mount root serves with or without
one. Reading `appBasePath` at module scope is safe: each mount gets its own
isolate, first evaluated inside a request.

### Hydration

`clientEntry('kody:app#Name', function Name…)` is the island id. workerd leaves
`import.meta.url` empty and the host does not set `keepNames`, so Remix emits
`{ moduleUrl: "kody:app", exportName: "Name" }` and `run({ loadModule })` looks
`Name` up in the browser registry.

- Islands are **named functions** with the name in the id.
- Every island is in the browser registry, shared through a module that imports
  neither `kody:runtime` nor DOM-only packages at module scope.
- The document renders `<script type="module" src={clientModuleUrl}>`
  (fingerprinted per publish).
- Islands get serializable props; pass URLs (`routes.api.href()`) as props.
- **Server-only modules stay out of the island graph.** Anything importing
  `app/routes.ts` (layouts, `app/ui/render.tsx`, controllers, `app/data/*`) is
  fine for SSR but must not be reachable from `app/assets/entry.ts`. Publish
  fails with
  `imports server-only modules that cannot run in the browser (<file>: "kody:runtime")`.
  Keep islands in `app/ui/` importing only `remix/component` and other islands.
- `<Frame>` and `handle.frame.reload()` work with the default resolver and
  mount-prefixed sources.

### Default export

`kody.app.entry` default-exports a fetch handler (function, `{ fetch }` or named
`fetch`) that receives the mount-stripped path. Publish rejects
`kody.app.runtime`; old snapshots with it serve without it. JSX uses esbuild
defaults unless root `tsconfig.json` sets `compilerOptions.jsx` /
`jsxImportSource`. A handler that only borrows `remix/headers` or
`remix/html-template` needs neither.

### Host contract

The platform supplies no framework
([decision 0057](../contributing/decisions/0057-no-framework-platform-affordance.md)).
Declare frameworks in `dependencies`; unresolved bare imports fail publish, and
bundling refuses `node_modules/` paths absent from the snapshot. The host
provides mount-stripped URLs, `kody:runtime` / `KodyRuntime`, optional
`kody.app.client` / `kody.app.assets`, `packageStorage()` (no D1 driver), and
framework-agnostic JSX mapping from `tsconfig.json`. Subpaths needing Node, a
filesystem, TCP or a dev server fail without a Workers-safe build. For editor
types: `npm i remix@3.0.0` and the recipe `tsconfig.json`; `kody:runtime` types
come from the generated declaration.

### Conventions that keep agents out of trouble

- Read Kody through `get(KodyRuntime)` in controllers, actions and middleware;
  the only module-scope read is `appBasePath` in `app/routes.ts`.
- Every URL (links, `redirect()`, `<form action>`, `<Frame src>`, fetch) comes
  from `routes.x.href()`; literals like `/about` leave the mount.
- Set `jsxImportSource` in `tsconfig.json` and the per-file pragma. No React.
- Hydration misses mean the id, function name or registry key drifted.

## Remix troubleshooting

| Symptom                                                                                      | Fix                                                                                                                          |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Every hosted path returns `Not Found: /<name>/…`                                             | Build the contract with `route(packageContext?.appBasePath ?? '', …)` and remount before `router.fetch`.                     |
| Link or redirect lands on the host root (`/about` 404)                                       | Add the route; use `routes.about.href()`.                                                                                    |
| `Unknown client entry "Counter2"`                                                            | Island name drifted from the registry key; keep named functions or put `#Counter` in the id.                                 |
| `clientEntry() requires either an export name in the entry ID …`                             | Anonymous island or `import.meta.url` id; use `clientEntry('kody:app#Counter', function Counter…)`.                          |
| Server-rendered island never hydrates, no error                                              | Render the `clientModuleUrl` script and set `kody.app.client` (else `null`); check `#rmx-data` for `"moduleUrl":"kody:app"`. |
| `No matching export in "…/middleware/form-data.js" for import "FormData"`                    | Use the global: `context.get(FormData)`.                                                                                     |
| `imports server-only modules that cannot run in the browser (app/routes.ts: "kody:runtime")` | Keep the named module server-side; pass hrefs as props.                                                                      |
| `unresolved bare package imports … "remix/assets"`                                           | Declare `remix` in `dependencies`; serve files from `kody.app.assets`.                                                       |
| `Failed to resolve module specifier "remix/component"`                                       | Remove `client.externals` / import-map entries for `remix/component` or `@remix-run/ui`; declare `remix`.                    |
| JSX compiled to `React.createElement`                                                        | Add `"jsxImportSource": "remix/component"` to `tsconfig.json` or the pragma.                                                 |

## Service worker and PWA files

`public/sw.js`, `public/manifest.webmanifest` and icons are static files in
`kody.app.assets`, served under `<assetBasePath>/…` with
`Service-Worker-Allowed: <appBasePath>/` on JavaScript. The catalog mark is
separate ([Package icon](./package-authoring.md#package-icon)). Register next to
`run()`:

```ts
// app/assets/entry.ts, after run()
const { appBase } = document.documentElement.dataset
if (appBase && 'serviceWorker' in navigator) {
	void navigator.serviceWorker.register(`${appBase}/_assets/sw.js`, {
		scope: `${appBase}/`,
	})
}
```

`sw.js` finds the current module through `<assetBasePath>/__version.json`
([Service worker precache](#service-worker-precache)); `data-app-base` and the
version endpoint are the same for router apps and fetch handlers.

## Hosted previews and share links

From a checkout of a saved package app, run `kody preview create <package-id>`
to seal the current working tree and get a hosted preview. The default target
uses your mocks. A preview created with `--target prod` requires
[owner approval for that revision](../../packages/worker/src/package-previews/prod-review.ts)
before it can run. Neither target shares storage or realtime with the live app.

Add `/-/mcp-app-preview` to the preview URL to render the app through the
[MCP app shell](./mcp-apps.md), the same one an MCP host downloads. Add
`?app=<id>` to mount a `type: "mcp"` app's client, and `&data=<json>` to give it
data. The
[preview host rejects tool calls](../../packages/worker/src/mcp/app-shell/preview-host.ts#L60-L62).
Without `app`, the shell frames the package's `default` server app.

Run `kody preview status <preview-id>` to get the artifact digest, then run
`kody preview share <preview-id> create <artifact-digest>` to make an anonymous
link. Copy the URL when you create it. It is not returned by
`kody preview share <preview-id> list`, which lists share IDs and expiry times.
By default a link lasts one day or until the preview expires, whichever comes
first. Updating or deleting the preview invalidates its old links. To revoke one
link without deleting the preview, run
`kody preview share <preview-id> revoke <share-id>`.

Anyone with the link can open the app's public HTTP surface without signing in.
The
[anonymous preview test](../../packages/worker/src/package-previews/origin.workers.test.ts)
covers browser cookies and authorization being stripped, an empty visitor
identity, blocked credentialed fetches, and WebSocket upgrades returning 404 on
a `prod` share. Treat the URL as a private link and revoke it if it reaches
someone you did not intend to share it with.

On the package page, open **Previews** to see expiry times, create or revoke
links, promote a reviewed revision, or delete a preview. From the CLI, run
`kody preview promote <preview-id> <artifact-digest>` to promote that exact
revision. Promotion runs the normal publish checks and refuses if Git `main`
moved or an internet-visible app needs a new serving approval. Use the normal
publish workflow if serving approval is required. If you see **Finishing
publish**, retry the same promotion; it resumes the saved commit rather than
building or publishing another revision.

## Scaffolder contract

`create-package-app` (the `@kentcdodds/package-app-kit` scaffolder) emits the
Remix recipe layout:

```text
package.json            entry ./app/router.ts, client ./app/assets/entry.ts, assets ./public
tsconfig.json           jsx react-jsx, jsxImportSource remix/component
app/routes.ts           route(packageContext?.appBasePath ?? '', …)
app/router.ts           createRouter + remount wrapper, default export { fetch }
app/controllers/        one file or folder per route area
app/middleware/         request-lifecycle context keys
app/data/               packageStorage() access through get(KodyRuntime)
app/ui/render.tsx       Document + renderToStream
app/ui/*.tsx            islands (clientEntry, named functions)
app/assets/entry.ts     run({ loadModule }) + service-worker registration
public/                 styles, sw.js, manifest, icons
src/index.ts            package export (unchanged)
```

- A kit **demo** may emit a plain fetch handler; neither sets a runtime field.
- Put `remix` (and `@remix-run/ui`) in `dependencies`, never in
  `client.externals` or an import map.
- Kits may rely on `data-app-base` on `<html>` and `__version.json`;
  `data-client-module` is optional.
- Toasts and confirms are prop-fed islands; update checks poll `__version.json`
  for `publishedCommit`; icons live in `public/icons/` linked as
  `${assetBasePath}/icons/…`; nav and layout stay server-only.

## Fetch handlers

`kody.app.entry` default-exports a function or `{ fetch(request, env, ctx) }`,
gets the mount-stripped path and builds its own URLs. The entry runs with
`nodejs_compat`: `node:*` and bare builtins stay external. CommonJS `require()`
of a builtin fails at request time ("Dynamic require of … is not supported");
import a dependency's Workers/edge entry instead (`react-dom/server.edge`, not
`react-dom/server`).

## Asset URLs

Build every asset URL, link, redirect, share URL and OAuth callback from
`packageContext` (see [Mount and URLs](#mount-and-urls) for Remix):

```ts
import { packageContext } from 'kody:runtime'

function appUrl(path: string) {
	if (!packageContext?.hostedUrl) {
		throw new Error('This module must run as a package app.')
	}
	const relative = path.replace(/^\/+/, '')
	const mount = packageContext.appBasePath.endsWith('/')
		? packageContext.appBasePath
		: `${packageContext.appBasePath}/`
	return new URL(`${mount}${relative}`, packageContext.hostedUrl)
}

const sprite = appUrl('assets/sprite.png')
const callback = appUrl('oauth/callback')
```

`appBasePath` is empty on the app's own host and custom hostnames, and
`/<package-name>` only on the old shared `{username}.kody.run` address. Check
`hostedUrl` to tell whether the package has an app; empty `appBasePath` is a
valid mount. Values follow renames and forks. Give `new URL` a trailing-slash
origin. Platform-served files live under `packageContext.assetBasePath`.

A handler can proxy its own assets, for example a prerendered site that answers
`/blog/` with `fetch(new URL(assetBasePath + '/blog/index.html', request.url))`.
A plain `GET` or `HEAD` of a decodable path under the app's own
`<assetBasePath>/…` on the same origin can be served inside Kody. The
[in-process path](../../packages/worker/src/app/package-app-origin.workers.test.ts)
uses the visitor-facing handler's access checks and
[skips the outbound fetch charge and the public network hop](../../packages/worker/src/package-runtime/package-app-self-fetch.node.test.ts).
Requests with gateway credential instructions fall back to outbound fetch, as do
requests that the in-process handler cannot answer or answers with a 3xx.

## Browser client and static assets

Declare a browser entry and Kody compiles it on publish, so the repo holds
TypeScript, not checked-in `.js`. A Remix recipe's `client` is its `run()`
entry; the example below is a script-only page.

### Minimal fetch recipe

`package.json`:

```json
{
	"name": "@you/counter",
	"exports": { ".": "./src/index.ts" },
	"kody": {
		"id": "counter",
		"description": "Counter with a platform-built browser client",
		"app": {
			"entry": "./src/app.ts",
			"client": "./src/client/index.ts",
			"assets": "./public"
		}
	}
}
```

`src/app.ts` renders runtime config as `<html>` data attributes: `data-app-base`
(mount), `data-client-module` (fingerprinted module URL), `data-pak-config`
(JSON for the client):

```ts
import { packageContext } from 'kody:runtime'

export default {
	async fetch() {
		const { appBasePath, assetBasePath, clientModuleUrl } = packageContext ?? {}
		const pakConfig = JSON.stringify({ theme: 'dark' })
		return new Response(
			`<!doctype html>
<html lang="en"
	data-app-base="${appBasePath}"
	data-client-module="${clientModuleUrl}"
	data-pak-config='${pakConfig}'>
<head>
	<meta charset="utf-8" />
	<link rel="stylesheet" href="${assetBasePath}/styles.css" />
</head>
<body>
	<button id="inc" type="button">Clicked 0 times</button>
	<script type="module" src="${clientModuleUrl}"></script>
</body>
</html>`,
			{ headers: { 'content-type': 'text/html; charset=utf-8' } },
		)
	},
}
```

`src/client/index.ts` (relative imports are inlined):

```ts
const config = JSON.parse(document.documentElement.dataset.pakConfig ?? '{}')
let count = 0
const button = document.querySelector<HTMLButtonElement>('#inc')!
button.addEventListener('click', () => {
	count += 1
	button.textContent = `Clicked ${count} time${count === 1 ? '' : 's'}`
})
console.log('theme', config.theme)
```

`public/styles.css` is served as-is. Other browser packages: add them to
`dependencies` to inline, or use the object `client` form with an
[import map](#import-maps-and-externals).

### Two graphs, not one

`kody.app.entry` (isolate; `kody:` imports become runtime proxies) and
`kody.app.client` (browser) are separate graphs. Publish fails when the Worker
graph imports the client entry or both fields name the same file. Shared helpers
are fine if free of `kody:` and DOM APIs. The sides talk over fetch or realtime.
Browser-only packages stay out of the Worker bundle unless it imports them;
declare [externals](#import-maps-and-externals) to keep them out of the client
bundle too.

### What each field does

- `entry`: the server fetch handler ([Default export](#default-export)).
- `client`: one `.ts`, `.tsx`, `.js` or `.jsx` file bundled for the browser
  (ESM, `es2022`, relative imports and npm dependencies inlined), served at
  `<appBasePath>/_assets/client.<hash>.js` with
  `Cache-Control: private, max-age=31536000, immutable`. Never hardcode the
  name. Object form: `{ "entry": "./src/client/index.ts", "externals": [...] }`.
- `assets`: a directory served as-is at `<appBasePath>/_assets/<path>` with an
  extension content type and commit-scoped `ETag`; string form uses
  `Cache-Control: private, max-age=300`, and
  `{ "directory": "./public", "immutable": ["assets"] }` marks hashed
  subdirectories ([caching](#static-asset-caching-and-rollbacks)). No compile.
  Publish rejects root files named `__version.json` or, with `client`,
  `client.<16-char-hash>.js`.
- `desktop`: optional [desktop install settings](#install-as-a-desktop-app).

### Install as a desktop app

**Install** on the package page opens the app in its own window with a local
launcher (confirm in Kody, or download it first). Optional `kody.app.desktop`:

- `name`: a display name up to 100 characters, such as `"Trash Game"`. Without
  one, Kody uses the listing's display name or the linked web app manifest's
  `name` (then `short_name`). While the web manifest is unavailable, Kody uses a
  readable version of the package slug.
- `icon`: a served path such as `/icons/icon-512.png`, tried before the package
  icon.
- `window`: optional `width`, `height`, `minWidth`, `minHeight`, `resizable`,
  and `titleBarStyle`. Widths must be integers from 320 to 2400, and heights
  from 240 to 1600. Defaults are 1100 × 760 with a 360 × 280 minimum, resizable,
  with a standard title bar. On macOS, use `default`, `hidden`, or
  `hiddenInset`. Windows and Linux always use the standard title bar. Kody
  remembers window bounds and fits them to the current display.
- `backgroundColor`: a six-digit hex color such as `"#120a24"` shown behind the
  page. The default is white.
- `menu`: up to 20 entries in a **Package** menu while the app is focused. Use
  `{ "label": "Scores", "path": "/scores" }` to navigate inside the app,
  `{ "type": "separator" }` to group items, or `{ "role": "copy" }` for a
  built-in action. Roles are `undo`, `redo`, `cut`, `copy`, `paste`,
  `selectAll`, `reload`, and `togglefullscreen`. The
  [desktop settings parser](../../packages/desktop/package-app-settings.cjs)
  accepts only those roles, separators, and in-app paths.
- `menuBar`: `{ "path": "/menubar", "tooltip": "Weather now" }`. The
  [desktop installer](https://github.com/kody-hq/kody/blob/main/packages/desktop/package-app-windows.cjs)
  asks for permission and adds the popover unless the app set its own item with
  `menuBar.set`. Size it with
  `<meta name="kody-menubar-size" content="360x480">`.

### Stable `packageContext` fields

Kits can depend on these:

- `clientModuleUrl`: absolute URL of the current client module, or `null`
  without `client`.
- `assetBasePath`: `<appBasePath>/_assets` (`${assetBasePath}/styles.css`).
- `cookiePrefix`: derived from the saved package id, so it survives renames and
  differs for a new package reusing a name. `kody dev` uses a placeholder id, so
  local cookies are separate.

The platform answers `/_assets/*` before the handler. An older client hash
returns 404, so always render the URL from `packageContext`.

### Cookies and bringing your own login

Prefix every cookie the app sets with `packageContext.cookiePrefix` (including
`__Host-${cookiePrefix}session` and `__Secure-` forms). Kody forwards only those
and drops unprefixed `Set-Cookie` names such as `session`. To find dropped
cookies, check `kody dev` warnings, the `kody app check` report, or the hosted
run's Activity logs. Shared-host apps share an origin, so mark session cookies
`HttpOnly`, use `Secure`, and set an appropriate `SameSite` value.

Kody appends HttpOnly to cookies it identifies as auth or session: after
removing `__Host-` / `__Secure-` and the prefix, names with segments such as
`session`, `sid`, `auth`, `token`, `jwt`, `login`, `remember`, `refresh`,
`access`, plus `connect.sid` and `next-auth.*` (not `csrf` / `xsrf`). Other
cookies without HttpOnly are left alone and listed in the owner's dashboard.
Exempt a cookie page scripts must read with exact, case-sensitive names (without
the prefix):

```json
{
	"kody": {
		"app": {
			"entry": "./src/app.ts",
			"cookies": {
				"clientReadable": ["theme-session"]
			}
		}
	}
}
```

Your own login, OAuth and tokens are fine. Check
`hasScope(request, 'need:<key>')` before `credential.visitor('<key>')`,
otherwise use your stored token or prompt. Email consent grants visibility, not
sending. `Authorization`, `Proxy-Authorization` and `X-Kody-*` are never
forwarded.

`appBasePath`, `assetBasePath`, `hostedUrl` and `clientModuleUrl` never end with
a slash; against a base that does (service worker scope, `new URL('x', base)`),
drop the leading slash.

### Who pays for visits

Every hosted app request and realtime handler uses
[CPU time](./credits-and-usage.md#what-counts). Activity shows performance
samples. The monthly meter uses the runtime measurement for each invocation.

[ADR 0095](../contributing/decisions/0095-cross-org-package-app-visits-bill-the-visitor-org.md):

| Visitor                                                    | Metered work (request CPU, storage reads, fetch, capability calls, email) | Unique worker-days (the app's Dynamic Worker day) |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| Member of the owning org (any role)                        | Owning org                                                                | Owning org                                        |
| Someone outside the org with a grant, on an internal app   | **Their own personal org**                                                | Owning org                                        |
| Anyone on an internet-visible app (anonymous or signed in) | Owning org                                                                | Owning org                                        |

- If the visitor's personal org cannot be found, the owning org pays.
- The visiting org's usage page lists the app as shared by its owner; its usage
  breaker refuses only that visitor when out of credits.
- The publisher's Visitors table shows the top 500 visitors by worker days, CPU
  time or rows read, marking "their org pays".
- Storage capacity and realtime handlers stay with the publisher.
- The billed org rides per request; visitors share one warm worker per commit.
- There is no platform per-visitor limit. App hosts skip Browser Integrity
  Check, so default User-Agent scripts can call internet-visible apps; limit
  them with `kody.appRateLimit`.

### App-owned limits and spend

`kody.appRateLimit`, `kody.appSpendGet` and `kody.appPublisherGet` are
`kody:runtime` host functions: no capability entry needed, scoped to the app's
own package even when an import calls them, absent from `search`.

`kody.appRateLimit({ key, limit, windowSeconds })` is an atomic fixed window per
saved package (1 to 1,000,000 requests, 1 to 86,400 seconds, key up to 256
characters, stored hashed). Returns `allowed`, `remaining`, `resetAt` (ISO-8601)
and `retryAfterSeconds`. Each (key, window length) pair is its own Durable
Object counter placed near its first caller. The counter leases each runtime
isolate a share of the remaining requests (one sixteenth, at least one), so most
checks make no remote call. A window never exceeds its limit, but requests
leased to an idle isolate can make a check deny slightly early, and `remaining`
is an estimate while leases are outstanding. Low limits check the counter every
time. A request stamped just before a window boundary that reaches the counter
after the next window started counts against the newer window.

For latency-sensitive, best-effort throttling, pass `edge: true` with a
supported profile: 7, 20, or 500 requests per 60 seconds. Cloudflare enforces
these limits per location, with no Durable Object call. Do not use this mode for
strict quotas. On the edge path, `remaining` is always `0` because Cloudflare
doesn't expose the count; `resetAt` and any `retryAfterSeconds` estimate a full
window, not the actual reset. Unsupported profiles or runtimes without the
binding use the Durable Object counter, which does not count requests handled by
the edge binding. Switching between paths can allow additional requests within
the same window.

```ts
const result = await kody.appRateLimit({
	key: 'daily-export',
	limit: 40,
	windowSeconds: 60,
})
if (!result.allowed) {
	return new Response('Try again later', {
		status: 429,
		headers: { 'Retry-After': String(result.retryAfterSeconds) },
	})
}
```

`kody.appSpendGet({})` returns the owning org's current UTC-month
[credit-cost estimate for this package](../../packages/worker/src/package-runtime/package-app-spend.node.test.ts):
total and daily costs for worker days, Durable Object rows read and hosted CPU
time, without visitor or IP data. It reads hourly attribution rollups and caches
the result for up to 60 seconds; use it as a delayed signal, not a live wallet
balance.

```ts
const monthlyCutoffMicroUsd = 2_000_000
const spend = await kody.appSpendGet({})
if (spend.creditsMicroUsd >= monthlyCutoffMicroUsd) {
	return new Response('This app reached its monthly spend cutoff', {
		status: 429,
	})
}
```

#### Detecting support

`GET ${assetBasePath}/__version.json` returns 200 on hosts that serve client
assets (with or without `client`) and 404 on older hosts. In the handler,
`clientModuleUrl === null` means supported but no `client`; `undefined` means
the host predates the feature.

### Browser-safe graph

Publish fails, naming the file, when the client graph imports `kody:runtime`,
`kody:@…`, `cloudflare:*`, `node:*` or `import './styles.css'` (link CSS from
assets). Full `https://` imports stay external.

### Import maps and externals

Bare imports inline from `dependencies`; unresolvable ones fail publish. To let
the page choose the source, list the package in `client.externals` **and** the
page's import map (keys identical). An external without a map entry is a browser
bare-specifier error. Recommended: ship the package's browser ESM build in
`assets` (same-origin, versioned with the publish).

```json
{
	"kody": {
		"app": {
			"entry": "./src/app.ts",
			"client": {
				"entry": "./src/client/index.ts",
				"externals": ["preact"]
			},
			"assets": "./public"
		}
	}
}
```

```ts
// src/app.ts: import map in <head>, before the module script
const importMap = JSON.stringify({
	imports: {
		preact: `${assetBasePath}/vendor/preact.js`,
	},
})
// <script type="importmap">${importMap}</script>
// <script type="module" src="${clientModuleUrl}"></script>
```

Copy the build to `public/vendor/preact.js`. Externals are bare specifiers only
(no relative paths, URLs or `kody:` / `cloudflare:` / `node:`) and cover
subpaths; map them with a prefix entry
(`"preact/": "${assetBasePath}/vendor/preact/"`). A CDN URL also works as a
target. The "unresolved bare package imports" error names the specifier and both
fixes.

### Service worker precache

`clientModuleUrl` is immutable, so a service worker can precache it. Never
hardcode the hash; read it from `<html data-client-module>` or
`GET <assetBasePath>/__version.json` (never cached,
`Cache-Control: private, no-cache`):

```json
{
	"clientModuleUrl": "https://you.kody.run/counter/_assets/client.83T6UIqNQEvueSq_.js",
	"assetBasePath": "/counter/_assets",
	"publishedCommit": "0f3c…"
}
```

Register with scope `` `${appBasePath}/` ``, matching the
`Service-Worker-Allowed: <appBasePath>/` header on `/_assets/` JavaScript.
Anything else throws `SecurityError`; the trailing slash keeps `/app` from
claiming `/app-secret`.

```ts
// in the page (src/client/index.ts)
const { appBase } = document.documentElement.dataset
navigator.serviceWorker.register(`${appBase}/_assets/sw.js`, {
	scope: `${appBase}/`,
})
```

```js
// public/sw.js: read the current module URL on install.
self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const version = await (
				await fetch(new URL('_assets/__version.json', self.registration.scope))
			).json()
			const cache = await caches.open(`app-${version.publishedCommit}`)
			if (version.clientModuleUrl) await cache.add(version.clientModuleUrl)
		})(),
	)
})
```

The bare mount URL (`hostedUrl`, where the handoff lands) is outside the `/app/`
scope, so link to slash-terminated paths. Precache other assets by
`publishedCommit` and drop old caches on activate.

### Troubleshooting

| Symptom                                                   | Meaning or fix                                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 404 on `<assetBasePath>/__version.json`                   | Host does not serve client assets yet (`clientModuleUrl` is `undefined`).                                       |
| `clientModuleUrl` is `null` but `__version.json` is 200   | The published manifest has no `client`.                                                                         |
| 404 on `<assetBasePath>/client.<hash>.js`                 | Hash from an older publish; re-read it from `packageContext`.                                                   |
| Publish: "unresolved bare package imports"                | Add to `dependencies`, or to `client.externals` plus the import map.                                            |
| Browser: "Failed to resolve module specifier"             | Import map is missing an `externals` key.                                                                       |
| Publish: "imports the browser client entry"               | Worker graph reaches `kody.app.client`; move shared code to a helper.                                           |
| `appFetch` HTTP 500 `"Package app could not be prepared"` | Host setup failed before package code (manifest, build, assets); retry with `synthetic: true` and read `cause`. |

Checked-in browser `.js` served by the handler with an explicit `Content-Type`
is also valid.

## Generated assets

Point `kody.app.assets` at the generated directory, for example
`{"directory":"./dist","immutable":["assets"]}`. Use an immutable prefix only
when filenames change with the bytes. Keep source art and generators wherever
you build. See
[publishing generated assets](./publish-large-packages.md#app-assets-outside-git)
for migration, retries and rollback. Local development reads the directory
directly. Hosted apps use the same `packageContext.assetBasePath`.

## Static asset caching and rollbacks

### Cache headers and edge caching

`assets.immutable` lists directory prefixes (not globs) whose filenames change
with their bytes, such as Vite's `assets/`. Kody does not detect hashes. Those
files get a one-year immutable header, public only for anonymous requests to an
internet-visible app serving its publicly approved commit
([app server](../../packages/worker/src/package-runtime/package-app-serve.ts)),
private otherwise. The
[edge cache](../../packages/worker/src/package-runtime/package-app-immutable-asset-cache.ts)
stores full anonymous GETs for the serving commit and bypasses range and
conditional requests. Other files keep the five-minute private cache.

### Serving history and rollbacks

A file missing from the serving commit under an immutable prefix is looked up in
up to five previously served commits, newest first (public visitors only see
commits served while internet-visible; history is not backfilled). The candidate
must have opted the path in and kept its bytes; otherwise `404` with `no-store`,
never restored from Git. On a rollback republish, the rolled-back commit's files
win and later chunks stay reachable within the window. Ordinary assets never
look back.

## WebAssembly

Packages in every org can import WebAssembly. The Worker graph (entry, exports,
jobs) imports a package `.wasm` file as a compiled `WebAssembly.Module`:

```ts
import engine from './engine.wasm'

const { exports } = new WebAssembly.Instance(engine, {})
```

Types:
`declare module '*.wasm' { const module: WebAssembly.Module; export default module }`.

- Repo files stay under 10 MiB; bigger or third-party binaries go in
  [`kody.wasm`](https://kody.codes/docs/package-authoring#kody.wasm-external-webassembly).
- Publish refuses non-Wasm bytes, shared memory, dynamic `import()` of `.wasm`,
  and modules over 16 MiB (32 MiB per package). No WASI or runtime
  `WebAssembly.compile`. Ad hoc `execute` cannot import `.wasm`; import a
  published package that does.
- `kody dev`, `kody dev check` and `execute` bundle `.wasm` with the same checks
  ([Local CLI execute](./local-execute.md)). Old CLIs get
  `Update @kodycodes/cli and try again.`
- Checks print size, SHA-256, source, imports, exports and provenance per
  binary. Review shows `Binary changed (<old hash> to <new hash>)`, which needs
  approval like code.
- Admins can
  [block a hash](../../packages/worker/src/mcp/capabilities/admin/admin-package-wasm-denylist.node.test.ts):
  publish and checks fail, and within about a minute loads fail with
  `Package Wasm module <sha256> is blocked.` (apps show an error page).

The browser client imports Wasm as a URL:

```ts
import engineUrl from './engine.wasm?url'

const { instance } = await WebAssembly.instantiateStreaming(
	fetch(engineUrl),
	{},
)
```

Types: `declare module '*.wasm?url' { const url: string; export default url }`.
It is served at `<assetBasePath>/wasm/<sha256>.wasm` as `application/wasm` with
`Cache-Control: private, max-age=31536000, immutable` and the SHA-256 ETag
(`no-store` under `kody dev`). A plain client `.wasm` import is an error naming
`?url`. Same checks and caps; checks note browser binaries over 2 MiB. A CSP
`script-src` needs `'wasm-unsafe-eval'`.

## Same-origin proxy

Stream third-party bytes (WASM, media, vendor scripts) through an app route so
the browser stays same-origin:

```ts
export default {
	async fetch(request: Request) {
		const path = new URL(request.url).pathname
		if (path === '/vendor/engine.wasm') {
			const upstream = await fetch('https://cdn.example.com/engine.wasm')
			return new Response(upstream.body, {
				status: upstream.status,
				headers: {
					'content-type':
						upstream.headers.get('content-type') ?? 'application/wasm',
				},
			})
		}
		return new Response('ok')
	},
}
```

The client fetches `appUrl('vendor/engine.wasm')`.

## Lean forks

Keep modest raw assets in the repo and serve heavy payloads from a CDN or the
[same-origin proxy](#same-origin-proxy). Forks copy default-branch HEAD, so a
smaller tree forks faster and within isolate limits. A fork that runs out of
memory or CPU says the listing was unchanged: lean the tree and retry.

## Compiled clients

For third-party engines (WASM plus JS glue), match the shipped glue's startup
contract. Emscripten-style glue takes `Module.arguments`, `run()`, and
`wasmBinary` or `instantiateWasm`:

```js
const Module = {
	arguments: ['--fullscreen'],
	wasmBinary: engineBytes,
}

document.querySelector('#engine-script').addEventListener('load', () => {
	Module.run?.()
})
```

Load one-shot engine scripts once per page; recover from a failed boot with a
full reload.

## Fork failures

Read the `communityFork` error text first, then run logs on
[Activity](../use/activity.md) (`runs` domain):

- "too large to finish forking": [lean the source](#lean-forks), retry
- `docs` or check failures: add README / AGENTS.md or fix the check, publish
- secret or host approval: send the approval URL, then smoke-test

## Listing verification

After `communityPublish` (or `changes.visibility: "public"`), `communityGet` the
listing and confirm:

| Field           | Confirm                                                            |
| --------------- | ------------------------------------------------------------------ |
| `license`       | The license string you meant to show                               |
| `pinned_commit` | The commit you just published                                      |
| `description`   | Short tagline (`kody.description`)                                 |
| `tags`          | Search keywords                                                    |
| `category`      | `integrations`, `examples`, `productivity`, `apps`, or `utilities` |
| `name`          | Scoped package name (`@username/leaf`)                             |
| `public_url`    | `/@username/{package-name}` (share this URL with people)           |
| `version`       | `package.json#version` when you set one                            |

Hygiene first:
[Package authoring](./package-authoring.md#personal-details-hygiene-before-going-public).
