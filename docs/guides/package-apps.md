---
id: package_apps
title: Package apps
summary:
  Give a package a hosted Worker app on `*.kody.run`. Covers the fetch-handler
  contract, mount-stripped URLs, `packageContext` / `kody:runtime`, the
  platform-built browser client (`kody.app.client`) and static assets directory
  (`kody.app.assets`), session handoff, optional CLI local testing with `kody
  dev` when available, MCP-only validate via `repoRunChecks`, smoke tests with
  appFetch, a Remix recipe (Example A), the same-origin proxy, lean forks,
  compiled clients, and listing verification.
category: platform
---

# Package apps

Making a new app? Start with [Making a great app](./making-great-apps.md)
(`guide:making_great_apps`) and fork a recommended starter.

Use this doc when authoring or debugging a package **app**, a community fork of
an app, or a hosted-app load. For automatic 404 pages, head tags, and request
limits, see [Platform defaults](#platform-defaults).

Package shape, README / AGENTS.md, Intent, and export JSDoc stay in
[Package authoring](./package-authoring.md) (`guide:package_authoring`). Proving
the integration first stays in
[Integration bootstrap](./integration-bootstrap.md)
(`guide:integration_bootstrap`).

A package app is a hosted **Worker entry**. `kody.app.entry` default-exports a
fetch handler (a function, `{ fetch }`, or a named `fetch` export). Anything
esbuild can bundle that answers `fetch` is a valid app. The host strips the app
mount before forwarding, so every entry sees `/notes` for
`/<package-name>/notes` (`/packages/<package-name>/notes` reaches the same
handler). Optional `kody.app.client` and `kody.app.assets` add a browser module
and static files under `/_assets`. `kody:runtime` exposes `packageContext`,
`packageStorage()`, and the rest of the run. Remix is [Example A](#remix-recipe)
— a recipe with its own boilerplate, not a host mode.

Open a heading with `search({ entity: "guide:package_apps#remix-recipe" })` (or
another slug below) when you need one recipe.

To serve an app on a domain you own (for example `apps.example.com`), see
[Custom domains](./package-app-custom-domains.md)
(`guide:package_app_custom_domains`).

To give a hosted app its own window and launcher, see
[Install as a desktop app](#install-as-a-desktop-app).

## Browse apps in the workspace

Open **Apps** in the workspace sidebar (`/@<slug>/-/apps`) to browse hosted apps
in that org. Search, visibility, and sort apply to packages you can read; icon,
card, and list views keep their URL. Packages without `kody.app.entry` appear
only on **Repositories**. Opening an app uses the same
[session handoff](#session-handoff) as **Open app**.

> [!WATCH] https://www.youtube.com/watch?v=WjogtbCssZc Watch: Build a Software
> Pipeline: Help your agent help you

Also watch:
[Kody Video: hold to record, tap Go to share](https://www.youtube.com/watch?v=RbApj1C067w).

## After an integration smoke test

Once `integration_bootstrap` proves the integration works — or integration and
secret state are already clear enough to verify quickly — go straight to the
app. Do not spelunk the local repo first unless you specifically need repo
conventions, shared helpers, or an existing package to extend.

1. Discover integration and secret state with `search`. Read full integration
   metadata only when you need exact names, hosts, or the API base URL.
2. Verify the required connection exists. For OAuth, confirm the integration
   name, required hosts, and API base URL match the app you are about to build
   (tokens live on the connection). For secret-backed auth, confirm the secret
   names and allowed hosts match.
3. Run one cheap authenticated smoke test in `execute` — a small read-only
   request such as `GET /me`, `GET /viewer`, or `GET /v1/me`.
4. If it passes, build the app as a saved package with `package.json#kody.app`
   (start from a [fetch handler](#fetch-handlers); use the
   [Remix recipe](#remix-recipe) when you want Remix). Keep human `README.md`
   (including `## Intent`) and agent `AGENTS.md` aligned with the person's goal.
   Keep provider API calls and durable coordination in package-owned backend
   modules.
5. Before the first publish: when the CLI is available, prove the app locally
   with [Local testing with `kody dev`](#local-testing-with-kody-dev)
   (`kody dev` / `kody dev fetch`; mock then `--target prod`). MCP-only hosts
   run `repoRunChecks` instead — they cannot drive unpublished local apps.
6. Save with `packageSave` (or push through the git lane), reopen the hosted
   package URL, and iterate there instead of pasting large inline HTML blobs
   back into model context.

### Default app shape

The host contract is the same for every app:

- **entry** — `kody.app.entry`, a Worker fetch handler. The host strips the
  mount (`/<package-name>/notes` → `/notes`)
- **browser entry** — optional `kody.app.client`; the platform bundles it for
  the browser on publish (see
  [Browser client and static assets](#browser-client-and-static-assets))
- **static assets** — optional `kody.app.assets` directory, served as-is
- **exports** — reusable modules and callable default exports declared in
  `package.json#exports`
- **durable data** — `packageStorage()` for the shared package bucket
  (`storage_id: package:<packageId>`, id URI-encoded, in `storageQuery` and
  `storageExport`). When every storage use in the app entry graph is
  `readOnlyPackageStorage()`, the approval asks for read only (`package:read`)
  and the app cannot write. Jobs, webhooks, and exports on the same package keep
  read and write through `packageStorage()`. See
  [Read-only package storage](../use/packages.md#read-only-package-storage)
- **internal backend modules / Durable Objects / facets** — app-internal
  realtime and coordination details (integration lookups, provider calls,
  validation, mutations), not the persistence mechanism

A one-file fetch handler is a complete app (see
[Fetch handlers](#fetch-handlers)). Framework folder layouts belong in a recipe;
[Remix](#remix-recipe) is Example A.

## Publishes held for approval

If a publish returns `held_for_approval`, its commit is built but not live. Open
the returned `approval_url` to review the hold. See
[Held publishes](../use/packages.md#held-publishes) for the result fields and
approval workflow.

## Session handoff

Production-hosted apps open at `https://{package-name}--{username}.kody.run/…`
(`username` is the org handle: personal username or team slug), or on a verified
app-level custom domain. Profile packages use the owner's bare host, as
described below. The shared-host addresses
`https://{username}.kody.run/<package-name>/…` and `/packages/<package-name>/…`
also resolve to the app until the
[path-mount cutover](../contributing/environment-variables.md#hosted-package-app-origin).
Pairs without a valid per-app host label keep the shared-host address.
`https://kody.codes/@{username}/packages/…` is not the hosted origin: visitors
who may run the app hand off to it; everyone else stays on the package page (or
a same-origin landing).

### Profile package: own your whole host

A package named after its owner, `@{username}/{username}` (like a GitHub
`username/username` repository), is a profile package. Once it is published with
an app, that app is served at the root of `https://{username}.kody.run/` and
owns every path on that host (except Kody's reserved `/-/` paths, the same
sign-in and health paths every app host has). Kody serves nothing else there: no
other app of yours is mounted under it, and no path is redirected or rewritten,
so `/newsletter/unsubscribe` reaches your profile app as
`/newsletter/unsubscribe`.

It is a normal app: same build, sign-in, limits and `packageContext`
(`appBasePath` is `""`). Use it when an address under
`https://{username}.kody.run/` must keep answering in place, for example a
one-click unsubscribe link in mail you already sent or a webhook URL registered
with another service. Delete the package, or remove its app, and the host goes
back to its default behavior.

**Open app** is one control. For someone who may run the app it goes to
`/@{username}/packages/<name>/open` on kody.codes, which mints a short-lived
handoff token and redirects to the hosted origin (`*.kody.run` or a verified
custom domain). Bare `/@{username}/packages/<name>` also hands off when the
visitor may run the app. Approved internet-visible apps can also be opened at
the hosted origin without a session. Prefer the OAuth helper below for in-app
Sign in / Sign out. A direct visit to `*.kody.run` or a custom domain does not
see the kody.codes session cookie.

Visitors with shared access from outside the owning organization confirm **Run
as me** before the app first runs on their Kody account. **Not now** ends the
visit before the app receives the request. Kody remembers approval per app and
account. Visitors can remove an approval in **Account > Connected apps** to be
asked again on their next visit.

## Auth with Kody (OAuth)

Watch:
[Kody package access: from just you to the whole internet](https://www.youtube.com/watch?v=1P5AcX_BJSw).

Hosted packages need no client registration: the package identity (`owner/leaf`)
is the client. Consent and sign-in stay on kody.codes; authorization codes +
PKCE land a per-app host-only `__Host-kody_pkg_session_<hash>` cookie on the app
origin (`*.kody.run` or a verified custom domain). Shared hosts keep one cookie
per package leaf so logout of one app does not sign the visitor out of siblings.
Redirect URIs are limited to `/-/auth/callback` on those origins
(`/_kody/auth/callback` is also accepted). **Open app** uses the `/open` handoff
path.

Near-zero-config helper:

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

For a private app that requires the visitor to sign in, set `mode: 'required'`
and publish the package with private visibility:

```ts
const auth = createPackageAppAuth({
	mode: 'required',
	hostedUrl: packageContext?.hostedUrl,
})
```

`mode: 'required'` is the sign-in gate, not the private-app permission check.
The owner and people with `app:execute` in the owning org can open the private
app; an Owner can grant a specific person Use on that app (`inviteCreate` with
`kind: "grant"` and `resource_type: "app"`). Anonymous visitors who open the
package-app host directly see a session-required page that links back to Kody,
where they can sign in and open the app. This handoff avoids redirect loops
because the app's host-only session cookie is not shared with Kody. Signed-in
visitors without access see the no-access page. The same gate applies to app
pages, `/_assets`, and realtime (internet-visible apps can open realtime to
everyone; see [Anonymous realtime](#anonymous-realtime)).

Platform routes on every package-app host (host root, not under `/{leaf}`):

| Path                                       | Role                               |
| ------------------------------------------ | ---------------------------------- |
| `GET /-/auth/login?app={leaf}&return_to=…` | Start PKCE; redirect to kody.codes |
| `GET /-/auth/callback`                     | Exchange code; set per-app session |
| `GET\|POST /-/auth/logout?app={leaf}`      | Clear that app's session only      |
| `GET /-/auth/me?app={leaf}`                | Current user JSON                  |

`/_kody/auth/*` paths are also accepted on the same hosts.

### Visitors on limited browsers

Sign-in works on browsers that cannot run Kody's page JavaScript (for example an
e-reader on Chromium 80, or JavaScript turned off). Nothing changes for the app;
keep sending visitors to `/-/auth/login`.

- **Email and password:** the Kody sign-in, two-factor, and consent pages are
  plain HTML forms. The human check still needs a little JavaScript (a small
  classic script draws it on old engines), so visitors with JavaScript fully off
  use Sign in on another device. Passkeys and social sign-in still need
  JavaScript.
- **Plain pages for old engines:** e-reader browsers (Kindle, Silk) and engines
  older than Kody's app bundle get the sign-in, two-factor, and consent pages
  without the app bundle (`?plain=1`), so a half-working page never gets in the
  way.
- **Sign in on another device:** the sign-in and two-factor pages offer this
  whenever they resume an app, from your `/-/auth/login` link or from the app's
  Kody **Open app** link (`/@{user}/packages/{name}/open`). Kody pages that are
  not an app do not offer it, and no message points to it there. The limited
  browser shows a short code, a QR code, and the `/device` URL. The visitor
  opens it on a phone or computer where they are signed in to Kody, checks the
  code and the browser shown, and allows the app on the usual consent screen.
  The limited browser checks back every few seconds and continues to the app on
  its own. Codes expire after 10 minutes and work once.

Either way the visitor ends up with the same per-app session cookie as a normal
sign-in, and consent works the same (Connected people, revoke).

### Who is visiting, from server code

The platform checks the visitor's session before your app code runs, then
removes Kody's session and ticket cookies from the request it forwards. `Cookie`
contains only cookies whose names start with the app's
`packageContext.cookiePrefix` (including the `__Host-` and `__Secure-`
variants). `Authorization`, `Proxy-Authorization`, and `X-Kody-*` headers are
always removed. App server code never sees the Kody session cookie, so a
server-side `fetch` to `/-/auth/me` from app code always returns 401.
`/-/auth/me` is for the browser, which sends the cookie itself.

On the server, ask the platform instead. `kody.metaGetCurrentUser({})` from
`kody:runtime` answers for the visitor of the current request:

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
			// Rethrow anything else.
			const message = error instanceof Error ? error.message : ''
			if (!message.includes('Authenticated MCP user is required')) throw error
		}
		return Response.json({ signedIn: visitor !== null, visitor })
	},
}
```

- `user_id` and `username` identify the visitor and are verified by the
  platform. Use `user_id` as the stable key for per-visitor data.
- `role` is the visitor's role in the owning org, `null` for anyone who is not a
  member.
- `org.slug` is the org that owns the app, not the visitor's org.
- In a visit, "current user" is the visitor. `display_name` is the visitor's
  own. `email` is the visitor's own address when they shared it (the `email`
  consent scope through the OAuth helper above) or when the app belongs to their
  own personal org; otherwise it is `""`. It is never the publisher's.
- To read who publishes the app, call `kody.appPublisherGet({})` instead (see
  [Who the app runs as](#who-the-app-runs-as)).
- A signed-in visitor who cannot run the app (no `app:execute` in the owning
  org, for example someone who only used Sign in with Kody on an
  internet-visible app) gets `user_id` and `username` too, while their Sign in
  with Kody grant for the app is live. Identity is all they get: the request is
  otherwise served exactly like an anonymous visitor, so storage, credentials,
  and capabilities that need permission fail closed. The exception is an
  executor credential need while the `package-credential-suppliers` flag is on:
  it uses the credential the visitor picked for it on consent
  ([visitor needs](#who-the-app-runs-as)). Visitor usage is still attributed to
  their stable user id, without granting them app access. To give a specific
  person real access, grant them Use on the app (`inviteCreate` with
  `kind: "grant"`, `resource_type: "app"`).
- A visitor who is not signed in has no identity, so the call throws
  "Authenticated MCP user is required". Treat that as signed out.

The same verified identity is on the request your fetch handler receives, in the
`X-Kody-Visitor` header: JSON with `userId`, `username`, and `role` (the
visitor's role in the owning org, `null` for anyone who is not a member). The
platform strips any inbound `X-Kody-*` header before setting it, so it cannot be
forged, and it is absent for anonymous visitors. Visitors of one app share one
worker isolate per commit per mount; identity and authority travel per request
(the visitor header plus a short-lived host-signed visit ticket on every bridge
and gateway call; a warm isolate does not reuse another visitor's ticket), never
inside the cached worker. An anonymous visitor's ticket names nobody; it only
ties that request's `credential()` clients to the request. The OAuth helper's
`getUser`, `requireUser`, and `resolveUser` read the visitor header in server
code; `/-/auth/me` stays the browser's way to ask (it adds avatar and consented
email).

Responses to a request that names a visitor are forced `private` so no shared
cache can mix visitors.

Default claims: user id, name, avatar, and access level for the app. Email only
when requested and consented. Consent is skipped for apps the user (or their
org) already owns/can execute, except when requesting `email` without a prior
email grant. A lapsed or unbound custom domain stops being an allowed redirect
target. Outstanding access tickets (90s) still gate edge authorization after
sign-in.

### Who the app runs as

Ordinary capability calls use a hidden profile derived from the app's last
publisher. They need a declaration or
[published-version allowance](#capability-allowances-for-published-versions), a
profile grant, and the publisher's live access. Visitor identity and consented
visitor needs bypass publisher authority
([dispatch](../../packages/worker/src/package-runtime/package-app.ts)). A
missing or revoked profile, or an app with no recorded publisher, does not fall
back to a person. A literal `kody.mcp.<server>.<tool>(input)` call counts as the
declared `mcp:<server>:<tool>` name, so a private app gets its bound MCP
connection when it publishes; a server or tool name picked at run time makes the
scan uncertain, and so does an import of another package that does not resolve
or a computed `import()` in the app's own files (`kody dev check` counts each
kind apart). For an internet-visible app or an uncertain scan, new profile
grants are part of the capability approval for that publish. A denied call gives
Owners an `app-call-denied` waiting item: approve the app's access, or publish
it again as the person the app should act as. See the
[profile contract tests](../../packages/worker/src/package-runtime/package-app-profile.node.test.ts),
the
[runs-as contract tests](../../packages/worker/src/package-runtime/package-app-authority.node.test.ts),
and
[ADR 0104](../contributing/decisions/0104-package-apps-act-as-a-publisher-profile.md).

Nobody picks who an app acts as. To change it, publish the app again as the
person it should act as.

The owning org pays for the app, with the exceptions in
[Who pays for visits](#who-pays-for-visits). The acting person's authority backs
publisher credential calls. Executor needs use the visitor's connected
credentials when the app declares them. `packageGet` returns
`app_runs_as_warning` when app authority is unavailable.

From app server code, `kody.appPublisherGet({})` returns that person:
`{ user_id, username, email, display_name, org: { slug }, source }`, where
`source` is always `"publisher"`. Fields are snake_case, like
`metaGetCurrentUser`. It needs no `kody.app.capabilities` entry, and it throws
the same runs-as error as other calls when the app has no one to run as. Use it
when the app wants the publisher (for example a "contact the owner" link); use
`kody.metaGetCurrentUser({})` for the visitor.

To check whether the visitor is the person the app runs as, compare user ids:

```ts
const me = await kody.metaGetCurrentUser({})
const publisher = await kody.appPublisherGet({})
const isPublisher = me.user_id === publisher.user_id
```

The `X-Kody-Visitor` header's `userId` and the OAuth helper's user id are the
same value as `me.user_id`. The visitor's org role does not identify the person
the app runs as.

- The
  [runs-as resolver](../../packages/worker/src/package-runtime/package-app-authority.ts)
  checks for a live account and an org role, with a five-second cache.
  `packageGet` (`app_runs_as_warning`) and Waiting flag unavailable authority.
- A reconciled Git publish uses the recorded pusher or the runs-as resolver's
  write-token attribution. A publish with no known person clears the recorded
  publisher.
- The declared-capability check covers calls from the app and the packages it
  imports. At run time an app may call what it listed in `kody.app.capabilities`
  plus what those imported packages declared when the app was bundled. Bundles
  published before dependencies recorded declarations still use only the app's
  list, so list those imported names in `kody.app.capabilities` until you
  republish. Publish and `kody dev check` warn about declaration gaps without
  blocking on them. The check asks apps to list imported needs in
  `kody.app.capabilities` when it scans the static import closure
  ([declaration check](../../packages/worker/src/repo/capability-declaration-check.ts)).

```json
{
	"kody": {
		"app": {
			"entry": "src/index.ts",
			"capabilities": ["metaMemorySearch"],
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

For example, `@example/app` imports `kody:@example/helper/save-token`, and that
helper export calls `kody.secretList(...)` and `kody.secretSet(...)`. Those
calls run while `@example/app` runs, so `@example/app` must list both, even
though its own code never calls them:

```json
{
	"name": "@example/app",
	"kody": {
		"dependencies": { "@example/helper": "*" },
		"app": {
			"entry": "src/index.ts",
			"capabilities": ["secretList", "secretSet"]
		}
	}
}
```

If `@example/helper` does not declare them, or the app's bundle was built before
dependencies recorded declarations, the call fails with
`PackageAppCapabilityNotDeclaredError`, which names the capability to add and,
when known, the app (package name and version) and the imported package that
made the call. Add it to the importing app's `kody.app.capabilities` and
republish the app. For `credential.named`, declare the credential in
`kody.credentials` and open it with `credential(key)` instead.

MCP server tools are declared one tool at a time as `mcp:<server>:<tool>`:
`kody.mcp.home.court_get_status(input)` (or `kody.mcp['home'].court_get_status`)
needs `"mcp:home:court_get_status"` in `kody.app.capabilities` (or in
`kody.capabilities` for a package the app imports). `<server>` is the connected
server's name (lowercase letters, digits and `-`) and `<tool>` is the tool name
Kody shows for it (letters, digits and `_`, as in `search` results). There is no
`mcp:<server>:*` wildcard: a server can add tools at any time, and a wildcard
would hand each new tool the runs-as person's authority without a new publish.

`createAuthenticatedFetch(name)` reads the integration's non-secret config
through an internal host helper. That helper is not a capability, so it needs no
`kody.app.capabilities` entry.

### Capability allowances for published versions

Some published app versions call capabilities their `kody.app.capabilities` does
not list. So those apps keep working unchanged, Kody records an allowance for
each one: the exact capability names that published version was seen calling,
pinned to that version's published commit. Under an allowance the call runs as
the runs-as person, the same as a declared capability. An allowance is data (the
`package_app_capability_allowances` table), not a general loosening: other
capabilities still need a declaration, and other apps get nothing.

The allowance does not carry over. A new publish has a new commit, so its calls
need the declarations. Before that happens Kody says exactly what to add:

- The package page shows people who can publish a **Declare these capabilities
  before your next publish** callout with the names and a `package.json`
  snippet.
- Publish and `kody dev check` (`repoRunChecks`, `packageCheck`) add a
  `capabilities` warning that starts "Action needed before this publish" and
  lists each name still missing from `kody.app.capabilities`.

Add the listed names to `kody.app.capabilities` and the warning goes away.

`kody.app.visitorNeeds` is how an app works on a signed-in visitor's own data.
Each key is its own Sign in with Kody consent scope, `need:<key>`, and the
consent screen shows the `description`. A need names exactly one of a
`kody.credentials` key or a capability (run it with
`kody.visitorNeed({ need: 'calendar', args })`). Capability calls run as the
visitor and need a live grant that covers the scope, read on every call.
Credential needs use the supplier declared in `kody.credentials`, so an executor
need does not also need a `kody.app.visitorNeeds` entry. Executor needs resolve
only the credential mapping on that visitor's live grant, while publisher needs
are not available through `credential.visitor()` or `kody.visitorNeed()`.
Neither path falls back to the runs-as person. Revoking the app on **Account >
Connected apps** takes effect on the next call.

### See who signed in to your app

People with Manage on a package with an app see a **Connected people** tab on
the package page. It lists everyone with a live Sign in with Kody grant for the
app, most recently used first: their name and username (linked when their
profile is public), when they first connected, when they last used the app (to
the minute), and what they approved, in the consent screen's words. Deleted
accounts are left out. The consent screen tells visitors the owner can see this.
Owners never see a visitor's credentials.

**Sign out** (click again to confirm) ends one person's grant, the same as when
they revoke it on **Account > Connected apps**: their next call to the app is
signed out and they must approve again. Their own credentials stay in their
account. Owner sign-outs are audit logged.

Agents use `packageAppConnectedPeopleList` and `packageAppConnectedPersonRevoke`
(Open API: `GET /v1/packages/{package_id}/connected-people` and
`DELETE /v1/packages/{package_id}/connected-people/{grant_id}`).

Executor credential needs use `need:<key>` scopes and are required by default.
An optional executor need declares `required: false`. The visitor chooses a
usable credential for each approved need during consent; the credential value
stays host-side. See
[Credentials](./credentials.md#choose-who-supplies-a-package-credential) for
supplier and mapping rules.

When the `package-credential-suppliers` flag is on, published closures store
supplier metadata. Republish after enabling the flag so served apps see
`supplier` and `required`. In app code, check the grant before opening a visitor
credential, and handle the unbound case without trying the publisher's
credential:

```ts
import { credential, hasScope } from 'kody:runtime'

if (hasScope(request, 'need:calendar')) {
	const calendar = await credential.visitor('calendar')
	// Use the visitor's credential for this request.
}
```

`credential.visitor(key)` resolves only the credential selected for that need in
the visitor's live grant. It does not fall back to publisher credentials,
visitor defaults, org mappings, or automatic matching. A missing mapping is
reported as `credential_unbound`. Keep publisher-supplied needs on
`credential(key)`.

A bridge call that fails as the runs-as person for an authority reason (a
capability missing from `kody.app.capabilities`, an unavailable capability, an
unavailable runs-as person, a permission or credential refusal) fails. There is
no visitor retry. Only a `capability_not_declared` failure is fixed in the
manifest: add the capability to `kody.app.capabilities`, or for
`credential.named` declare the credential in `kody.credentials` and use
`credential(key)`. An unavailable runs-as person or a permission or credential
refusal needs the runs-as person's access or credentials fixed instead. An
unavailable capability (`PackageAppCapabilityUnavailableError`) is not an access
problem: the capability is not available on this server. A thrown
`PackageAppCapabilityNotDeclaredError` (the "not listed in
`kody.app.capabilities`" error) also logs a `package_app_authority_rejection`
event, recorded per app in `package_app_authority_rejections`. The
[0017 scan](../contributing/package-codemod-catalog.md#0017-detect-package-app-visitor-authority)
lists published apps that still call undeclared capabilities or read email
without consent.

`appFetch` exercises the fetch handler without that browser session. Use it for
handler smoke tests after publish. When the host can run the CLI, prefer
[Local testing with `kody dev`](#local-testing-with-kody-dev) while the package
is still unpublished. MCP-only agents (no shell) validate with `repoRunChecks`,
publish, then smoke with
[`appFetch` and `synthetic: true`](#smoke-with-appfetch). Use the handed-off or
OAuth URL for cookies, layout, redirects, and websocket facets.

## Local testing with `kody dev`

**When Node ≥22.19 and `@kodycodes/cli` are available**, start here for
unpublished apps. From the package directory the CLI serves `kody.app.entry` on
localhost via workerd with hot reload, at the root of its own `*.localhost`
origin like the hosted app; `packageContext.hostedUrl` is that local origin.
Bundling reuses the same esbuild path as publish. If the agent cannot run a
local CLI, skip this section and use `repoRunChecks` + post-publish `appFetch`
instead.

```bash
cd ./my-package
npx @kodycodes/cli@latest dev                  # default --target mock
npx @kodycodes/cli@latest dev fetch /health    # agent-friendly probe
npx @kodycodes/cli@latest dev --target prod    # local app, real Kody
```

`--target mock` (the default) runs a real Kody on your machine. On the first
`kody dev`, the CLI installs `@kodycodes/dev-runtime` (the same version as the
CLI) into the Kody cache. It holds the hosted origin, platform, runtime, jobs
and highlight workers, and `kody dev` starts them under local wrangler with
local D1, Durable Objects, KV, R2, queues, workflows and worker loaders. Each
rebuild syncs the working tree to that local Kody over loopback Git, so the 5
MiB JSON request limit for `POST /v1/packages` does not apply to local dev. App
requests run through the same package app runtime as hosted Kody; static assets
are served from disk. Mapped local deps (`.kody/deps.json` and
`package.json#kody.localDeps`, the same maps `kody execute --local` reads) that
the package imports, directly or through another mapped dep, are saved first,
each under the name it is mapped as. Editing a mapped dep re-saves it and the
packages that import it. Like hosted Kody, local Kody only saves packages in the
app's own scope, so a mapped dep from another scope (an `@danj` app mapping
`kody:@someone/shared`) stops the save before anything is saved, with a message
naming the dep and its mapped path. Fork the dep into the app's scope (for
example as `@danj/shared`), then import and map that copy. A package only
bundles files inside its own folder, so a mapped dep that imports a file outside
it (`import { greet } from '../../shared/greet.ts'`) also fails the save, naming
the dep and the import. Move or copy that file into the dep. Local Kody starts
with an empty org, so importing a package from the app's own scope that is not
mapped (an `@danj` app importing `kody:@danj/shared` with no map entry) fails
the save with a tip to map it in `.kody/deps.json` or
`package.json#kody.localDeps`. Nothing is proxied to hosted Kody, and nothing
you do locally touches your hosted account.

So under `kody dev` the hosted code runs for:

- `kody:runtime` and every package app bridge method: `packageStorage` (the real
  StorageRunner SQLite Durable Object, so `list({ prefix })`, `clear()`, `sql`
  and the row counts behave as hosted), `events`, `email`, `workflows`,
  `packages`, the `realtime` extra, `kody.appRateLimit`, `kody.appSpendGet` and
  `kody.appPublisherGet`.
- The capability registry. `kody.*` calls run the real handlers against local
  data, so plan limits, validation and manifest checks match hosted.
- Jobs, webhooks and subscriptions (see
  [Jobs, webhooks and events](#jobs-webhooks-and-events-under-kody-dev)).

Only the edges of the system are mocked, as listed in
[Boundary mocks in `kody dev`](#boundary-mocks-in-kody-dev). Local state (D1,
Durable Objects, the local account and its API token) lives under
`<kody cache>/dev-state/<hash of the package root>`, outside the package, and
survives restarts. To start over, pass `--reset-storage` to `kody dev` or
`kody execute --target mock` from the package directory: it deletes that
directory and the mock session store, prints one line naming both, and refuses
with `dev_state_in_use` while another process still uses the state.

`--target prod` and mock execute code outside package exports use a lighter
working-tree bridge instead. It runs the bundle in a local workerd and sends
`kody.*` calls to Kody (mock or prod) through the CapabilityProxy.
`--target prod` does **not** give the working tree hosted `packageStorage` or
`packageSecrets`, by design; see
[Won't do](#wont-do-storage-secrets-email-events-and-packages-on---target-prod).

| Command + target           | `packageStorage`                                                                                                   | `packageSecrets`                                                                         | Outbound network                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `kody dev` **mock**        | Real StorageRunner Durable Object, local state shared with mock execute package exports                            | Placeholders only, never a real secret                                                   | `.kody/mocks.ts` (fail closed), else public hosts |
| `kody dev` **prod**        | Throws ([won't do](#wont-do-storage-secrets-email-events-and-packages-on---target-prod))                           | Throws ([won't do](#wont-do-storage-secrets-email-events-and-packages-on---target-prod)) | Real network                                      |
| `execute --local` **mock** | Package exports use the same local StorageRunner store as `kody dev`; other entry code cannot access package state | Local Kody placeholders for package exports; otherwise throws (light bridge)             | `.kody/mocks.ts` (fail closed), else public hosts |
| `execute --local` **prod** | Throws ([won't do](#wont-do-storage-secrets-email-events-and-packages-on---target-prod))                           | Throws ([won't do](#wont-do-storage-secrets-email-events-and-packages-on---target-prod)) | Real network                                      |

To seed local package state, run
`kody execute --local --target mock --invoke <export>` from the package
directory, with the seed module declared in `package.json#exports`.
`--file <path>` also works when the file is a declared package export. Execute
attaches to a running `kody dev --target mock` for that package, whatever port
it was started on, or starts one-shot local Kody using the same persistent
dev-state store. That store is open in one process at a time: while a
`kody dev --target mock` is still starting, or another one-shot execute holds
it, execute fails with `dev_state_in_use` and names the process. The result ends
with `Ran on this machine, via running kody dev (pid <pid>).` or
`Ran on this machine, via a one-shot local Kody.`, and its `ranOn` is
`{ kind: "local", id: "local", name: "this machine", via }`. These runs have no
`usage` and never count toward your hosted execute allowance. Inline code and
non-export files cannot directly access local package state; put storage
operations in a package export and invoke it instead.

A one-shot run pays for starting and stopping local Kody on every call. The
first call also installs `@kodycodes/dev-runtime` into the Kody cache and
applies the first-run D1 migrations; later calls reuse both. On an 8-core Linux
machine a later one-shot call takes about 8 s: about 5 s to start the local
workers, about 3 s to sync the package and run the export, and well under a
second for CLI startup, migrations, the local login and shutdown. Slower or
busier machines take longer. Attaching to a running `kody dev --target mock`
skips the worker startup, so keep one running when you call exports repeatedly.

### Boundary mocks in `kody dev`

These are the only places `kody dev` swaps real code for a mock. CI fails if a
hosted binding is dropped from the local stack without an entry here.

- **Outbound fetch.** Package `fetch`, `createAuthenticatedFetch` and bound
  fetches go through the hosted fetch gateway, which hands the request to the
  CLI's `.kody/mocks.ts` gateway instead of the internet. With a mocks file,
  unmatched requests fail closed with `unmocked_request` and a paste-ready stub,
  and `--passthrough <host,...>` opts hosts into the real network. Without a
  mocks file, public hosts reach the real network (private hosts need
  `--allow-private-network`), so `kody dev` is not offline.
- **Third-party services that need a credential.** Mock them in
  `.kody/mocks.ts`. The mock never sees a real credential; see
  [Mock package secrets](#mock-package-secrets).
- **Email delivery.** See [Email outbox](#email-outbox).
- **Artifacts.** The local mock Cloudflare worker and a local git server hold
  package sources.
- **AI, Vectorize and Images.** Cloudflare only offers these remotely, so they
  are dropped from the local stack. Search uses the offline ranker that local
  Kody development uses.
- **Analytics, billing and error reporting.** Production-only vars (Stripe,
  Sentry, Fathom, backups) are never set locally.

### Mock package secrets

Under `kody dev`, `packageSecrets.get(alias)` returns a placeholder string that
names the alias, and `packageSecrets.has(alias)` returns `true`. The local
runtime never reads the secret store on this path, so it cannot return a real
secret, not even one with the local-read toggle on. When your code needs a
third-party response, mock that service in `.kody/mocks.ts` and assert on the
placeholder there. The trust rule for real secrets is unchanged for hosted runs.

### Email outbox

`kody.emailSend` and the `email` runtime export run the hosted email code,
including destination checks and limits, but delivery lands in a local outbox
instead of a mail provider. Read it at `GET /__kody/dev/outbox` on the
`kody dev` server. Messages to the local account's address
(`<username>@kody.localhost`) are verified by default.

### Jobs, webhooks and events under `kody dev`

`kody dev job <name>`, `kody dev webhook <name> --body file.json` and
`kody dev emit <topic> --body file.json` call the real local capabilities
(`jobRunNow`, `webhookSyntheticDispatch` and `packageSubscriptionDispatch`).
They attach to a running `kody dev` for the package, and start a one-shot local
Kody otherwise. Subscriptions are enabled locally on every save, and `emit`
validates the topic against the package manifest the same way hosted does.
Inbound email (`email.message.received`) is the exception: like hosted Kody, it
runs only for a sender you approve, so a save leaves it off and prints the local
approval link while the app keeps serving. Once you approve a sender there,
later saves keep that rule on.

Jobs do not run on their schedule by default, so a save never sets off a burst
of work. Pass `kody dev --run-jobs` to leave them on their real schedule in the
local jobs worker. `workflows.create` runs on the local workflows binding with
the hosted plan and concurrency limits.

### Realtime under `kody dev`

`/ws` and `/ws/{facet}` connect to the real realtime Durable Object, so the
`realtime` extra (`broadcast`, `emit`, `listSessions` and `disconnect`) behaves
as hosted. The local proxy signs requests in as the local account, which is a
member of the owning org. Send a request with `x-kody-dev-visitor: anonymous` to
make it as a visitor with no session instead; a private app answers it the way
hosted does. The [anonymous modes](#anonymous-realtime) need an internet-visible
app, and local Kody runs the same `packageUpdate`, security audit and owner
approval steps as hosted, against your local account.

### Simulations

Some hosted behavior depends on Cloudflare scheduling, so `kody dev` can only
approximate it. These are simulations, not exact timing.

- **Clock.** Hosted runs only advance `Date.now()` and `performance.now()`
  across I/O, so a CPU-only span reads 0 ms there; `kody dev` uses a real clock
  (see [Server-Timing phases](../use/execute.md#server-timing-phases)).
  `--clock <iso|ms>` shifts `Date` inside the app isolate to a moment or by an
  offset, for code that depends on the date.
- **Storage latency.** Locally, each `packageStorage()` call is a Durable Object
  call on your machine. `--simulate-latency` adds 25 ms to each call, and
  `--latency-ms <n>` sets the delay. Hosted, from an execution context each call
  is also a network round trip to Kody cloud (see
  [Storage on a machine](./execution-contexts.md#storage-on-a-machine)).
- **Cold isolates.** By default the local runtime reuses warm app isolates.
  `--cold` loads the package into a fresh isolate for every request. Cloudflare
  decides when to evict an isolate, so hosted cold starts are rarer and less
  predictable.
- **CPU limit.** On by default: a request whose wall time passes 30 seconds logs
  a warning that Cloudflare may stop it. `--cpu-limit-ms <n>` changes the limit
  and `0` turns it off. Wall time includes I/O, so the warning is a conservative
  stand-in for CPU time.
- **Memory.** Not enforced. Workerd cannot meter a single app isolate, so a
  package that goes over the 128 MB isolate limit only fails hosted.

### Won't do: storage, secrets, email, events and packages on `--target prod`

`kody dev --target prod` and `execute --local --target prod` run the working
tree against real Kody, but they do not give it hosted `packageStorage`,
`packageSecrets`, `email`, `events` or `packages`. `packageStorage()` and
`packageSecrets` throw an error that says so, and `email`, `events` and
`packages` are `null` on the light bridge. Nothing is skipped silently or
answered with an empty result.

This is intentional, not a gap. The working tree is unpublished local code with
no published package id, so hosted storage and secrets cannot trust it. Publish
is the trust boundary: letting unpublished code reach a published package's real
storage or secrets would let anyone with a working tree read or write production
data without publishing.

Do this instead:

- Use `--target mock`. `kody dev` runs the hosted storage, email, events and
  packages code against local state, with
  [mock package secrets](#mock-package-secrets).
- Publish, then call the published app with `appFetch`.

There are no open gaps left on the `kody dev` allowlist. CI still fails when a
working-tree export is nulled or refused without being listed as an open gap or
a won't-do.

### Capabilities outside the guarded surface

The CI guard covers `kody:runtime` exports and package app bridge methods. The
light bridge's mock server (`execute --local --target mock`) still answers only
the `kody.*` calls in `mock-supported.ts`, and every other capability returns
`not_implemented_in_mock` there. Those are not mocked and not on the allowlist.
Use `kody dev`, which runs the whole registry locally.

Share previews for unpublished apps are out of scope; publish to share.

Outbound HTTP mocking: add `.kody/mocks.ts` (MSW `handlers`) so the CLI gateway
answers package `fetch` calls under mock. Unmatched requests return
`unmocked_request` with a paste-ready stub; `--passthrough <host,…>` opts hosts
into real network without real credentials. The file is a local-dev hook (not a
publish entrypoint) and is ignored on `--target prod`; git-tracked files under
`.kody/` still ship in the published source snapshot — gitignore local-only
files. See
[Package lifecycle → Mock outbound fetch](./package-lifecycle.md#mock-outbound-fetch-with-.kody-mocks.ts).

`kody dev` serves the app at the root of its own local origin,
`http://<package-name>--<scope>.localhost:<port>/`, the local form of the hosted
`https://<package-name>--<username>.kody.run/`. `<scope>` is the package scope
(`dev` for an unscoped package). `packageContext.hostedUrl` is that origin and
`appBasePath` is `''`, so links, cookies (host-only, `Path=/`) and same-origin
checks behave as they do when hosted. A profile package (`@<name>/<name>`) is
served at `http://<name>.localhost:<port>/`.

Browsers resolve `*.localhost` to this machine on their own. Node's `fetch` may
not on every platform, so `kody dev` also answers on `http://127.0.0.1:<port>/`
(printed as `local:`, and `localUrl` in the `--ready-file` JSON). It is the same
app. Use that address from scripts.

With `--host` and `--target mock`, another device reaches the app on the LAN
address, but `packageContext.hostedUrl` (and absolute URLs built from it,
including the client module URL) still names the `*.localhost` origin, which
only resolves on this machine. Relative links work everywhere.

`--app-base-path /<package-name>` serves the old path address instead: the app
under `/<package-name>` on `http://<scope>.localhost:<port>`, with
`packageContext.appBasePath` set to match. Use it only to test code that must
keep working on the old address until it stops serving. With `--target mock`
that is the only path accepted.

While it runs, `kody dev`:

- rebuilds on save without dropping requests. A request that arrives during a
  rebuild waits for it, so you never get a `503` or the previous build.
- serves build errors (`file:line:col` plus a code frame) and uncaught handler
  errors (message and stack) as dev-only `500` pages until they are fixed, and
  prints them with their stack and reports them as `lastError` in
  `/__kody/dev/status`. Without `--target mock` the stack is mapped to your
  `.ts` sources; with it, frames point at the bundle local Kody built. Hosted
  Kody never sends a stack.
- streams the app's `console.*` output to the terminal, tagged by request.
- reloads open HTML pages after each rebuild and shows build errors in an
  overlay. There is no HMR; `--no-live-reload` turns this off.
- serves `kody.app.client` at `<appBasePath>/_assets/client.<hash>.js`, files
  from `kody.app.assets` under `/_assets/`, and `/_assets/__version.json`, at
  the same URLs as a published app. `packageContext.clientModuleUrl` points at
  the local client bundle.
- uses a stable port per package and moves to the next free port when that one
  is taken. `--port <n>` is used exactly. Either way, `kody dev fetch`,
  `kody app check` and `kody execute --local --target mock` attach to it. With
  `--target mock`, one `kody dev` runs per package, because the package's local
  state is open in one process at a time; a second `--port` server is refused
  with `dev_already_running`.
- listens on `127.0.0.1` only. Pass `--host 0.0.0.0` (or `::`, or one LAN IP) to
  open the app from a phone or e-reader on the same network; it prints the
  `network:` URLs to open and a stderr warning that anyone on the network can
  use the app. Unknown `Host` headers are still rejected. Use it with the
  default `--target mock`; `--target prod` also needs `--expose-prod`. See
  [Testing from other devices](../../packages/cli/README.md#testing-from-other-devices---host).

Local-only settings live in `package.json#kody.dev`. Publish ignores them.
`prebuild` is a shell command run from the package root before every `kody dev`
serve rebuild (with `KODY_DEV=1`), for generated CSS, icons, or data files. It
does **not** run for `kody dev check` or publish — those use the working-tree /
git snapshot as-is. Generated files that exports import must be committed (or
produced somewhere publish can see). `ignore` lists root-relative path prefixes
the watcher skips:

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

Agents that can run the CLI but cannot drive a browser should use
`kody dev fetch`. It attaches to a running `kody dev` for the same package and
target, and boots a one-shot server otherwise. To drive a long-running server,
start `kody dev --json --ready-file .kody-dev.json`. It prints one JSON event
per line (`ready`, `rebuild_start`, `rebuild_ok`, `build_error`,
`runtime_error`, `log`), and `GET /__kody/dev/status` returns the current build
id and last error. After local mock and prod both look right, publish, then use
`appFetch` and the handed-off URL for the hosted proof.

### Check app quality with `kody app check`

Run `kody app check` during development and fix what it shows. From the package
directory (or `kody app check ./my-package`), it renders the `kody dev` preview
for the package in Chromium at desktop and mobile sizes in light and dark, and
runs axe-core and Lighthouse. When `kody dev` is already running for the package
with the same `--target` and `--org`, the check reuses that preview, including
any mock data you seeded. Otherwise it starts its own preview with separate
local state, which takes longer. It writes these files to
`<package>/.kody/app-check/` (or `--out <dir>`):

- `app-check.md`: a short summary for an agent's context window. It starts with
  pass or fail and the most important issue, then lists the screenshot paths,
  accessibility violations by rule (most severe first), Lighthouse scores
  (performance, accessibility, best practices, SEO), and deduplicated console
  errors from the browser and the dev server.
- `app-check.json`: the full uncapped results for scripts.
- `desktop-light.png`, `desktop-dark.png`, `mobile-light.png`,
  `mobile-dark.png`.

The check is optional. Pass or fail lives in the report, and the command exits
non-zero only when the preview or the browser cannot start, or when the package
does not build. A broken build makes `kody dev` serve its build-error page
instead of the app, so the check prints the build error and audits nothing. An
audit that could not run (for example axe on one variant) is reported as not run
with its error, never as a clean result. The first run installs Playwright,
axe-core, and Lighthouse into the Kody cache and the Playwright Chromium browser
into Playwright's browsers folder (`PLAYWRIGHT_BROWSERS_PATH` when set), then
reuses them. The default folder has its own `.gitignore`, so the report stays
out of git and the published snapshot.

See also
[Package lifecycle](./package-lifecycle.md#validate-and-test-before-publish) for
exports, jobs, webhooks, and subscriptions (`kody dev job|webhook|emit` when the
CLI is available).

## Platform defaults

Hosted apps get a [fallback 404 and HTML head tags](#page-response-defaults),
plus
[write rate limits and asset path checks](#write-requests-and-static-assets).
The `x-kody-default` response header identifies a platform response or HTML head
rewrite pass.

### Page response defaults

- **`not-found`.** Kody replaces a non-HTML 404 on an HTML page visit with a
  page that links home and preserves the app's cookies. A page visit is a `GET`
  or `HEAD` that accepts HTML and either has `Sec-Fetch-Dest: document` or omits
  that header. Apps can supply a custom HTML 404 body.
- **`head`.** For HTML bodies on successful `GET` responses and HTML 404s on
  `GET`, Kody looks for a `<head>` and fills in missing viewport, title,
  description, Open Graph tags, and favicon. The header also appears when the
  app already supplies all of those tags. The unscoped package name fills an
  absent or empty title and supplies the generated icon. Kody uses
  `kody.description` for a missing description. Default `og:title` follows the
  page title, and default `og:description` uses the page's description or falls
  back to `kody.description` when available. Supply `<link rel="icon">` to use
  your own icon.

### Write requests and static assets

- **`rate-limit`.** The hosted limiter tracks 300 write requests per minute per
  app and visitor IP. It responds to excess requests with 429 and `Retry-After`.
  `GET`, `HEAD`, `OPTIONS`, WebSocket upgrades, and synthetic smoke fetches
  bypass the limiter. Use `kody.appRateLimit` for tighter or per-person limits.
  [Write limiter implementation](../../packages/worker/src/package-runtime/package-app-default-rate-limit.ts).
- **Dot-prefixed paths.** The `kody.app.assets` path resolver rejects
  dot-prefixed path segments such as `.env` and `.git`, with an exception for
  `.well-known`. Keep secrets in Kody credentials, declare them in
  `kody.credentials`, and use them through `credential(key)`.
  [Asset path resolver](../../packages/worker/src/package-runtime/package-app-assets-directory.ts).

## Smoke with appFetch

After publish, call `appFetch` with the path, method, and body the handler
needs. Confirm `{ status, headers, body, truncated }` and any `packageStorage()`
side effects. Pass `synthetic: true` for a smoke test: it sets the
`Kody-Synthetic: true` header so the app can tell a test from a visit. Without
it the call is a real visit. Read [App fetch](../use/app-fetch.md) for the call
shape.

For ordinary agent visits, including visits to apps shared from another org, see
[Using apps as an agent](./agent-apps.md). From a terminal, use
`kody app fetch @org/app / --synthetic` for a smoke test. Pass a hosted URL as
the app address if you do not know its scoped name. An agent that needs the app
in its own browser gets a one-time sign-in link from `appOpenLink` or
`kody app open-link @org/app`.

Typical first probe:

```json
{
	"package_id": "550e8400-e29b-41d4-a716-446655440000",
	"path": "/",
	"synthetic": true
}
```

Check status, content-type, and a small HTML or JS snippet in `body`.
`truncated: true` means the response hit the size cap; it does not tell you
whether the response came from the handler, a platform asset, or a platform
error. Synthetic calls still have real side effects.

Copy-paste starting points land on `test_hints.app` after
`packagePublishExternalPush`.

## Interactive UI QA

Confirm the real user flow in a browser that already has the session, or in a
local harness that serves the **same** published client and assets:

1. Open the app from the package page (**Open app** uses
   `/@{user}/packages/<name>/open` to hand off a session to the hosted origin
   for people who may run it; internet-visible apps also open at the hosted
   origin for everyone else), **or** serve the published entry, HTML, and asset
   routes locally with the same `appBasePath` / `hostedUrl` join the Worker
   uses.
2. Click, type, and submit the way a person would.
3. Confirm layout, redirects, and any websocket facet on that same client.
4. Then ping the owner.

`appFetch` stays the handler smoke. Interactive QA is the handed-off browser or
that local harness.

## Large binaries

`appFetch` is the lightweight smoke: status, headers, and a small body sample.
For a large download (WASM, WAD, video, zip), use a full download path — `curl`
against the handed-off or local harness URL, or the streamed app route that
serves those bytes — and confirm length, content-type, and that the file opens
in the client.

If `truncated` is `true`, check the status and headers, then verify the full
stream.

## Remix recipe

**Example A.** Remix is a worked example, not a host mode. Declare `remix` (and
`@remix-run/ui` if you import primitives) in `package.json#dependencies` like
any other npm package — the platform does not vendor or inject frameworks. The
host treats the entry as a fetch handler: esbuild defaults, mount-stripped URLs.
The recipe below adds the boilerplate Remix needs under that contract —
`tsconfig` JSX, per-file `@jsxImportSource`, a remount wrapper, named islands
with an explicit `kody:app#Name` id, and a browser registry.

Kody's runtime is available as named exports from `kody:runtime`, and as the
`KodyRuntime` request-context key so controllers can `context.get(KodyRuntime)`
for `packageStorage()`, `packageSecrets`, `kody`, `createAuthenticatedFetch`,
`workflows`, and `packageContext` (`appBasePath`, `hostedUrl`, `assetBasePath`,
`clientModuleUrl`) without wiring a middleware.

Import Remix as `remix/<subpath>` from the copy publish installs from your
`dependencies`. Same for `@remix-run/ui/<primitive>` when you use those
primitives. No `esm.sh`, no platform-mounted `node_modules/remix`, no
`client.externals` / import map required for Remix — esbuild inlines what your
package brought. Put matching pins in `devDependencies` only when you want
editor types without changing the runtime install set. See
[Host contract](#host-contract) for what the platform actually provides.

The layout below is what `create-package-app` scaffolds. Keep it: routes and
router at the root of `app/`, controllers, middleware, data, and UI in their own
folders, the browser entry under `app/assets/`, static files in `public/`. The
[scaffolder contract](#scaffolder-contract) spells out what a kit emits.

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
counter increments after hydration (`<html data-hydrated="true">`).

### Realtime access ends with the visit

Kody
[rechecks the visit behind a member's socket](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts).
Handle close code `1008` with reason `session-expired`, `signed-out`, or
`access-revoked`. Reconnect as you would after a dropped connection.

See
[member realtime re-authorization](../contributing/security.md#member-realtime-re-authorization)
for close timing and sign-out behavior.

### Anonymous realtime

By default only members of the owning org get a realtime socket (`/ws` and
`/ws/{facet}`). Everyone else, anonymous or signed in from outside the org, gets
`403` with "Realtime features of this app are only available to members of the
organization that owns it." An internet-visible app can open its sockets to
those visitors with one manifest field:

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

- `"receive"`: the visitor's socket gets broadcasts and `emit`s, and nothing
  else. App code never runs for it: no `connect`, `message`, or `disconnect`
  hook. The facet comes from the URL. Any inbound data frame closes the socket
  with `1008`, except the text frame `kody:ping`, which the platform answers
  with `kody:pong` without waking the app. Use it for live tallies, scoreboards,
  and presence that the app pushes from its HTTP handlers (for example a vote
  POST that then calls `realtime.broadcast`).
- `"two-way"`: the visitor's messages also reach `handleRealtimeEvent` /
  `onRealtimeEvent`, like a member's.

Rules:

- Off by default. The field does nothing unless the app is internet-visible.
- It is part of the approved capability set, so turning it on, switching modes,
  or turning it off changes the fingerprint and needs the owner's approval
  before it serves.
- Like anonymous HTTP, sockets run only the commit the owner approved for public
  visitors (ADR 0069). Until a new version is approved the upgrade gets `403`.
  An open public socket is closed with `1012` once the app no longer serves its
  approved commit (republished, no longer internet-visible), so the client
  reconnects to the current version.
- Hooks get `visitor`: `{ userId, username, role }` for a signed-in visitor
  (`role` is `null` outside the org) or `null` for an anonymous one, the same
  identity `X-Kody-Visitor` carries on HTTP. `session.anonymous` and
  `listSessions()` entries carry `anonymous` and `visitor` too, so presence
  counts can tell visitors apart.
- Public sockets run with the same publisher authority as an anonymous HTTP
  request and bill the owning org (ADR 0095). Each closed socket records one
  `realtime_session` usage event; there is no extra credit charge.

Platform caps on public sockets (members are not capped):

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
broadcast reports skipped public sockets in `limitedCount` and still reaches
members. Client IPs are hashed with the package id before they are kept in a
socket tag.

For example, `@kentcdodds/podium` would add
`"realtime": { "anonymous": "receive" }` under `kody.app`, republish, and
approve the new capability set; its audience page could then swap polling for a
socket.

### Kody in the request context

`KodyRuntime` (from `kody:runtime`) is a frozen `{ defaultValue }` object.
Remix's `context.get(KodyRuntime)` returns the `kody:runtime` module for the
current request when nothing called `set()`:
`{ kody, packageStorage, packageSecrets, packageContext, createAuthenticatedFetch, workflows, events, packages, email }`
plus package-app extras such as `realtime`. It is the same object as
`import runtime from 'kody:runtime'`. Other entries import named exports
directly. Modules that come from another saved package (static
`kody:@scope/package` imports) get their own stamped key, so their
`packageStorage()` resolves to the declaring package.

### Mount and URLs

The host strips the mount before the entry runs. This recipe remounts in
`app/router.ts` so `context.url` matches the address bar and `routes.x.href()`
produces mount-prefixed paths when the contract is built with
`route(packageContext.appBasePath, …)`. A contract without the prefix 404s on
every hosted path; a missing remount does the same. `hostedUrl`, `appBasePath`,
and `assetBasePath` never end with a slash, and the mount root is served with or
without a trailing slash.

The route contract reads `packageContext.appBasePath` at module scope. That is
safe: the app module is first evaluated inside the request that loads it, and
each hosted mount gets its own isolate, so the prefix is stable for the life of
the worker.

### Hydration

`clientEntry('kody:app#Name', function Name…)` is the recipe's island id.
workerd leaves `import.meta.url` empty, and the host does not define it or set
`keepNames`. The explicit `#Name` fragment is the export the browser registry
must list. Remix then emits `{ moduleUrl: "kody:app", exportName: "Name" }` and
`run({ loadModule })` looks `Name` up in that registry. Rules that follow from
that:

- Islands are **named functions** (`function Counter(handle) {}`); an arrow
  function has no name and fails at render with Remix's own error. Put the
  export name in the id: `clientEntry('kody:app#Counter', …)`.
- Every island is listed in the browser entry's registry and shared with the
  server through a module that imports neither `kody:runtime` nor DOM-only
  packages at module scope.
- The document renders `<script type="module" src={clientModuleUrl}>` from
  `packageContext`; the URL is fingerprinted and changes on every publish.
- Islands receive serializable props only. Give an island the URL it needs
  (`routes.api.href()`) as a prop rather than importing `app/routes.ts` into the
  browser graph; that module imports `kody:runtime`, which the browser bundle
  rejects at publish.
- **Server-only modules stay out of the island graph.** `app/routes.ts` reads
  `kody:runtime`, so anything that imports it — a layout or nav component that
  renders `routes.x.href()`, `app/ui/render.tsx`, controllers, `app/data/*` — is
  server-only. That is fine for SSR: a layout may import `routes` freely. It
  must not be reachable from `app/assets/entry.ts` or any `clientEntry` island
  it registers. Publish enforces the boundary: the browser bundle fails with
  `imports server-only modules that cannot run in the browser (<file>: "kody:runtime")`
  naming the offending module, and the message points at the fix (pass hrefs as
  props). Keep islands in their own files under `app/ui/` that import only
  `remix/component` and other islands.
- `<Frame>` and `handle.frame.reload()` work with Remix's default frame
  resolver; frame sources are mount-prefixed hrefs like every other URL.

### Default export

`kody.app.entry` default-exports a fetch handler (a function, `{ fetch }`, or a
named `fetch` export). Every entry receives the mount-stripped path (`/` at the
app root). Publish rejects `kody.app.runtime`: there is no configured runtime
mode. Published snapshots that still contain the field serve without it.

The host uses esbuild's JSX defaults unless the root `tsconfig.json` sets
`compilerOptions.jsx` / `jsxImportSource`. A Remix recipe sets
`"jsx": "react-jsx"` and `"jsxImportSource": "remix/component"` there (and can
repeat a `@jsxImportSource remix/component` pragma per file). A handler that
only borrows `remix/headers` or `remix/html-template` needs neither.

### Host contract

The platform does **not** supply Remix, TanStack, Preact, or any other framework
to package bundles
([decision 0057](../contributing/decisions/0057-no-framework-platform-affordance.md)).
Declare frameworks in `package.json#dependencies` and import them ordinarily;
unresolved bare imports fail publish with the bundler's usual error. Bundling
refuses to mount `node_modules/` paths that are absent from the package
snapshot.

What the host does provide: mount-stripped URLs, `kody:runtime` / `KodyRuntime`,
optional `kody.app.client` / `kody.app.assets`, and `packageStorage()`. JSX
comes from the package `tsconfig.json` when set (`compilerOptions.jsx` /
`jsxImportSource`) — that mapping is framework-agnostic (Remix recipes use
`remix/component`; Preact or others set their own).

A Remix recipe that needs Workers-safe `remix/<subpath>` modules installs
`remix` (and `@remix-run/ui` when using primitives) like any other dependency.
Subpaths that need a Node process, filesystem, TCP driver, or dev server still
fail as unresolved bare imports when those packages do not export a Workers-safe
build. Durable data is `packageStorage()`; there is no D1 driver in the isolate.

Local development: `npm i remix@3.0.0` (runtime) and a `tsconfig.json` with
`"jsx": "react-jsx"`, `"jsxImportSource": "remix/component"`, and
`"allowImportingTsExtensions": true` gives editors the same types the bundle
compiles against. `kody:runtime` types come from the repo's generated
declaration (`KodyRuntime`, `packageContext`, `packageStorage`, …).

### Conventions that keep agents out of trouble

- **Read Kody through `get(KodyRuntime)` in controllers, actions, and
  middleware.** Direct `import { packageStorage } from 'kody:runtime'` still
  works, but mixing the two in one app hides which requests touch Kody; the
  context key is the Remix-shaped door. The one module-scope read the recipe
  keeps is `packageContext.appBasePath` in `app/routes.ts`.
- **Every URL comes from the mount-prefixed contract.** Build
  `route(packageContext?.appBasePath ?? '', …)` once and use `routes.x.href()`
  for links, `redirect()`, `<form action>`, `<Frame src>`, and fetch targets. A
  root-relative literal such as `/about` or `/api/notes` leaves the mount and
  404s on the host.
- **TSX compiles against `remix/component` only when you set it.** Put
  `"jsxImportSource": "remix/component"` in `tsconfig.json` and a
  `@jsxImportSource remix/component` pragma on each TSX file. No React, no
  `jsx-runtime` dependency.
- **Islands are named functions listed in the browser registry.** The server id
  is the explicit `kody:app#Name` string, and `run({ loadModule })` resolves by
  export name. If hydration misses, the id, the function name, or the registry
  key drifted — see the troubleshooting entries for `Unknown client entry` and
  `clientEntry() requires …`.

## Remix troubleshooting

- **Every hosted path returns `Not Found: /<name>/…`** — the route contract has
  no mount prefix, or `app/router.ts` does not remount the Request. Build the
  contract with `route(packageContext?.appBasePath ?? '', …)` and remount before
  `router.fetch`.
- **A link or redirect lands on the host root (`/about` → 404)** — a
  root-relative literal bypassed the contract. Add the route and use
  `routes.about.href()`.
- **Browser console `Unknown client entry "Counter2"`** — the island's export
  name drifted from the registry key; keep islands named functions or put
  `#Counter` in the entry id, and register that exact name.
- **`clientEntry() requires either an export name in the entry ID …`** — the
  island is an anonymous function, or the id is `import.meta.url` (empty in
  workerd). Name the island and pass an explicit id:
  `clientEntry('kody:app#Counter', function Counter…)`.
- **Island renders on the server but never hydrates, no console error** — the
  document does not render `<script type="module" src={clientModuleUrl}>`, or
  `kody.app.client` is missing so `clientModuleUrl` is `null`. Check the
  `#rmx-data` script in the page for `"moduleUrl":"kody:app"`.
- **Publish fails with
  `No matching export in "…/middleware/form-data.js" for import "FormData"`** —
  `FormData` is not a Remix export. Drop the import and use the global:
  `context.get(FormData)`.
- **Publish fails with
  `imports server-only modules that cannot run in the browser (app/routes.ts: "kody:runtime")`**
  — an island or the browser entry imports `app/routes.ts`, usually through a
  layout/nav module that renders `routes.x.href()` (the check names the file
  that imports `kody:runtime`). Keep that module server-side and pass the hrefs
  it needs to the island as props.
- **Publish fails with `unresolved bare package imports … "remix/assets"`** — a
  Node-only subpath, or `remix` is missing from `package.json#dependencies` so
  publish never installed it. Declare `remix` in `dependencies` and serve files
  from `kody.app.assets` instead of `remix/assets`.
- **Browser console `Failed to resolve module specifier "remix/component"`** —
  the bundle left it external because `client.externals` lists `remix/component`
  or `@remix-run/ui`, or the package snapshot has no `node_modules/remix`.
  Remove the external and import-map entry; put `remix` in `dependencies` so
  publish installs it and esbuild inlines the package copy.
- **JSX compiled to `React.createElement`** — missing
  `"jsxImportSource": "remix/component"` in `tsconfig.json` and no
  `@jsxImportSource remix/component` pragma. The host does not sniff the graph.

## Service worker and PWA files

The Remix recipe does not change where PWA files live: `public/sw.js`,
`public/manifest.webmanifest`, and icons are static files in the
`kody.app.assets` directory, served under `<assetBasePath>/…` with
`Service-Worker-Allowed: <appBasePath>/` on JavaScript. Those product assets
stay in the app tree. The catalog / list mark is `.kody/icon.png` — see
[Package icon](./package-authoring.md#package-icon). Registration belongs in the
browser entry next to `run()`:

```ts
// app/assets/entry.ts, after run()
const { appBase } = document.documentElement.dataset
if (appBase && 'serviceWorker' in navigator) {
	void navigator.serviceWorker.register(`${appBase}/_assets/sw.js`, {
		scope: `${appBase}/`,
	})
}
```

`public/sw.js` discovers the current fingerprinted module through
`<assetBasePath>/__version.json` exactly as in
[Service worker precache](#service-worker-precache) — the document's
`data-app-base` attribute and the version endpoint are the same for router apps
and fetch handlers, so a worker written for a fetch handler keeps working.

## Scaffolder contract

`create-package-app` (the `@kentcdodds/package-app-kit` scaffolder) emits the
Remix recipe layout for a new app, not `src/app.ts`. The host contract is a
fetch handler; this recipe is the source of truth for remount, JSX, and island
ids.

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

- The **starter** a kit scaffolds is the Remix recipe above. A kit **demo** may
  emit a fetch handler for a script-only page; it does not set a runtime field.
- Kits that emit the Remix recipe put `remix` (and `@remix-run/ui` if used) in
  `dependencies`. Do not add `remix/component` or `@remix-run/ui` to
  `client.externals` or an import map for Remix; that pair is valid for other
  browser packages.
- `data-app-base` on `<html>` and `__version.json` are the two runtime discovery
  points kits may rely on; `data-client-module` is optional because the document
  already renders `clientModuleUrl`.
- `kody:runtime` types (`KodyRuntime`, `packageContext`) come from the
  platform's generated declaration. A Remix kit declares `remix` in
  `dependencies` (runtime) and may mirror pins in `devDependencies` for editors;
  see [Host contract](#host-contract).
- Common kit pieces map onto the layout without platform help: a **toast** or
  **double-check confirm** is a named `clientEntry` island fed by props; an
  **update check** is an island (or the service worker) that polls
  `<assetBasePath>/__version.json` and compares `publishedCommit`; **icons**
  live in `public/icons/` and are linked from the document via
  `${assetBasePath}/icons/…` (one path — no fetch-runtime `/icons/` handler
  route is needed); shared **nav/layout** components import `routes` and stay
  server-only.

## Fetch handlers

`kody.app.entry` default-exports a function or an object with
`fetch(request, env, ctx)`, receives the **mount-stripped** path (`/` for the
app root), and builds URLs itself (see [Asset URLs](#asset-urls)). Everything
below about `packageContext`, `client`, `assets`, and `/_assets` applies to
every package app.

The entry runs with `nodejs_compat`: `node:*` and bare builtins (`stream`,
`fs/promises`, …) stay external in both publish and `kody dev`. CommonJS code
that calls `require()` on a builtin still fails at request time ("Dynamic
require of … is not supported"), because the entry is an ES module. When a
dependency resolves to its Node build, import its Workers/edge entry instead —
for example `react-dom/server.edge`, not `react-dom/server`, for
`renderToReadableStream`.

## Asset URLs

Build every in-app asset URL, link, redirect, share/email URL, and OAuth
callback from `packageContext.appBasePath` plus `hostedUrl` (or
`new URL(path, origin)` with a trailing-slash-safe origin). Kody strips the
mount before the handler runs, so every entry sees `/<path>` only. Absolute
`/audio/123` links leave the mount; mount-prefixed URLs stay under
`/<package-name>/…` (or `/@username/packages/<package-name>/…` when served
inline). A Remix recipe that prefixes its route contract remounts the Request in
the entry (see [Mount and URLs](#mount-and-urls)).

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

`hostedUrl` is the public mount URL. `appBasePath` is the origin-relative mount:
empty on the app's own `{package-name}--{username}.kody.run` host and on a
custom hostname (the app owns `/`), and `/<package-name>` only on the old shared
`{username}.kody.run` address. Check `hostedUrl` to tell whether the package has
an app; an empty `appBasePath` is a valid mount, not a missing one. Use the
runtime-provided values as-is. On a subdomain they follow the current serving
username and package name leaf, including after a rename or fork. When you pass
a relative path to `new URL(path, origin)`, give `origin` a trailing slash so
`assets/sprite.png` stays under the mount.

Files the platform serves for you (the bundled browser client and the
`kody.app.assets` directory) live under `packageContext.assetBasePath`; see the
next section.

## Browser client and static assets

Declare a browser entry and Kody compiles it on publish, so the repo holds
TypeScript source instead of checked-in `.js`. Every app shares this surface: a
Remix recipe's `client` is its `run()` entry ([Remix recipe](#remix-recipe));
the example below is a page that only needs a script.

### Minimal fetch recipe

Three files plus an optional directory: Worker code under `src/`, browser code
under `src/client/`, static files under `public/`.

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

`src/app.ts` (Worker fetch handler; renders the page). Runtime config rides on
`<html>` data attributes rendered from `packageContext`: `data-app-base` (the
mount), `data-client-module` (the fingerprinted module URL), and
`data-pak-config` (any JSON your client needs):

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

`src/client/index.ts` (browser; TypeScript is fine, relative imports are
inlined):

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

`public/styles.css` (optional `assets` directory, served as-is).

`remix/component` and the other `remix/…` subpaths resolve from the `remix`
dependency your package declared (publish installs it into the snapshot), so a
Remix client needs no import map. Using another browser package from the client?
Either add it to `package.json#dependencies` to inline it, or switch `client` to
the object form and pair it with an import map — see
[Import maps and externals](#import-maps-and-externals) for the copy-paste pair.

### Two graphs, not one

`kody.app.entry` and `kody.app.client` are **separate module graphs**. The
Worker bundle rewrites `kody:` imports into runtime proxies and runs in an
isolate; the client bundle targets the browser. Publish fails when the Worker
graph imports the client entry (directly or through a helper), or when both
fields point at the same file. Shared helpers imported from both sides are fine
— keep them free of `kody:` and DOM APIs. The Worker renders the
`<script type="module">` tag; the two sides talk over fetch or the realtime
facet.

Browser-only packages (a component library, a DOM polyfill) therefore never
reach the Worker bundle as long as the Worker graph does not import them. To
keep them out of the client bundle too, declare them as
[externals](#import-maps-and-externals) and resolve them with an import map.

### What each field does

- `entry` — the server fetch handler. Every entry gets the mount-stripped path
  (see [Default export](#default-export)).
- `client` — one `.ts`, `.tsx`, `.js`, or `.jsx` file bundled for the
  **browser** (ESM, `es2022`, relative imports and `package.json` npm
  dependencies inlined). The output is served at
  `<appBasePath>/_assets/client.<hash>.js` with
  `Cache-Control: private, max-age=31536000, immutable` (browser-cached for a
  year; `private` because the owner's session gates every package-app response);
  the hash changes with the content, so never hardcode the file name. Use the
  object form `{ "entry": "./src/client/index.ts", "externals": [...] }` when
  the page supplies an [import map](#import-maps-and-externals).
- `assets` — a subdirectory of static files served as-is at
  `<appBasePath>/_assets/<path inside the directory>` with a content type
  inferred from the extension (`.css`, `.png`, `.wasm`, `.woff2`, …) and a
  commit-scoped `ETag`. The string form (for example `"./public"`) uses
  `Cache-Control: private, max-age=300`. To opt in entire subdirectories of
  content-hashed files, use
  `{ "directory": "./public", "immutable": ["assets"] }`. See
  [Static asset caching and rollbacks](#static-asset-caching-and-rollbacks). No
  TypeScript compile, no bundling. Two root names are reserved because the
  platform answers them first: `__version.json` (see
  [Service worker precache](#service-worker-precache)) and, when `client` is
  declared, anything shaped like the compiled module
  (`client.<16-char-hash>.js`). Publish rejects a root asset with either name;
  nest it or rename it.
- `desktop` — optional [desktop install settings](#install-as-a-desktop-app) for
  the launcher icon and menu bar.

### Install as a desktop app

A hosted package app can open in its own window with a local launcher. If
**Install** appears on the package page, select it to confirm in Kody or, from a
browser, to open or download Kody first.

Set these optional fields under `kody.app.desktop`:

- `icon` — a path the app serves, such as `/icons/icon-512.png`. Kody tries it
  for the launcher before falling back to the package icon or the default icon.
- `menuBar` — for example, `{ "path": "/menubar", "tooltip": "Weather now" }`.
  The
  [desktop installer](https://github.com/kody-hq/kody/blob/main/packages/desktop/package-app-windows.cjs)
  requests menu bar permission after installation and adds the popover if
  permission is granted and the app has not set its own menu bar item with
  `menuBar.set`. Size the popover with
  `<meta name="kody-menubar-size" content="360x480">`.

### Stable `packageContext` fields

These names are part of the package-app contract and stay stable; kits and
scaffolders can depend on them.

- `packageContext.clientModuleUrl` — absolute URL of the current fingerprinted
  client module (`<hostedUrl>/_assets/client.<hash>.js`), or `null` when the
  manifest declares no `client`. Drop it straight into
  `<script type="module" src="…">` and `data-client-module`.
- `packageContext.assetBasePath` — origin-relative `<appBasePath>/_assets`,
  mount-aware like `appBasePath`. Join `assets` files onto it
  (`${assetBasePath}/styles.css`).
- `packageContext.cookiePrefix` — the prefix reserved for this saved package's
  cookies. It is derived from the saved package id, so it survives renames and
  is different for a new package even if it reuses the old name. Local
  `kody dev` derives it from a placeholder local package id, so local cookies
  are separate from the saved package's cookies.

`/_assets/*` is reserved: the platform answers it before the fetch handler runs,
and the handler never sees those paths. A client hash from an older publish
returns 404 rather than a stale module, so always render the URL from
`packageContext`.

### Cookies and bringing your own login

Every saved package receives a stable `packageContext.cookiePrefix`, derived
from its saved package id rather than its name or slug. Use this prefix for
every cookie your app sets, including `__Host-${cookiePrefix}session` or
`__Secure-${cookiePrefix}session` names. Kody forwards only those cookies to
your app and drops every `Set-Cookie` whose name is not app-prefixed; it does
not forward arbitrary non-Kody cookies. This prefix rule is a security boundary
between apps on the shared host, so a plain name such as `session` never reaches
the browser. `kody dev` applies the same rule and prints a warning naming each
dropped cookie, `kody app check` lists those warnings in its report, and the
hosted app records them in the run's Activity logs. Apps on a shared package-app
host still share an origin, so client JavaScript can read cookies from sibling
apps with `document.cookie`; mark session cookies `HttpOnly` and use `Secure`
and an appropriate `SameSite` value.

Kody appends HttpOnly to `Set-Cookie` headers it identifies as auth or session
cookies. To decide, Kody removes an optional `__Host-` or `__Secure-` prefix and
your `cookiePrefix`, then matches name segments such as `session`, `sid`,
`auth`, `token`, `jwt`, `login`, `remember`, `refresh`, and `access`, plus
common framework names like `connect.sid` and `next-auth.*`. Names with a `csrf`
or `xsrf` segment are not matched. Once Kody adds HttpOnly, page scripts can no
longer read that cookie through `document.cookie`. Other cookies without
HttpOnly are left unchanged, and their names appear in the package owner's
dashboard so you can decide whether to add the flag yourself. If page scripts
must read a cookie that looks like auth or session state, list its name without
the Kody cookie prefix in `kody.app.cookies.clientReadable`:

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

Names in this list are exact and case-sensitive. Exempted cookies stay as set
and still appear in the owner's dashboard. If page scripts do not need to read a
cookie, keep HttpOnly on it. Use `clientReadable` or a name that does not look
like auth or session state only for cookies that page scripts must read.

You can run your own login and OAuth flow, store your own tokens, and choose how
to authenticate in app code: import `hasScope` from `kody:runtime`, then use
`hasScope(request, 'need:<key>')` before calling `credential.visitor('<key>')`
when the visitor granted that need. Otherwise use your own stored token or
prompt the visitor to connect. Email consent grants visibility only, not
permission to send mail. Kody never forwards `Authorization`,
`Proxy-Authorization`, or `X-Kody-*` headers to package code.

None of `appBasePath`, `assetBasePath`, `hostedUrl`, or `clientModuleUrl` ends
with a slash, so `${assetBasePath}/styles.css` is always a single-slash join.
When you resolve relative to a URL that does end with a slash (a service worker
scope, `new URL('x', base)`), pass the relative path without a leading slash.

### Who pays for visits

Billing follows who is visiting
([ADR 0095](../contributing/decisions/0095-cross-org-package-app-visits-bill-the-visitor-org.md)):

| Visitor                                                    | Metered work (storage, fetch, capability calls, email) | Worker compute (the app's Dynamic Worker day) |
| ---------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------- |
| Member of the owning org (any role)                        | Owning org                                             | Owning org                                    |
| Someone outside the org with a grant, on an internal app   | **Their own personal org**                             | Owning org                                    |
| Anyone on an internet-visible app (anonymous or signed in) | Owning org                                             | Owning org                                    |

- If the visitor's personal org cannot be looked up, the request is still served
  and the owning org pays.
- The visiting org's usage page lists the app by name, marked as shared by its
  owner; Where it went lists it once it adds credits past the include. The usage
  breaker for those visits checks the visiting org, so a visitor whose org is
  out of credits is refused without affecting anyone else.
- The publisher's Visitors table attributes visitors (the top 500 with
  Worker-day or rows-read usage); a visitor from another org is marked "their
  org pays", and only the Worker compute they cause adds publisher credits.
- Stored data stays in the publisher's buckets, so storage capacity stays the
  publisher's. Realtime sessions run as the owner and are billed to it.
- The billed org rides on each request, never on the worker, so every visitor
  shares one warm worker per app and commit.
- Nothing changes in app code, and there is still no platform per-visitor limit;
  use `kody.appRateLimit` below for that.

Package-app hosts do not run Cloudflare Browser Integrity Check, so scripts and
agents using a library default User-Agent (Python `urllib`, `requests`, Go,
Node) can call an internet-visible app. Put per-caller abuse limits in the app
with `kody.appRateLimit`.

### App-owned limits and spend

`kody.appRateLimit`, `kody.appSpendGet`, and `kody.appPublisherGet` are host
functions of `kody:runtime`, not Kody capabilities. They need no
`kody.app.capabilities` entry (listing them is harmless), they are scoped to the
app's own package even when a package the app imports calls them, and they do
not show up in `search` capability results.

`kody.appRateLimit({ key, limit, windowSeconds })` is an atomic fixed-window
limit scoped to this saved package. Bounds are 1–1,000,000 requests, 1–86,400
seconds, and a key of at most 256 characters. Kody stores a hash of the key, not
the input value. The limit is app-owned and does not consume or change a
platform per-visitor limit.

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

The result also includes `remaining` requests in the current window and an
ISO-8601 `resetAt` timestamp.

`kody.appSpendGet({})` reads only this package's current UTC-month attribution
from its owning org. It returns the total and daily credit breakdown, split by
meter; it does not return visitor or IP data. Production attribution is
recomputed hourly, so recent usage can lag by up to an hour.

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

Kits that must run on hosts with and without this feature probe the platform
version endpoint — it answers on every host that serves client assets, whether
or not the manifest declares `client`:

```ts
const version = await fetch(`${assetBasePath}/__version.json`)
// 200  → the host serves /_assets (clientModuleUrl may still be null when the
//        manifest has no `client`)
// 404  → the host does not serve client assets yet; fall back
```

In the fetch handler the same distinction is `packageContext.clientModuleUrl`:
`null` means the host supports client assets but this manifest declares no
`client`; `undefined` (field absent) means the host predates the feature. A host
that returns 200 from `__version.json` also builds the declared client at
publish, so a declared `client` with a `null` URL does not happen there.

### Browser-safe graph

The client graph must be browser-safe. Publish fails, naming the file, when the
client (or anything it imports) pulls in `kody:runtime`, a `kody:@…` package
import, `cloudflare:*`, or `node:*`; keep those in `entry` and expose data over
fetch or the realtime facet. `import './styles.css'` is rejected too — put CSS
in the assets directory and link it. Full `https://` URL imports stay external
and load in the browser as written.

### Import maps and externals

By default every bare import is inlined from `package.json#dependencies`, and a
bare import the bundler cannot resolve fails publish. To let the **page** decide
where a package comes from, declare it under `client.externals` **and** map it
in the page's import map. The two lists must match: an external with no import
map entry is a bare-specifier error in the browser; an import map entry with no
external is simply unused (the bundler inlines or fails on the specifier).

Recommended vendor story: ship the browser build of the package in the `assets`
directory and map to it. It is same-origin, versioned with your publish, and
needs no third-party CDN. One copy-paste pair:

`package.json`:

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

`src/app.ts` (the import map goes in `<head>`, before the module script; keys
are exactly the `externals` entries):

```ts
const importMap = JSON.stringify({
	imports: {
		preact: `${assetBasePath}/vendor/preact.js`,
	},
})
// <script type="importmap">${importMap}</script>
// <script type="module" src="${clientModuleUrl}"></script>
```

`public/vendor/preact.js` — the package's browser ESM build, copied into the
assets directory.

Externals are bare specifiers only (no relative paths, URLs, or `kody:` /
`cloudflare:` / `node:` schemes); each covers its subpaths (`preact` also covers
`preact/hooks`; map subpaths with a trailing-slash prefix entry such as
`"preact/": "${assetBasePath}/vendor/preact/"` next to the bare `"preact"`
entry). The bundled module keeps them as `import … from "preact"`. A CDN URL
(`https://esm.sh/preact@10`) works as the map target too when you accept the
third-party dependency.

Undeclared bare imports that survive bundling fail publish; the error names the
specifier and offers the fix: add it to `package.json#dependencies` to inline
it, or to `kody.app.client.externals` and the import map to load it from the
page.

### Service worker precache

`clientModuleUrl` is content-addressed and immutable, so a service worker can
precache it on install and serve it from cache forever. **Never hardcode the
hash in the worker's source** — it changes on every publish. Discover the URL at
runtime instead; the platform gives you two ways:

- `<html data-client-module="…">`, rendered by your fetch handler from
  `packageContext.clientModuleUrl` (the page reads it and posts it to the
  worker, as in the recipe above).
- `GET <assetBasePath>/__version.json` — served by the platform, never cached
  (`Cache-Control: private, no-cache`), always the current publish:

```json
{
	"clientModuleUrl": "https://you.kody.run/counter/_assets/client.83T6UIqNQEvueSq_.js",
	"assetBasePath": "/counter/_assets",
	"publishedCommit": "0f3c…"
}
```

Ship the worker script from the `assets` directory and register it with the
slash-terminated app mount as its scope. The canonical pair is:

- scope: `` `${appBasePath}/` `` (always with the trailing slash)
- header the platform sends on JavaScript under `/_assets/`:
  `Service-Worker-Allowed: <appBasePath>/` (the same value)

A scope that does not start with that header value is rejected by the browser
with a `SecurityError`, so register exactly `${appBase}/`. The trailing slash
matters: scope matching is a string-prefix check, so a scope of `/app` would
also claim the sibling mount `/app-secret`; `/app/` cannot.

```ts
// in the page (src/client/index.ts)
const { appBase } = document.documentElement.dataset
navigator.serviceWorker.register(`${appBase}/_assets/sw.js`, {
	scope: `${appBase}/`,
})
```

```js
// public/sw.js — no hash anywhere: read the current module URL on install.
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

Scope boundary: the bare mount URL (`hostedUrl`, `/app` with no trailing slash —
where the handoff lands; `/packages/app` behaves the same) sits outside an
`/app/` scope, so the worker controls every page under the mount but not a
document loaded at that exact URL. Link and redirect to slash-terminated paths
inside the app (`${appBase}/`, `${appBase}/settings`) so the pages people spend
time on are controlled; the root visit still gets the module straight from the
platform with its immutable cache header.

For ordinary static assets, precache by `publishedCommit` and drop old caches on
activate.

### Troubleshooting

- **404 on `<assetBasePath>/__version.json`** — the host does not serve client
  assets yet. This is the support probe, not a broken fetch handler; nothing
  under `/_assets/` will answer on that host, and
  `packageContext.clientModuleUrl` is `undefined` there.
- **`clientModuleUrl` is `null` on a host where `__version.json` returns 200** —
  the published manifest declares no `client`. Check the manifest that actually
  published (the `client` key, path or object form).
- **404 on `<assetBasePath>/client.<hash>.js`** — the hash is from an older
  publish. Re-read the URL from `packageContext`, `data-client-module`, or
  `__version.json`; never store it in code.
- **Publish fails with "unresolved bare package imports"** — the client imports
  a package that is neither installable from `package.json#dependencies` nor
  listed in `kody.app.client.externals`. Pick one and, for an external, add the
  matching import map entry.
- **Browser console: "Failed to resolve module specifier"** — the module kept an
  external import that the page's import map does not cover. Add the entry (keys
  must match the `externals` strings exactly).
- **Publish fails with "imports the browser client entry"** — the Worker graph
  reaches `kody.app.client`. Move the shared code into a helper both sides
  import and keep the client entry out of `src/app.ts`.
- **`appFetch` returns HTTP 500 `"Package app could not be prepared"`** —
  host-setup failed before package code ran (manifest load, worker build, or
  asset prep). For details, pass `synthetic: true` and check the JSON body for
  `cause`. Publish rejects `kody.app.runtime`; published snapshots that still
  contain the field serve without it.

Checked-in browser-ready `.js` served from the fetch handler with an explicit
`Content-Type` is valid; `client` is the pit-of-success path for source you want
compiled.

## Static asset caching and rollbacks

Use `assets.immutable` for content-hashed assets whose filenames change with
their bytes. See
[cache headers and edge caching](#cache-headers-and-edge-caching) or
[serving history and rollbacks](#serving-history-and-rollbacks) for details.

### Cache headers and edge caching

Immutable caching requires explicit opt-in via `assets.immutable`. Each entry is
a directory prefix relative to the assets directory, not a glob. List only
directories whose filenames change whenever their bytes change, such as Vite's
default hashed build output under `assets/`. Kody does not inspect filenames for
hashes or special-case build tools. Other files keep the five-minute private
cache.

Opted-in files from a published commit get a one-year immutable cache header.
The [app server](../../packages/worker/src/package-runtime/package-app-serve.ts)
marks it public only for anonymous asset requests to an internet-visible app
serving a commit approved for public visitors. Signed-in visitors and
non-internet-visible apps receive private immutable responses. The
[edge cache](../../packages/worker/src/package-runtime/package-app-immutable-asset-cache.ts)
stores full anonymous GET responses from the selected commit, bypasses range and
ETag-conditional requests, and matches entries to the current serving version.

### Serving history and rollbacks

If the selected commit lacks a file under an immutable prefix, Kody checks up to
five previously served commits, newest first. Public visitors can only look back
to commits recorded as serving while the app was internet-visible. Private apps
also have serving history. History starts when this feature is deployed; older
commits are not backfilled. A candidate must have opted the path in and still
have its exact bytes in its retained snapshot. A never-published or purged hash,
or one outside that window, returns `404` with `no-store`; Kody does not restore
an old snapshot from Git. A browser can still reuse an immutable response it has
already cached. When you republish a rollback, files in the rolled-back commit
win; chunks from later served commits remain reachable while within that window
and retained. Ordinary static assets never look back.

## WebAssembly

Server `.wasm` imports are in early access per org. There, the Worker graph
(`kody.app.entry`, exports, jobs) statically imports a package `.wasm` file as a
compiled `WebAssembly.Module`; instantiate it yourself:

```ts
import engine from './engine.wasm'

const { exports } = new WebAssembly.Instance(engine, {})
```

Add
`declare module '*.wasm' { const module: WebAssembly.Module; export default module }`
for types. Repo files stay under the 10 MiB file limit; list bigger or
third-party binaries in `kody.wasm` (see `guide:package_authoring`). Publish
refuses non-Wasm bytes, shared memory (threads), dynamic `import()` of `.wasm`,
and modules over 16 MiB (32 MiB per package). WASI and request-time compiling
from bytes are not available: Workers block `WebAssembly.compile` on runtime
bytes. Ad hoc `execute` cannot import `.wasm`; import a published package that
does.

The CLI runs the same imports in local workerd: `kody dev`, `kody dev check`,
and `execute --local` (including `--target mock` and execution contexts) bundle
a checkout's `.wasm` files with the same checks as publish. See
[Local CLI execute](./local-execute.md) for published dependencies. CLI publish
builds keep a linked dependency's Wasm. A CLI too old for Wasm gets
`Update @kodycodes/cli and try again.` from the package graph.

Publish checks print one line per binary: size, SHA-256, repo file or
`kody.wasm` URL, imports (what the binary can reach outside itself), exports,
and declared provenance. The publish review shows a changed binary as
`Binary changed (<old hash> to <new hash>)`, and a hash change is a code change
for approval.

Kody admins can
[block a binary by SHA-256](../../packages/worker/src/mcp/capabilities/admin/admin-package-wasm-denylist.node.test.ts).
A blocked hash fails publish and `kody dev check`. Within about a minute,
including warm isolates, exports and jobs that load it fail with
`Package Wasm module <sha256> is blocked.`, and package apps answer with an
error page instead of running. Publishing a version without the blocked binary
works as usual.

Without the org flag, publish and `kody dev check` fail with
`Cannot import "./x.wasm": A server .wasm import needs WebAssembly support, which is in early access ...`,
naming the importing file.

The browser `kody.app.client` bundle imports Wasm as a URL with `?url` and
instantiates it itself:

```ts
import engineUrl from './engine.wasm?url'

const { instance } = await WebAssembly.instantiateStreaming(
	fetch(engineUrl),
	{},
)
```

Add `declare module '*.wasm?url' { const url: string; export default url }` for
types. The URL points at `<assetBasePath>/wasm/<sha256>.wasm`, next to the
compiled client module, so it holds on any mount. Published apps serve it as
`application/wasm` with `Cache-Control: private, max-age=31536000, immutable`
and the SHA-256 as the ETag; `kody dev` serves it with `no-store`. A plain
`import x from './x.wasm'` in the client is an error that names `?url`, because
a browser bundle cannot hold a compiled module. Browser Wasm shares the server
checks and the 16 MiB per module and 32 MiB per package caps, and publish checks
note any browser binary over 2 MiB, which each visitor downloads the first time
the app loads it. `kody.wasm` entries with `target: "client"` or `"both"` work
in the client the same way. If your app sends a `Content-Security-Policy`, its
`script-src` needs `'wasm-unsafe-eval'` for the browser to compile Wasm.

## Same-origin proxy

When the browser needs third-party bytes reliably (WASM, media, a vendor
script), add an app route that streams the upstream body from the Worker. The
page then fetches a same-origin `appUrl('…')` instead of a foreign host.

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

Point the client at `appUrl('vendor/engine.wasm')`. The Worker holds the
upstream `fetch`; the browser stays on the package-app origin.

## Lean forks

Keep the package source cheap to `communityFork`: modest raw assets in the repo
(icons, small sprites, HTML/JS). Serve heavy runtime payloads from a CDN or a
streamed [same-origin app route](#same-origin-proxy). Forks copy default-branch
HEAD; a smaller tree finishes faster and stays under isolate limits.

A fork that dies on memory or CPU returns a capability error that the listing
was unchanged. Lean the tree, then fork again.

## Compiled clients

This section is about third-party compiled engines, not the `kody.app.client`
bundle above. When the app ships a compiled engine (WASM plus JS glue), read the
**shipped** glue and match its startup contract. Typical Emscripten-style glue
accepts `Module.arguments` plus a normal `run()`, and `wasmBinary` or
`instantiateWasm` when you supply the bytes:

```js
const Module = {
	arguments: ['--fullscreen'],
	wasmBinary: engineBytes,
}

document.querySelector('#engine-script').addEventListener('load', () => {
	Module.run?.()
})
```

Load a one-shot engine script **once** per page life (a single `<script>`
element, or one dynamic import). After a failed boot, recover with a full page
reload when the glue is not re-entrant.

## Fork failures

When `communityFork` or one-click install fails, read the **capability error
text** first, then the run or delivery logs on [Activity](../use/activity.md)
(`runs` domain). Match the next step to that failure:

- “too large to finish forking” — slim the listing source
  ([Lean forks](#lean-forks)), then retry
- repo `docs` or check failures — add README / AGENTS.md or fix the named check,
  then publish
- secret or host approval — send the owner the approval URL, then smoke-test

The error text is the source of truth for which of those paths you are on.

## Listing verification

After `communityPublish` (or `packageUpdate` with
`changes.visibility: "public"`), call `communityGet` with the listing id and
confirm the card matches intent:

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

Share `public_url` with humans. Hygiene before going public stays in
[Package authoring](./package-authoring.md#personal-details-hygiene-before-going-public).
