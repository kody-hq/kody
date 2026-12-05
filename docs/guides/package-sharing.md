---
id: package_sharing
title: Share a package and manage access
summary:
  Give a person or team Read, Use, Contribute, or Manage on one package with a
  grant, invite someone who is not in your organization yet, share private
  source with one person (Read, then they fork it), and know what each side can
  run, read, and pay for. Also covers unmappable credentials: share-time
  warnings, the owner-only change lock, and the per-grant "allow changes
  despite unmappable credentials" option.
category: platform
audience: agents
---

# Share a package and manage access

Use **Collaborators** on a package to grant Read for source and forks, Use to
run the live package, or Contribute or Manage to edit it. For membership and
org-wide grants, see [Organizations](./organizations.md). For each caller to
bring its own account, see [Shared packages](./shared-packages.md).

## Share source with one person

Give the person [Read](#presets) from **Collaborators**, or use
`packageCollaboratorSet`, `inviteCreate` with `kind: "grant"`, or
`inviteLinkCreate` with preset `read` (`--preset read` in the CLI). They can
clone or choose **Fork**, or call
`packageFork({ package: "@owner/package-name" })`. A fork tracks its source but
runs and bills in the caller's own org. Read does not let them run your package
or open your app; forking does not broaden access. Without access they get 404.
A public package lets anyone read and fork its default branch.

## Presets

| Preset         | On a package                                                        |
| -------------- | ------------------------------------------------------------------- |
| **Read**       | Read, clone, and fork the source (`package:read`)                   |
| **Use**        | Read the source and run it (`package:read`, `package:execute`)      |
| **Contribute** | Use, plus write (`package:write`)                                   |
| **Manage**     | Contribute, plus publish, delete, and manage access for the package |

Advanced grants take an explicit permission list instead of a preset. No preset
includes `billing:*` or revealing a secret. On the web, **Advanced: choose
permissions** under the preset picker sends the same list. Read applies to
packages only; other resources start at Use.

## Grant access

Call `accessGrant` from a request bound to the org that owns the package. You
need manage access on the package.

```json
{
	"resource_type": "package",
	"resource_id": "<package id>",
	"subject_type": "user",
	"username": "jesse",
	"preset": "use"
}
```

### Everyone in this organization

To give every member of a team org the same access to one package, grant it to
the org itself with `subject_type: "org"` instead of granting each person:

```json
{
	"resource_type": "package",
	"resource_id": "<package id>",
	"subject_type": "org",
	"preset": "use"
}
```

The grant is checked live against org membership every time access is checked,
so it covers current members and anyone who joins later, and someone who leaves
the org loses it at once. Kody writes one grant, never one row per member. It
covers only the package it is granted on; everything else stays private, and
outside collaborators and other orgs get nothing. `subject_id` may be omitted or
must be this org's id: an everyone grant cannot name another org, cannot target
`resource_type: "org"` or an execution context, and is refused in a personal org
(which has no other members).

An `everyone` team with Use on the package, plus an
[org invite link](/docs/organizations) that adds new people to that team, keeps
working the same way.

`accessList` shows who holds what across the org. `accessRevoke` removes one
grant by `grant_id`. To change someone's preset, call `accessGrant` again for
the same subject; it updates the grant.

## Package collaborators

For one package, three calls cover teams, members, and everyone in the owning
org. Each needs Manage on the package, and `package_id` accepts the
saved-package UUID or the package name leaf (`@owner/leaf` or `leaf`).

- `packageCollaboratorList` (`{ "package_id": "…" }`) lists everyone who holds a
  grant on the package: everyone in the org (`kind: "org"`), teams, members, and
  outside collaborators, each with `grant_id`, `kind`, username or team slug,
  and preset.
- `packageCollaboratorSet` adds a team, an org member, or everyone in the org,
  or changes the preset of one already listed. Pass exactly one of `team_slug`,
  `team_id`, `username`, `user_id`, or `everyone: true`, plus a preset or an
  advanced `permissions` list. A person outside the org becomes an outside
  collaborator. Owners already have full access:

  ```json
  {
  	"package_id": "release-notes",
  	"team_slug": "writers",
  	"preset": "contribute"
  }
  ```

- `packageCollaboratorRemove` (`{ "package_id": "…", "grant_id": "…" }`) removes
  one collaborator, including an outside collaborator.

These run through `accessGrant` and `accessRevoke`, so they are checked and
audited the same way.

## On the web

With Manage, open **Collaborators** (`/@owner/<package>/collaborators`). In a
team org, add a team, member, or everyone. In a personal org, **Invite a
collaborator** by email or username and choose a preset. Copy the one-time
invitation for the recipient to accept, or use **Pending invites → Revoke**.
After acceptance, remove the outside collaborator under **Who has access**. To
change an outside collaborator's preset, use `accessGrant` or
`packageCollaboratorSet`. Owners already have full access and are not listed.

## Access for one person

Use
[**Access** on the team org's Grants page](./organizations.md#access-for-one-person)
to manage one person's package, app, and credential grants. Use
**Collaborators** for everyone who can use a single package.

## Open API

The same calls are on the [Open API](/docs/open-api) (`/openapi.json`):

| Call                                                        | Capability                  |
| ----------------------------------------------------------- | --------------------------- |
| `GET /v1/packages/{package_id}/collaborators`               | `packageCollaboratorList`   |
| `POST /v1/packages/{package_id}/collaborators`              | `packageCollaboratorSet`    |
| `DELETE /v1/packages/{package_id}/collaborators/{grant_id}` | `packageCollaboratorRemove` |
| `POST /v1/access/grants`                                    | `accessGrant`               |
| `POST /v1/access/grants/{grant_id}/revoke`                  | `accessRevoke`              |
| `POST /v1/access/invites`                                   | `inviteCreate`              |
| `POST /v1/access/invites/{invite_id}/revoke`                | `inviteRevoke`              |

## Invite someone who has no access yet

`inviteCreate` with `kind: "grant"` sends the same grant to an email address or
username. The token is shown once, with a prompt for the invitee's agent:

```json
{
	"kind": "grant",
	"email": "jesse@example.com",
	"resource_type": "package",
	"resource_id": "<package id>",
	"preset": "use"
}
```

The invitee calls `inviteAccept` with the token, or chooses **Accept** on the
invite card on their Waiting page (an email invite needs a verified email
there). Nothing attaches before they accept. Invites expire after 7 days;
`inviteRevoke` cancels a pending one.
[Acceptance rechecks the inviter's current authority](../../packages/worker/src/mcp/capabilities/access/invites.ts).
For a package grant invite, the inviter must still have package manage access or
org Owner authority.

Use `kind: "membership"` to add someone to the whole **team** org instead (with
a role and optional teams). Members hold the org-level basics plus what they are
granted. Owners hold everything; Admins hold everything except deleting the org
and changing Owners. Membership invites are refused on a personal (signup) org;
create a team org to invite people.

Personal orgs can still grant Use/Contribute/Manage on packages via
`accessGrant` / `inviteCreate` `kind: "grant"` and revoke with `accessRevoke`.
The web Grants page and per-person **Access** page are aimed at team orgs. In a
personal org, invite and remove collaborators from the package's
[Collaborators tab](#on-the-web), or use those capabilities.

## Unmappable credentials

> [!WATCH] https://www.youtube.com/watch?v=YlbJd-amFoQ Watch: Kody packages and
> credentials: declare, map, and lock

A published `supplier: "publisher"` need (when `package-credential-suppliers` is
on), or `ownerCredentialForVisitors: true`, uses the owner's credential without
caller substitution. See
[credential suppliers](./credentials.md#choose-who-supplies-a-package-credential).

- Write/publish grants still save, but Collaborators, `kody package grant`,
  `packageCollaboratorSet`, `accessGrant`, `inviteCreate`, and
  `inviteLinkCreate` warn with credential names and need keys, not values or
  IDs.
- Once unmappable, non-owner collaborator edits fail immediately with
  `unmappable_credentials`; Read and Use still work. Apply a per-person/team
  exception in **Collaborators** or pass
  `allow_changes_despite_unmappable_credentials: true` to
  `packageCollaboratorSet` or `accessGrant`. The CLI switches are
  `--allow-changes-despite-unmappable-credentials` and
  `--disallow-changes-despite-unmappable-credentials`. Omission preserves the
  existing choice. No org-wide or profile exception; a profile follows each
  layer of its chain and the acting person's grant.
- Owners and Admins see the notice on the package page,
  `packageCollaboratorList.unmappable_credentials`, `packageCheck.notices` /
  `kody dev check`, and inline publish output (`unmappable_credentials_notice`),
  not dispatched publish or email.

## What a collaborator can do

On a saved package page, Kody
[checks permissions in the package's owning org](../../packages/worker/src/app/package-page.ts).
`package:read` opens the owner view; the page checks `package:write`,
`package:publish`, and `package:delete` separately for the corresponding
controls. A public Community listing can be opened without access to the owner
view.

Someone who holds a grant but is not a member is an **outside collaborator**.
They must connect with **your** org selected at consent. Then they can:

- Read and run the packages they hold Use on
- Run ad hoc code that imports those packages
- Search the shared catalog

A grant does not make an outside collaborator a member. For example, a
[signed-in visitor without read access](../../packages/worker/src/app/package-page.node.test.ts)
can see an access-denied message at a private package URL, but not the owner
view.

### Who pays when a Use collaborator runs your package

A collaborator connects to the owning org. That org pays for usage, credits,
fetches, and pooled execute limits. Grant-only collaborators use the pool
without adding a paid seat. See
[how the execute pool is sized](./organizations.md#execute-limits-one-org-wide-pool).

For an internal app, an outside collaborator's personal org pays for their
metered visit; the publisher pays for Worker compute. An internet-visible app's
publisher pays for every visit. See
[app visit billing](/docs/package-apps#who-pays-for-visits).

### Secrets and integrations on a granted run

Every run acts as a person, and a credential resolves only when that person
holds Use on it. When Jesse runs **your** package in your org:

- Secret **values** and integration tokens come from **your** org
- Jesse never gets `secret:read` from a Use grant
- Each secret or integration the package reads needs Jesse's own `secret:use` or
  `integration:use` on it. A Use grant on the package does not include them;
  grant them on the credential: `accessGrant` with `resource_type: "credential"`
  and the `credential_id` from `secretList` (or `integrationList`,
  `mcpServerList`, `secretProviderList`). The grant follows the credential if it
  is renamed, and ends if it is deleted
- The package rules then narrow that use: `package:execute` on the package, and
  each secret or integration must allow that package (host allowlist,
  `allowed_packages`, or self-authored rules for user secrets)
- The same applies to `credential(key)` in Jesse's own ad hoc code

See [Secrets](/docs/secrets) for host and package allowlists.

### Triggers in a shared package

Approving a job, subscription, or webhook runs it as the approving person, with
their live grants. It pauses if they lose access and still bills the owning org.
See
[automation identity](./organizations.md#automation-runs-as-the-person-who-turned-it-on).

## Share with a link

Choose **Collaborators → Share with a link** in any org. Pick a preset, expiry
(7 days by default, up to 365), and max uses (1 by default; blank means
unlimited). Copy the link when it is shown. The recipient must accept; the link
grants access only to the package, never lowers an existing preset, and does not
add a member.

List, revoke, or create links in the tab or with the
[invite-link operations](./organizations.md#invite-links). Each person can use a
package link once; if you remove them, send a new link to invite them again.

## Cross-org imports

A package imports only packages from its own org. A package in org A cannot
import a package from org B, even with a grant. To reuse another org's public
package,
[fork](/docs/package-lifecycle#fork-a-close-public-package-before-creating) it
into your own org and import the copy.

## Which call to use

Use [collaborator operations](#package-collaborators) on one package,
[grant operations](#grant-access) for a known subject, or
[a grant invite](#invite-someone-who-has-no-access-yet) for a recipient to
accept. For a team's membership, use `inviteCreate` with `kind: "membership"`,
`orgMemberUpdate`, or `orgMemberRemove`.
