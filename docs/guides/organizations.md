---
id: organizations
title: Organizations
summary:
  Personal vs team orgs, Owner/Admin/Member/Billing roles, invite links, who
  automation runs as, the org-wide execute pool, connecting one client to
  several orgs, free-org limits, paid seats, and checkout links an agent hands a
  person to upgrade to Pro or apply a sale price (billingCheckoutLink).
category: platform
audience: agents
---

# Organizations

Use a personal org for your own resources and a team org to manage access for
members and teams. Each connection and resource belongs to one org.

| You want to                                    | Use                                                                                                                     |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Add people to the org or a team                | [Invites](#invites)                                                                                                     |
| Let all or selected members create resources   | [Member permissions](#member-permissions)                                                                               |
| Grant access across a resource type            | [Org-wide read](#org-wide-read-access) or [org-wide package and app management](#org-wide-manage-for-packages-and-apps) |
| Share or fork one package                      | [Package sharing](./package-sharing.md)                                                                                 |
| Run one shared package with different accounts | [Shared packages](./shared-packages.md)                                                                                 |

| Role                 | Access                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Owner                | All org permissions                                                                                                        |
| Admin                | Owner access except deleting the org, changing Owners, or [moving Pro](#move-a-pro-plan). Invite links cannot grant Admin. |
| Member               | `org:read`, `member:read`, `team:read`, `search:read`, enabled create permissions, and grants                              |
| Billing              | Org basics plus `billing:read` and `billing:write`; not a paid seat                                                        |
| Outside collaborator | `search:read` and resource grants; not a member                                                                            |

## Member permissions

In **Organization settings → Member permissions**, Owners and Admins set the
defaults. Equivalent `orgUpdate` fields:

| Field                            | Default | Permission                                                                             |
| -------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| `members_can_create_packages`    | Off     | `package:create`: save, fork, first-publish, or create a repo and its app              |
| `members_can_create_credentials` | On      | `secret:create`, `integration:create`: create Keys, OAuth connections, and MCP servers |

Owners and Admins can create regardless. Creators get Manage on their own
resources; editing an existing resource requires its Write permission. For
selected members or teams, use **Grants → Create access** or `accessGrant` with
`resource_type: "org"` and the permissions above, even when a default is off.

For other org settings, see
[usage warnings](./platform-efficiency.md#usage-warnings)
(`orgUpdate({ usage_warnings: false })`) and
[session analytics](../use/privacy.md#session-analytics-opt-in).

## Org-wide read access

To let a Member read everything of one kind without making them an Owner, an
Owner or Admin grants read access on the organization: **Grants** page,
**Organization-wide read access**, or `accessGrant` with `resource_type: "org"`:

```json
{
	"resource_type": "org",
	"resource_id": "<org id>",
	"subject_type": "user",
	"username": "casey",
	"permissions": ["job:read"]
}
```

From the CLI: `kody api accessGrant --org <slug> --params '<that JSON>'`. Add
`"expires_at": "<ISO time>"` for temporary access: the grant stops counting at
that time. A new grant without `expires_at` never expires. Rewriting a grant
without `expires_at` keeps a future expiry but drops one that has already
passed; pass `null` to make it unlimited. `accessList` still shows an expired
grant, with its past `expires_at`, until you rewrite or revoke it.

| Permission         | Reads                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `job:read`         | Every job, workflow, and run (`runList`, `runGet`, the Activity page, Overview run history) |
| `app:read`         | Every package app and its sessions                                                          |
| `package:read`     | Source, skills, and checks for every package and repo                                       |
| `integration:read` | Which integrations and MCP servers exist, never a token                                     |
| `email:read`       | Every inbox and message, including sign-in codes they get                                   |

These are read only. Running, editing, triaging runs, sharing, and using a
credential still need their own grant. Secret values and memories are never
grantable org-wide.

## Org-wide manage for packages and apps

To let a member or team run, change, publish, delete, and share every package
and app in the organization, including ones created later, an Owner or Admin
grants manage on the organization: **Grants** page, **Manage every package and
app**, or `accessGrant` with `resource_type: "org"`:

```json
{
	"resource_type": "org",
	"resource_id": "<org id>",
	"subject_type": "team",
	"team_slug": "platform",
	"permissions": [
		"package:read",
		"package:execute",
		"package:write",
		"package:publish",
		"package:delete",
		"package:manage_access",
		"app:read",
		"app:execute",
		"app:manage_access"
	]
}
```

Any subset works, for example only `package:execute` and `app:execute` to run
everything. The grant resolves live, so a package created tomorrow is covered at
once and revoking the grant removes access everywhere.

- **Owner or Admin.** A member with `member:write` can manage read and create
  access but cannot add these, the same as `org:write`.
- **Members and teams only.** Everyone in the organization
  (`subject_type: "org"`) and agent profiles cannot hold them org-wide; share
  one package with everyone instead.
- **Unmappable credentials still lock changes.** On a package whose credentials
  cannot be mapped in this organization, `package:write` and `package:publish`
  stay Owner-or-Admin-only even with this grant. Running it still works. An
  Owner or Admin unlocks changes per package with a grant on that package that
  sets `allow_changes_despite_unmappable_credentials: true`. See
  [Package sharing](./package-sharing.md).
- Secrets, connections, jobs, and email are not covered. Grant those per
  resource.

## Access for one person

In a team org, an Owner or Admin selects **Access** from **Members**,
**Collaborators**, or a person-linked row on **Grants**. **Give access** at
`/@<slug>/-/grants/user/<userId>` sets or revokes presets across packages, apps,
and credentials in one submit. Team and everyone grants are read-only on that
page. Owners and Admins already have access; a person with neither membership
nor grants returns 404.

**Grants** also summarizes access by team and the whole org. Open
`/@<slug>/-/grants/team/<teamId>` or `/@<slug>/-/grants/everyone` to change
presets or revoke selected grants by resource type. An everyone grant is
read-only on a team page. For a single package, use its
[Collaborators tab](./package-sharing.md#on-the-web).

## Delete a team

Call `teamDelete` (`DELETE /v1/orgs/teams/{team_id}`; accepts `team_slug`) with
`team:write`. Members keep org membership but lose team grants and open
execution-context leases. The soft delete records `team.deleted`; historical
grants never carry over if you reuse the slug.

## Personal vs team

Kody creates a personal org at signup with your username as its slug; it has no
members or teams. It supports
[package collaborator grants](./package-sharing.md). Create a team org from the
org switcher or `orgCreate` to add members, teams, and org-wide grants.

Switch orgs from the workspace name or avatar menu, or select the org at MCP
consent. **Overview** is `/@<slug>/-/overview`. **Agents** shows that org's
connections; **Repositories** shows visible packages and plain repos (API/CLI
say `package`); **Apps** lists packages with `kody.app.entry`.

## Link to your own pages with `/@me`

Use [`/@me/-/profiles`](https://kody.codes/@me/-/profiles) or another workspace
path when you do not know the person's username. After sign-in, Kody replaces
`@me` with their personal slug and preserves the remaining path and query. The
`me` handle is reserved. Use the real slug for team orgs.

## Public org page

A team org's [public page](https://kody.codes) at `/@<slug>` shows its name,
photo, bio, and public packages, not members or hidden packages. It is public by
default. Set `profile_visibility: "private"` in `orgCreate` / `orgUpdate`, or in
**Settings** as an Owner or Admin. Outsiders get 404. The member home is
`/@<slug>?view=home` for public orgs and `/@<slug>` for private orgs. Manage
your personal profile under **Account**.

## Invites

Open **Waiting** (`/@<org>/-/waiting`) or **Invites** (`/account/organizations`)
to accept or decline addressed invites and links you opened.
[Verify your email](../../packages/worker/src/app/handlers/account-invites.ts)
for email-addressed invites. Agents accept addressed invites with
`inviteAccept`; declining records `invite.declined`.

Find pending membership invites on **Members**, team links on **Teams**, and
package links on **Collaborators**. Revoke an addressed invite with **Revoke**
or `inviteRevoke`.

## How do I invite my whole team?

On **Members**, make one invite link for a group. Use an addressed
`inviteCreate` for one known person or a role an invite link cannot grant.
Manage links with `inviteLinkCreate`, `inviteLinkList`, `inviteLinkAccept`, and
`inviteLinkRevoke`. The [Open API schema](./open-api.md) lists their HTTP
routes.

## Invite links

An invite link lets someone in without knowing their email or username. You make
one where you would otherwise add the person, and what it gives depends on where
you made it:

| Made on                           | Accepting it                                                                               | Who can make it                 |
| --------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------- |
| **Members** (team org)            | Joins the org as Member or Billing; optional default teams                                 | `member:write`                  |
| **Teams**, one team (team org)    | Joins that team, and the org as Member if they are not in it yet                           | `team:write` and `member:write` |
| A package's **Collaborators** tab | Grants the chosen preset on that package; non-members stay outside collaborators (any org) | Manage on the package           |

Opening a link signs the person in or lets them create an account (every signup
method asks them to choose their own username first), then shows an accept page
with what the link gives and who sent it. Nothing happens until they choose
**Accept**; they can also **Decline**. A signed-in person who opened a link sees
it on their Waiting page and in the Invites panel on their Organizations page
until they accept or decline it, or it stops working. OAuth keeps the join URL
through redirects via `redirectTo`.

Links last 7 days by default (up to 365; every link expires) and can be limited
by number of uses. Members links can also carry an optional label, default
teams, and a verified email domain allowlist. The link is a credential: Kody
stores only a hash, so the full URL is shown once. Each page lists its active
links with uses and expiry; the Members page also shows last used. **Revoke**
ends one right away. A link also stops working when its org is no longer active,
when the team or package it points at is deleted, or when the person who made it
loses access. Someone removed from the org can rejoin with the same membership
link while it is live (idempotent for people who are already members). Team and
package links are spent per person, so removing someone is not undone by the
link they already used.

Agents use `inviteLinkCreate`, `inviteLinkList`, `inviteLinkRevoke`, and
`inviteLinkAccept` (same surfaces as Open API and the CLI). Creating, revoking,
and accepting are recorded in the org audit log as `invite_link.created`,
`invite_link.revoked`, and `invite_link.joined`, with the link's kind, team or
package, label, teams, and preset in the details.

## Automation runs as the person who turned it on

Jobs, webhooks, and subscriptions use the enabler's live grants, including Use
on credentials. Publish and webhook minting do not enable a trigger. Use the
approval page or `enablementEnable` (job/subscription). Cron enabling needs
`job:write` to turn on the job; otherwise the result reports `left_off` with
`missing_permission: "job:write"` or `already_on`.

Lost org, run, or credential access pauses that enablement and drops events.
Only the enabler sees the Waiting card. It resumes after access returns, never
under a replacement identity. Triggers bill the owning org and audit the
enabler.

Role, membership, and billing mutations require a live person; automation and
app server code get `Capability "<name>" needs a live person`. Site-admin tools
can run as an enabler with live site-admin access and audit the trigger type and
ID.

`enablementList` lists your enablements (Owners/Admins can list all); the
enabler or an Owner/Admin can use `enablementDisable`. Audit stores actor, time,
source, old and new state, and optional `reason`; Owners see seven days of
**On/off changes** in Activity. Job expiry does not add a row. Pause/resume is
separate.

## Execute limits: one org-wide pool

Hosted execute draws from the connected org's pool. Free shares one pool; Pro
scales the include and funded ceiling with paid seats. Members and grant-only
collaborators both draw from the owning org, but only Owner, Admin, and Member
seats grow the pool. The brake is 300 calls per minute per such member, at least
300 on every plan. Package app visits have
[separate billing](/docs/package-apps#who-pays-for-visits).

## Connect one client to two orgs

A connection binds exactly one org at consent
([ADR 0064](https://raw.githubusercontent.com/kody-hq/kody/main/docs/contributing/decisions/0064-oauth-org-binding.md)).
To use two orgs from the same client, add Kody twice, once per org, with
`?org=<slug>` on the MCP URL:

```text
https://kody.codes/mcp?org=ada
https://kody.codes/mcp?org=ada-work
```

Each entry runs its own consent with that org selected, gets its own grant, and
acts only in that org. The slug must be an org you can access, and a slug that
disagrees with the one picked at consent is refused. Without `?org=`, consent
picks your only org or asks you to choose. For the CLI, use
`kody login --org <slug>`.

## Free team org limits

A new team org starts on the **same Free plan** as a personal org
([/pricing](/pricing)). There is no separate free-team SKU.

| Limit                                   | Free                                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Free orgs you **own** (personal counts) | **2**, so one free team org beside personal                                                     |
| Seats                                   | No seat charge on Free. Paid Pro seats are Owners, Admins, and Members ($12/seat/mo or $120/yr) |
| Saved packages                          | 10                                                                                              |
| Repos                                   | 20                                                                                              |
| Scheduled jobs                          | 5 (fastest interval 15 minutes)                                                                 |
| Execute (unique workers) / day · week   | 150 · 400                                                                                       |
| Outbound fetches / day · week           | 1,000 · 2,500                                                                                   |
| Job runs / day                          | 500                                                                                             |
| Automation invocations / day            | 1,000                                                                                           |
| Secrets                                 | 25                                                                                              |
| Storage                                 | 16 MiB                                                                                          |
| Concurrent workflows                    | 1                                                                                               |
| Active repo sessions                    | 5                                                                                               |

Credits: Free has no prepaid debit wallet. New accounts get a $5 welcome grant
held until the account is **credit-eligible Pro** (purchasable Pro subscription,
or admin credit eligibility on an effective Pro plan; not every paid price is
eligible). Until then the balance is held and not spent.

Example: Ada owns `@ada` (personal, Free) and creates `@ada-work` (team, Free).
That uses both free-org slots. A third free org she tries to own is refused
until one is paid or deleted.

## Paid seats

When an org is Pro, each live Owner, Admin, and Member is a seat, and each seat
grows the org's execute pool. Billing-only members and outside collaborators are
not seats. See [Share a package](/docs/package-sharing) for grants vs
membership.

## Help someone check out Pro

Call `billingCheckoutLink({ org: 'acme', interval: 'year' })` or
`kody billing checkout-link --org acme --interval year`. Send the URL to the
person; they sign in and pay on Stripe. Requires `billing:write` on the
connected org and cannot run from an app or job. After `orgCreate`, bind the
connection with `kody org use <slug>` or pass `--org <slug>`.

The interval defaults to `month`. A valid `promoCode` or `--promo-code` sets its
own interval. Invalid or expired codes return a usable link and a `note`; an
invalid code passed as interval defaults to monthly. `offer` explains
eligibility: once per person, for a Free org with no subscription. A link holds
no payment session, does not expire, and rechecks billing access on open. Pass
along `ok: false` and its reason; only Pro is sold.

### An org that already has a paid plan

Use `billingManageLink({ org: 'acme' })` or
`kody billing manage-link --org acme` to change or cancel a paid plan, including
retired plans. It uses the same billing permissions and does not start checkout
or add a promo.

A second-agent Pro trial without a subscription can check out. With at least 49
hours left, remaining days carry to the first charge unless the discount covers
only that charge. With less time or a first-charge-only offer, Stripe charges
today.

## Move a Pro plan

An Owner of two orgs can move unused prepaid Pro value from one org to another
they own: **Usage and billing** → **Move this plan to another organization**
(`/@<slug>/-/billing/move-plan`). Packages, credentials, members, and wallets
stay put. The source org drops to Free limits. Starting a move needs a live
Owner of both orgs. Until the target is credited, a live Owner of either org can
cancel it. Retry needs a live Owner of the org whose billing page you use;
before the credit, the move re-checks that the person who started it still owns
both orgs, and after the credit it finishes without that check. Admins and
Billing members cannot start, retry, or cancel a move. A Free target buys Pro at
Stripe Checkout first; a target that already has Pro only receives the credit.
Retired prices, canceling subscriptions, and mismatched currencies are refused.
