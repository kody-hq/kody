# 0068: Credentials own placement; scoped clients replace slots and assignments

- **Status:** accepted
- **Date:** 2026-10-11
- **Amended:** 2026-10-12 through 2026-11-27; see [Amendments](#amendments)
- **Supersedes in part:** [0021](./0021-publish-gated-package-composition.md)
  (credential authority for the opt-in types used through scoped clients), and
  credentials plan v4 section 3.3 (assignments) and section 3.4 (placeholder
  grammar). The v4 plan lives outside this repo.

This record is the source of truth for the credentials model. Credentials plan
v4 still holds for personal credentials (3.2), enablements, the one
`resolveCredential` door, audit, and leak tests, except where this record
changes them. The rule is: do not break people while improving things for the
future. Key credentials (today's secrets and their placeholders) keep working
through the compatibility period, with the authority rules of the records this
one supersedes in part.

The full specification, with every amendment, is in
[Credentials architecture](../architecture/credentials.md). This record keeps
the decision and why it was made.

## Context

Package code reaches credentials through `{{secret:NAME}}` and
`{{integration-token:NAME}}` placeholders. The fetch gateway fills them anywhere
in an HTTPS request to an allowed host: headers, the URL path and query, and
text bodies. Code therefore decides where a value goes. Echo redaction is
exact-match and covers only the response to the same fetch, so it cannot close
that class on its own.

Plan v4 answered with manifest slots (`kody.credentials`), org assignments of a
credential to each slot (3.3), and a placeholder grammar keyed by slot (3.4).
Assignments add a mapping table, saved bindings, and a package-level grant that
stands in for the actor's Use. This record replaces that with credentials that
own their hosts and placement, and a scoped client as the surface for the new
credential types.

The first version of this record also retired placeholders at a cutover. Kent
amended it on 2026-10-12: placeholders are the Key type and stay, and the new
types are more secure options that owners opt into.

Baseline: [#3210](https://github.com/kentcdodds/kody/pull/3210) (`77a82ed3`)
requires the actor's Use on CLI local execute even when a package id is stamped,
and [#3169](https://github.com/kentcdodds/kody/pull/3169) (`0d140d22`) enforces
per-resource Use when resolving org credentials. This record builds on both.

## Decision

In short:

- **Key** is today's secret, and it keeps working permanently: placeholders fill
  anywhere in an HTTPS request to one of its allowed hosts. There is no cutover
  that removes it.
- The other types (`header` / `basic` / `query` inject through a scoped
  `credential(key)` client, OAuth through a client, `url`, `login`, and
  `signing`) are more secure options, not a forced migration. With them a
  credential owns its hosts and placement (never the body) and code never
  decides where a value goes.
- Through a scoped client, the actor's Use plus `package:execute` is the only
  authority and package stamps grant nothing.
- Callers pick among candidates with a call map; triggers store the pick in an
  enablement. Zero or several candidates is a structured error, never a default.
- Slots as grants, assignments, and saved bindings are not built. By-name grants
  stay. Nothing is scheduled for removal.

The specification is in
[Credentials architecture](../architecture/credentials.md#specification).

## Consequences

- One door, four primitives, no mapping tables. Owners who opt into the new
  types get placement owned by the credential, which keeps values out of request
  bodies and paths for those credentials.
- Nobody is broken: Key placeholders, by-name grants, and today's package
  authority keep working, and suggestions are optional.
- Through a scoped client, authority is uniform: the actor's Use plus
  `package:execute`. Key placeholders keep the package authority that
  [0021](./0021-publish-gated-package-composition.md) records.
- Interactive calls through a client can hit `credential_ambiguous` after a
  second matching credential is added; the error carries a ready-to-retry call.
  Enablements do not drift.
- Two lanes stay side by side on purpose: Key placeholders and scoped clients.
- Kent decides each user-visible change before it ships.

**Revisit-if** a placement appears that no resolver kind can express without
returning a value to code.

## Amendments

Each amendment is a decision by Kent unless it names someone else. The rules
they set are in
[Credentials architecture](../architecture/credentials.md#amendments).

- [2026-10-12: manifest need `kind` is optional; unbound errors link to a creation page; MCP servers are credentials; webhook URLs are identities](../architecture/credentials.md#amendment-2026-10-12).
- [2026-10-13: call maps and pinned needs](../architecture/credentials.md#amendment-2026-10-13-call-maps-and-pinned-needs).
- [2026-10-13: credential mappings](../architecture/credentials.md#amendment-2026-10-13-credential-mappings).
- [2026-10-13: credential needs publish pause](../architecture/credentials.md#amendment-2026-10-13-credential-needs-publish-pause).
- [2026-10-15: credential-need enforcement](../architecture/credentials.md#amendment-2026-10-15-credential-need-enforcement).
- [2026-10-16: webhook multi-instance per declared name](../architecture/credentials.md#amendment-2026-10-16-webhook-multi-instance-per-declared-name).
- [2026-10-16: owner credentials for app visitors](../architecture/credentials.md#amendment-2026-10-16-owner-credentials-for-app-visitors).
- [2026-10-16: stamped packages fail closed](../architecture/credentials.md#amendment-2026-10-16-stamped-packages-fail-closed).
- [2026-10-17: per-credential fill placement](../architecture/credentials.md#amendment-2026-10-17-per-credential-fill-placement).
- [2026-10-20: package manifest fill placement](../architecture/credentials.md#amendment-2026-10-20-package-manifest-fill-placement).
  (Cole.)
- [2026-10-24: package apps run as their publisher](../architecture/credentials.md#amendment-2026-10-24-package-apps-run-as-their-publisher).
- [2026-10-27: dependency needs use the entry package's mappings](../architecture/credentials.md#amendment-2026-10-27-dependency-needs-use-the-entry-packages-mappings).
- [2026-10-27: secret-provider slots](../architecture/credentials.md#amendment-2026-10-27-secret-provider-slots).
- [2026-10-27: widening placement and changing inject are website-only](../architecture/credentials.md#amendment-2026-10-27-widening-placement-and-changing-inject-are-website-only).
- [2026-10-27: placement enforcement](../architecture/credentials.md#amendment-2026-10-27-placement-enforcement).
- [2026-10-27: derived tokens come back sealed](../architecture/credentials.md#amendment-2026-10-27-derived-tokens-come-back-sealed).
- [2026-10-28: owner placement approval links](../architecture/credentials.md#amendment-2026-10-28-owner-placement-approval-links).
- [2026-10-29: placeholders and createAuthenticatedFetch resolve granted personal credentials](../architecture/credentials.md#amendment-2026-10-29-placeholders-and-createauthenticatedfetch-resolve-granted-personal-credentials).
- [2026-10-29: personal connections through an org's OAuth app](../architecture/credentials.md#amendment-2026-10-29-personal-connections-through-an-orgs-oauth-app).
- [2026-10-29: `login` is Kody-managed OAuth refresh](../architecture/credentials.md#amendment-2026-10-29-login-is-kody-managed-oauth-refresh).
- [2026-11-19: Credential reference sunset](../architecture/credentials.md#amendment-2026-11-19-credential-reference-sunset).
  This supersedes the permanent placeholder and fill-anywhere commitments in the
  decision above: stable credential ids, and a gated placeholder sunset.
- [2026-11-27: prefix needs for the enforcement rollout](../architecture/credentials.md#amendment-2026-11-27-prefix-needs-for-the-enforcement-rollout).
