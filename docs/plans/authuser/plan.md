# Account-targeted Kody links

## Needs your attention

- **Open decision: should a link switch the whole browser without
  confirmation?** The proposed qualifying GET switches automatically, but
  navigation checks cannot prove intent. Unlike Google's URL-scoped selection,
  this would change the active account in other Kody tabs. The manual picker and
  its expected-actor POST stay as shipped.
- **The shipped flag is global-only and effectively off.** A read-only
  production APP_DB check on December 10, 2026 found no global row and two
  enabled user override rows, with none disabled. The shipped null-user
  evaluation ignores those overrides and falls back to the off default.
- **The gallery bypasses the real menu gate.** With the flag off, the real menu
  hides Switch account but still lists Organizations in the avatar and rail.
  This proposal changes neither menu.
- **Renewal and missing accounts follow the normal path.** Keep the current
  account if present; otherwise protected pages use ordinary login. The link
  does not bind the login identity.
- **Fragments do not reach the server.** Preserve them through the clean
  redirect and verify the ordinary login round trip carries them too.
- **Support both the stable user ID and the current username.** Kody-generated
  links should use the stable ID. Public usernames let others construct links,
  but are visible to anyone who sees the URL and do not pin a person forever.
- **Unhinted links and package-app URLs stay as they are.**

## 1. Identifier and parameter

**Recommendation.** Keep `authuser`. Gmail accepts a known account identifier
such as an email address; Kody accepts `authuser=<stable-user-id>` or
`authuser=<current-username>`. A public username lets a third party build a link
without knowing the stable ID.

- **Stable ID:** Decode the single query value and trim outer whitespace.
  Exactly 64 lowercase hexadecimal characters identify a stable ID. Compare it
  directly against the verified active session and signed background roster. Do
  not retry an unmatched ID as a username.
- **Username:** Otherwise, use Kody's trim and lowercase normalization, then
  check its canonical format: 3 to 32 ASCII letters, digits, and single hyphens,
  with alphanumeric ends and no consecutive hyphens. Match the normalized
  current username, without an `@` prefix or any organization slug alias. The
  lengths cannot overlap; a shorter all-hex username is still a username.

The cookies store stable IDs, not usernames. For an eligible username hint, load
current usernames by the deduplicated IDs in the verified active session and
signed roster, at most five total. This takes one bounded user-row read when the
roster is nonempty; reuse those rows for target validation within the request.
Use a fresh read rather than a cross-request username cache. Never query by the
input name, look outside the roster, or follow old names or profile redirects.
Both forms still require a live session and the same account readiness checks.

**Changed username.** Ordinary profile edits cannot rename a user. Personal
organization conversion assigns a new personal username and leaves the old
handle with the team, so the old username uses the normal fallback. The legacy
username redirects table was removed. Deleted-account identity release can free
a handle. If another account later claims that username and is signed in here,
an old link selects the current holder, not the original owner, even if there is
an entry for the original owner under another name. A stale roster entry for a
deleted account cannot match. This is appropriate for links explicitly addressed
to the current username; use the stable ID for links meant to follow a
particular person.

**Alternatives rejected and why.** Email exposes PII; we do not need syntax
compatibility with Gmail. Roster indexes shift. Historical aliases could select
someone other than the current holder. `account` is ambiguous alongside
`/account` routes; `as` reads like impersonation.

