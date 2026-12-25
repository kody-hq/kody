# Profiles

A profile is a scoped identity in one org for an agent or bot you run. It holds
only the access you hand it, can expire, and can have sub-profiles for the
agents it starts. Usage and behavior live in the
[Profiles guide](../guides/profiles.md)
(`search({ entity: "guide:profiles" })`).

Manage them in the browser at
[`/account/profiles`](https://kody.codes/account/profiles) (your personal
workspace) or `/@{org}/-/profiles` for a team org: a tree of your profiles and
their sub-profiles, with status, expiry, grants, and profile tokens. Open a
profile to add a grant (**Give access**) or remove one. Owners add
`?members=all` to see and revoke every member's profiles.

## Fields

Look up `profileCreate`, `profileList`, `profileGet`, `profileUpdate`, and
`profileRevoke` in the [Open API schema](https://api.kody.codes/openapi.json). A
child grant cannot exceed any ancestor's or your live access. Org grants are
org-level only, never all resources of one type. Listing defaults to yours;
Owners can pass `all_members: true`.

Statuses: `active`, `expired`, `revoked`, `parent_inactive`. `chain` starts at
the root; `effectiveExpiresAt` is the earliest expiry. Updates can shorten, not
extend (`profile_expiry_extension`). Revocation is final and cascades.

## Limits

- Sub-profiles nest at most 5 levels deep (`profile_depth_exceeded`).
- At most 100 live profiles per person per org (`profile_limit_reached`) and 50
  grants per profile.
- Grants are a snapshot: a profile never gains access later when you or a parent
  do. Add a grant to it instead (see
  [Grant to an existing profile](#grant-to-an-existing-profile)).
- Revoked and expired profiles are deleted 30 days later.
- When you leave an org, your profiles in it are revoked.

## Who can change a profile

See [Shorten or revoke](../guides/profiles.md#shorten-or-revoke) for management
rights and sole-owner revocation.

## Grant to an existing profile

Give a profile you control more access without recreating it, from the profile
page (**Give access**) or with `accessGrant`:

```js
accessGrant({
	resource_type: 'credential',
	resource_id: credentialId,
	subject_type: 'profile',
	subject_id: 'prf_...',
	preset: 'use',
})
```

The
[website grant and remove actions](../../packages/worker/src/app/handlers/profiles.ts)
call `accessGrant` and `accessRevoke` respectively.

The profile must be active and act for you; profile callers grant only to their
own sub-profiles. You and every ancestor must hold the grant; resource Manage is
not required. A new grant replaces the resource grant; shorten the profile
rather than passing `expires_at`. List with
`accessList({ subject_type: 'profile' })` (optional `subject_id`) and remove
with `accessRevoke({ grant_id })`. Use `accessGrant` for resources not offered
in the UI, or `executionContextShareSet` with `profile_id` for a single command.

## Package grants

See
[Share a package with a profile](../guides/profiles.md#share-a-package-with-a-profile)
for the collaborator operation and grant IDs.

## Running profile

`whoami` returns `profile: { id, name, ancestors } | null`. It is informational;
grants enforce access.

## Grant expiry

For person, team, and org grants use
[`accessGrant.expires_at`](../guides/organizations.md#org-wide-read-access).
Profile grants use profile expiry.

## Profile tokens

`tokenCreate({ profile_id })` (`POST /v1/tokens`) binds a token to a profile. A
profile caller defaults to itself and may select only itself or a descendant.
Expiry is capped by the earliest chain expiry. Profile tokens have a separate
limit. Profile API tokens work with `KODY_API_TOKEN` in the CLI and with the
Open API. The `/mcp` endpoint takes OAuth access tokens, not profile API tokens.
`cliCredentialBootstrap` refuses profile callers; use `tokenCreate` or
`profileHandoff`.

## Connect an MCP client or CLI as a profile

Sign in to connect the client and choose an organization. If you own active
profiles there, open the **Agent profile** tab. **Connect as** shows them as a
tree with each sub-profile under its parent. Collapse or expand a branch, or
search: matches stay under their parents. Pick a profile to limit this
connection to its grants and the grants of every parent. This also works on the
device approval page for `kody login --device`.

Grant changes take effect on the next call. If the profile or a parent expires
or is revoked, reconnect and choose an active profile. Check **Connected apps**
or **Agents** to see the profile on the connection.

## Hand off to a sub-agent

`profileHandoff` (`POST /v1/profiles/handoff`) returns `{ profile, token }` in
one step. See the [schema](https://api.kody.codes/openapi.json); token
`lifetime` defaults to `short`. Omit `parent_profile_id` to create under the
calling profile, or at the root as a person. On mint failure Kody tries to
revoke the new profile; if that fails use `profileRevoke`.

## What a profile can use

- **Credentials:** only ones granted to the profile chain (`<family>:use` on
  that credential). Package Keys follow `package:execute` on their package.
- **Memory:** none unless a grant includes it.
- **Execution contexts:** a run routes to a context only when the profile chain
  holds `execution_context:execute` on it; otherwise the context is skipped with
  reason `profile_grant`. Host commands (`kody.command.*`) on a context also
  need `execution_context:command` in every layer of the chain, even when you
  operate the machine.
- **Apps:** `appFetch` (or `kody app fetch`) reaches an app only when the
  profile chain holds `app:execute` on it; the app sees the person plus
  `profile: { id, name }`. A grant may name an app another org shared with the
  person (`package_id` from `appList`). The person must be able to run the app,
  and a sub-profile cannot get an app its parent lacks
  ([test](../../packages/worker/src/app-visit/authorize.node.test.ts)). See
  [App fetch](./app-fetch.md).
- **Jobs, triggers, app visits:** what a profile turns on runs as that profile.
  When the profile or a parent is revoked or expires, the enablement pauses with
  `paused_reason: "profile_inactive"`. It stays paused until an active
  credential turns it on again, which checks the chain afresh.
- **Event subscriptions and follows:** delivery checks the subscribing or
  following profile's access, not yours.

## Attribution

Runs record the profile id and its chain (ids, root first) as they were when the
run started, so attribution survives the profile being purged.
