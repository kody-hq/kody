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

Set `subject_type: "org"` instead of `"user"` and omit `username`. Omit
`subject_id` or use the owning org ID. One live grant covers current and future
members, not outsiders. No personal orgs, org resources, or execution contexts.
An `everyone` team with Use plus an
[invite link that joins it](/docs/organizations#invite-links) also works.

`accessList` lists grants; `accessRevoke` takes `grant_id`. Reapply
`accessGrant` for the same subject to change the preset.

## Package collaborators

With Manage on the package, use `packageCollaboratorList`,
`packageCollaboratorSet`, or `packageCollaboratorRemove` with `package_id`
(saved UUID, `@owner/leaf`, or `leaf`). Set takes one selector: `team_slug`,
`team_id`, `username`, `user_id`, or `everyone: true`, plus a preset or
`permissions`. Nonmembers become outside collaborators. Owners already have full
access. List returns org/team/member/outside grants; Remove takes `grant_id`.
These calls use the same checks and audit as `accessGrant` / `accessRevoke`.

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

Find collaborator, grant, and invite routes by operation ID in
[`/openapi.json`](https://api.kody.codes/openapi.json). See
[Open API](./open-api.md#mint-a-scoped-api-token) for authentication.

## Invite someone who has no access yet

Call `inviteCreate` with `kind: "grant"`, `email` or `username`,
`resource_type: "package"`, `resource_id` and `preset`. Share the one-time
token. The recipient calls `inviteAccept` or uses Waiting (verified email
required for email invites). Nothing attaches until they accept. Invites expire
after seven days; `inviteRevoke` cancels a pending one.
[Acceptance rechecks](../../packages/worker/src/mcp/capabilities/access/invites.ts)
package Manage or org Owner authority.

Use `kind: "membership"` for [team-org membership](./organizations.md#invites);
personal orgs only invite package collaborators through the
[Collaborators tab](#on-the-web) or these calls.

## Unmappable credentials

> [!WATCH] https://www.youtube.com/watch?v=YlbJd-amFoQ Watch: Kody packages and
> credentials: declare, map, and lock

A published `supplier: "publisher"` need
[does not accept execute call-map picks](../../packages/worker/src/credentials/credential-client-suppliers.node.test.ts).
See
[how publisher credentials resolve](./credentials.md#choose-who-supplies-a-package-credential).
For apps, use the
[app credential recipes](./credentials.md#app-credential-recipes) to choose
between the publisher's credential and the visitor's own.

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

Outside collaborators are not members. Select the owning org at consent; Use
lets them run, import in ad hoc code, and search shared packages.
[Owner-view checks](../../packages/worker/src/app/package-page.node.test.ts)
enforce Read and separate write/publish/delete. Public Community listings are
separate.

### Who pays when a Use collaborator runs your package

The owning org pays for runs, fetches, credits, and
[pooled execute](./organizations.md#execute-limits-one-org-wide-pool);
grant-only collaborators add no seat. For an internal app visit, the outside
collaborator's personal org pays metered visit usage; the publisher pays Worker
compute and all internet-visible visits. See
[app billing](/docs/package-apps#who-pays-for-visits).

### Secrets and integrations on a granted run

The run uses the owning org's credentials, but package Use does not grant
credential Use or expose values. Use `accessGrant` with
`resource_type: "credential"` and the ID from `secretList`, `integrationList`,
`mcpServerList`, or `secretProviderList`. The grant follows renames and ends on
delete. Host and package allowlists still apply, including in ad hoc code; see
[credentials](./credentials.md#requests-with-credentials).

### Triggers in a shared package

[Trigger approval](./organizations.md#automation-runs-as-the-person-who-turned-it-on)
runs as the approver, pauses when grants are lost, and bills the owning org.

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
