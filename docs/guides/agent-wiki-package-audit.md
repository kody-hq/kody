---
id: agent_wiki_package_audit
title: Audit a published Kody package
summary:
  Review the exact published source, grade it, and record the result without
  approving access.
category: platform
audience: agents
---

# Audit a published Kody package

## Review the published source

Use the workspace, package ID, published commit, capability fingerprint and
approval page in the prompt. Get the clone URL with `packageGetGitRemote` and
inspect the source at that exact commit, not the tip or an unpublished draft.
When a previous audited commit is supplied, review the diff from that commit for
`prior-diff` as well as reviewing the whole published version. If there was no
prior audit, mark `prior-diff` as `not_applicable`.

Use the
[current shared rubric](../../packages/worker/universal/package-security-audit-rubric.ts)
for criterion IDs, severities and checks. Grade each criterion `pass`, `fail`,
`not_applicable` or `not_checked`. A fail needs evidence (file and line) and one
concrete fix. If you couldn't review something, mark it `not_checked`; don't
guess a pass. Never include credential values in findings.

Kody computes the verdict. Any critical fail is **Do not approve**. A high fail,
or any high or critical `not_checked`, is **Fix first**. Otherwise it is
**Pass**, with any medium failures still visible.

## Record and hand back for approval

Use `packageSecurityAuditRecord` through Kody MCP `api` or `execute`,
`kody execute`, or Open API `POST /v1/packages/{package_id}/security-audits`.
Submit the prompt's `package_id`, `published_commit` and `fingerprint`, a short
plain-language `summary`, and one `{ id, grade, evidence?, fix?, note? }` entry
per criterion. Optional `metadata`: `model`, `harness_name`, `harness_version`,
`started_at` (ISO start time), and `source_coverage` (`full_source`, `partial`,
`minified`, or `unknown`). Use `unknown` for fields you can't verify, or omit
them. See the [security audit API reference](../use/packages.md#security-audit)
for the request example and validation rules.

If Kody rejects the commit or fingerprint as stale, don't substitute a new
version on your own. Get a fresh prompt and audit that source. Once recorded,
send the person the approval link. Do not approve capabilities or change any
settings; the person makes the approval decision.
