# Security Policy

Report vulnerabilities privately through
[GitHub Security](https://github.com/kody-hq/kody/security/advisories/new). Do
not open a public issue.

## Reporting a vulnerability

Allow a few days for acknowledgment. Kody will assess the report and share
updates until resolution. Research with your own account and do not access or
disrupt another user's data.

## Scope

Report cross-user access, sandbox escapes, authentication or session flaws, and
secret-store weaknesses. Issues affecting only your own data, missing headers
without demonstrated impact, and denial of service from volume alone are out of
scope.

## Supported versions

Only the latest deployed version (the `main` branch) is supported.

## Security model documentation

See the [threat model](./docs/contributing/security.md) for `userId` scoping,
sandbox and credential controls, and accepted risks.
