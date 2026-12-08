## User-targeted admin billing capabilities

The legacy user-targeted billing capabilities still work as deprecated
forwarders for personal organizations, preserving their existing inputs and
outputs. New integrations should use `adminOrgPlanSet`, `adminOrgCreditGrant`,
`adminOrgCreditEligibilitySet`, and `adminOrgGet` with an organization handle.
Preview rehearsal uses the organization capabilities. Restart the four-week
no-use window on the date the caller migration deploys to production. Remove all
four legacy capabilities together only when the platform audit log shows no
invocations of any of them for four consecutive weeks after that deploy.

# Planned breaking changes

Leftover fields and params that still work, and that a later change will remove.
This is not a changelog and not a soak runbook. Architecture docs and code
describe current behavior; this list is the tracker so agents do not treat these
leftovers as identity.

When an item is safe to drop, follow
[cleanup after migrations](./cleanup-after-migrations.md): remove it in the same
change, or open a `Cleanup:` issue if a gate remains.

## `kody_id` / `kody.id`

Package identity is `package.json` `name` (`@scope/leaf`) **or** the
saved-package UUID `package_id` — one or the other, never both required. Prefer
the scoped name when you know it. Use `package_id` only when the name is not
known, or for a stable ref. The leaf after `/` is the URL slug.

`kody_id` (MCP / DB / URLs) and authored `package.json#kody.id` still work.
Create and resolve accept a leaf or a matching `@scope/leaf`. They are leftover
identity names. Input schemas mark `kody_id` / `kodyId` as deprecated, and
successful MCP / OpenAPI / CLI **object** responses for a call that still passed
leftover `kody_id` include a `kody_id_deprecation` hint (with the preferred
`name` and/or `package_id` when the result can resolve them). Non-object results
are unchanged. A future breaking change will remove the authored field, the
public MCP param, and (separately) rename the `saved_packages.kody_id` column.

Prefer the scoped `name` in docs, capability blurbs, and new callers. Mention
`package_id` only as the fallback. Do not teach `kody_id` / `kody.id` as
first-class identity.

Server lookups go through `resolveSavedPackageRef` (leaf, `@scope/leaf`, or
UUID; slug = leaf of `saved_packages.name`). The `saved_packages.kody_id` and
`community_listings.kody_id` columns are still written but are not lookup keys;
`insertSavedPackage` / `updateSavedPackage` derive `saved_packages.kody_id` from
the name leaf. Rename redirects write only `package_slug_redirects`; the legacy
`package_kody_id_redirects` table is still read as a fallback and cleared on
release/delete. Dropping the columns and the legacy table is
[#3676](https://github.com/kody-hq/kody/issues/3676) (reopened #1909 phase 4).

**Ready when:** Analytics Engine `kody_mcp_protocol_events` blob8
(`package_identity_param`) for `tools/call` stays under about **10** `kody_id` +
`both` requests per week for **two consecutive completed calendar weeks**
(counts only; see #3676 for the weekly query). Sentry KODY-7M and similar
scoped-name-as-`kody_id` collisions stay quiet. Then a dedicated removal PR can
drop the param and columns without a fleet codemod.

**Introduced as leftover by:** the change that documents identity as scoped
`name` or `package_id` while leaving the leftover param in the runtime contract.

## `community.fork.upstream_updated`

The `community.fork.upstream_updated` subscription topic still fires from the
follow pipeline, once per fork that is behind a republished listing pin. It is a
leftover of the fork-only notifier. `follow.published` is the supported topic:
it fires once per active follow and its payload names the upstream package in
`target.name`, with no `fork`, `listing`, `previous`, or `current` fields.
Owners move by declaring `follow.published` in `package.json#kody.subscriptions`
and updating the handler to the new payload.

**Ready when:** a full `adminPackageCodemodScan` of
`0021-detect-fork-upstream-updated-subscription`, with no package filter and
paged with the same `runId` until `nextCursor` is null, reports zero `detected`
and zero `failed` packages across every page (counts only). A failed or
interrupted page is not a zero. Then one removal PR drops the topic, its
emission, and the codemod. See the factory card for
[#3810](https://github.com/kody-hq/kody/issues/3810).

**Introduced as leftover by:** Follow any repo phase 1, which moved fork
notifications onto the follow pipeline and kept this topic for existing
subscribers.

## `ownerCredentialForVisitors`

Package apps run as their publisher. `kody.credentials` slots may still declare
`ownerCredentialForVisitors: true`. The field parses and stays in the capability
fingerprint so existing approvals do not churn. Runtime reads it only as a
legacy alias for `supplier: "publisher"`.

**Ready when:** published manifests and capability-set rows no longer need the
field, and a dedicated removal PR can drop it from the schema without a fleet
codemod.

**Introduced as leftover by:** the change that removed the visitor-authority
path and retired the opt-in.

## `packageCheck` synchronous request shape

`packageCheck` takes `{ upload_id }` and answers with a dispatched durable run.
The old shape (the package tree in `files` / `binary_contents`, answered in the
request) no longer runs. What is left is the refusal: the API edge answers
`426 upgrade_required` to an oversized `POST /v1/packages/check` body, and the
capability rejects `files` with the same error, both naming the minimum
`@kodycodes/cli` version (3.46.0). There was no compatibility window. Removal of
the two refusals is ready when no `upgrade_required` responses appear in API
logs for 4 consecutive weeks; after that an old client gets the ordinary
validation error.
