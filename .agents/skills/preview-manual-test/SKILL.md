---
name: preview-manual-test
description: >
  Find and verify a ready-for-review PR preview when local testing cannot
  exercise bindings, real OAuth or webhooks, deploy config, or Artifacts.
---

# Manual preview testing

```sh
npm run preview:manual-test -- --help
npm run control-kody -- preview --pr 42 --request 'GET /session' --check /onboarding/step-2
```

## When

Prefer [local control-kody](../control-kody/SKILL.md). Drafts and forks have no
preview. For a ready-for-review PR in this repo, add the `preview` label or
dispatch Preview for the PR before trying to discover it. The PR invitation is
advice, not a merge requirement. Use the CLI's discovery and seed flow, not
PR-comment scraping, preview-targeted local E2E, or raw D1 writes. Keep
`npm run validate`.

## Data and accounts

For medium or high risk, create data for the change through the API or UI;
health/login alone does not exercise it. Use the documented
[authorization checks](../../../docs/contributing/preview-manual-testing.md#authorization-checks)
for owner and member fixtures. Explicitly test an unadopted community fork for
locked-secret denial; two packages under the same seed share user-secret read.

- Use the briefing's `KODY_API_URL`, not the app origin, for CLI API calls.
- Apply `preview-flag:<key>` before Preview seeds for gated features; exercise
  the interaction in a signed-in browser.
- Preview package apps are inline. Test hosted-origin behavior
  [locally or in Workers tests](../../../docs/contributing/security.md#hosted-package-app-origin-isolation).
- Seed `/admin` 403 and `/mcp` 401 are expected. Use a local admin and Workers
  or unit tests for admin-gated states.

## UI under test

Use `control-kody browse --origin <preview> --path <path>` with `--screenshot`
or `--record`. Cursor computer use instead signs in at
`/login?redirectTo=<path>` using the preview seed. Verify the changed
interaction and record the result on the PR. See the
[preview runbook](../../../docs/contributing/preview-manual-testing.md).
