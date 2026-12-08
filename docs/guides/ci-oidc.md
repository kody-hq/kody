---
id: ci_oidc
title: CI OIDC token exchange
summary:
  Let a CI job act as one of your profiles without storing a Kody token. The job
  trades its short-lived OIDC token for a short-lived profile token.
category: platform
audience: agents
---

# CI OIDC token exchange

A CI job should not keep a long-lived Kody token in its secrets. With CI OIDC
token exchange (also called trusted publishing), the job asks its CI system for
a short-lived OIDC token, and Kody trades it for a short-lived token bound to
one of your [profiles](./profiles.md). The job then runs as that profile, with
the same grants, parent caps, and audit as any other profile token.

This is behind the `ci-oidc-exchange` feature flag while it is new.

## How it works

1. You add a **trust rule** to a profile: an issuer plus claim conditions.
2. The CI job requests an OIDC token whose audience is
   `https://kody.codes/@<org>`.
3. The job runs `kody auth oidc --org <org> --profile <name>` (or the setup-kody
   action). The CLI sends the token to `POST /v1/oidc/token`.
4. Kody checks the token and the rule (see [Checks](#checks)) and returns a
   `kody_at_` token bound to the profile.
5. When that token expires, the CLI requests a fresh OIDC token and exchanges
   again. There is no refresh token.

### Checks

In order, the [exchange](../../packages/worker/src/ci-oidc/exchange.ts) checks
the org, the issuer, the signature (and any key pins), the audience, the token's
times (at most 2 hours left), that it has a `jti`, the profile, the feature
flag, a matching trust rule, the issuer's refusals, and that the profile is
active. Only then does it record the `jti`, so each token exchanges once and a
refused token leaves it unused
([tests](../../packages/worker/src/ci-oidc/exchange.node.test.ts)).

## Issuers

- **Built-in:** GitHub Actions (`https://token.actions.githubusercontent.com`).
  Every org can use it.
- **Custom:** an org owner or admin adds any other OIDC issuer with
  `profileOidcIssuerCreate`, picking a claim preset (`gitlab`, `circleci`,
  `buildkite`, or `generic`). Custom issuers are labeled custom and always show
  their URL. A built-in issuer URL cannot be added as custom, and an org can
  have at most 10 custom issuers.

Kody fetches discovery documents and keys over HTTPS only, from public hosts
only, never follows redirects, and caps size and time
([verifier](../../packages/worker/src/oidc-external/jwt.ts),
[issuer tests](../../packages/worker/src/ci-oidc/service.node.test.ts),
[fetch tests](../../packages/worker/src/webhooks/oidc-jwt.node.test.ts)). Owners
are emailed when a custom issuer is added and when it starts publishing
different keys. To refuse unexpected keys, pin the issuer to RFC 7638 key
thumbprints with `pinned_key_thumbprints`.

## Trust rules

Only someone who can mint a token for a profile can add, edit, or delete its
trust rules, and a profile token can manage only its own profile and
sub-profiles. A rule cannot grant scopes the credential that creates it lacks
([tests](../../packages/worker/src/ci-oidc/service.node.test.ts)). At most 20
rules per profile. Each rule has:

- `issuer`: `github-actions` or a custom issuer id.
- `conditions`: claim conditions that must all match. Use `equals`, `one_of`, or
  `glob` (`*` matches anything).
- `scopes`: API token scopes the exchanged token gets, such as `org:execute`.
  The profile's grants still decide what it can reach.
- `token_lifetime_seconds`: default 900 (15 minutes), at most 21600 (6 hours).

Every rule needs an exact condition on an identity claim of the issuer. A rule
with only the issuer is refused
([test](../../packages/worker/src/ci-oidc/conditions.node.test.ts)). For GitHub
Actions, match the numeric `repository_id` and `repository_owner_id` rather than
names (names can be renamed or re-registered), and narrow with `ref`,
`environment`, or `job_workflow_ref`. Kody refuses GitHub `pull_request` and
`pull_request_target` runs, since the token cannot prove the pull request is not
from a fork.

Owners are emailed when a trust rule is added or its issuer, conditions, or
scopes change. The org audit log records every successful exchange, and every
refusal from rule matching onward (`no_matching_rule`,
`refused_by_issuer_policy`, `profile_inactive`, `replayed`), with the issuer and
claims. Earlier refusals, such as a bad signature or audience, are not audited.

```ts
await codemode.profileOidcTrustRuleCreate({
	profile_id: 'prf_...',
	issuer: 'github-actions',
	conditions: [
		{ claim: 'repository_id', op: 'equals', value: '123456789' },
		{ claim: 'repository_owner_id', op: 'equals', value: '987654' },
		{ claim: 'ref', op: 'equals', value: 'refs/heads/main' },
	],
	scopes: ['org:execute'],
})
```

## GitHub Actions

```yaml
permissions:
  id-token: write
  contents: read

steps:
  - run: npx @kodycodes/cli auth oidc --org my-org --profile release-bot
  - run: npx @kodycodes/cli execute --org my-org --code '...'
```

`kody auth oidc` reads the GitHub OIDC request variables, asks for a token with
the right audience, exchanges it, and saves the profile token as the CLI
credential for later steps. Later commands exchange again when it expires.

## Other CI systems

Pass the OIDC token yourself with `--token-env <VAR>` (the name of an
environment variable holding the JWT) or `--token-file <path>`. Request the
audience `https://kody.codes/@<org>` from your CI system. Without the GitHub
variables, the CLI cannot fetch a fresh token on its own, so run
`kody auth oidc` again when the token expires.

## Errors

The exchange answers `401 unauthorized` with `details.reason` naming the check
that failed: `malformed_token`, `unknown_org_or_profile`, `unknown_issuer`,
`invalid_signature`, `wrong_audience` (with `details.expected_audience`),
`expired`, `lifetime_too_long`, `missing_jti`, `replayed`, `no_matching_rule`
(with the claim names that did not match), `refused_by_issuer_policy`, or
`profile_inactive`. `403 feature_disabled` means the flag is off for the org.
`503` with `Retry-After` means Kody could not read the issuer's discovery
document or keys.
