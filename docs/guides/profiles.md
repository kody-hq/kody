---
id: profiles
title: Profiles
summary:
  Give an agent or bot its own scoped identity in an org, with a snapshot of
  your access, an expiry that only shortens, and sub-profiles for the agents it
  starts.
category: platform
audience: agents
---

# Profiles

Give an agent a scoped identity in one org. Set its initial grants and expiry,
then use a profile token. Manage it at `/account/profiles` or
`/@{org}/-/profiles`; share one package from its **Collaborators** tab.

## How access is checked

The request needs your live access, each profile's grant up the chain, and the
credential's scopes. Owner status does not bypass this. HTTP/CLI
`403 profile_grant` names the missing layer; `403 profile_inactive` means a
profile in the chain expired or was revoked. A new token alone fixes neither.
Sharing a package does not grant the credentials its code uses.

## Share a package with a profile

Open the package's **Collaborators** tab and use **Add one of your profiles**,
or call:

```ts
packageCollaboratorSet({
	package_id: 'pkg_...',
	profile_id: 'prf_...',
	preset: 'use',
})
```

A sub-profile can only get what its parent already holds on that package, and it
still never gets more than you. `packageCollaboratorList` shows profile grants
with `kind: "profile"`; `packageCollaboratorRemove` takes their `grant_id`.

## Which profile is running

`whoami` (and `meta_get_current_user`) returns
`profile: { id, name, ancestors }` when the request runs as a profile, ancestors
root first, or `null` when it runs as you. Use it to branch behavior, never as a
security check: grants enforce access.

## What a profile creates

When a request running as a profile creates a package, app, or credential, both
the profile and you get `manage` on it, so nothing is stranded when the profile
ends. Publishing under a profile is refused when the profile chain cannot run a
package the new version imports.

## Create a profile

Call `profileCreate` with a name and the grants it starts with:

```json
{
	"name": "release-bot",
	"expires_at": "2026-12-31T00:00:00Z",
	"grants": [
		{
			"resource_type": "package",
			"resource_id": "<package id>",
			"permissions": ["package:read", "package:execute"]
		}
	]
}
```

- Each grant names one resource, or the org itself for org-level permissions
  only: `org:read`, `org:execute`, `search:read`, `member:read`, `team:read`,
  `audit:read`, `profile:manage`, and any `<type>:create`. A grant that covers
  every resource of a kind is refused.
- You can only hand over permissions you hold on that resource right now.
- Grants are a snapshot. When you or a parent later gain access, the profile
  does not.

## Sub-profiles

Pass `parent_profile_id` to create a sub-profile, for an agent your agent
starts. A sub-profile:

- gets only permissions every parent holds (`profile_grant_exceeds_parent`
  otherwise);
- never outlives its parents: without `expires_at` it inherits the earliest
  parent expiry, and a later one is refused;
- stops working when any parent is revoked or expires
  (`status: "parent_inactive"`).

Profiles nest at most 5 levels deep.

## Hand a sub-agent its own token

To start a sub-agent with less access than yours, call `profileHandoff` through
the `api` tool (`POST /v1/profiles/handoff`) with a `name`, the `grants` it
needs, and token `scopes`. It creates a sub-profile of the calling profile and
returns `{ profile, token }`; give the sub-agent `token.token` as its
`KODY_API_TOKEN`. To mint another token for an existing profile, call
`tokenCreate` with `profile_id`. A profile token:

- can only be minted for the calling profile or a sub-profile below it;
- never outlives the earliest expiry in its chain;
- works with the Open API, the `api` tool, and the CLI. The `/mcp` endpoint uses
  OAuth instead of direct profile API tokens.

To connect an MCP client as a profile, select the organization on the OAuth
approval page and pick the profile under **Connect as**. The same choice is
available when approving `kody login --device`. Without a choice, the connection
acts as your full account in that organization. OAuth refresh keeps the original
profile. Grant changes apply on the next call, and an inactive profile or parent
requires reconnecting.

## What runs as a profile

A profile needs its own grants for credentials, memory, execution contexts, host
commands, and apps; see
[resource rules](../use/profiles.md#what-a-profile-can-use). Jobs, triggers, and
app visits keep the profile that enabled them. An inactive chain pauses them
with `paused_reason: "profile_inactive"` until re-enabled by an active
credential. Activity records the profile ID and chain.

## Shorten or revoke

- `profileUpdate({ profile_id, expires_at })` moves expiry earlier. It never
  moves later; create a new profile for more time.
- `profileRevoke({ profile_id })` ends a profile and everything below it. It
  cannot be undone.

Only you (or a profile above it) can change your profile. A profile cannot
change itself, its parents, or its siblings. An org Owner can list every profile
(`profileList({ all_members: true })`) and revoke any of them, but cannot change
one.

## Lifecycle

- Leaving an org revokes your profiles in it.
- Revoked and expired profiles are deleted 30 days later.
- `profileList` shows each profile's `status`, `chain`, and
  `effectiveExpiresAt`.

Field reference: [docs/use/profiles](../use/profiles.md).
