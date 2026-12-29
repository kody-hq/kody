# Security

What is protected, what is out of scope, and the invariants changes must not
regress. The root invariant: **every read and write path is scoped by
`userId`**; cross-user sharing is a bug. Fleet layout:
[architecture](architecture/index.md#production-worker-fleet). Later
cross-cutting review:
[2026-09-16 codebase audit](../audits/2026-09-16-codebase-audit.md).

- Read the [invariants](#invariants-for-future-agents-do-not-regress) before
  touching auth, routing, responses or package-app surfaces.
- Fix the pattern, not the line: [variant check](#variant-check).
- Identity flows: [authentication](./architecture/authentication.md). Roles and
  grants: [authorization](./architecture/authorization.md). Quotas and abuse
  ceilings: [entitlements](./architecture/entitlements.md).

## Invariants for future agents (do not regress)

1. **First-party HTML keeps its security headers.** Both `app/render.ts` and the
   Start response envelope use `app/security-headers.ts`. Keep `'unsafe-inline'`
   out of `script-src`. Start adds a per-request nonce for framework scripts,
   including scroll restoration.
2. **Untrusted surfaces stay off the strict CSP.** Hosted package apps
   (`https://{username}.<package-app host>/*`, or `/@username/packages/*`
   inline) run author HTML/JS without the first-party CSP. Do not unify them;
   their isolation is their origin and the credentials they never get (invariant
   9).
3. **Developer-only routes fail closed** behind `isNonProductionRuntime`
   (`app/deployment-env.ts`).
4. **Credential endpoints are rate limited.** Anything accepting a password,
   token or reset code joins the `auth:ip` bucket: list it in
   `rateLimitedAuthPaths` (`origin-handler.ts`) or consume the bucket from its
   Start function (password reset and two-factor login do).
5. **New passwords use `getPasswordPolicyError`**
   (`@kody-internal/shared/password-policy.ts`).
6. **OAuth PKCE stays S256-only.** Keep `getPkceValidationError` in
   `oauth-handlers.ts`; `@cloudflare/workers-oauth-provider` has no
   `allowPlainPKCE` ([OAuth](#oauth--mcp-hardening)).
7. **Every data path is `userId`-scoped:** D1 queries, DO names, Vectorize
   filters. Use `.prepare(...).bind(...)`; never interpolate input into SQL.
8. **Untrusted markdown uses the safe renderer only**
   (`start/components/markdown-view.tsx`, JSX from an allowlist of TanStack
   Markdown nodes). Never an HTML string, `innerHTML` or markdown-to-HTML.
   - Raw HTML (block and inline) passes through a strict allowlist HTML-to-JSX
     sanitizer (`start/components/markdown-html.tsx`) allowing GitHub-style
     formatting, demoted headings, links, images, tables, details/summary,
     lists, and safe `align`/`width`/`height` attributes. Scripts, styles, event
     handlers, iframes, forms, objects, embeds, svg/math, and unsafe URLs are
     stripped. Only first-party guides may emit `> [!TIP]` callouts,
     `> [!WATCH]` embeds, `> [!DIAGRAM]` figures, and standalone section
     anchors.
   - Links: absolute `http:`/`https:`/`mailto:` only; `/@...` and
     `/packages/...` paths are refused on any host, so READMEs never point at
     hosted package endpoints. External links carry
     `rel="noopener noreferrer nofollow ugc"`.
   - `<img>` only for in-repo relative paths rewritten to that package's
     first-party `/assets/` route (published or pinned bytes, sniffed type,
     size-capped) when viewing that same commit, or safe raster `data:image/*`
     URLs (no SVG). Other URLs stay links.
9. **Package code never receives first-party credentials or runs on the app
   origin in production.** `createPackageCodeRequest`
   (`app/handlers/package-app.ts`) strips `Cookie`, `Authorization`,
   `Proxy-Authorization` and every `X-Kody-*` header from the HTTP request _and_
   the realtime connect upgrade (the `connect` hook sees headers).
   `PACKAGE_APP_BASE_URL` puts apps on their own registrable domain. Never add a
   first-party route there or forward cookies
   ([origin isolation](#hosted-package-app-origin-isolation)).
10. **Keep browser mutations origin-checked.** Keep `kody_session` at
    `SameSite=Lax`. Start server functions use TanStack CSRF middleware.
    `app/cross-origin-protection.ts` checks unsafe protocol requests, permits
    originless CLI requests and lists the external protocol exceptions. Plain
    login, verification and restore forms accept bounded URL-encoded bodies only
    after `isSameOriginFormPost` in `start/server/auth-document-protocol.ts`
    checks Origin, then Fetch Metadata or Referer when earlier signals are
    missing. Missing evidence fails closed for these forms. Preserve
    flow-specific tokens, including account restore.
11. **Email change requires a verified current address.**
    - `POST /account/email-change.json` returns 403 (audit `email_unverified`)
      when `users.email_verified_at` is null, and requires the current password.
      `users.email` updates only after `/verify-email-change`; then the old
      address gets `email_changed` mail (partial new-address mask, when, IP, UA,
      country, links to settings, reset and system-domain `support@`).
    - Signup colliding with a former-email claim is a 409 (audit
      `former_email_claimed`) that never leaks the current email. The owner
      releases it via `POST /account/email-claim-release.json` plus
      `/verify-email-claim-release` (rate limited).
    - New `stable_user_id`s are random. Only `users.email` and active
      `user_email_claims` reserve an address; legacy email-hash ids reserve
      nothing and are never recomputed.
12. **Unverified accounts are reclaimed on a provider-verified social match.**
    If a verified social email matches `users.email` with null
    `email_verified_at`, treat it as a squat: set `password_hash` to an unusable
    sentinel, stamp `password_changed_at` (sessions and MCP bearers fail
    closed), revoke MCP grants, delete TOTP, passkeys, other `oauth_connections`
    and `password_resets`, then link and verify. A verified match only links and
    signs in.
13. **Unverified person accounts older than seven days are purged** by hourly
    `unverified_account_purge` (null `email_verified_at`, `created_at` over
    seven days, no `oauth_connections`).
    - The `oauth_connections` exemption holds because signed-in linking refuses
      unverified rows (insert fenced on
      `email_verified_at IS NOT NULL AND deleting_at IS NULL`) and anonymous
      social sign-in always verifies. Password signup is the only unverified
      path; linking a provider to a password account needs a verified email.
    - Claims are an atomic `UPDATE` restamping `deleting_at` while still
      eligible; verification and social reclaim then refuse the row. The fence
      is released only on pre-cleanup failures (active writers, inventory);
      partial cleanup keeps it for retry. Never-attempted rows go first.
      Deletion uses the inventory-driven path.
    - Audit rows `unverified_account_purged` and
      `unverified_account_purge_failed` (hashed email, reason
      `<ErrorClassName>: <first inventory/cleanup warning or message>`, emails
      redacted, ≤200 chars) plus a Sentry event tagged `scheduled.lane`; both
      best-effort.
    - On demand: admin-only `adminUnverifiedAccountPurgeRun` (`dryRun` previews
      the next claim page; results carry stable user ids only).
14. **Password-reset confirmation clears second factors and linked providers.**
    `confirmWebsitePasswordReset` disables TOTP, deletes passkeys and
    `oauth_connections`, and says so in the email. Signed-in `changePassword`
    keeps them.
15. **MCP and package runtimes never apply user-secret trust grants.**
    `resourceLock({ kind: 'secret', name, package_id })` returns a website
    approval URL and writes no `allowed_packages`. Fork adoption widens implicit
    secret read/use, so only the signed-in session writes it
    (`adopt-community-fork` on `POST /account/packages.json`);
    `communityForkAdopt` is read-only and returns that link. No `kody.*`
    capability may adopt, because interactive `execute` runs imported package
    code with the agent's context (a fork would adopt itself). Apps, jobs and
    webhooks cannot grant themselves secrets.
16. **Agents may narrow access; only owners widen it.** Use-only holders
    (`secret:use`, `integration:use`) may lock an any-context resource to its
    first package. Adding a package to an existing list returns
    `approval_required` with an owner `approval_url` and writes nothing.
    Integration and MCP server locks go through `planPackageLock`
    ([`allowed-packages.ts`](../../packages/worker/src/secrets/allowed-packages.ts));
    the table test
    ([`resource-lock.node.test.ts`](../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts))
    fails when a kind widens or lacks a row.
17. **Revocable public media never uses long `immutable` caching.** Public
    community icons, package and repo identity icons, package README assets, and
    user and organization avatars can become private or be deleted after they
    are served. Serve them with a short cache lifetime (`public, max-age=60`,
    never `immutable`), and bump any Worker `caches.default` key when visibility
    checks tighten.

## Variant check

Fix the pattern, not the line. Before shipping, check **sibling kinds** (every
`resourceLock` kind, grant-list mutator, surface reaching the same service),
**the other repo** (kody-hq/kody and kody-hq/kody-celld share flows) and
**docs** promising the property (fix unbacked claims, link claims to tests:
[documentation](./documentation.md)). List them under **Variants checked** in
the PR body.

## First-party HTTP security headers

Trusted HTML responses use `app/security-headers.ts` through `render()` or
`app/native-response-envelope.ts`. Hosted package apps use their own policies.

- `Content-Security-Policy`:
  - `script-src` allows `'self'`, Fathom (`https://cdn.usefathom.com`),
    Cloudflare Web Analytics (`https://static.cloudflareinsights.com`) and
    Turnstile (`https://challenges.cloudflare.com`). The Start envelope adds the
    document nonce to this list. The base policy has no static script hashes.
  - `img-src` also allows `https://static.scarf.sh` (Scarf pixel on marketing
    and docs).
  - `frame-ancestors 'none'`, `base-uri 'self'`, `object-src 'none'`,
    `form-action 'self'`, `worker-src 'self' blob:` (Sentry Session Replay).
  - `connect-src` is `'self'` plus Fathom, Cloudflare Web Analytics and
    Turnstile beacon hosts.
  - `style-src` allows `'unsafe-inline'` for SSR-streamed `<style>` tags (style
    injection is far lower risk than script).
- `X-Frame-Options: DENY` (with `frame-ancestors`, stops clickjacking consent
  and account pages), `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Strict-Transport-Security`.

## Hosted package app origin isolation

Package apps run author HTML, JS and worker code with no CSP backstop (invariant
2), so the origin boundary _is_ the control. Production normally serves them at
`https://{leaf}--{username}.kody.run/` or a verified custom hostname. Confirmed
non-production runtimes may serve them inline at
`/@{username}/packages/{leaf}/...`. Start with
[host routing](#package-app-host-routing); agent browser visits:
[open-link exchange](../use/app-fetch.md#link-exchange-and-visit-access).

**Threat model.** Package code must not act as its owner, and one user's apps
must not reach another's browser state. On a shared origin, a forwarded request
would leak `kody_session` (and `Authorization`) server-side, and author JS could
`fetch('/account/secrets.json', { credentials: 'include' })` client-side. One
shared package origin would also let owners read or plant each other's cookies.
That is a vulnerability, not an accepted risk; three independent controls close
it.

1. **Credential stripping (always on, every mode).** `createPackageCodeRequest`
   drops `Cookie`, `Authorization`, `Proxy-Authorization` and `X-Kody-*` from
   the HTTP request and the WebSocket upgrade (`PackageRealtimeSession`'s
   `connect` hook sees upgrade headers).
2. **A separate registrable domain (production).** `PACKAGE_APP_BASE_URL`
   (`https://kody.run`, the apex; deploy publishes apex and wildcard **zone
   routes** on the runtime Worker, never a Workers custom domain in this zone:
   [setup manifest](./setup-manifest.md)) makes apps cross-site, so the
   `SameSite=Lax`, `HttpOnly` `kody_session` never attaches and package pages
   get no CORS grant (`withCors` reflects same-origin, plus `/mcp`). A subdomain
   of the app origin would still be same-site. `getPackageAppBaseUrl`
   (`app-base-url.ts`) resolves the apex; `getAppBaseUrl` refuses it, so
   callbacks and first-party links always point at the app.
3. **App subdomains (production).** The
   [URL builder](../../packages/shared/src/public-urls.ts) uses
   `{leaf}--{username}` for the default app and `{app}--{leaf}--{username}` for
   named apps. The default app of a profile package uses the bare owner host.
   Usernames must match `dnsSafeUsernamePattern`: lowercase letters, digits,
   hyphens, 3–32 chars, alphanumeric edges, no `--` (so `{leaf}--{handle}`
   splits once). `package-app-host-label.ts` reserves leaf `xn` and caps the
   combined label at 63 chars at publish and org transfer. Underscores are
   rejected everywhere; no lenient tier (decision 0017). Wildcard DNS still
   routes bad or nested labels, which fail closed with `404`.

**Reserved usernames.** Usernames are also `{username}@<platform domain>` mail
locals, so `identity/reserved-usernames.ts` blocks brand, infrastructure,
mailbox and trust labels (`autodiscover`, `mta-sts`, `wpad`, system-email locals
and the rest).

- Operators add or unreserve at runtime via
  `platform-settings:v1:reserved-usernames`; system-email locals and
  `kody`-prefixed built-ins are permanently locked. Signup, admin creation and
  social username generation use built-in plus KV.
- Inbound routing (`resolveInboundMailboxRoute`) checks only the RFC 5233 base
  local with `isPermanentlyReservedUsername` / `isSystemEmailLocal`, never the
  plus-tag or substring matcher: `alice+kody@inbox…` is mail for `alice`.
- A claim fails when the lowercase-trimmed name equals a reserved token, or its
  hyphen/underscore-stripped form does (`f-aq` matches `faq`). Substring
  blocking applies only to built-in brand/system roots (`kody`, `kent`,
  permanent system-email locals, `kody`-prefixed built-ins) of length ≥4.
  Operator-added terms and built-ins such as `user`, `test`, and `help` match
  only by exact token or compact equality. Underscores are stripped for matching
  only.
- Error: `This username is reserved.` Existing holders keep colliding names;
  `adminReservedUsernameList` `conflicts` lists them. Resolve conflicts before
  expanding the built-in list (not a mandatory post-expansion run). Operators
  may still rename abusive or impersonating handles
  ([`/terms`](https://kody.codes/terms)).
- Generated usernames take numeric suffixes only when the base is claimable but
  taken; a substring-reserved base jumps to a random compact candidate
  (`support-2` still contains `support`).

Site admins skip the name policy when they claim a handle themselves through
`createOrg` (`orgCreate` and the website) or `convertPersonalOrg` (their own
username change): built-in and permanently reserved names (including the `kody`
prefix lock) and operator-added KV names. Format rules and collisions with an
existing user or org still apply. Each skip is audit-logged with the admin, the
handle, and the skipped checks: `org.name_policy_bypassed` in the org audit log,
`username_policy_bypassed` in the admin audit log. Signup, OAuth signup, guest
claim, and generated usernames never take the exemption. Kody has no org slug
rename, so there is no third path.

### Package app host routing

[`package-app-origin.ts`](../../packages/worker/src/app/package-app-origin.ts)
dispatches by hostname and path:

| Host                                       | Behavior                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App origin, `/@{username}/packages/*`      | Never runs package code. Session-gated apps send anonymous GET/HEAD to `/login`; approved internet-visible apps show the saved-package page when it can link the app, else a same-origin landing. People allowed to run the app hand off: safe methods `302` to the subdomain or verified custom hostname with a handoff token, others `307` without one. Retired slugs `308`.                                  |
| Package-app apex (`kody.run`)              | No package code. `/` redirects to the app origin; legacy `/@{username}/packages/*` redirects (`302`/`307`) to the owner subdomain; everything else (`/account/*`, `/login`, `/mcp`, `/webhooks/*`, retired `/@{username}/connectors/*`) is `404`. Webhooks stay on the app origin: they use their own URL secret, browser package code never calls them, and the package domain would only widen their surface. |
| Per-user subdomain (`{username}.kody.run`) | A profile package serves the root. Otherwise this host supports path mounts for legacy addresses and names without a valid host label.                                                                                                                                                                                                                                                                          |
| App subdomain                              | Serves the app at the root. See [host selection](../../packages/worker/src/package-app-public-url.ts).                                                                                                                                                                                                                                                                                                          |

**Handoff session and fixation defense.** The app origin mints a short-lived
single-use token; the subdomain exchanges it for a host-scoped cookie
([session code](../../packages/worker/src/app/package-app-session.ts)):
`__Host-kody_pkg_session_<hash>` on HTTPS (hash `sha256Base64Url(slug)[0:12]`,
using the [app auth slug](../../packages/shared/src/public-urls.ts)),
`kody_pkg_session_<hash>` on plain-HTTP local dev. `__Host-` forbids `Domain`,
blocking cross-subdomain cookie tossing before the PSL entry;
`readPackageAppSession` reads only the scheme's names, so tossed unprefixed
names are ignored on HTTPS. `servePackageAppRequest`
(`package-runtime/package-app-serve.ts`) also requires session username,
subdomain label and path owner to match.

**Workspace app frames.** The
[launcher](../../packages/worker/src/app/package-app-origin.ts) checks for
`/open?__kody_embed=1` with no extra path or query parameters.
[The frame handler](../../packages/worker/src/app/package-app-frame.ts) requires
a GET marked as a same-origin iframe navigation. A scriptless Kody document
restricts `frame-src` to the server-resolved hosted origin and `frame-ancestors`
to Kody. The inner frame can use scripts, its own origin, forms and downloads.
It cannot open popups or navigate the top window. The main app's CSP stays
unchanged. Inline deployments keep document navigation.

Each launch requires execute access and a fresh handoff for the active Kody
account. Tabs in the same browser partition share the frame visit for that
account, app and host. Changing accounts unmounts the previous frames. Public
links without execute access open in the browser. A rejected frame handoff
cannot resume a previous visit. The one-use handoff is bound to the frame's
exact origin and requires an iframe request. Frame handoffs use v3 so older
Workers reject them after a rollback. Ordinary browser links still use v2. The
session and fast-path ticket use separate, signed `_frame` cookies with
`HttpOnly; Secure; SameSite=None; Partitioned`. The exchange then expires the
unpartitioned copy of the frame session. Browsers that ignore `Partitioned`
retain no frame identity. The ordinary browser link still works. A frame
session's cookie name includes a hash of the app and the active visit. A late
response from an older visit cannot overwrite the new cookie. If two visits are
still valid, the server requires a fresh handoff instead of choosing one by
cookie order. Frame logout clears the frame cookies even when a visit has ended
or the revocation lookup is unavailable.

The server checks the frame's exact origin and request context. At exchange and
on later requests, even on a ticket hit, it checks both the Kody sign-in and the
active account visit against `revoked_auth_sessions`. Switching accounts ends
the visit while keeping the sign-in available in the account picker. Switching
back starts a fresh visit. Only the first request to end a visit can replace it.
A new sign-in also ends the previous visit, including when Kody clears the old
session to wait for a second factor. A
[password reset](../../packages/worker/src/app/handlers/password-reset-confirm.node.test.ts)
signs the person in and closes the previous account's apps. If sign-in fails or
another tab changed accounts first, Kody confirms the reset, offers sign-in and
sends no session cookies. Adding another account keeps the current one active
until verification succeeds. If a switch response is lost, the stale cookie can
no longer sign in or renew. Reloading the sign-in or OAuth consent page offers
the next attempt for that retired visit or saved account list. The person must
still sign in or select a saved account. A successful retry ends the visit from
the missing response and records its own visit in the same database write. The
retry uses a new cookie name with a signed attempt number. It leaves the
previous cookie alone because another tab may have reused that name after it
expired. The [session reader](../../packages/worker/src/app/auth-session.ts)
uses the latest signed visit start time. For visits starting in the same
millisecond, it takes the last attempt for each original visit or saved list.
Then a
[fresh sign-in wins over an unrelated retry](../../packages/worker/src/app/auth-session-revocation.node.test.ts),
even when the sign-in reuses a recovery cookie name. If the missing visit has
already changed accounts, the retry is stale.

Each
[saved account list](../../packages/worker/src/app/account-switch-cookies.ts)
has a signed ID and save time on the first row of the array. Older Workers can
still
[read and edit the array](../../packages/worker/src/app/account-switch-cookies.node.test.ts).
Two tabs using the same list compete for one change. Signing in or selecting a
saved account with no active account advances the claim in a separate cookie
without rewriting the list. If a switch from an active account is interrupted, a
recovered visit keeps a signed copy of its saved accounts. That visit uses its
own copy even if an earlier response arrives late. If the visit expires first,
Kody uses the latest saved list with an unexpired account. The save time comes
from before the account change was recorded, so response order does not decide
which list wins. Each saved sign-in keeps its original expiry. The
[login page](../../e2e/browser-account-switch.spec.ts) offers the person a
choice. The database checks the saved sign-in, account details and personal
workspace membership in the same write that ends the current visit. If a
[password reset or another change](../../packages/worker/src/app/browser-account-switch.node.test.ts)
invalidates the choice, the current visit stays open. An explicit sign-out still
completes and leaves the other saved accounts available. After the write, Kody
checks that the saved sign-in has at least one full second left to issue a
cookie. Otherwise the browser returns to sign-in. Following an
[account link from another origin](./architecture/authentication.md#account-targeted-web-links)
requires confirmation before it can end an active visit.

A device sign-in consumes its approval in the same transaction as the browser
account change. If either write fails, the person can retry with the same
approval.
[Desktop app grants](../../packages/worker/start/server/desktop-package-app-session.ts)
record the sign-in and the issuing visit. The
[exchange checks both](../../packages/worker/start/server/desktop-session.node.test.ts)
when consuming the grant. The desktop helper keeps that visit ID and cannot
renew the session. An older grant without a visit ID is refused if the sign-in
has any revocation record.

Remember-me renewal keeps both IDs and the visit start time in a separate
cookie. Clearing the sign-in also clears any renewal. While the original cookie
exists, a renewal only extends the same person's current visit. If the original
expires first, the renewal still has to pass all session checks. Signing out
ends the visit and revokes the requested sign-ins in one write. Each ended visit
also leaves a record under the sign-in ID so an
[older Worker will refuse that sign-in after a rollback](../../packages/worker/src/app/auth-session-revocation.node.test.ts).
Current Workers can still distinguish a new visit to a saved account from a
visit that ended. [Chat](../../packages/worker/src/chat/access.ts) checks the
sign-in and the opening visit before sending events or returning a waiting read,
and every five seconds while streaming attachments. An older socket without a
visit ID must reconnect after an account change.

[Signing out of all accounts](../../packages/worker/src/app/browser-account-switch.node.test.ts)
revokes every signed visit, renewal and saved account the browser sends,
including accounts held only in a recovery list. The same transaction follows
pending sign-ins from each visit and each saved list, even if another account is
now active. It cancels earlier retries and revokes those sign-ins so a
[late response](../../e2e/browser-account-switch.spec.ts) cannot sign the
browser back in.

A
[device code](../../packages/worker/src/app/account-device-sign-in.workers.test.ts)
lasts five minutes. Before issuing one, Kody checks that the browser saved a
signed cookie for sign-out. A redirect repeats the form without JavaScript. Two
tabs starting at once can each set a cookie without replacing the other. They
use the same group once they see both cookies. If both tabs refresh the same
cookie, they share a confirmation but get separate codes. The cookie cannot sign
anyone in. A code requested from a saved list still needs that list to finish.

**Sign out of all accounts** sets two short-lived signed cookies and repeats the
POST once. One cookie tells the sign-in page which device group to use. The
other keeps this sign-out visible even if a second tab replaces the first
cookie. The browser must return both to confirm sign-out. Neither cookie can
start a device sign-in. A delayed form returns to the sign-in page and waits for
another click.

Two tabs can sign out at different times even when they share a device group.
Kody checks for pending sign-outs when it prepares the device cookie and again
when the person requests a code. It links the device group to each pending
sign-out in `account_device_sign_out_links`. Each link holds two random IDs and
expires with the device browser cookie.

If a sign-out finishes during either check, the link write fails and Kody
returns to the sign-in page. A missed reply can leave a completed sign-out's
cookie in the browser. The signed device cookie records the IDs of the sign-outs
the page saw finish. Those cookies can expire one at a time without interrupting
the next click. A later sign-out requires a fresh click on the sign-in page. A
failed sign-out leaves existing approvals usable.

In one transaction Kody marks the sign-out complete, follows its links, retires
the groups, cancels pending and approved codes and revokes sessions they issued.
Both issuing and using a code check that the group is still active. The reply
reserves the next group for just over ten minutes, enough time for both the
redirect and the code it can issue.

If the browser misses that reply, a fresh visit to the sign-in page prepares a
new group. An old redirect cannot request a code. A new code records which
sign-out already happened. A retry can replace a pending sign-in, but another
sign-out still cancels the approval.

Full sign-out removes the link between the browser, account and session IDs.
Otherwise the link expires with the session after seven days, or 30 with **Keep
this browser signed in**. Kody extends the link before sending a renewal. A
separate signed cookie keeps the group available for sign-out for 60 days from
each remembered sign-in or renewal. That covers the current 30 days and a
renewal issued on the last day, even if the response arrives late. This cookie
cannot request a code or sign anyone in. Clearing site data or losing these
cookies can prevent Kody from linking a delayed response to this browser. Other
browsers keep their own sign-ins.

When someone requests a device code,
[cleanup](../../packages/worker/src/oauth-device/store.ts) deletes expired links
and device requests whose codes expired more than a day ago. Records can stay in
storage until the next cleanup. This does not extend the life of a code or
session.

A tab waiting for a switch can still sign out of the account named in its signed
cookie. That action leaves the new account alone. Other devices stay signed in.
See the [rollback guidance](./rollback.md#g-the-target-predates-account-visits)
before reverting these checks.

Account changes notify other tabs to unload active and hidden frames. A sleeping
tab that misses the notification cannot continue using the previous visit. A
top-level visit starts from the normal app link without a token from the frame.
Sign-in and consent stay outside the frame. If the app needs approval during the
handoff, the frame tells the person to use **Open in browser**.

**Set-Cookie Domain scrub.** Until `kody.run` is on the Public Suffix List,
`Domain=kody.run` would reach every tenant. Every package-app host response
(author apps, proxied upstreams, platform `/-/` routes) runs through
`scrubPackageAppSetCookieDomains` (`package-runtime/package-app-set-cookie.ts`):
Domains covering the apex or another host under it are removed (host-only);
exact-host and no-Domain cookies stay. Strips log
`package-app-set-cookie-domain-stripped` (author-app strips also `console.warn`
into package Activity). Page JS `document.cookie` with `Domain=kody.run` is only
stopped by the PSL (decision 0017 follow-up).

**HttpOnly auth cookies.** After the scrub and prefix filter, the
author-entrypoint path uses `isPackageAppAuthCookie`
(`package-runtime/package-app-cookie-httponly.ts`) as the single auth-cookie
rule: it appends HttpOnly and records warnings by cookie name only (never
values) on the owner dashboard. `document.cookie` writes are out of reach. Apps
whose scripts must read an auth-looking cookie list exact, case-sensitive
unprefixed names; exempted cookies still appear on the dashboard:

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

**Origin check on mutations.** Sibling subdomains stay same-site until the PSL
entry, so `SameSite=Lax` cookies attach across tenants and CORS blocks only the
response, not the side effect. Mutating requests on a subdomain or custom
hostname require any `Origin` to match the host (requests without one use their
own auth); cross-origin `POST`, `PUT`, `PATCH`, `DELETE` are `403`. `OPTIONS` is
forwarded as preflight; a throwing `OPTIONS` handler gets `204`, not the crash
page. Apps must not mutate on GET. WebSocket upgrades (GET, outside CORS) get
the same check: cross-origin upgrade is `403`.

**Cross-origin subresource reads.** The same `SameSite=Lax` cookies also attach
when a sibling host embeds this host's URLs as subresources (`<img>`, `<link>`,
`<script>`, media, `no-cors` fetch). The package-app host boundary
(`handlePackageAppOriginRequest`) passes `resourcePolicy` to the shared rewrite,
which sends `Cross-Origin-Resource-Policy: same-origin` on every response except
anonymous ones to a request with no `Cookie` header and anonymous public
immutable assets (published bytes, shared-cached without `Vary: Cookie`).
Signed-in and ticket-authenticated responses, requests carrying app cookies,
access denials and `/-/` routes are same-origin only. Cookieless public
responses stay embeddable; navigations and iframes are unaffected (no Kody
origin sends COEP).

**Public realtime (`kody.app.realtime.anonymous`).** Upgrades from outside the
owning org are `403` unless the app is internet-visible, the approved manifest
opts in, and the published commit is the approved one (ADR 0069). The opt-in is
in the capability fingerprint, so enabling or changing it waits for approval
(same bar as anonymous HTTP `POST`: publisher authority, owner org billed, ADR
0095). `PackageRealtimeSession` (`package-runtime/realtime-session.ts`)
enforces:

- **Receive-only:** inbound frames close with `1008`; `kody:ping` uses
  `setWebSocketAutoResponse`, so strangers run no owner code and pings never
  wake the DO.
- **Pin:**
  [hooks build only from the approved commit](../../packages/worker/src/package-runtime/realtime-session.ts);
  a per-minute access alarm
  [closes with `1012` (`app-updated`)](../../packages/worker/src/package-runtime/realtime-session-anonymous.workers.test.ts)
  when that commit stops serving (visibility off, new commit).
- **Visitor context:** hooks get `visitor` (`null` anonymous) and sessions carry
  `anonymous`.
- **Caps** (`anonymousRealtimeLimits`, public only): 2,000 per app, 20 per IP,
  30 connects/min per IP, 24h per session, 64 KiB per inbound frame and outbound
  payload, soft 20 broadcasts/s per app, 10 inbound msgs/s (burst 20) per
  two-way socket. IPs survive only as a package-salted SHA-256 prefix in a tag;
  state is per-socket keyed.

### Member realtime re-authorization

Member upgrades without a package-app visit session
[get `403`](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts).
The DO stores person id, session `issuedAt` and cookie expiry, org handle and
app slug. For `appOpenLink` visits it stores credential kind, token id, scopes
and profile chain.

An embedded socket also carries the Kody sign-in and the visit that opened it.
[Switching accounts ends that visit](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts).
Signing out ends the sign-in. Neither action changes the org's access epoch, so
[realtime](../../packages/worker/src/package-runtime/realtime-session.ts) checks
both IDs on the primary database before handling an incoming message, sending
data or running a connect or disconnect hook. A broadcast
[checks all embedded recipients in one read](../../packages/worker/src/app/auth-session-revocation.ts).
The next delivery always checks again. If that read fails, Kody skips delivery
to the affected frames and closes them with `1011` (`access-check-failed`).
Separate browser visits stay open.

Member sockets close with `1008` for these reasons:

- `session-expired`: the access alarm
  [closes expired sessions](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts)
  at cookie expiry (minimum delay one second);
  [message handlers](../../packages/worker/src/package-runtime/realtime-session.ts)
  check expiry before every send or inbound delivery.
- `signed-out`:
  [app logout](../../packages/worker/src/app/package-app-oauth-host-auth.ts)
  clears the cookie and best-effort
  [closes that visit's sockets](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts);
  on failure a socket can live until cookie expiry.
- `access-revoked`: the
  [next recheck that sees lost access](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts)
  closes it. Before a send or inbound frame, a member socket whose access was
  last verified at an older org `access_epoch` is rechecked (one check per visit
  session, epoch read cached for one second), so a
  [removed member gets no broadcast or emit](../../packages/worker/src/package-runtime/realtime-session-member-access.workers.test.ts)
  on apps and previews alike. For idle hosted apps, the one-minute alarm uses
  [`checkPackageAppVisitSession`](../../packages/worker/src/app/package-app-visit-authorization.ts),
  which also checks for Kody sign-out on each embedded visit. Within one alarm
  it shares the app authorization for matching person, app, and credential,
  while checking each visit's cookie timestamps separately. If the alarm check
  throws, Kody logs the failure and retries later.

Team-org apps: upgrades take the HTTP serving path, so a visitor HTTP would
refuse gets no socket. Hooks run as the app's live-checked
[runs-as person](../../packages/worker/src/package-runtime/package-app-authority.ts);
with nobody to run as (no chosen person or publisher, or they left or are
suspended)
[the hook is refused](../../packages/worker/src/package-runtime/realtime-session.workers.test.ts).
A team hook serves every socket, so its visit
[names no visitor](../../packages/worker/src/package-runtime/realtime-session.node.test.ts):
the runs-as identity, storage and consent never pass to frame senders. Public
sockets keep the pin and caps.

### Redirects and origin configuration

- **No redirect cycle:** app origin only redirects _to_ a subdomain; apex only
  to a subdomain or the app origin; a subdomain only to itself to drop a
  consumed token (and bare `/` home, a terminal hop). No usable session ends in
  a `403` linking to the app origin, so refused cookies fail visibly.
- **Production fails closed** with `500` before running package code when
  `PACKAGE_APP_BASE_URL` is missing, invalid, equal to `APP_BASE_URL` or on the
  same registrable domain. No inline fallback.
- **Non-production inline** (preview, tests, E2E, `pnpm run dev`) is
  credential-stripped but same-origin: **not representative of production
  isolation**. To test two origins locally set
  `PACKAGE_APP_BASE_URL=http://packages.localhost:<port>` in
  `packages/worker/.env`; `pnpm run dev` forwards it to the runtime Worker
  (`tools/local-sibling-dev-config.ts`).
- **Handoff:**
  [authentication](./architecture/authentication.md#package-app-origin-handoff).
- **"Is this URL ours":** `parsePackageSearchIdentity`
  (`mcp/tools/package-search-identity.ts`) accepts
  `https://{username}.<package-app host>/{leaf}`, `/@{username}/packages/{leaf}`
  on app or apex, and `/account/packages/{packageId}` on the app origin (other
  `/account/*` stay app-only). Untrusted markdown is the opposite:
  `getSafeMarkdownLinkHref` refuses `/@...` and `/packages/...` on any host.

**Shared owner hosts.** When several apps use path mounts on one owner host,
their pages share a browser origin. Per-app cookie names distinguish sessions,
but scripts on that origin can request sibling paths.

**Operational follow-up (not code).** Submit `kody.run` to the
[Public Suffix List](https://publicsuffix.org/submit/): needs a `_psl` TXT
record, a PR to [publicsuffix/list](https://github.com/publicsuffix/list) by the
domain owner and 2+ years of registration; contact `psl@kody.codes` (reserved
operator inbox, like `abuse@` and `security@`). Do not enable
`allowPrivateDomains` on tldts: `readPackageAppZoneName` must resolve the zone
without the PRIVATE list. `__Host-` stays the primary control; PSL is extra.

## Non-canonical hosts

All three product workers keep `workers_dev = true` (so secret bulk-reapply does
not drop zone routes), which leaves `*.workers.dev` pointing at production
scripts. WebAuthn `rpID` and CSP/CORS assume one origin, so production must not
serve the app, `/mcp` or OAuth there.

`refuseNonCanonicalProductionHost` (`app/canonical-host.ts`) runs first in
origin, platform and runtime `fetch`. In production, a host that is not the
`APP_BASE_URL` host, a package-app apex or `{username}.<package-app host>`
(`parsePackageAppRequestHost` / `getPackageAppBaseUrl`), or an
`APP_LEGACY_HOSTS` entry gets `404` `{ error: 'not_found' }` with
`Cache-Control: no-store`. Preview, local and tests skip it (preview is
`*.workers.dev`).

Exceptions: health probes (origin `APP_BASE_URL/health` when set, else the
deploy's workers.dev URL; platform and runtime always workers.dev
`/__platform/health`, `/__runtime/health`) answer on any host, as do static
files Cloudflare serves before the Worker (`/favicon.svg`, `/fonts/…`,
`/images/…`, hashed `/assets/…`), which carry no user data or cookies.

## Auth rate limiting

Credential POSTs share one per-IP bucket (`auth:ip:<ip>`, `app/rate-limit.ts`,
default 10 per 60 s), so brute force cannot fan out. The D1 limiter (batched
INSERT + COUNT in one transaction, no KV read-then-write race) enforces the
budget everywhere. Deployed, the binding `AUTH_RATE_LIMITER` (`wrangler.jsonc`)
runs first as an outer layer only: it counts per Cloudflare location, so it
cannot hold a global budget alone. `app/env.ts` rejects a production runtime
without the binding. Excess gets `429` with `Retry-After`.

`rateLimitedAuthPaths` (`origin-handler.ts`):

- `POST /auth` (password login/signup)
- `POST /auth/github`, `POST /auth/google`, `POST /auth/x`, `POST /auth/discord`
  (social login start)
- `POST /oauth/authorize` (inline OAuth login)
- `POST /oauth/package-app/authorize` (package-app OAuth)
- `POST /webauthn/authentication` (passkey authentication)

Authorize requests whose `client_id` is a Client ID Metadata Document URL
(anything but a pinned document) consume `oauth-cimd:ip:<ip>` (30 per 60 s;
`OAUTH_CIMD_RATE_LIMITER` deployed, D1 elsewhere) before the client lookup that
may fetch the document, on every method: `GET /oauth/authorize` page loads,
`/oauth/authorize-info`, decisions, and the stale-client reset check. One charge
per request; excess gets `429` with `Retry-After` (the page load renders the
error) and no metadata fetch.

Password reset (`requestWebsitePasswordReset` / `confirmWebsitePasswordReset`)
and `verifyWebsiteTwoFactor` consume `auth:ip` from Start functions; two-factor
management adds per-user `auth:2fa-manage`; signed-in `changePassword` uses only
per-user `password-change`. Signed-in passkey registration options and verify
each consume a per-user `passkey-registration:<step>:user` budget (10 per 15
min) before minting a challenge or validating a response.

**Turnstile:** production refuses to boot without both `TURNSTILE_SITE_KEY` and
`TURNSTILE_SECRET_KEY`; a key missing at request time makes public forms `503`
(reported to Sentry), never fail open. Local dev (`WRANGLER_IS_LOCAL_DEV`, even
with copied `SENTRY_ENVIRONMENT=production`), previews and tests may skip it.

## Sentry tunnel rate limiting

`POST /sentry-tunnel` is unauthenticated and exempt from cross-origin
protection; the DSN check authorizes nothing (DSNs ship in the bundle). The
target always comes from the Worker's own `SENTRY_DSN`, so exposure is quota and
noise, not an open proxy. Before buffering it consumes `sentry-tunnel:ip:<ip>`
(120 per 60 s; `SENTRY_TUNNEL_RATE_LIMITER` deployed, D1 elsewhere), and refuses
missing `content-length` with `411` so nothing unbounded is read before the 10
MB cap.

## Password policy

One server-side policy (`@kody-internal/shared/password-policy.ts`) for signup,
reset and change; login never re-checks length. Details:
[authentication](./architecture/authentication.md#password-policy).

## OAuth / MCP hardening

- Clients that read `/oauth/authorize-info` should send its `expectedActor` back
  as a form field when they POST to `/oauth/authorize`. Keep the empty string
  when signed out. If the account changed, or a saved account cookie is present
  and the field is missing,
  [Kody returns 409](../../packages/worker/src/oauth-handlers.workers.test.ts).
  Reload the consent page so the person can review the account again.
- **PKCE:** `getPkceValidationError` (`oauth-handlers.ts`) rejects any
  `code_challenge_method` other than `S256` when a `code_challenge` is present
  (plain PKCE does not stop code interception). The provider is S256-only; keep
  the app-layer check.
- **Dynamic client registration** (`/oauth/register`) is deliberately **open**:
  the MCP OAuth spec requires it and public PKCE clients rely on it. Do not add
  `disallowPublicClientRegistration` without a registration plan for MCP
  clients.
- `/mcp` requires a bearer whose audience matches the origin (`mcp-auth.ts`).

## MCP denial visibility

MCP auth denials go to `audit_events` (`category: 'auth'`, `result: 'failure'`)
via `recordMcpAuthDenial` (`mcp/auth-audit.ts`), not Sentry; browser auth events
(signup, login, 2FA, reset, passkeys, verification, credential changes) use
`logAuditEvent` with `db: auditDatabaseFromEnv(env)`. One denial is routine;
bursts from one principal signal probing or compromise. The audit log has hashed
ids, 180-day retention, admin-only `adminAuditLogQuery` and per-day / per-hour
failure charts on [Admin insights](https://admin-insights--kody-ops.kody.run/).
Recording sites:

- `handleMcpRequest` rejecting a resolved grant (`mcp_token_rejected`):
  unidentifiable grant, unverified email, suspended account.
- `assertCallerCanAccessCapability` (`mcp_capability_denied`): missing user,
  role, permission or flag. Every capability call passes here.

Hourly lanes fan admin events (KV cooldowns stop re-paging one spike):

| Lane                             | Implementation                                                                                      | Fires                                                                                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth_denial_alert`              | `checkAuthDenialBurstAndNotify` and `checkLoginFailureBurstAndNotify` (`app/auth-denial-alerts.ts`) | `auth.denial.burst` for MCP denials and `auth.login_failure.burst` for failed password logins. Both check for 50 failures in 60 min and use independent 6h cooldowns.                                                       |
| `email_delivery_alert`           | `checkEmailDeliveryBurstAndNotify` (`app/email-delivery-alerts.ts`)                                 | `email.delivery.burst` when platform-wide `complained` or `bounced` outcomes in 60 min cross 20 (`failed` / `rejected` excluded); 6h cooldown in `BUNDLE_ARTIFACTS_KV`. Complements the per-user pause below.               |
| `email_verification_stall_alert` | `checkEmailVerificationStallsAndNotify` (`app/email-verification-stall-alerts.ts`)                  | `user.email_verification.stalled` when an unverified person's latest verify send is still `accepted` after 60 min with no lifecycle event; pages 50 rows with a KV watermark. Bounces use `user.email_verification.failed`. |

**Deliberately not recorded:** rejections before a grant resolves (missing,
empty or unparseable bearer). Any anonymous request reaches them, so auditing
would allow unbounded D1 writes for an unattributable event. Consequence:
**token brute force or replay against `/mcp` is absent from the audit log**;
anonymous flood control belongs at the edge (Cloudflare rate limiting / WAF).

## Retired connector routes

`/@{username}/connectors/...` and `/connectors/...` return `404` for every
method, including WebSocket upgrades. Outbound tools use user-added MCP servers
(`kody.mcp["name"]`).

## Maintenance route guard

Unknown `/__maintenance/*` paths return JSON `404` instead of falling through to
the SPA shell with `200`. Known handlers compare a bearer secret.

## Secrets and user code execution (in-scope model)

- **At rest:** AES-GCM under `SECRET_STORE_KEY`, `userId`-scoped (`secrets/`).
  Ciphertexts `v2.<iv>.<ct>` bind purpose and owner via AAD (`user:<userId>`,
  `app:<slug>` for platform OAuth client secrets), so a copied row fails to
  decrypt (defense-in-depth: swaps already need DB write). Integration OAuth
  tokens and user-lane client secrets live only as ciphertext on
  `user_integrations` / `user_oauth_apps`, not `secret_entries`. Guest claim
  codes use the same seal (purpose `guest-claim-code`, context
  `guest:<personId>:claim-code`); `guest_accounts.claim_code` holds only a
  SHA-256 lookup hash.
- **Escrow:** `SECRET_STORE_KEY` is a passphrase-sealed blob in the DR bucket
  ([disaster recovery](./disaster-recovery.md),
  [secret rotation](./secret-rotation.md)); plaintext never appears in backup
  SQL, manifests or repo files.
- **Fetch gateway** (`mcp/fetch-gateway.ts`) is deny-by-default: placeholders
  fill only over HTTPS for hosts the credential allows (approved secret hosts,
  integration `requiredHosts` and `apiBaseUrl`, vault item websites).
  - Allowed spots: headers, URL path or query, text bodies (JSON-escaped,
    form-encoded), literal `{{…}}` in `multipart/*` parts; streamed bodies fill
    chunk by chunk. Percent-encoded placeholders in path, query and filled form
    components can fill. Outside those body components, the
    [legacy gateway](../../packages/worker/src/secrets/legacy-placeholder-gateway.ts)
    leaves percent-encoded body references unfilled, subject to the streaming
    scanner's limits. The
    [body scanner](../../packages/worker/src/secrets/placeholder-stream-fill.ts)
    refuses detected base64-encoded legacy placeholder openers.
  - The [placement check](../../packages/worker/src/secrets/secret-placement.ts)
    refuses placeholders in the URL host or user info and rejects plaintext HTTP
    for sites it attempts to fill. See
    [inert body references](../use/secrets-and-values.md#mentioning-placeholders-without-resolving-them)
    for text that can pass through untouched.
  - Values are redacted from response echoes (also URL-, form-, JSON-encoded)
    and fetch errors.
  - `x-kody-secret-resolution: headers-only` fills only headers; `off` skips
    resolution. The header is stripped on gateway and local native paths.
  - Policy writes (hosts, capabilities, packages) are only in the authenticated
    account UI.
  - The hostname check runs before every fetch the gateway issues, including
    redirects it follows
    ([tests](../../packages/worker/src/mcp/fetch-gateway-redirect.node.test.ts)),
    not on DNS results or runtime-followed redirects.
- **User code** runs in Worker Loader isolates without parent `env`;
  capabilities RPC back to handlers enforcing the caller's `userId`.
- **DR Admin UI:** Cloudflare Access plus in-worker `Cf-Access-Jwt-Assertion`
  verification; production restore is prepare → typed confirmation → Workflow,
  never one click.

## Inbound email spam controls

Mail is classified `accepted` or `quarantined` before subscription dispatch.

1. **Sender authentication:** only Cloudflare Authentication-Results count
   (authserv-id `*.cloudflare.net` on Email Worker `message.headers`; forged
   AR/ARC and third-party ARC seals ignored). DMARC fail, or SPF and DKIM both
   fail/softfail without DMARC, is suspect: quarantined with
   `Failed sender authentication.`. Missing or untrusted headers fail open.
   Upstream, Email Routing already rejects mail failing both SPF and DKIM and
   honors DMARC.
2. **Per-user sender rules** on RFC5322 From (exact address, or domain with
   subdomains; address beats domain; SMTP `block` also matches envelope):
   `block` rejects at SMTP before quota, `quarantine` stores flagged, `allow`
   overrides auth quarantine. No match: suspect quarantined, rest accepted. Same
   path for operator system inboxes. Rules: `email_sender_rule_*` (200 cap);
   operators `admin_system_email_sender_rule_*`.
3. **Dispatch:** accepted user mail fans `email.message.received`, quarantined
   `email.message.quarantined`; quarantined system-inbox mail is stored but
   suppresses `email.system-message.received`. Reclassification never fires
   events retroactively. Reserved-sender sends fan admin-only
   `email.system-message.sent`.
4. **Sender classification** (`classifyInboundEmailSender`): a verified,
   authenticated account email of a current org member is `member` (only
   packages they hold `package:execute` on); other DMARC-pass or aligned-SPF
   From is `inbox-owner`. Packages run only on a matching per-sender enablement,
   as its enabler (credentials checked and audited under them). DKIM-only,
   missing AR, failed auth, missing From or spoofed member runs nothing and logs
   `inbound-email-sender-unverified`.
5. **Replies:** `emailReply` refuses quarantined mail
   (`quarantined_inbound_reply`) before any send or quota, so no backscatter;
   release via `emailMessageClassify` (`accepted`) or Not spam on
   `/@<slug>/-/email`. Reply-all (`reply_all: true`) uses only stored recipients
   (never Bcc), only on threads where an authenticated message from an owner's
   verified destination had the inbox in To or Cc, else `reply_all_not_allowed`;
   capped by `replyAllThreadSendLimit` (`email/reply-all.ts`).
6. Users reclassify with `emailMessageClassify` or `/@<slug>/-/email` and delete
   with `emailMessageDelete` or the delete action there.

## Abuse controls (suspension, email pause, compute quotas)

All users share one sending domain, one Email Sending account and one Worker
egress, so one bad actor can poison shared identity.

- **Platform suspension (`users.suspended_at`)**, distinct from a community ban.
  Fail-closed everywhere: browser sessions (`readAuthenticatedAppUser` /
  `loadSessionInfo` treat it as signed out), MCP bearer (`handleMcpRequest` 403
  `account_suspended`), package-app owner resolution, webhooks (403
  `account_suspended`, rejected delivery), inbound mail (bounded
  `account-suspension` rejection event) and outbound send (throws). Background
  lanes (jobs, invocations, subscriptions, workflows, realtime hooks) share
  `resolveBackgroundMcpUser`, which throws `AccountSuspendedError` (403
  `account_suspended` for invocations, non-retryable for workflow steps); its
  60-second per-isolate cache can delay a new suspension that long. Toggle via
  audited `suspend_user` / `unsuspend_user` on `POST /admin/users.json`. Hard
  delete is separate (`adminUserAccountDelete`, admin **Delete account** modal),
  needs a one-page approval or typed-handle confirmation, and frees the handle
  immediately.
- **Outbound-email pause (`orgs.email_outbound_paused_at`).**
  `email/outbound-abuse.ts` pauses on one spam complaint or ≥5 bounces in a UTC
  day and fans `user.email_outbound.paused`. The write only transitions NULL,
  sends reject while paused, and audited `resume_email_outbound` clears it. The
  "Email delivery health" chart and `email_delivery_alert` cover platform-wide
  trends.
- **Compute quotas:** `execute_unique_workers_per_day` and
  `outbound_fetches_per_day` per org per UTC day, with public-ladder weekly caps
  (Monday–Sunday; first window hit blocks), plus an execute runaway brake (300
  calls/min per paid seat, raised by overrides):
  [entitlements](./architecture/entitlements.md).

## Accepted residual risks and out-of-scope items

Reviewed and intentionally kept. Record any change here so agents do not
relitigate them.

- **Signed sessions revoke on sign-out and password change and expire at
  absolute lifetime.** `kody_session` is a signed cookie; the only server state
  is `revoked_auth_sessions`, so there is no "log out everywhere" beyond a
  password change.
  - Sign-out revokes that session id server-side, so a copied cookie (or a copy
    renewed under the same id) fails like an invalid one. Embedded apps check
    the same revocation record. Separate browser visits to package apps and open
    file-collaboration sockets keep their own lifetimes.
  - Reset confirmation and `changePassword` revoke every MCP grant, stamp
    `users.password_changed_at`, revoke again, and delete
    `pending_email_changes`; reset also clears TOTP, passkeys and
    `oauth_connections`. Social reclaim uses the same lockout.
  - `resolveRequestAuth` rejects cookies with `issuedAt` at or before the stamp
    (missing `issuedAt` fails closed once a change exists, and counts as
    expired) or past `issuedAt` + TTL (7 days, 30 with remember-me), clearing
    the cookie. Package-app sessions expire via `expiresAt` (12h fallback).
  - `/mcp` compares the stamp with access token `createdAt` (Unix seconds), so
    old bearers fail as `invalid_token`; bearer lifetimes stay provider TTLs.
  - `changePassword` re-issues the current tab's cookie; all other sessions die.
  - Identity-acting code (OAuth authorize, provider linking, email-change
    re-mint, social start) uses `readLiveAuthSession`, never signature-only
    `readParsedAuthSession`.
- **OAuth client reset is grant-scoped.** Users reset a mismatched DCR client
  for their grants only; `deleteClient` runs only when `user_mcp_oauth_clients`
  shows they own it. Shared host clients (Cursor, Claude, Gemini) stay.
- **Account secret reveal is limited to org Owners and Admins, not
  password-reauthenticated**
  ([authentication](./architecture/authentication.md), "Account secret reveal").
- **Signup reveals registration only via the cookie.** `POST /auth`
  `mode: signup` for an existing email returns the same `200`
  (`emailVerificationRequired: true`), creates and sends nothing, audits
  `signup` / `email_exists`; only fresh signups set `kody_session`, bounded by
  the 10/min auth limit. Closing it means issuing sessions at verification, a
  larger onboarding change. Duplicate usernames (public) still `409`.
- **Turnstile tokens must match the request hostname:**
  `verifyPublicFormProtection` rejects mismatches
  (`turnstile-hostname-mismatch`), so preview or embedding-page tokens fail on
  production.
- **Sandbox `fetch` refuses non-public hosts by literal, not DNS.** Every
  gateway hop (first request, login retry, followed redirect) refuses loopback
  names and private, link-local and reserved literals (`isPublicFetchHostname`,
  `mcp/events/ssrf.ts`); token endpoints are checked on save and per request
  (`isPublicCredentialEndpoint`, loopback allowed for mocks). Private resolution
  and runtime-followed redirects (`redirect: 'follow'` without a deferred body)
  rely on `global_fetch_strictly_public`; secret requests are also
  host-allowlisted.
- **PBKDF2-SHA256 at 100k iterations**, not memory-hard: WebCrypto lacks
  argon2/scrypt and production rejects >100,000 (`NotSupportedError`; local
  workerd does not), below OWASP's 600k. Higher counts are rejected on verify;
  lower ones rehash after login (`password-upgrade.ts`), so raising needs no
  migration.
- **Browser request integrity** depends on the separate origin and token checks
  in invariant 10. Review those checks when adding a form, changing cookie
  settings or extending protocol exceptions.
- **Production `workers.dev` health probes stay reachable** (`/health`,
  `/__platform/health`, `/__runtime/health`); everything else there is `404`.
- **Role, membership and billing actions need a live person:** they declare
  `requiresLivePerson`, so job, webhook, subscription and inbound-email runs
  (and their package code) are denied even for an Owner enabler
  ([#2393](https://github.com/kody-hq/kody/issues/2393),
  [live person](./architecture/authorization.md#capabilities-that-need-a-live-person)).
- **Triggered runs never exceed the enabling credential.** Enablements store
  `enabler_scopes_json` and `enabler_profile_id` (independently); `automation()`
  (`request-context.ts`) derives runs from them, and visit tickets carry the
  visitor's scopes and profile. Only enablements with neither stay unnarrowed;
  scopes without profile still narrow.
- **Site-admin tools from automation run only for a live site admin, audited.**
  Triggered runs re-read the acting person's role from D1 despite the
  `identity/background-mcp-user.ts` cache and write an `admin` audit row naming
  trigger type and id; package apps check the publisher's live role (ADR 0104)
  ([details](./architecture/authorization.md#site-admin-capabilities-from-triggered-runs)).
- **Webhook replay protection is opt-in.** HMAC without `replay` binds no
  timestamp or delivery id, so captured payloads replay until the secret
  rotates; opt in with `replay.timestampHeader` and/or
  `replay.deliveryIdHeader`.
- **Previously cached copies of public media in third-party caches cannot be
  revoked server-side.** Before revocable icons and avatars switched to
  `public, max-age=60`, public responses carried a one-year `immutable` header.
  Worker-side `caches.default` keys were bumped so Kody's edge stops serving old
  entries, and new responses expire within 60 seconds, but copies already stored
  by visitor browsers or third-party caches while a listing or profile was
  public remain readable by those clients until their original cache lifetime
  expires.