**Grounding.** The picker already loads usernames by roster ID
([auth session](../../../packages/worker/src/app/auth-session.ts#L12),
[roster](../../../packages/worker/src/app/account-switch-cookies.ts#L14),
[roster user read](../../../packages/worker/src/app/browser-account-switch.ts#L85)).
See the
[stable ID format](../../../packages/shared/src/owner-person-ids.ts#L31),
[handle rules](../../../packages/shared/src/handle-rules.ts#L14),
[profile rename guard](../../../packages/worker/src/app/handlers/account-profile.ts#L66),
[organization conversion](../../../packages/worker/src/orgs/convert-personal-org.ts#L764),
[identity release](../../../packages/worker/src/identity/deleted-account-identity-release.ts#L179),
and
[legacy redirect removal](../../../packages/worker/migrations/0098-drop-username-redirects.sql).

## 2. Link states

**Recommendation.** Resolve eligible main-origin document navigations before
loading the destination. Its ordinary authorization still decides what the
active account can see. No confirmation, banner, chooser, or message page.

| State                                             | Behavior                                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Active and valid                                  | 303 to the clean destination. No account change.                                                                                     |
| Ready in this browser, not active                 | Switch automatically on the qualifying GET and publish the new cookies on the 303 to the clean destination.                          |
| Session needs renewal or is otherwise unavailable | Strip the hint without switching. Open the destination as the current account if present; otherwise use ordinary signed-out routing. |
| Unknown, blank, duplicate, or malformed           | Same fallback as renewal. No hint lookup or special message.                                                                         |

A protected destination's ordinary signed-out routing redirects to login with
the clean destination as `redirectTo`. Sign-in is not target-bound. A ready
background account can be promoted even without an active account, subject to
the same navigation and flag gates.

**Alternatives rejected and why.** A prompt, banner, or chooser adds the step
Kent rejected. A target-specific reauth flow would change the normal login path.
Do not infer an account from organization access.

**Grounding.** Readiness depends on the live session and user; expired entries
can disappear on roster rewrite or cookie expiry. The existing login redirect
carries a local resume path
([readiness](../../../packages/worker/src/app/browser-account-switch.ts#L114),
[roster expiry](../../../packages/worker/src/app/account-switch-cookies.ts#L71),
[login redirect](../../../packages/worker/src/app/auth-redirect.ts#L11)).

## 3. Automatic GET switching and navigation safeguards

**Recommendation.** For an eligible GET on an approved, read-only first-party
page route, read the current validated session and signed roster. Share the
switch internals without calling the manual server function over HTTP: recheck
the selected roster entry's stable ID, live session and user, and personal
organization binding. Reuse the active and roster cookie update on the 303. The
new account applies to later requests in the whole browser partition, not just
the linked tab.

This is a state-changing GET. It does not have the manual POST's same-origin
check or independently supplied expected actor. The live actor and verified
roster from the request do not replace those checks. Keep the manual POST
unchanged. Concurrent navigations can race; the last cookie update accepted by
the browser wins. Rate-limit auto-switch attempts by IP and session, or by
verified roster session when signed out. On a denied, stale, or throttled
attempt, do not set switch cookies and use the clean fallback.

| Navigation source                          | Mitigation without new UI                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link previews, unfurlers, and probes       | Only a top-level document GET with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document` can switch. HEAD, credentialless requests without a signed roster, and requests lacking required metadata cannot switch.                                                                                                                   |
| Prefetch, prerender, and speculation rules | Exclude hinted URLs from Kody preloads and speculation rules. If `Sec-Purpose` or legacy `Purpose` marks prefetch or prerender, return an empty, private, no-store response without switching or following the clean destination. Verify a later real navigation requests the hinted URL again.                                         |
| Third-party navigation and subresources    | Images, fetches, and iframes cannot switch. For `Sec-Fetch-Site` values `cross-site`, `same-site`, and `none`, require `Sec-Fetch-User: ?1`. Require recognized Fetch Metadata even for same-origin requests. If required metadata is missing or unexpected, fall back without switching; strip the hint on normal document navigation. |

SameSite=Lax still allows cookies on a cross-site top-level GET. Requiring
activation for non-same-origin navigations blocks many automatic loads, but does
not distinguish a genuine email click from a misleading third-party link the
user clicks. A third party with a usable selector can still cause a switch among
accounts already signed in here. A public username makes that link easier to
construct. It cannot add accounts or bypass destination permissions. Fetch
Metadata is a browser signal, not a credential. If Kent does not accept the
residual risk, a first-party signature remains an option for browser-wide
switches, but requiring it would prevent unsigned third-party links from
switching in that mode. The no-confirmation decision remains open.

**Other tabs.** A 303 cannot send a browser broadcast. On success, issue a
short-lived signed switch marker bound to the new active session. The
authenticated first-party shell can consume it and reuse the existing broadcast
channel to reload other tabs, without navigating the current tab again. Do not
put the marker in the URL or include account IDs in the broadcast. If delivery
is unavailable, other tabs get the new actor on their next request. Verify stale
UI cannot apply an action as the new actor before piloting.

**Alternatives and trade-offs.** An unconditional GET would also switch on
background requests. A confirmation POST better protects intent but adds the
step Kent wanted to avoid. Google keeps the account in the URL (`authuser` or an
account path such as `/u/N`), so selection applies to that page or tab instead
of changing the browser-wide default. A URL-scoped Kody alternative would
resolve the actor from the hint per request, preserve the hint on in-page
navigation, and leave the active cookie unchanged. It would avoid switching
other tabs but require propagating and validating the selected actor in loaders,
actions, and links instead of relying on Kody's single active session. It also
keeps the selector visible longer. It remains an option, not the flow specified
here.

**Grounding.** The manual POST checks same origin, expected actor, and roster
index/ID agreement before the target's validity and organization binding checks
([server function](../../../packages/worker/start/server/browser-account-switch.ts#L19),
[switch operation](../../../packages/worker/src/app/browser-account-switch.ts#L202)).
The active and background cookies are Lax
([active](../../../packages/worker/src/app/auth-session.ts),
[background](../../../packages/worker/src/app/account-switch-cookies.ts)).
Ordinary first-party HTML uses `frame-ancestors 'none'` and
`X-Frame-Options: DENY`; these prevent rendering, not server side effects before
the browser sees the response
([render.ts:3](../../../packages/worker/src/app/render.ts#L3),
[security headers](../../../packages/worker/src/app/security-headers.ts#L61)).
The existing broadcast originates in the client
([account-change.ts:4](../../../packages/worker/start/account-change.ts#L4)).

## 4. Clean URL and safe navigation

**Recommendation.** For a handled document navigation, strip only `authuser` and
send a relative 303 to the same path and remaining raw query pairs. Keep their
order, repetitions, and encoding. A Location without a fragment inherits the
incoming fragment in the browser. On login fallback, the server passes the clean
path and query as `redirectTo`. A server-only resume cannot preserve the
fragment through sign-in. If needed, carry the inherited `location.hash` into
the validated local resume in the existing login page, without showing different
UI or sending it in a provider URL.

Use the safe redirect validator for the clean local path and login resume.
Reject protocol-relative targets, backslashes, and unsafe encoded characters.
Never switch on auth, mutation, or fresh-auth OAuth routes. Never pass a hinted
URL as a nested login callback.

**Alternatives rejected and why.** Keeping the hint invites replay and referrer
leakage. A permanent redirect can outlive the session. An unconstrained resume
path can become an open redirect.

**Grounding.** Kody already has local-path validation, a fresh-auth OAuth check,
and document 303s. Login currently reads `redirectTo` from the query
([safe redirect](../../../packages/worker/universal/safe-redirect.ts#L7),
[document redirect](../../../packages/worker/start/server/auth-document-protocol.ts#L72),
[login page](../../../packages/worker/start/pages/login.tsx#L152)).

## 5. Browser and edge caching

**Recommendation.** Bypass anonymous edge cache lookup and storage for any
main-origin request carrying `authuser`, including flag-off, malformed,
cookie-free, HEAD, and speculative requests. Use
`Cache-Control: private, no-store` on all resolver responses, including
redirects. No shared key by hint or cookie and no `Vary` on a query parameter.
The clean destination retains its ordinary policy, including existing
`Vary: Cookie` where applicable. Do not store hint state in a shared client or
service-worker cache.

**Alternatives rejected and why.** Caching by hinted URL mixes rosters. Keying
on cookies is not a substitute for bypass and multiplies private variants.

**Grounding.** Anonymous HTML caching is opt-in; session-cookie-bearing,
cookie-setting, and non-200 responses are no-store. The Worker key uses
deployment, representation, path, and raw query
([HTML policy](../../../packages/worker/src/app/anonymous-html-cache.ts#L20),
[edge cache](../../../packages/worker/src/app/anonymous-html-edge-cache.ts#L36)).

## 6. Links Kody generates

**Recommendation.** After the pilot, use a helper such as
`withAccountHint(url, recipientUserId)` to emit the stable ID in personalized
first-party builders that know the intended person and eligible destination. Use
usernames for hand-built and third-party links. Start with notification email
and browser push. In-app links for the current account need no hint; any future
eligible in-app builder should use a full document link rather than a loader
fetch. If the recipient has no matching session here, use the normal
clean-destination fallback.

**Alternatives rejected and why.** The transport cannot judge resource
eligibility. Do not guess the recipient from an organization URL or personalize
shared Discord, Factory, card, or copy links. Do not modify auth, verification,
or invite-token links.

**Grounding.** Notification delivery already resolves a user per recipient. Push
carries an optional URL, and its service worker opens same-origin targets
([notification policy](../../../packages/worker/src/email/transactional-send-policy.ts#L366),
[push delivery](../../../packages/worker/src/push/deliver.ts#L26),
[push navigation](../../../packages/worker/public/push-sw.js#L25)).

## 7. Package origins, desktop, and CLI

**Recommendation.** Ignore `authuser` on `kody.run` and custom package-app
origins without stripping it; it is app-owned there. Any future support should
resolve on the main origin before the authorized handoff. Existing package
cookies do not change when the main browser switches. Desktop first-party pages
use the same navigation rules in Electron's `persist:kody` partition. CLI and
native sign-in stay unchanged.

**Alternatives rejected and why.** Do not share the roster across origins, treat
the hint as proof of identity for a handoff, or change CLI credential selection
when a browser switches.

**Grounding.** Package apps use a short-lived user- and package-bound handoff
and a per-app host-only cookie. Desktop has a separate cookie partition and
verifier-bound sign-in
([handoff](../../../packages/worker/src/app/package-app-handoff.ts#L10),
[package session](../../../packages/worker/src/app/package-app-session.ts#L120),
[desktop partition](../../../packages/desktop/main.cjs#L161),
[desktop sign-in](../../../packages/desktop/browser-login.cjs#L58),
[CLI grants](../../contributing/architecture/authentication.md#desktop-sign-in-with-the-cli)).

## 8. Feature flags and menu roles

**Recommendation.** With browser account switching or `authuser-links` off,
strip the hint via 303 and use ordinary destination routing, with no hint-driven
account lookup. Keep the shipped manual switcher unchanged. The rail stays the
workspace switcher. Revisit avatar Organizations only after equivalent
non-workspace and mobile navigation exists.

**Alternatives rejected and why.** A link must not enable switching itself.
Removing the avatar group here would affect surfaces without the rail and remove
an entry point that opens workspace home instead of preserving the current
section.

**Grounding.** The flag is declared global-only and defaults off. Shipped switch
code passes a null user; the evaluator reads only the global row. Production
APP_DB has no global row for this flag and has two enabled user overrides, which
this code does not read
([registry](../../../packages/worker/universal/feature-flags/registry.ts#L93),
[switch gate](../../../packages/worker/src/app/browser-account-switch.ts#L61),
[evaluator](../../../packages/worker/src/feature-flags/service.ts#L332)). The
gallery preview bypasses the real flag and hydration gate. Organizations remains
a separate group
([gallery](../../../packages/worker/start/pages/ui-gallery.tsx#L375),
[avatar](../../../packages/worker/start/components/org-switcher.tsx#L231),
[avatar gate](../../../packages/worker/start/components/org-switcher.tsx#L295),
[rail](../../../packages/worker/start/components/workspace-switcher.tsx#L65)).

## 9. Privacy and security

**Recommendation.** Use only the verified active session and signed roster.
Renewal, unavailable, unknown, and malformed hints use the same fallback. A
local switch is observable in a browser that already has that account, not proof
that an arbitrary account exists. Set `Referrer-Policy: no-referrer` on resolver
responses and redact `authuser` at first ingress from logs, Sentry, breadcrumbs,
and telemetry. Strip either form before rendering the destination. Anyone who
sees the URL can see the username, including in a forwarded link, shared
screenshot, history, log, or referrer. A stable ID is also visible and
correlatable. Record aggregate outcomes without selectors or raw query strings.
The hint is not a credential. Rate-limit GET switches as in Section 3 and retain
manual and sign-in protections.

**Alternatives rejected and why.** A global lookup or distinct error could be an
existence oracle. Redaction and referrer controls reduce exposure, but cannot
make the original link private. A public username does not prove intent.

**Grounding.** Signed roster parsing rejects invalid and duplicate rows; manual
mutations continue to use the origin checks
([roster parser](../../../packages/worker/src/app/account-switch-cookies.ts#L44),
[origin check](../../../packages/worker/start/server/auth-document-protocol.ts#L17)).

## 10. Tests, rollout, and boundaries

**Recommendation.**

- **Unit and server:** strict parsing and disjoint formats, username case
  normalization, bounded roster reads, rename and reuse, no historical alias
  matching, raw query preservation, all account states, safe resume and excluded
  auth routes, cache bypass on both lookup and store, no arbitrary account
  lookup, and redaction. Only an eligible ready-target GET may set switch
  cookies. Cover missing headers, rate limits, HEAD, speculation, subresources,
  frames, and cross-origin navigation with and without user activation. Keep
  manual POST checks for stale actor, stale target, and origin.
- **Browser:** all states with flags on/off, normal login fallback, fragments on
  direct redirects and through login, ordinary authorization, cross-tab reload
  and concurrent switches, speculative fetch followed by a real click, and
  desktop, package, and unhinted regression coverage. In phase 2, verify
  per-recipient URLs and unchanged shared/token links.
- **Phase 1:** fix actor-aware flag evaluation before a named pilot. Gate the
  resolver behind browser account switching and a default-off `authuser-links`
  flag. Use the current actor's eligibility, not the hint; without an active
  actor require trusted browser pilot eligibility or stay disabled in the pilot.
  Start with hand-built links and aggregate switch, suppression, fallback, and
  throttle counts. Turning off the sub-flag makes issued links open clean
  without switching.
- **Phase 2:** after the pilot, start personalized email and push with stable ID
  hints behind a separate generation off switch.
- **Phase 3:** consider main-origin package-app entry and handoff separately.

**Alternatives rejected and why.** Do not turn on global account switching to
work around missing per-user evaluation, or generate links before the pilot
proves the navigation safeguards and fallbacks.

**Grounding.** Extend the existing
[cookie](../../../packages/worker/src/app/account-switch-cookies.node.test.ts),
[switch](../../../packages/worker/src/app/browser-account-switch.node.test.ts),
[browser](../../../e2e/browser-account-switch.spec.ts),
[auth document](../../../packages/worker/start/server/auth-document-protocol.node.test.ts),
and
[cache suites](../../../packages/worker/src/app/anonymous-html-cache.node.test.ts).

**Out of scope for the proposed flow:** new UI, URL-scoped identity,
target-bound login, email or index aliases, changing permissions or the roster
schema, reorganizing menus, package-app behavior in v1, and CLI or native
desktop login changes.
