# Account-targeted Kody links

## Needs your attention

- **The shipped flag is global-only.** The evaluator gets no user, so the
  checked-in code cannot enforce the reported two-user rollout. Verify live
  configuration and add actor-based gating before a named pilot.
- **The gallery overrides the real menu gate.** With the flag off, users see no
  Switch account row but still see Organizations in both the avatar and rail
  menus. Leave both menus as shipped for this proposal.
- **Reauth is not target-bound today.** The add-account intent binds the current
  session, not the requested identity. Check the authenticated identity before
  resuming the link.
- **Expired accounts are only recognized while their signed roster entry
  survives.** Once it is pruned or the cookie expires, show the same result as
  for an unknown account.
- **A fragment never reaches the server.** A direct redirect inherits it; a
  prompt must carry it forward in the browser.
- **Decision: is the stable user ID acceptable in a recipient-only URL?**
  Recommend using it in v1. It is not a credential, but it is correlatable if
  forwarded or logged. Use a dedicated HMAC-derived selector instead if that
  exposure is unacceptable.
- **Existing links and package apps do not change.** Unhinted links keep their
  behavior. On package-app origins the new parameter remains app-owned. Approve
  the proposed UX before implementation.

## 1. Identifier and parameter

**Recommendation.** Accept one `authuser` value, the selected account's stable
user ID (the existing 64-character lowercase hex form). Use the familiar Google
parameter name without taking on Google's input formats. Require exactly one
valid value; blank, duplicate, and malformed values are unresolved. Match only
the verified active session and entries in the signed background roster. Never
look up an arbitrary value in the database. After a local match, use the normal
validation for that account and session.

**Alternatives rejected and why.** Email puts PII in history, logs, and
referrers, and Google compatibility is not needed. An index shifts as sessions
change. Handles are mutable. `account` is ambiguous alongside the existing
`/account` routes; `as` reads like impersonation. A versioned HMAC-derived
public selector would avoid putting the raw internal ID in URLs, but adds key
and rotation concerns. Prefer the existing ID for v1, since Kody only mints
these links for the matching recipient, not for public or shared channels.

