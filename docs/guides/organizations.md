---
id: organizations
title: Organizations, teams, and package permissions
summary:
  Personal vs team orgs, Owner/Admin/Member/Billing roles, invite links, who
  automation runs as, the org-wide execute pool, connecting one client to
  several orgs, free-org limits, paid seats, and checkout links an agent hands a
  person to upgrade to Pro (billingCheckoutLink).
category: platform
audience: agents
---

# Organizations

Use a personal org for your own resources and a team org to manage access for
members and teams. Each connection and resource belongs to one org.

- **Bring people in:** [Invites](#invites) or [invite links](#invite-links).
- **Set access:** [Roles](#roles), [member permissions](#member-permissions),
  [org-wide read](#org-wide-read-access), or
  [org-wide package and app management](#org-wide-manage-for-packages-and-apps).
  For a single package, see [Package sharing](./package-sharing.md) and
  [Shared packages](./shared-packages.md).
- **Run in the right org:**
  [Automation identity](#automation-runs-as-the-person-who-turned-it-on),
  [execute limits](#execute-limits-one-org-wide-pool), or
  [connect one client to two orgs](#connect-one-client-to-two-orgs).
- **Manage billing:** [Free org limits](#free-team-org-limits),
  [paid seats](#paid-seats), or [Pro checkout](#help-someone-check-out-pro).

## Roles

| Role                 | Access                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Owner                | All org permissions                                                                                                        |
| Admin                | Owner access except deleting the org, changing Owners, or [moving Pro](#move-a-pro-plan). Invite links cannot grant Admin. |
| Member               | `org:read`, `member:read`, `team:read`, `search:read`, enabled create permissions, and grants                              |
| Billing              | Org basics plus `billing:read` and `billing:write`; not a paid seat. Only an Owner or Admin can assign or remove it.       |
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

| Permission         | Reads                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `job:read`         | Every job, workflow, and run (`runList`, `runGet`, the Activity page, run history on Home) |
| `app:read`         | Every package app and its sessions                                                         |
| `package:read`     | Source, skills, and checks for every package and repo                                      |
| `integration:read` | Which integrations and MCP servers exist, never a token                                    |
| `email:read`       | Every inbox and message, including sign-in codes they get                                  |

These are read only. Running, editing, triaging runs, sharing, and using a
credential still need their own grant. Without `job:read`, you can still use
[`runGet`](../../packages/worker/src/mcp/capabilities/runs/run-get.ts) with the
`run_id` from `jobRunNow` if you started the manual run and still have
`job:execute` on its job. Secret values and memories are never grantable
org-wide.

## Org-wide manage for packages and apps

In **Grants → Manage every package and app**, an Owner or Admin can grant a
member or team access to all current and future packages and apps. For agents,
reuse the `accessGrant` call above with `subject_type: "user"` or `"team"` and
the desired subset of package/app permissions (e.g. `package:execute` and
`app:execute` to run only). See [package presets](./package-sharing.md#presets)
and the [operation schema](./open-api.md#what-it-is).

`member:write` alone cannot grant manage; everyone and agent profiles are
ineligible. Revocation takes effect immediately. Unmappable credentials still
block non-owner/admin write and publish unless a
[per-package exception](./package-sharing.md#unmappable-credentials) is granted.
Secrets, connections, jobs, and email are separate.

## Access for one person

As an Owner/Admin, open **Access** from Members, Collaborators, or Grants
(`/@<slug>/-/grants/user/<userId>`). Set or revoke package, app, and credential
presets in one submit. Owners/Admins already have access; a person without
membership or grants returns 404. Team and everyone grants are read-only here;
edit them at `/@<slug>/-/grants/team/<teamId>` or `/@<slug>/-/grants/everyone`.
Everyone grants are read-only on the team page. For one package use
[Collaborators](./package-sharing.md#on-the-web).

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
consent. **Home** is `/@<slug>/-/home`. **Library** has **All work**, **Apps**,
and **Skills** tabs. Home also shows recent runs and upcoming jobs. Find
**Activity** under **Runs & activity**, **Agents** under **Connections**, and
**Repositories** under **Developer tools**. Repositories lists packages and
plain repos (API and CLI say `package`).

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

| Made on                           | Accepting it                                                                               | Who can make it                          |
| --------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| **Members** (team org)            | Joins the org as Member or Billing; optional default teams                                 | `member:write` (Billing: Owner or Admin) |
| **Teams**, one team (team org)    | Joins that team, and the org as Member if they are not in it yet                           | `team:write` and `member:write`          |
| A package's **Collaborators** tab | Grants the chosen preset on that package; non-members stay outside collaborators (any org) | Manage on the package                    |

Sign in or create an account (all signup methods ask for a username), then
**Accept** or **Decline**. Open links appear in Waiting and Invites while
pending; OAuth preserves the join URL via `redirectTo`.

Links expire in 7 days by default (maximum 365), can have a use limit, and
display the full URL only once; Kody stores its hash. Members links also support
labels, default teams, and verified email domains. List active links with uses
and expiry (Members also shows last used). Revoke ends access to the link
immediately, as does an inactive org, deleted target, or lost creator access. A
membership link can add an existing member to its default teams only if the link
creator or redeemer has team management authority (`team:write` or Owner
access), as covered by the
[invite-link tests](../../packages/worker/src/orgs/invite-link-targets.node.test.ts).
Adding missing teams spends a use if the member has not already redeemed the
link. A removed member can rejoin with a live membership link; team and package
links already redeemed by that person cannot restore removed access
([redemption rules](../../packages/worker/src/orgs/invite-link-redeem.ts)).
Audit events: `invite_link.created`, `invite_link.revoked`, `invite_link.joined`
(kind, team/package, label, teams, preset).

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

## Paid seats

When an org is Pro, each live Owner, Admin, and Member is a seat, and each seat
grows the org's execute pool. Billing-only members and outside collaborators are
not seats. See [Share a package](/docs/package-sharing) for grants vs
membership.

## Help someone check out Pro

Call `billingCheckoutLink({ org: 'acme', interval: 'year' })` or
`kody billing checkout-link --org acme --interval year`. Send the URL to the
person; they sign in, confirm, and pay on Stripe. The
[checkout-link capability](../../packages/worker/src/mcp/capabilities/account/billing-checkout-link.ts)
requires `billing:write` on the connected org and rejects app and job calls.
After `orgCreate`, bind the connection with `kody org use <slug>` or pass
`--org <slug>`.

The interval defaults to `month`. The URL has no expiry or Stripe session ID.
The
[checkout-link tests](../../packages/worker/src/billing/checkout-link.node.test.ts)
cover checking the signed-in person's billing access when opening and confirming
the link. For an org with a Stripe customer, confirmation checks for an existing
Kody subscription before creating a session. Pass along `ok: false` and its
reason; the link is for Pro only. To use a promo code, enter it on the
organization's billing page. Eligible link requests that include a code return a
normal link and a `note` that the code was left out.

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

An Owner of both orgs moves unused prepaid Pro value from **Usage and billing →
Move this plan to another organization** (`/@<slug>/-/billing/move-plan`).
Resources and wallets stay put; source drops to Free. A Free target first buys
Pro; a Pro target receives only credit. Retired prices, cancellation, and
currency mismatches are refused.

An Owner of either org can cancel before credit. Retry requires ownership of the
org whose billing page you use; before credit the initiating person must still
own both. After credit it finishes without that check. Admin/Billing cannot
start, retry, or cancel.
