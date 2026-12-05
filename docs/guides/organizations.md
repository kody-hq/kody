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

A scheduled job, subscription, or webhook runs only after a person turns it on
for themselves, by approving it on the package's approval page (or, for a job or
subscription, with `enablementEnable`). Turning a cron enablement on also turns
that job's `enabled` flag on and schedules the next tick when the enabler holds
`job:write`. Without `job:write` the enablement still turns on but leaves the
job unchanged: a job that was off stays off, and the enablement result's `job`
field says so (`state: "left_off"`, `missing_permission: "job:write"`); a job
that was already on stays on (`state: "already_on"`). Minting a webhook URL does
not turn it on: the mint returns the approval link, and deliveries fail with
that link until someone approves. A webhook URL runs as one enabler. That person
is the **enabler**, and every run acts as them:

- The run has the enabler's live access in the org, checked on every run. It can
  do only what the enabler could do by hand at that moment, never more.
- Credentials resolve only when the enabler holds Use on them.
- If the enabler loses access (leaves the org, loses `package:execute`, or loses
  Use on a credential the run needs), the enablement pauses and its events are
  dropped. It resumes by itself once access is back. A run never falls back to
  another person or to Owner.
- A paused enablement shows on its enabler's own Waiting page for that org, with
  what the run needed. Other members and Owners do not get that card.
- Usage counts against the org that owns the trigger, and the run is audited to
  the enabler.

Some actions need a live person, even when the enabler is an Owner. No job,
webhook, subscription, or inbound email handler can do them, and neither can
package code one of those started or a package app's server code:

- Role and membership changes: adding or removing members, changing a role,
  invites, and grants that carry member or billing permissions.
- Billing changes: plan, seats, payment, wallet, budgets, and promo codes.

Do these from the web app, an MCP or CLI call you make yourself, or an execute
you run. A triggered run that tries one fails with
`Capability "<name>" needs a live person`, naming the capability it tried.
Everything else runs unattended with the enabler's live permissions.

Site-admin tools run unattended too when the person the run acts for is a site
admin: a job, webhook, subscription, inbound email handler, or `jobRunNow` in
that person's personal org or any team org they enabled (or clicked run-now in)
may call them, and every such call is audited with its trigger type and id.

