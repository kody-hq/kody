---
id: agent_apps
title: Using apps as an agent
summary:
  How an agent finds, calls, and opens the package apps its person can run. List
  them with appList, call one with appFetch or kody app fetch, and open one in
  the agent's own browser with appOpenLink or kody app open-link. Covers acting
  as the person with an optional profile label, consent links, profiles, and
  using hosted URLs as app addresses.
category: platform
audience: agents
---

# Using apps as an agent

Use `appList` to find a hosted package app, `appFetch` or `kody app fetch` to
call it as your person, and `appOpenLink` or `kody app open-link` to
[open it in your own browser](#open-an-app-in-your-browser). The
[shared visit permission check](../../packages/worker/src/app-visit/authorize.node.test.ts)
requires `app:execute` on the app in its owning org and accounts for the
credential you call with.

## Find an app

Call `appList` or `kody app list --org acme --json` for apps shared with you.
Use the returned `app` address. For tools, pass `next_cursor` as `cursor`; the
CLI follows all pages. [Listing reference](../use/app-fetch.md#list-apps).

## Call an app

```json
{
	"app": "@acme/board",
	"path": "/api/cards",
	"method": "POST",
	"headers": { "content-type": "application/json" },
	"body": "{\"title\":\"Ship it\"}"
}
```

`app` takes the `@org/app` address or the app's hosted URL. You can pass
`package_id` instead. See the [call reference](../use/app-fetch.md#call-shape)
for response encoding, body limits, and supported methods.

From a terminal:

```sh
kody app fetch @acme/board /api/cards --method POST \
  --header "content-type: application/json" --body @card.json
kody app fetch @acme/board /export.csv --out export.csv
```

**Calls can have real side effects**, even when marked as a
[synthetic smoke test](../use/app-fetch.md#synthetic-smoke-tests). Use plain
HTTP routes from an interactive session; the
[`appFetch` caller check](../../packages/worker/src/mcp/capabilities/packages/app-fetch.node.test.ts)
rejects package app and background job callers.

## Open an app in your browser

Call `appOpenLink({ app: "@acme/board", path: "/cards" })` or
`kody app open-link @acme/board /cards`. Open the returned URL without signing
in first. Treat it as a password; use one per visit. See
[expiry and access](../use/app-fetch.md#open-link) and
[consent recovery](#when-the-app-needs-your-person-once).

## Who the app sees

Visits use your person's `user_id`. `metaGetCurrentUser()` and `X-Kody-Visitor`
also carry `profile: { id, name }` or `null`. The Visitors list names the
profile and runs record its chain. The publisher controls app execution
identity; visitor credentials need
[live app and need grants](../../packages/worker/src/package-runtime/package-app-authority.ts).

## Profiles

The [app access check](../../packages/worker/src/app-visit/authorize.ts) uses
the person's access, each layer of the profile chain, and any token scopes
together. `appList` applies the same permission when filtering results.

To give a profile an app, including one another org shared with your person,
grant it from the org the profile lives in:

```json
{
	"resource_type": "app",
	"resource_id": "<package_id from appList>",
	"subject_type": "profile",
	"subject_id": "prf_...",
	"preset": "use"
}
```

That is `accessGrant`. `profileCreate` and `profileHandoff` take the same grant
in `grants[]`. An
[app grant to a profile](../../packages/worker/src/app-visit/authorize.node.test.ts)
requires the person's own access and, for a sub-profile, its parent's access.
Remove the grant with `accessRevoke`.

A visitor-need credential still needs
[Use at every layer of the acting profile chain](../../packages/worker/src/credentials/personal-credential-profile.node.test.ts),
even when the person has allowed the need.

## When the app needs your person once

If `appFetch` or `appOpenLink` returns `app_consent_required`, send
`consent_url` to the person and retry after browser approval. This covers **Run
as me** for outside visitors and required visitor credentials. See
[consent errors](../use/app-fetch.md#consent).

## Imports are not visits

`import ... from 'kody:@org/package/export'` reuses code
[within the caller's org](../../packages/worker/src/package-runtime/package-import-resolution.node.test.ts);
it is not an app visit. To use an app, call `appFetch` or open it with
`appOpenLink`.

## Pass hosted URLs as app addresses

Use `https://<app>--<org>.kody.run/` or the custom domain as an address for
`appFetch` / `appOpenLink`, not as a destination for your API token. See the
[serve boundary](../../packages/worker/src/package-runtime/package-app-serve.ts)
for stripped headers and app-scoped cookies.

## Related

- [Package apps](/docs/package-apps): building and publishing an app
- [Profiles](/docs/profiles): scoped identities for agents
- [Sharing a package](/docs/package-sharing): how an app gets shared