**Grounding.** The signed active session uses `stableUserId`, email, and session
metadata
([auth-session.ts:12](../../../packages/worker/src/app/auth-session.ts#L12)).
The HTTPS-only host-prefixed background cookie holds the same identity and
session fields plus activity time, for up to four background accounts alongside
one active account
([account-switch-cookies.ts:14](../../../packages/worker/src/app/account-switch-cookies.ts#L14)).
The picker displays names and handles fetched after reading that roster and uses
ID plus index internally
([browser-account-switch.ts:151](../../../packages/worker/src/app/browser-account-switch.ts#L151);
[switch validation](../../../packages/worker/start/server/browser-account-switch.ts#L8)).

## 2. Link states

**Recommendation.** Resolve before loading the protected destination. Its
ordinary authorization rules still decide what the selected account can see.

| State                              | What the user sees and can do                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active and valid                   | A 303 to the clean destination. No prompt or special state in the page; the regular avatar identifies the active account.                                                                                                                                                                                                                                                                                                                                                                                  |
| Ready in this browser, not active  | A focused confirmation: **Continue as Alex Example** or **Stay as Sam Sample**. Explain that continuing switches Kody for this browser and reloads other Kody tabs. Staying opens the clean destination as the current account, subject to normal permissions.                                                                                                                                                                                                                                             |
| Known here, needs to sign in again | **Sign in as Alex Example** or **Use another account**. Start target-bound reauth with a same-origin POST. Bind the target and destination to the auth ceremony; check the authenticated stable ID before activating it or resuming the link. If it differs, return to a chooser with “You signed in to a different account. Choose an account to continue.” If no account is currently active, use the normal signed-out login ceremony with the same target check rather than requiring an active actor. |
| Unknown or malformed               | “This link is for an account that is not signed in on this browser.” Use the same copy whether the ID exists elsewhere or is malformed. Offer **Choose an account**, **Add account**, and **Continue as current** when applicable. If no account is active, omit Continue as current; if there are no usable roster entries, offer sign-in instead of an empty picker. No resource or hinted account details appear.                                                                                       |

**Alternatives rejected and why.** The closest alternative is an inline banner
above the page rendered as the current account: “This link was meant for Alex
Example. Switch.” It is less disruptive, but the wrong account may see a
not-found page, or may act on a resource both accounts can access. The
interstitial makes the identity choice before either case. Do not silently send
a mismatch to a generic 404 or infer a target from org access.

**Grounding.** The picker distinguishes current, ready and sign-in-again
([browser-account-switch.ts:114](../../../packages/worker/src/app/browser-account-switch.ts#L114),
[picker rows](../../../packages/worker/src/app/browser-account-switch.ts#L151)).
Invalidated sessions cannot switch; deleted, deleting, or suspended accounts are
omitted. The cookie drops expired entries on rewrite and expires with the last
live entry
([account-switch-cookies.ts:71](../../../packages/worker/src/app/account-switch-cookies.ts#L71)).
The signed-out login view shows only ready accounts
([auth-page.ts:71](../../../packages/worker/start/server/auth-page.ts#L71)).
Existing Add account can authenticate a different identity, so this proposal
needs a target-bound resume, not just an index carried through login
([intent](../../../packages/worker/src/app/browser-account-switch.ts#L296),
[session issue](../../../packages/worker/src/app/browser-account-switch.ts#L370)).

## 3. GET, confirmation, and switching

**Recommendation.** Resolution GETs never write, renew or clear cookies; they
either redirect or render the prompt. No target-scoped data, automatic form
submit, or session mutation on prefetch, HEAD, or link preview. The user must
confirm in a same-origin POST through the existing expected-actor switch
operation with a constrained link resume. Revalidate the actor (which may be
null), target, session and feature flags at submission. A stale prompt must not
switch a different account; ask the user to reopen it. Keep the usual cookie
update and broadcast/reload behavior after success. The active account changes
for later requests across the browser partition, not just for the linked tab.

**Alternatives rejected and why.** A silent GET switch lets someone else select
the recipient's browser account by causing a navigation, with cross-tab effects
and no consent. A page-only identity avoids the cookie change but splits
loaders, mutations and navigation between identities; Kody's current shell
assumes one active actor. Do not introduce two simultaneous identities.

**Grounding.** The current POST validates the origin and flag; the
implementation also checks expected actor, index/ID agreement and target session
validity
([server switch](../../../packages/worker/start/server/browser-account-switch.ts#L19),
[switch operation](../../../packages/worker/src/app/browser-account-switch.ts#L202)).
The client already broadcasts across active Kody tabs before a document
navigation
([account-change.ts:4](../../../packages/worker/start/account-change.ts#L4)).

## 4. Clean URL and safe navigation

**Recommendation.** Strip only `authuser`. Issue a relative 303 to the original
path and remaining raw query pairs, in order, for active and flag-off GETs and
after a successful document POST. Preserve repeated keys and encodings; do not
sort or rewrite the rest of the query. A 303 whose Location has no fragment
inherits the incoming fragment for the direct GET case. When a prompt is shown,
capture `location.hash` client-side, remove the hint from the address bar with
history replacement, and carry the fragment in the form or signed/opaque reauth
resume. Validate the combined local destination on submission and again before
redirect. Reuse the safe redirect helper, reject protocol-relative URLs,
backslashes and fresh-auth OAuth destinations, and limit resolution to approved,
read-only first-party page routes. Never forward a raw hinted URL as a nested
login callback.

**Alternatives rejected and why.** Leaving the hint on content pages invites
replay, copies and referrer leakage. A permanent redirect can outlive the
current session; a 307 or 308 after POST could replay a mutation. An
unconstrained `returnTo` becomes an open redirect. Server-only fragment handling
cannot recover a value the server never received.

**Grounding.** The local-path validator accepts query and hash and rejects
cross-origin and unsafe forms
([safe-redirect.ts:7](../../../packages/worker/universal/safe-redirect.ts#L7));
the adjacent OAuth check recognizes fresh-auth requirements. Existing auth
document handlers use 303
([auth-document-protocol.ts:72](../../../packages/worker/start/server/auth-document-protocol.ts#L72));
the signed-in switch currently accepts only a desktop login resume
([browser-account-switch.ts:14](../../../packages/worker/start/server/browser-account-switch.ts#L14),
[redirect branch](../../../packages/worker/start/server/browser-account-switch.ts#L59)).

## 5. Browser and edge caching

**Recommendation.** Any first-party document request with `authuser` bypasses
anonymous edge lookup and storage, including requests with no cookies, malformed
hints, or disabled flags. All resolver responses and redirects use
`Cache-Control: private, no-store`. No `Vary` on `authuser` (it is not a
header), and no shared cache key by hint or cookie. Keep the destination's
original cache policy after stripping the hint, and keep existing `Vary: Cookie`
and negotiated representation behavior where applicable. Do not store hint state
in a shared client or service-worker cache.

**Alternatives rejected and why.** Caching per hinted URL does not distinguish
different browser rosters at the same URL. Varying on cookies is not a
substitute for bypassing the Worker cache and would multiply private variants.

**Grounding.** Anonymous HTML is opt-in and ordinarily varies on Cookie;
signed-in, session-cookie-bearing, cookie-setting and non-200 responses are
no-store
([anonymous-html-cache.ts:20](../../../packages/worker/src/app/anonymous-html-cache.ts#L20),
[document policy](../../../packages/worker/src/app/anonymous-html-cache.ts#L54)).
The Worker store keys on deployment version, representation, path and raw query,
not on account identity
([anonymous-html-edge-cache.ts:36](../../../packages/worker/src/app/anonymous-html-edge-cache.ts#L36),
[cache key](../../../packages/worker/src/app/anonymous-html-edge-cache.ts#L74)).

## 6. Links Kody generates

**Recommendation.** After the resolver pilot, add one helper such as
`withAccountHint(url, recipientUserId)` at personalized first-party link
builders that know both the intended person and eligible destination. Use it
first for notification emails and browser push; use it in in-app notification
producers only when the same recipient and destination guarantees apply. In-app
links issued only for the active account do not need it. Generate push URLs per
recipient, not once for a fan-out. A recipient whose browser lacks the intended
account gets state (d), not a hidden sign-in or access grant.

**Alternatives rejected and why.** The send transport is too late to decide
whether a link is safe or personal. An org or resource can be shared across
accounts, so do not guess the user from its URL. Do not personalize shared
Discord, Factory or card links, and do not append hints to auth, verification,
or invite-token emails. Keep ordinary links in share and copy actions.

**Grounding.** The notification policy resolves a recipient user before browser
delivery
([transactional-send-policy.ts:366](../../../packages/worker/src/email/transactional-send-policy.ts#L366));
push accepts an optional URL and the service worker opens same-origin targets
([deliver.ts:26](../../../packages/worker/src/push/deliver.ts#L26),
[push-sw.js:25](../../../packages/worker/public/push-sw.js#L25)). Existing
builders include machine notices, email verification and invite messages
([notice-delivery.ts:63](../../../packages/worker/src/execution-contexts/notice-delivery.ts#L63),
[email-verification-tokens.ts:27](../../../packages/worker/src/identity/email-verification-tokens.ts#L27),
[messages.ts:528](../../../packages/worker/src/app/email/messages.ts#L528)).
There is no shared product Discord or Factory card link builder in the paths
reviewed here; Factory card pages are a hosted app.

## 7. Package origins, desktop and CLI

**Recommendation.** On `kody.run` and custom package-app origins, v1 ignores
`authuser`; do not strip it or treat it as a Kody directive there. Any future
package-app integration should resolve and confirm on the main Kody origin
before using the existing authorized handoff. Existing package cookies do not
change when the main browser switches. Desktop first-party pages use the same
resolver within Electron's `persist:kody` partition, independent of the system
browser. Keep native sign-in and CLI `kody login`, credentials, and org
selection unchanged.

**Alternatives rejected and why.** Do not share the roster across origins, pass
the selector through a handoff as proof of identity, or treat a desktop browser
switch as a CLI credential change. Each would cross an existing authentication
boundary.

**Grounding.** Hosted apps use a short-lived, user- and package-bound handoff
and a per-app host-only cookie
([package-app-handoff.ts:10](../../../packages/worker/src/app/package-app-handoff.ts#L10),
[package-app-session.ts:120](../../../packages/worker/src/app/package-app-session.ts#L120)).
Desktop has a separate partition and verifier-bound exchange; a CLI grant can
establish a desktop session, but it is not shared browser state
([desktop main.cjs:161](../../../packages/desktop/main.cjs#L161),
[desktop browser-login.cjs:58](../../../packages/desktop/browser-login.cjs#L58),
[Desktop sign-in with the CLI](../../contributing/architecture/authentication.md#desktop-sign-in-with-the-cli)).

## 8. Feature flags and menu roles

**Recommendation.** If browser account switching or `authuser-links` is off, the
first-party resolver strips the hint via 303 and opens the destination as the
current account or uses ordinary signed-out routing. No link prompt, new switch
UI, or account lookup. The avatar remains the account switcher and the rail
remains the workspace switcher. Propose a separate follow-up to trim avatar
Organizations once non-workspace and mobile navigation offer an equivalent
workspace entry point.

**Alternatives rejected and why.** Do not enable account switching merely by
visiting a hinted link. Do not remove the duplicate avatar group in this
project: the avatar links go to workspace home and appear on surfaces without
the rail, while the rail normally preserves the current section.

**Grounding.** The earlier Factory card chose the in-place Accounts picker over
a flyout, while preserving account-scoped org lists. The shipped flag is
global-only by registry and null-user evaluation
([registry.ts:93](../../../packages/worker/universal/feature-flags/registry.ts#L93),
[browser-account-switch.ts:61](../../../packages/worker/src/app/browser-account-switch.ts#L61)).
The gallery preview bypasses the normal flag-and-hydration gate
([ui-gallery.tsx:375](../../../packages/worker/start/pages/ui-gallery.tsx#L375),
[org-switcher.tsx:295](../../../packages/worker/start/components/org-switcher.tsx#L295));
Organizations is a separate menu group
([org-switcher.tsx:231](../../../packages/worker/start/components/org-switcher.tsx#L231),
[workspace-switcher.tsx:65](../../../packages/worker/start/components/workspace-switcher.tsx#L65)).

## 9. Privacy and abuse controls

**Recommendation.** Match only the browser's own verified active session and
signed roster; never show a target name unless locally matched. Unknown,
malformed and no-longer-recognized IDs get the same generic result, without
confirming global existence. Set `Referrer-Policy: no-referrer` on the resolver,
interstitial and redirects, strip before destination rendering, and avoid
external embeds on prompt pages. Scrub `authuser` values at first ingress from
request logs, Sentry URLs, breadcrumbs and telemetry; count outcomes without IDs
or raw destination queries. A copied or forwarded link can still reveal the ID,
and the hint does not authorize any action. Rate-limit switch and reauth-start
POSTs per IP and session, with existing sign-in throttles still in place. Fail
closed on stale state and cross-origin submissions.

**Alternatives rejected and why.** Global lookup, differing error copy and
displaying a URL-supplied identity can create an existence oracle. Redacting
logs without cleaning browser URLs does not address referrers and sharing. The
opaque selector alternative reduces raw-ID exposure but does not remove the need
for these controls.

**Grounding.** Signed roster parsing rejects invalid and duplicate rows
([account-switch-cookies.ts:44](../../../packages/worker/src/app/account-switch-cookies.ts#L44)).
Existing switch actions verify same origin and expected actor; they are not a
substitute for the proposed log scrubbing and rate limits
([auth-document-protocol.ts:17](../../../packages/worker/start/server/auth-document-protocol.ts#L17),
[browser-account-switch.ts:202](../../../packages/worker/src/app/browser-account-switch.ts#L202)).

## 10. Tests, rollout, and boundaries

**Recommendation.**

- **Unit and server tests:** strict parsing, repeated keys and preservation of
  raw query order; active, ready, expired, revoked, password-invalidated,
  missing, malformed and flag-off states; safe path and fragment validation;
  fresh-auth exclusions; cache bypass on read and write with and without
  cookies; identical unknown/malformed behavior and redacted telemetry. Verify
  GET/HEAD never emit mutation cookies and that POST rejects cross-origin, stale
  actor and stale target; verify rate-limit behavior and no account lookup for
  unknown selectors.
- **Browser tests:** all four states, switches from an active or signed-out
  browser, flag on/off, matching and mismatched reauth, direct and prompted
  fragment preservation, normal destination permissions for both accounts,
  two-tab reload, and accessibility at desktop/mobile widths. Check that
  untargeted navigation, desktop auth and package-app URLs still behave
  normally. When Phase 2 begins, test per-recipient email/push URLs and ensure
  shared or token-bearing links are unchanged.
- **Phase 1:** after approval, add real per-user flag evaluation first, then
  ship the resolver behind `browser-account-switching` and a default-off
  `authuser-links` sub-flag. Use the current actor's eligibility; for a
  signed-out browser use a pilot eligibility marker previously set by a trusted
  rollout path or stay disabled, never infer eligibility from the query. Pilot
  hand-built links, observe counts for prompt outcomes, stale actor and reauth
  mismatch, and confirm no caching or URL leakage. Roll back by turning the
  sub-flag off; already issued links fall back to the clean destination.
- **Phase 2:** enable opted-in personalized email and push builders when the
  resolver is broadly available for recipients. Keep sender-side hint generation
  independently stoppable.
- **Phase 3:** consider a separate package-app main-origin entry and handoff
  proposal after the browser rollout. No package-app change is approved by this
  plan.

**Alternatives rejected and why.** Do not enable global account switching or
start emitting hinted links before the resolver and its failure paths have been
proven in the pilot. Avoid shipping cross-origin and menu changes in the same
rollout.

**Grounding.** Extend the existing cookie and switch suites
([account-switch-cookies.node.test.ts](../../../packages/worker/src/app/account-switch-cookies.node.test.ts),
[browser-account-switch.node.test.ts](../../../packages/worker/src/app/browser-account-switch.node.test.ts))
and browser coverage
([browser-account-switch.spec.ts](../../../e2e/browser-account-switch.spec.ts)).
Add targeted server coverage alongside the existing
[auth document tests](../../../packages/worker/start/server/auth-document-protocol.node.test.ts)
and
[cache tests](../../../packages/worker/src/app/anonymous-html-cache.node.test.ts).

**Out of scope:** page-only or automatic switching; email, handle, or index
aliases; changing permissions, public link formats, URL behavior without the
parameter, or the roster cookie schema; durable memory of signed-out accounts;
reorganizing either menu; package-app behavior in v1; CLI and native desktop
login changes.

### Mockups

[Contact sheet](mockups/contact-sheet.png) and
[state source](authuser.mockup.tsx). Five states, each rendered in light and
dark on desktop and mobile. The banner is an alternative, not an additional step
in the recommended flow.

```sh
npm run mockup -- docs/plans/authuser/authuser.mockup.tsx
```