Publishing a package never turns anything on, and nobody can enable a trigger
for someone else. `enablementList` shows your enablements (an Owner or Admin can
list the whole org's). `enablementDisable` turns one off; its enabler or an
Owner or Admin may do that.

Every time a job or an enablement turns on or off, the org audit log records who
did it (a person, an automation run, or a site admin), when, the old and new
state, where it came from (web app, MCP, API, CLI, the scheduler, and so on),
and the reason when one was given (`jobUpdate` and `enablementDisable` take an
optional `reason`). Owners see the last 7 days under **On/off changes** on the
Activity page. A job that reaches its own expiry time turns off without a row,
and pause and resume are a separate state with their own reason.

Example: Bea is a Member of `@acme` with Use on `@acme/digest`. She turns on its
nightly job. Each night it runs as Bea, with Bea's grants. It cannot read a
secret Bea has no Use on, and it cannot change roles even if Bea becomes an
Owner. If an Owner removes Bea from `@acme`, the job pauses until someone else
turns it on for themselves.

## Execute limits: one org-wide pool

Hosted execute limits (unique execute workers per day and per week) are one pool
per org, not per person:

- **Free**: one pool for the whole org (see the table below).
- **Pro**: the pool is the per-seat include times paid seats, so it grows with
  every Owner, Admin, and Member. Funded credits carry it further, up to a
  ceiling that also scales with seats.
- The runaway brake (execute calls started per minute) is also per org: 300 for
  each Owner, Admin, and Member, at least 300, on every plan.

A connection draws from the pool of the org it is bound to:

- A **Member** connected to `@acme` draws from acme's pool and is one of acme's
  seats.
- A **grant-only collaborator** connected to the owning org draws from that
  org's pool too, but is not a seat and does not grow the pool.
- Work in a person's personal org draws from that personal org's own pool.

Example: Jesse holds Use on `@acme/bot` and is not a member. Connected as
`@acme`, his runs count against acme's execute pool, credits, and budgets.
Nothing is charged to Jesse's personal plan, and acme's seat count does not
change.

Visits to an internal **package app** are billed differently: a visitor from
outside the org pays for the metered work their visits cause from their own
personal org, and the owning org keeps paying the app's Worker compute.
Internet-visible apps are always paid by the owning org. See
[Package apps: who pays for visits](/docs/package-apps#who-pays-for-visits).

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

When a person asks you to upgrade an org, start checkout, or get a sale price,
call `billingCheckoutLink` and give them the link it returns. You cannot pay for
them: the link opens a Kody page, and they finish on Stripe. The link applies a
running sale on its own, chosen by the billing interval.

```ts
const result = await codemode.billingCheckoutLink({
	org: 'acme', // optional: defaults to the org this connection works for
	interval: 'year', // or 'month' (default)
})
// { ok: true, url: 'https://kody.codes/@acme/-/billing/checkout?plan=pro&interval=year',
//   org: 'acme', plan: 'pro', interval: 'year',
//   offer: { applies: true, message: '...' } | null, message: '...' }
// { ok: false, reason: '@acme already has a paid plan, so there is nothing to check out.
//   Change or cancel it at https://kody.codes/@acme/-/billing Use billingManageLink ...' }
```

In a terminal: `kody billing checkout-link --org acme --interval year`.

- You need `billing:write` on the org (Owner or Billing). The org must be the
  one your connection works for.
- After `orgCreate`, switch to the new org before you ask for its link:
  reconnect to it, run `kody org use <slug>`, or pass `--org <slug>`. A
  connection that works for another org cannot start checkout for the new one.
- A promo code is optional. Pass `interval` (`month` or `year`), or pass a sale
  code the person has as `promoCode` (`--promo-code` in the CLI). A code passed
  as `interval` is read the same way. A sale code picks its own billing
  interval, even when you also pass `interval`. With no code, the running sale
  is still applied by interval.
- A code that is unknown, expired, or no longer active does not fail the call.
  You still get the link, plus a `note` saying the code could not be applied.
  The code picks no interval, so a bad code passed as `interval` gives a monthly
  link. A running sale the person qualifies for is still applied by interval.
- `ok: false` carries a plain `reason` to pass on: the org already has a paid
  plan, you cannot manage its billing, the org is unknown, or the plan or
  interval is invalid. Pro is the only plan sold at checkout.
- `offer` describes a running sale: the price the person gets, or why it does
  not apply to them (a sale can be claimed once per person, and only for a Free
  org with no subscription). When it does not apply, or no sale is running, the
  link still works at the regular price.
- The link holds no payment session and does not expire. Whoever opens it signs
  in, and Kody checks again that they can manage billing for the org and that it
  has no paid plan before sending them to Stripe. A qualifying sale price is
  applied for them there. Forwarding the link to someone without billing access
  shows them the reason instead.
- Package app and job code cannot call it.

### An org that already has a paid plan

`billingCheckoutLink` refuses an org with a paid plan, including an older plan
that is no longer sold. An org on the second-agent Pro trial with no
subscription can check out and get any running sale price, like a Free org.
Checkout collects a payment method now. If at least 49 hours remain, the trial
days carry over and the first charge is on the trial end date shown at checkout.
This includes the Black Friday monthly discount. A discount that applies to only
the first charge, such as the Black Friday annual discount, bills today at the
discounted price instead, and the remaining trial days do not carry over. If
fewer than 49 hours remain, the first charge is today.

For an org that already has a paid plan, the reason names the org's billing
page. Call `billingManageLink` and give the person that link:

```ts
const result = await codemode.billingManageLink({ org: 'acme' })
// { ok: true, url: 'https://kody.codes/@acme/-/billing', org: 'acme', message: '...' }
```

In a terminal: `kody billing manage-link --org acme`.

- On the billing page the person changes or cancels the plan, or switches from
  an older plan to current Pro.
- It starts no checkout and applies no promo. A promo cannot be added to an
  existing subscription. The sale price is only for a new subscription on a Free
  org the person owns, and only if they have not claimed that sale before.
- It needs the same billing access as `billingCheckoutLink` and returns the same
  plain reasons. Package app and job code cannot call it.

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
