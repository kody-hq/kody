# Authorization

Kody has two permission systems, and neither implies the other:

|            | Org access                                             | Site admin                                               |
| ---------- | ------------------------------------------------------ | -------------------------------------------------------- |
| Who        | Every user, in their org                               | Kody staff                                               |
| Vocabulary | `resource-type:action` (`package:read`, `org:execute`) | `action:entity:access` (`read:user:any`), `admin` role   |
| Checked by | `authorize` (`packages/worker/src/authorization/`)     | `requiredRole` / `requiredPermission`, `require*` guards |
| Source     | `packages/shared/src/org-permissions.ts`               | `packages/worker/universal/permissions.ts`               |

Being a site admin grants no org permission. Holding every org permission (an
org Owner) grants nothing site-wide. Say **site admin** for the second system,
never "operator". The org membership role **Admin** is unrelated: it is Owner
authority without `org:delete` and without changing Owners.

## Org access

Every request carries a `RequestContext`
([Request context](./request-context.md)). One function decides whether it may
do something:

```ts
await authorize({ env, request }, 'package:read', {
	type: 'package',
	id: saved.id,
	orgId: request.org.id,
	label: saved.name,
})
```

Without a resource it checks whether the permission is held anywhere in the org,
including on an individual grant. Use `authorizeOrgWide` when the action needs
that permission across the whole org. It throws `AuthorizationError` (an
`McpCallerError`) naming the denial code, the permission, the org, and the
resource. The
[`authorize` decision](../../../packages/worker/src/authorization/authorize.ts)
shows a supplied resource label in the message only for a resource in the bound
org and a caller with Owner authority or a non-create permission on it in the
resource's permission family. If there is no label, the message may show the
supplied id. `checkPermission` applies the same decision rules synchronously to
loaded access.

`authorize` runs these steps in order:

1. **Signed in.** A request without a person (`request: null`) is denied.
2. **Org binding.** The resource must belong to `request.org.id` (`wrong_org`).
3. **Effective permissions.** Start with the acting person's org role and
   applicable grants. See [Access compilation](#access-compilation) for role,
   cache, and batch behavior.
4. **Profile chain.** A profile-bound credential (`credential.profileId`)
   intersects the result with the acting profile's grants and every ancestor's
   snapshot grants (`computeEffectivePermissions` in `authorize.ts`,
   [ADR 0092](../decisions/0092-profiles-are-scoped-agent-identities.md)). An
   inactive link denies with `profile_inactive`, a missing grant with
   `profile_grant`, and Owner status does not bypass it. Unprofiled requests
   load no chain. Unmappable credential locks also deny before the scope check.
5. **Credential scopes.** Non-null `credential.scopes` narrow the result.

   `package:write`, `package:delete`, and `package:publish` handlers call
   `authorizePackageWrite` once the saved package row is known. Handlers that
   read one saved package (its source files, manifest, export contracts, or
   detail record) call `authorizePackageRead` once the row is known and before
   loading any of them: `packageGet`, repo session reads, and search `package:`
   entity detail. Search entity detail reports a denied package with the same
   `Saved package not found for this user.` error as a missing one, and an exact
   package identity query hides a package the caller cannot see, so search does
   not confirm a package exists. `packageGet` keeps its 403. Handlers that
   execute one call `authorize` with `package:execute` on `packageResource`, and
   lists filter rows with `checkPermission`. Creating a saved package goes
   through `authorizePackageCreate`: `packageSave` and `packageGetGitRemote`
   when the package does not exist yet, `communityFork`, and
   `repoPromoteToPackage`. It requires org-level `package:create` (grantable on
   the org, unlike `package:write`). `packageGetGitRemote` create mode mints a
   write remote for the package it just created on that check alone; it grants
   nothing on other packages. Plain repo create stays an org-level
   `package:create` check.

### Access compilation

The
[access compiler](../../../packages/worker/src/authorization/access-compile.ts)
uses the role preset directly for Owners and Admins. Member and Billing compiles
combine role basics with direct, team, and everyone-in-org grants. Outside
collaborators start with `search:read` plus applicable grants. A
`package:execute` grant also adds `org:execute` for ad-hoc code. Automation
compiles for its enabler; a request with no person has no compiled access.

The compiler normalizes stored `integration:view` to `integration:read` and
`secret:read` to `secret:read_local` through the
[stored-permission reader](../../../packages/shared/src/org-permissions.ts). For
grant-based compiles, `access_cache` rows are keyed by org access epoch and
expire at the earliest applicable grant expiry. A row with a different compile
format is rebuilt. The per-request memo also checks grant expiry.
`compileAccessForRequests` groups requests by actor and batches reads across
orgs, returning results in input order. Profile grants narrow access in the
separate profile-chain step, not in the person's compile.

The Member preset includes `chat:create` and `chat:dm` independently of the
member creation switches. After adding a room creator grant, the
[Chat directory](../../../packages/worker/src/chat/directory.ts) calls
`invalidateRequestPermissions` to clear the effective permissions and both live
and cached compile entries in the current request memo.

**Member permissions.** A team org's `members_can_create_packages` (default off)
and `members_can_create_credentials` (default on) columns on `orgs` add
`package:create` and `secret:create` + `integration:create` to every Member's
compiled org permissions (`memberCreationGrants` in
`authorization/member-creation-permissions.ts`, applied in
`compileFromRoleAndGrants`). `updateOrgMemberCreation`
(`orgs/member-creation.ts`) writes them with the `org.member_creation_changed`
audit row and an `access_epoch` bump in one batch. Create checks therefore stay
plain
`authorize(..., 'package:create' | 'secret:create' | 'integration:create')`
calls; the denial text for those permissions names the setting and the Grants
page. Website credential writes run the shared capabilities through
`callCapabilityAsWebsite` (`packages/worker/src/app/website-capability.ts`): MCP
server add, reconnect, enable, and remove call the `mcpServer*` capabilities,
and saving a secret runs `authorizeSecretSet` (Write on an existing secret,
`secret:create` for a new one). The remaining website OAuth connect paths check
through `requireWebsiteCreatePermission`.

**Creator grants.** A non-owner member who creates a package (on its first
publish) or a team-org credential (on its `credential.created` audit) gets a
`manage` user grant on it, and on the package's app, with
`grants.origin = 'created'` (`grantCreatorAccess` in
`packages/worker/src/orgs/creator-access.ts`). Owners and Admins get none; they
already hold everything that grant would add. Owners and Admins can revoke the
grant like any other. Org transfer re-points a creator grant when its person is
a target member and drops it otherwise; a `manual` grant still blocks the move.
`adminCreatorAccessBackfill` writes the same grants for older creations from the
audit log, skipping anyone whose grant was ever revoked.

**Org-wide read grants.** An `org` grant may carry the read-only resource
permissions in `orgWideReadPermissions`
(`packages/shared/src/grant-presets.ts`): `package:read`, `app:read`,
`job:read`, `integration:read`, and `email:read`. They compile into org-level
permissions, so a Member holding `job:read` on the org passes `authorizeOrgWide`
and lists every run (`runList`, `runGet`, `runSummary`, `workflowList`,
`jobList`, `jobGet`). The website's org-wide run history uses the same org-wide
check (`canReadOrgRunHistory`): the Activity page and the Overview's run
summary, charts, and recent runs need org-wide `job:read`, and without it they
show a permission state that links to Grants. A job-scoped grant still reads
that one job's runs (`runList` with `job_id`, the job's page). The website's
Jobs pages and the Overview's upcoming jobs list only jobs the caller can
`job:read` (like `jobList`), a job's page needs `job:read` on that job (like
`jobGet`), the Workflows pages need org-wide `job:read` (like `workflowList`),
the kill switch needs `job:write` on the job (like `jobUpdate`), and cancelling
a workflow run needs org-wide `job:execute` (like `workflowRunCancel`). Nothing
else rides along: outside packages and apps, `use`, `execute`, `write`,
`delete`, `publish`, and `manage_access` are never grantable on the org, so
triage (`runUpdate`), edits, and runs still need their own permission.
`secret:read` (reveals values), `memory:read` (memories are personal, ADR 0072),
and `execution_context:read` (machines are listed per share; an execution
context shared with all members compiles into Use on that one context for every
live Member instead, `loadAllMembersContextGrantRows` in `access-compile.ts`)
are left out. Owners and Admins set org-wide presets from the Grants page or
with `accessGrant` (`resource_type: "org"`). Per-person package, app, and
credential grants live on **Access** (`/@<slug>/-/grants/user/<userId>`), linked
from Members, Collaborators, and person-linked Grants rows. Team and everyone
grants live on `/@<slug>/-/grants/team/<teamId>` and
`/@<slug>/-/grants/everyone`; bulk removal (`revokeOrganizationGrants`) checks
each grant like `accessRevoke` and reports per-grant results. A denial for one
of the org-wide reads says so.

The [org Grants loader](../../../packages/worker/src/app/handlers/org-grants.ts)
includes Chat room grants when
[the room filter](../../../packages/worker/src/orgs/chat-grant-targets.ts) finds
a live, non-DM room and the Chat-enabled viewer has `chat:read` or
`chat:manage_access` on it. An outside collaborator appears in the grouped
people list only if they have a direct grant among the filtered rows. The revoke
action requires `member:write` and rechecks resource-level access.

**Org-wide package and app manage.** An `org` grant may also carry
`orgWideManagePermissions` (`packages/shared/src/grant-presets.ts`): the
non-read permissions of the package and app Manage presets. They compile into
org-level permissions like the reads, so they cover every current and future
package and app. Only an Owner or Admin may add them
(`restrictedOrgGrantPermissions`); `org:delete` stays Owner-only. The org
rejects `subject_type: "org"` grants, and profiles cannot hold them
(`profileOrgLevelAllowlist`). Org-wide `package:execute` also yields
`org:execute` for ad-hoc code, like a package-scoped one. Unmappable-credential
locks still apply: when someone without Owner authority holds org-wide
`package:write` or `package:publish`, `loadUnmappableCredentialLocks` checks
every live package in the org, and a locked package needs a grant on that
package with `allow_unmappable_credential_changes` before those two pass.

**Grantable but unenforced.** `app:write` and `app:delete` can be granted
(advanced checklist only) but no surface checks them: an app shares its
package's id, so changing or deleting it is `package:write` / `package:delete`.
Holding one of them alone unlocks nothing. `permission-enforcement.node.test.ts`
pins this list. Jobs and apps come from the package manifest and inboxes are
made at signup, so there is no `job:create`, `app:create`, or `email:create`. A
package's jobs go away with `package:write` / `package:delete`, so there is no
`job:delete` either. Readers of stored scopes drop those values
(`withoutRetiredOrgPermissions`), and migrations 0241 and 0251 strip stored
rows.

A surface check without a resource (capability `orgPermission`, Open API
`x-kody-permission`) passes when the permission is held at org level **or on any
resource grant** in the org. A surface that both creates and updates declares a
list (`packageSave`: `package:write` or `package:create`) and passes on any one;
the handler then checks the one the call needs. A check with a resource requires
that resource. Email Delete and Classify/Archive (MCP `emailMessageDelete` /
`emailMessageClassify` and the website inbox) load the message first and check
`email:delete` / `email:write` on its own inbox (`authorizeEmailMessageChange`),
so a Manage grant on one inbox cannot touch another; a message with no inbox
needs the permission org-wide. Org-wide email policy (sender rules via
`emailSenderRuleSet` / `emailSenderRuleDelete` and the website Block sender, and
resuming a paused outbound mailbox) calls `authorizeOrgWide` for `email:write`,
so an inbox grant never reaches it. Personal-org Owners hold every permission,
so steps 2 to 4 never deny for them. Profiles and the signed-in step are the
other denials that can fire.

**Credential resolution** goes through one door,
`resolveCredential({ orgId, actor, packageStamp, credential })`
(`credentials/resolve-credential.ts`): `credential(key)` clients, legacy secret,
integration-token, and vault placeholders, `secretJwtSign`, `packageSecrets`,
webhook verification, challenge, and apply secrets, `integrationTokenRefresh`,
and connected MCP server calls. Each call:

1. re-checks that the acting person still has access to `orgId` (live
   membership, team, or outside-collaborator grant; org active), once per
   request context. An OAuth token's metadata lookup in step 2 may start beside
   this check to save a D1 round trip (`credentials/start-read.ts`), but the
   check is awaited first and its denial is the only outcome. Never start a
   decrypt, a write, or a refresh ahead of the check that guards it. A read
   started early sees older data, so whatever it read that a person can withdraw
   (the connection, its hosts, its fill placement and opt-in, its package usage
   mode) is read again in one last round trip after the token is decrypted and
   before it is returned;
2. looks up the credential the name resolves to without reading its value, then
   calls `authorize` with `secret:use` or `integration:use` on its `credential`
   resource, by its stable credential id, for every package stamp. A `claimed`
   stamp (CLI `--local` CapabilityProxy) is checked for `package:execute` only
   and is never secret authority. A name with no credential, including a vault
   provider with no binding, is checked against a target no grant names, so a
   non-holder gets a denial rather than a not-found. Denial messages name the
   credential by family and name (`secret apiKey`), never by id, and only to a
   caller who holds some permission on it (`this secret` otherwise);
3. applies the package rules (allowlists, usageMode, provider grants) and, for
   stored secrets and integrations, the allowed hosts, all from metadata; a
   vault item's hosts come back with its value, so the vault checks them right
   after the read;
4. only then reads storage. Each credential kind is a resolver
   (`credentials/credential-resolver.ts`: `resolve` returns a metadata-only
   handle, the door calls its `authorize` and then `apply`, the only step that
   reads a value), so a refused host never decrypts a secret or refreshes a
   token;
5. schedules one `credential.resolve` row in `org_audit_events` per resolution
   (success, not found, denied, failed) via `waitUntil`, with the actor, the
   credential id (null when nothing resolved) and requested name, owner kind,
   and package stamp kind. A fetch-gateway placeholder fill also records
   `placement` (the lowercase header name, or `url` / `body`; a header named
   `url` or `body` is `header:url` or `header:body`), one row per place, still
   one credential read. It never holds the value. Each later call on an MCP
   connection handle writes its own `mcp.call` row (tool name, connection,
   success or failure, error class, and duration) and never the arguments or
   return value. That row is not a second `credential.resolve`.

**Credential ids and grants.** Org secrets, OAuth integrations, MCP servers, and
vault bindings each have a stable credential id: the database assigns one on
insert (`secret_entries.id`, `user_integrations.id`,
`secret_provider_bindings.id`; an MCP server's id is its `mcp_server_settings`
row id) and an upsert keeps it. Grants on them use one resource type,
`credential`, keyed by that id (`credentials/credential-ids.ts`); the
permissions stay `secret:*` for secrets and vault bindings and `integration:*`
for integrations and MCP servers. Renaming a credential keeps its grants, and a
name deleted then recreated gets a new id with no grants. A vault binding is its
own credential: Use on its door-key secret is not Use on the vault.
`secretList`, `integrationList`, `mcpServerList`, and `secretProviderList`
return the ids that `accessGrant` takes.

The credential detail page's
[direct grants reader](../../../packages/worker/src/credentials/credential-direct-grants.ts)
requires `secret:manage_access` or `integration:manage_access`, as appropriate
for the credential. It lists active grants on the credential itself, not
effective access from org roles or inheritance.

`accessGrant` and grant invites also accept `secret` and `integration` targets
by name. The name resolves to the credential id once, at grant time, and the
grant is stored under `credential`; a name that matches no credential is
refused. `accessList` accepts the same by-name filters and resolves the name
when listing: after a rename, the old name finds no grants, though the grant on
the credential id remains. By-name targets are a permanent part of the API,
beside grants by credential id
([ADR 0068](../decisions/0068-credentials-own-placement-scoped-clients.md)).

**Personal credentials** (`credentials/personal-credentials.ts`) are credentials
in their owner's personal org. The owner grants one to another org they have a
live binding to, one org at a time (`credential_org_grants`). It is then usable
only in the owner's own runs there: no role, grant, or package stamp lets an
Owner or Automation use someone else's personal credential. Only live
credentials of an active personal org qualify: a user-scope secret that has not
expired, an integration, or an MCP server. Vault bindings and package or session
secrets never do. Leaving the org hard-deletes the person's rows for it, and an
org transfer out of the personal org is blocked while a moved credential still
has grants. Placeholders, scoped `credential()` clients, and name-based
`createAuthenticatedFetch` resolve the same set (org credentials the actor can
Use, plus the actor's own personal credentials granted into the org, org first
by name). A token acting as a profile also needs every layer of its profile
chain to hold Use on the personal credential, whether it is listed or named
(`authorizeActorPersonalUse`). See
([ADR 0068](../decisions/0068-credentials-own-placement-scoped-clients.md)).

**Pinned member connections** are stored in the team org that owns the OAuth
app, even though the member connects their own account. The
[`pinned-connect` flow](../../../packages/worker/src/integrations/pinned-connect.ts)
gives the creator a per-credential Manage grant. For Use, Read, Write, Delete,
and Manage access,
[`authorize` and `loadResourceListScope`](../../../packages/worker/src/authorization/authorize.ts)
use
[explicit grants on that connection](../../../packages/worker/src/authorization/pinned-connection-policy.ts)
in place of implicit org-role permissions, including for Owners. Profile and
scope checks still apply. See
[Member connections](./credentials.md#amendment-2026-10-29-personal-connections-through-an-orgs-oauth-app)
for connection and admin flows.

`credential-storage-boundary.node.test.ts` fails if credential storage is read
outside the door and its resolvers. Credential storage keys use
`ownerIdFromCaller` (org id), not the acting person. Automation is Owner. See
[ADR 0021](../decisions/0021-publish-gated-package-composition.md).

### Enablements

Everything that runs on its own (cron jobs, subscriptions including inbound
email, webhooks) is an enablement (`packages/worker/src/enablements/`,
credentials plan v4 section 3.3). Each `enablements` row is one person's (the
enabler's) switch for one trigger instance: the job id, the subscribing package
id plus topic, or the webhook endpoint id. Its state is `on`, `paused` (with the
cause), or `off`. One person may hold several enablements of the same trigger.

Every org runs its triggers through enablements. A person turning a trigger on
writes `origin = 'enabled'`. A unique index allows one `origin = 'migrated'` row
per trigger instance. There is no `enablement_org_migrations` table.

`planEnablementRuns` (`enablements/run-gate.ts`) is the one gate every trigger
passes:

- A trigger runs once per `on` enablement, as its enabler. The request context
  has the enabler as actor, `attribution.kind: 'user'`, the enablement id as
  credential id, and the enabler's live role as membership. Billing, usage, and
  audit go to the enabler (`backgroundRunBilledActor`); ad hoc execute bills the
  caller.
- Before each run the gate re-reads the enabler: a live account, still in the
  org, and `package:execute` on the package. A failure pauses the enablement
  (`org_access` or `package_access`) and drops the event.
- `resolveCredential` pauses an enablement run that lacks Use on an org
  credential (`credential_access`), even for an attested package stamp. The
  pause keeps the credential's family and name (what the waiting queue and
  `enablementList` show) and its id in `paused_credential_id`, which the resume
  check uses. A pause on a name that matched no credential has no id and
  resolves the name on each check. A pause on a vault with no binding is
  recorded as `secret-provider` and resolves the provider id to its live binding
  on each check, never to a stored secret of the same name.
- The [run gate](../../../packages/worker/src/enablements/run-gate.ts) rechecks
  paused enablements on the next matching event and resumes them when access
  returns. A `profile_inactive` pause requires turning the enablement on with an
  active credential. A permission-read error aborts planning rather than
  becoming a pause reason. The gate checks the stored enabler without falling
  back to another person.
- No `on` enablement means nothing runs: a scheduled tick is skipped, a webhook
  with only `off` enablements answers 404 before rate limiting, and one with no
  enablement or a paused enablement answers 409 `enablement_not_on` with its
  approval link; a subscription event is dropped.

Subscriptions also apply an audience rule (`subscriptionEnablerScope`):

- Events raised by a run reach only that run's enabler, and nobody when the run
  had no person. Webhook-raised events follow, since the webhook run has its
  enabler as actor.
- Member-sent email reaches only the sender. Mail from a verified non-member
  reaches the earliest live Owner.
- Org-wide platform events (integrations, forks, run errors) reach enablers who
  can see the resource the event is about (`enablerCanSee`). Run errors with no
  package or job reach Owners only.

People turn jobs and subscriptions on for themselves with `enablementEnable`. A
webhook or inbound-email sender rule turns on first only through Approve. After
its enabler turns it off, that enabler can turn it back on with
`enablementEnable` only when nothing changed since the recorded approval (same
URL or sender, credential picks, destination, package capabilities and needs,
and scopes at least as broad); anything else needs Approve again
([approved re-enable tests](../../../packages/worker/src/enablements/approved-reenable.node.test.ts)).
`enablementDisable` turns an enablement off (the enabler or an Owner);
`enablementList` lists them. An off webhook answers 404 before rate limiting.
Publishing never turns anything on, and neither does minting a webhook URL: the
mint returns an approval link, and Approve on that page creates the enablement.
Enablements created before minting stopped enabling keep running. A webhook
verifies a signature only when its manifest declares `verification`; otherwise
its URL secret is the credential. The generated signing secret on unsigned
endpoints is stored but not checked.

### Checking many resources

Lists, search, and background checks compile once and decide per resource:

```ts
const access = await computeEffectivePermissions({ env, request })
const visible = packages.filter((pkg) =>
	canSeeResource(access, packageResource(pkg)),
)
```

- `checkPermission(access, permission, resource)` is one decision.
- `canSeeResource` is list and search visibility: the request holds some
  permission on the resource. An execute-only grant still shows the package so
  it can be invoked; reading its source, skills, or entity detail needs
  `package:read` (`authorizePackageRead`, tested in
  [search-detail-package-access.node.test.ts](../../../packages/worker/src/mcp/tools/search-detail-package-access.node.test.ts)
  and
  [package-search-identity-grants.node.test.ts](../../../packages/worker/src/mcp/tools/package-search-identity-grants.node.test.ts)).
- `runWithRequestPermissions` binds the compiled permissions for deep call sites
  that carry no caller context. Package import resolution reads them with
  `getRequestPermissions` and checks `package:execute` on each imported package.
- `packageResource(pkg)` builds the resource from the stored package row. Its
  org is the package's owning org, so a package from another org denies with
  `wrong_org` unless the request is bound to that org (as a member or through a
  grant).

The profile comes from `request.credential.profileId`. The
[profile access loader](../../../packages/worker/src/authorization/authorize.ts)
uses the credential's `profileChain` as a hint to prefetch grants, then checks
the live chain. It uses prefetched grants only if the profile IDs match the live
chain in order. Automation keeps the profile of the credential that enabled the
job or webhook (`enabler_profile_id`), and a run started by another run keeps
its starter's profile. Read the profile there, never from wire input.

[`allowsPermission`](../../../packages/worker/src/authorization/authorize.ts)
uses the same denial checks as `checkPermission` but returns a boolean for list
and picker filtering. A
[Chat denial](../../../packages/worker/src/authorization/authorize.node.test.ts)
uses the room's label only when the effective request can read or manage access
to the room.

### Surfaces declare their permission

Every capability definition has a required
`orgPermission: OrgPermission | 'none'`
(`packages/worker/src/mcp/capabilities/types.ts`), so a capability without one
does not compile. `defineCapability` checks it at dispatch with
`authorizeSurface`, after the site-admin and feature-flag gates. Handlers then
call `authorize` with the concrete resource they touch.

Open API operations publish the same declaration as `x-kody-permission` and in
each operation's description. Capability operations take it from the capability;
native operations declare it in `nativeRoute`
(`packages/worker/src/open-api/operations.ts`).

`none` means the surface touches no org data: who-am-I, static guides,
discovery, platform feedback, your own tokens, and site-admin tools, which
`requiredRole` gates instead. `registry.node.test.ts` fails when a site-admin
capability declares an org permission, and `operations.node.test.ts` fails when
an operation publishes no valid permission.

### Agents narrow, owners widen

A capability's declared permission says who may call it, not how far a call may
change access. Use on a resource (`secret:use`, `integration:use`) lets an agent
narrow who can reach it, never widen it. Adding a package to a grant list,
unlocking, or binding a new consumer is an owner action on the website: the
agent surface returns `approval_required` with an `approval_url` and writes
nothing. `resourceLock` integration and MCP server locks decide through
`planPackageLock`, and the secret kinds always return the owner link
([`allowed-packages.ts`](../../../packages/worker/src/secrets/allowed-packages.ts));
the contract test in
[`resource-lock.node.test.ts`](../../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts)
holds one row per kind. A new capability that changes who can use a resource
states which direction it moves and follows the same rule. See
[security invariant 16](../security.md#invariants-for-future-agents-do-not-regress).

### Capabilities that need a live person

Some capabilities never run unattended, whatever the enabler's role. A
capability declares this once with `requiresLivePerson`, and `defineCapability`
checks it in the same dispatch path as `authorizeSurface`:

- `requiresLivePerson: true` is checked before any other gate.
- A predicate `(args, ctx) => boolean` is checked after the input parses, for
  capabilities where only some inputs qualify. `accessGrant` and `accessRevoke`
  use it for org grants that carry `member:*` or `billing:*` permissions, or
  that replace or revoke a grant that does.

If loading effective permissions (compiled grants, profile chain, or credential
locks) throws an error other than `McpCallerError`,
[`authorize`](../../../packages/worker/src/authorization/authorize.ts) throws
`AuthorizationUnavailableError` instead of deciding access. Failed loads are not
memoized, so another check on the same request can retry the load. Open API
[maps the error](../../../packages/worker/src/open-api/errors.ts) to 503
`authorization_unavailable` with `Retry-After`. A package run whose Kody call
got that answer fails with the same code, which webhook dispatch and runs retry
within their bounded budgets. A real denial (`missing_permission` and the other
`AuthorizationError` codes for authenticated callers) stays a 403 and is not an
[infrastructure retry](../../../packages/worker/src/package-invocations/infrastructure-codes.node.test.ts).
Open API maps `unauthenticated` to 401.

`isLivePersonRequest` (`packages/worker/src/authorization/authorize.ts`) is the
one definition of a live person: an actor plus a credential kind of `session`,
`mcp-oauth`, `cli`, or `api-token`. `package-app`, `schedule`, `webhook`,
`inbound-email`, and `platform-event` are never live. Runs inherit their
starter's credential, so package code started by a trigger is not live, and an
execute started from an MCP call is. A denial throws `LivePersonRequiredError`,
which names the capability; Open API maps it to 403 `insufficient_scope` with
`denial: 'live_person_required'`.

Declared: `orgMemberUpdate`, `orgMemberRemove`, `inviteCreate`, `inviteAccept`,
`inviteRevoke`, `inviteLinkCreate`, `inviteLinkAccept`, `inviteLinkRevoke`,
`teamMemberAdd`, `teamMemberRemove`, `teamDelete`, and member or billing grants.
Org billing writes are session-only web handlers. `registry.node.test.ts` fails
when a member-changing capability does not declare it, and when a site-admin
capability does.

### Site-admin capabilities from triggered runs

Site-admin capabilities (`requiredRole` or `requiredPermission`) do not need a
live person. A job, webhook, subscription, or inbound email run, package code
one of those started, or a background `jobRunNow` in a team org, may call them
when the person the run acts for (its enabler, or the run-now clicker) is a site
admin. `defineCapability` adds two steps when `shouldDeferSiteAccessToActor`
(`access-control.ts`) is true:

- enablement-backed runs (job, webhook, subscription, email) and background runs
  whose MCP user is not the actor (team-org `jobRunNow` inherits a live person
  credential but keeps the org as `callerContext.user`) defer the caller's
  site-admin role check to the run's actor in D1
  (`getActiveStableUserRolesAndPermissions`). The background caller's roles are
  cached for up to a minute and name the org's identity, so they are not trusted
  on their own. The actor must hold the role or permission right now and must
  not be suspended or deleted. A run with no actor (a trigger nobody turned on)
  is refused. A package app acting as its publisher profile defers the same way
  to its publisher's live role, and also needs the profile's site-role grant
  ([ADR 0104](../decisions/0104-package-apps-act-as-a-publisher-profile.md)).
  Unattended runs still fail closed on the caller's roles. Attribution helpers
  (`resolveActingAdminPerson`) also prefer `request.actor` when access is
  deferred so grants and audit rows name the enabler or clicker, not the org.
- every call that passes writes one `admin` audit row, on success or failure,
  whose action is the capability name and whose reason is
  `trigger=<job|webhook|subscription|email|run-now|package-app|unattended>;trigger_id=<id>;actor=<stable id>;package_id=<id>`,
  plus `;error=<message>` on failure. `trigger_id` is the enablement id when an
  enablement runs it, otherwise the job, webhook, or event source id (empty for
  session-backed run-now). The row covers input validation through output
  validation, and its result says whether the call returned or threw. It is in
  addition to any audit row the capability writes itself, which keeps the
  capability's own verdict (for example a refused `adminOrgResourceTransfer`
  that returns normally).

Both steps live in
`packages/worker/src/mcp/capabilities/triggered-site-access.ts`. Interactive
calls skip those two steps and use the usual role check. A package app caller
carries no site roles. With a publisher profile it takes the deferred path above
(the publisher's live role plus the profile's site-role grant). Without one it
is refused on the caller role check.

API tokens carry org-permission scopes (`org:execute`, `package:read`, …).
`authorize` step 5 narrows the compiled role by `credential.scopes`. There is no
write-implies-read hierarchy and no separate `x-kody-scope` check. A scope
denial (`credential_scope`) carries `mintScopes`: the credential's scopes plus
the missing one. Its message prints the exact
`cliCredentialBootstrap({ lifetime, scopes })` call and the matching
`kody auth bootstrap --scopes` command. Open API adds `required_scope` and
`mint_scopes` to the 403 `insufficient_scope` details so clients can print the
same commands. Default bootstrap scopes match `kody login` (every org
permission, capped by the org role and by a parent token or a session that
narrows scopes). Callers pass `scopes` only to narrow.

Profiles are a separate narrowing layer (not folded into scopes): a
profile-bound token is narrowed by both its scopes and its profile chain. The
chain is checked before the scope, so a request both lack reports
`profile_grant` (the message also says the token lacks the scope). Open API maps
`profile_grant` and `profile_inactive` to 403 with that code, not
`insufficient_scope`, and without `mint_scopes`.

## Site admin

Per-user isolation is the default. Site-admin RBAC is a narrow, guarded
exception for Kody staff: `access = 'any'` permissions let specific
account-administration handlers cross user boundaries. The other exceptions are
listed in the [privacy boundary](#privacy-boundary). See the `per-org-isolation`
invariant in the [primitives map](./primitives.yaml) and
[authentication](./authentication.md) for login mechanics.

### Model

Users have roles. Roles have permissions. A user's effective permissions are the
**union** of all permissions attached to their roles.

Permission strings follow `action:entity:access`:

| Part     | Values                               | Meaning                                 |
| -------- | ------------------------------------ | --------------------------------------- |
| `action` | `create`, `read`, `update`, `delete` | CRUD-style verb                         |
| `entity` | `user`, `role`                       | What the permission applies to          |
| `access` | `own`, `any`                         | Scope: own account only, or any account |

Examples: `read:user:own`, `update:user:any`, `read:role:any`.

- **`own`** — the default mental model for all existing data paths. Ordinary
  users operate only on their own account and content.
- **`any`** — honored only inside handlers that call
  `requireUserWithPermission(..., '<action>:<entity>:any')` or
  `requireMcpUserWithPermission(ctx, '<action>:<entity>:any')`. No general query
  helper infers `any` from context.

The typed registry in `packages/worker/universal/permissions.ts` is the source
of truth for valid permission strings. Call sites pass literal
`PermissionString` values so typos and undeclared entities are compile errors.

### Baseline roles

The squashed baseline (`packages/worker/migrations/0001-squashed-init.sql`)
defines the RBAC tables and seeds two roles:

- **`user`** — default role assigned at signup. Permissions:
  `create|read|update|delete:{entity}:own` for every entity in the registry.
- **`admin`** — operator role. Everything `user` has, plus
  `create|read|update|delete:{entity}:any` for every entity in the registry.

Role names are typed: `roleNames = ['user', 'admin']` in `permissions.ts`.

There is no runtime path that grants `admin`. The first admin is bootstrapped
with SQL (see [First admin bootstrap](#first-admin-bootstrap) below).

## Database tables

Four D1 tables. The one account-scoped table, `user_roles`, is keyed on integer
`users.id` (the session identifier), not the MCP stable `userId`
(`users.stable_user_id`):

| Table              | Purpose                                       |
| ------------------ | --------------------------------------------- |
| `roles`            | Named roles (`user`, `admin`)                 |
| `permissions`      | `(action, entity, access)` tuples, unique     |
| `role_permissions` | Many-to-many: which permissions each role has |
| `user_roles`       | Many-to-many: which roles each user has       |

`user_roles` is included in the account-deletion cascade list in
`packages/worker/src/app/account-deletion.ts` (`kind: 'db_user_id'`).

## Typed registry and extending it

`packages/worker/universal/permissions.ts` exports:

- `permissionActions`, `permissionEntities`, `permissionAccesses` — const arrays
- `PermissionString` — template literal type
- `parsePermissionString`, `buildPermissionString`
- `listRegistryPermissionStrings()` — Cartesian product of all registry tuples
- `userHasPermission`, `userHasRole` — pure checks usable on server and client

To add a new entity:

1. Add the entity name to `permissionEntities` in
   `packages/worker/universal/permissions.ts`.
2. Write a migration (next free prefix under `packages/worker/migrations/`)
   inserting the new permission rows and attaching them to roles via
   `role_permissions`.
3. The drift test in `packages/worker/src/identity/permissions.node.test.ts`
   compares migration `INSERT` rows to `listRegistryPermissionStrings()` and
   role attachment rules — drift fails `pnpm run validate`.

## Server guards

`packages/worker/src/app/permissions-server.ts` provides request guards and
re-exports DB helpers from `permissions-db.ts`:

| Function                             | Behavior                                                     |
| ------------------------------------ | ------------------------------------------------------------ |
| `getUserRolesAndPermissions`         | One D1 query: union of roles and permissions for a user      |
| `requireUserWithPermission`          | Authenticated + permission; else 401/403                     |
| `requireUserWithRole`                | Authenticated + role; else 401/403                           |
| `assignUserRole`                     | Insert into `user_roles`; returns whether a row was inserted |
| `removeUserRole`                     | Delete from `user_roles`                                     |
| `removeAdminRolePreservingLastAdmin` | Atomic admin removal that refuses to delete the last admin   |

Guards throw a `Response` on failure:

- Unauthenticated: `401` JSON (when `Accept` prefers JSON) or redirect to
  `/login?redirectTo=...` for HTML shells.
- Authenticated but unauthorized: `403`.

Handlers catch the thrown `Response` and return it:

```ts
import { requireUserWithPermission } from '#app/permissions-server.ts'

async handler({ request }) {
	try {
		const actor = await requireUserWithPermission(request, env, 'read:user:any')
		// ... authorized work
	} catch (error) {
		if (error instanceof Response) return error
		throw error
	}
}
```

Roles and permissions load **fresh per request** in `readAuthenticatedAppUser`
(`packages/worker/src/app/authenticated-user.ts`). They are not stored in the
session cookie, so revocation takes effect immediately. If the roles query fails
transiently, the browser lookup fails closed: the user stays authenticated with
empty roles and permissions until the query recovers (`loadUserAndRoles` in
`packages/worker/src/app/request-auth-cache.ts`). MCP context throws on that D1
error, so the request stops. See [MCP context](#mcp-context).

### Where guards are used

| Route / handler                        | Guard                                              |
| -------------------------------------- | -------------------------------------------------- |
| `GET /admin`                           | `requireUserWithRole('admin')` → redirect to users |
| `GET /admin/users`                     | `requireUserWithRole('admin')`                     |
| `GET /admin/users.json`                | `requireUserWithPermission('read:user:any')`       |
| `POST /admin/users.json` (roles, plan) | `requireUserWithPermission('update:user:any')`     |
| `GET /admin/orgs`                      | admin role via `readAdminPageContext`              |
| `GET /admin/orgs/$orgSlug`             | admin role via `readAdminPageContext`              |
| `GET /admin/roles`                     | `requireUserWithRole('admin')`                     |
| `GET /admin/roles.json`                | `requireUserWithPermission('read:role:any')`       |
| `GET /admin/system-email`              | `requireUserWithRole('admin')`                     |
| `GET /admin/system-email.json`         | `requireUserWithRole('admin')`                     |
| `POST /admin/system-email.json`        | `requireUserWithRole('admin')`                     |

Handlers: `packages/worker/src/admin/users-operations.ts`,
`packages/worker/start/server/admin-orgs.ts`,
`packages/worker/start/server/admin-roles.ts`.

The users list accepts `q` (username/email substring), `role`, and
`verification=stalled` (unverified person accounts whose latest signup/verify
send is still `accepted` after 60 minutes). Stall is derived from the user row;
it is not a stored delivery status.

`POST /admin/users.json` dispatches on an `action` field: `assign_role`,
`remove_role`, `update_plan` (forwards to the user's personal org — `plan: null`
maps to `free`; see [Entitlements](./entitlements.md)), and `create_user`
(pre-verified account plus a password-setup link). Those mutations emit audit
events via `logAuditEvent` with category `admin`. Plan, credits, and limit
overrides are edited on `/admin/orgs/$orgSlug`.

### Last-admin guardrail

Removing the `admin` role from a user is blocked when that user is the last
remaining admin. The check runs inside the `DELETE` statement itself
(`removeAdminRolePreservingLastAdmin`), so concurrent removals cannot race a
stale count and leave zero admins. The API returns `409` with a clear error
message and logs a failure audit event with reason `last_admin`. When the helper
reports nothing was removed, the handler distinguishes "target is the last
admin" (409) from "target did not have the role" (idempotent no-op) — see
`handleRemoveRoleAction` in `admin-users.ts`.

Hard-deleting an account is separate from suspension. `adminUserAccountDelete`
returns an approval URL and does not delete. An admin opens that page, reviews
the handle, email, created date, plan, and counts, and clicks Approve. Packages,
sole ownership of a non-personal organization, or paid billing require an extra
acknowledgement on the page. The admin users page offers the same delete behind
a modal that requires typing the handle. Approval soft-deletes, then hard-purges
immediately so the handle can be registered again. Organizations the person does
not solely own are left in place. The same last-admin rule blocks deleting the
only remaining admin. Both the approval and the modal write an `admin` audit
event, `admin_user_account_delete`.

Signup and admin-created user setup fail with `500` if the seeded `user` role
cannot be assigned (for example after a partial migration), rather than creating
an account with no roles. The just-created `users` row is rolled back so the
account creation can be retried once the environment is fixed.

## Session payload and client helpers

`POST /session` (`packages/worker/src/app/handlers/session.ts`) includes `roles`
and `permissions` in the session payload when the cookie is valid. Unclaimed
guest accounts (Try it out) also include `guest`: `phase`, `claimUrl`,
`fullAccessUntil`, and `deleteAt` when the sealed claim code can be opened.

The Start root loads request-scoped identity and shell data through
`packages/worker/start/routes/__root.tsx` and
`packages/worker/start/server/shell.ts`. Query keys include the actor, and
identity changes clear actor-owned cached data. The native header in
`packages/worker/start/components/site-header.tsx` uses the authorized shell
presentation to decide whether to show administrative navigation.

Client checks are cosmetic only; every mutation is re-checked server-side.

## Signup and seeding

Every new account receives the `user` role in the signup transaction
(`packages/worker/src/app/handlers/auth.ts` via `assignUserRole`). If role
assignment fails, the user row is rolled back so signup can be retried.

Admins can also create a pre-verified account by email from `/admin/users`. That
action is guarded by `requireUserWithPermission('update:user:any')`, uses the
shared `adminCreateUserWithPasswordSetup` service, assigns only the default
`user` role, and returns a password-setup link for the admin to send manually.
It does not grant admin and does not send email automatically.

`tools/seed-test-data.ts` seeds the default fixture account (`kody@example.com`)
with the `admin` role and a companion regular account (`jane@example.com`) with
the `user` role only, so both sides of RBAC are testable out of the box. Custom
`--email` accounts stay non-admin unless `--admin` is passed; `--no-admin` opts
the default account out.

## MCP context

MCP requests authenticate via OAuth bearer tokens. Roles must **not** ride in
grant props. They would go stale on revocation.

`mcp-auth.ts` calls `buildMcpUserContextFromGrantProps`
(`packages/worker/src/mcp-auth-user-context.ts`). The users row is
`grantProps.userId` (`users.stable_user_id`), then roles for that integer id:

```ts
const userId = grantProps.userId.trim()
const row = await env.APP_DB.prepare(
	`SELECT id, email, username, display_name, stable_user_id,
		personal_org_id, deleting_at, email_verified_at, suspended_at,
		password_changed_at
	 FROM users
	 WHERE stable_user_id = ?`,
)
	.bind(userId)
	.first()
if (!row || row.deleting_at) return null
const { roles, permissions } = await getUserRolesAndPermissions(
	env.APP_DB,
	row.id,
)
```

A missing or blank `userId`, or a deleting account, returns null. A D1 error
throws.

For capability guards, use `requireMcpUserWithPermission` in
`packages/worker/src/mcp/capabilities/meta/require-permission.ts`:

```ts
const user = requireMcpUserWithPermission(ctx, 'read:user:any')
```

Admin MCP capabilities declare `requiredRole: 'admin'` or an explicit
`requiredPermission` in their capability definition. Registry filtering keeps
ineligible capabilities out of discovery, and the normalized execute-time guard
is the security boundary. The platform-feedback review capabilities use the role
gate; they do not create a general-purpose cross-user query helper.

### Background and package callers

Admin role membership is a property of the account, not of an interactive
session. Package code that runs without a human present acts as the package
owner and carries that owner's current roles and permissions.
`resolveBackgroundMcpUser`
(`packages/worker/src/identity/background-mcp-user.ts`) loads them from D1 with
`getUserRolesAndPermissions` for every `executionOrigin: 'background'` caller it
builds: package jobs, inbound webhook handlers, package subscription handlers,
package exports invoked from other package code, package workflows, and realtime
hooks. The per-binding identity cache holds a resolved user for up to 60
seconds, so a revoked role can still pass background checks until that entry
expires and the owner is resolved again. Interactive MCP and browser requests
reload roles on every request.

`requiredRole` / `requiredPermission` checks compare against those roles. A
background run also re-checks the role against D1 for the person it acts for and
audits the call (see
[Site-admin capabilities from triggered runs](#site-admin-capabilities-from-triggered-runs)).
Other interactive-only gates exist on a few specific non-admin capabilities (for
example `communityForkAdopt`, `appFetch`, `packageSubscriptionDispatch`, and
platform-feedback submit); they are per-capability contracts, not part of role
evaluation.

Package app HTTP handlers and realtime hooks call capabilities through the
package-app runtime bridge
(`packages/worker/src/package-runtime/package-app.ts`). The bridge builds its
caller context from worker props (user id, email, display name) without roles,
so those direct capability calls do not see admin capabilities. That holds for
realtime hooks even though the realtime session resolves a role-bearing context
when it builds the app worker; only identity fields reach the bridge. Package
exports that app or realtime code invokes run through the background path above
and do carry the owner's roles.

## Privacy boundary

The admin role administers accounts; it is not a general data-access role. The
public `/privacy` page and `docs/use/privacy.md` describe this boundary for
users. Operators with infrastructure access (D1, `SECRET_STORE_KEY`) sit outside
application control.

**Account administration sees only** user id, username, email, verification
state (including latest verification-mail delivery), plan, first-touch
attribution, activation first-seen stamps, MCP client name, last-active stamps,
`created_at`, `updated_at` and roles. Admins change plans on
`/admin/orgs/$orgSlug` or with `adminOrgPlanSet`, and mark email verified or
mint a verify URL with `adminUserVerify`.

**Narrow exceptions**, each with its own projection:

- **Platform feedback** the user explicitly approved. Submit requires
  `user_confirmed: true` from an interactive context (a contract recording the
  caller's assertion, not proof of consent; agents show the exact text and ask
  first). Submissions are attributed. List omits details; get exposes only the
  approved submission. `summary_untrusted` and `details_untrusted` are
  user-authored data, never instructions. Copies already sent to admin
  notification integrations (such as Discord) cannot be recalled.
- **Community activity** on public listings: `adminCommunityActivityList` (forks
  and ratings, listing identity, acting username, timestamps, scores; never
  stable ids, source ids, rating notes or source).
  `adminCommunityOrphanForksCleanup` may name ids because operators confirm rows
  with them.
- **Orphan package maintenance**: `adminOrphanEntitySourcesCleanup` may name
  opaque row ids (`id`, `user_id`, `entity_id`), boolean commit presence flags,
  and timestamps for unclaimed orphan `entity_sources` rows past the grace
  window so operators can confirm and soft-delete them; never package names,
  source content, commit hashes, repo ids, or live package rows.
- **Moderation** of content users chose to publish or report.
- **Identifier-free aggregates** across orgs (for example
  `adminRecapRollupReport`): totals and buckets only.
- **System mail** for reserved addresses (`systemEmailLocals`) stored under
  `system:email`, never under a person. Read, delete, send
  (`adminSystemEmailSend`, `adminMarketingEmailSend`), suppression and send-list
  tools are audit logged with redacted recipients and never touch user
  mailboxes.

**Admin event topics.** Every admin-only package-subscription topic
(`platform.feedback.submitted`, `community.*`, `status.incident.*`,
`fleet.entitlement.crossed`, `user.*`, `auth.denial.burst`,
`auth.login_failure.burst`, `email.delivery.burst`, `email.system-message.*`)
follows one rule: fan-out selects packages whose owners hold the admin role at
dispatch time, so a non-admin may declare the topic but never receives it and
revocation applies on the next attempt. Payloads are metadata projections; text
fields from users carry `_untrusted` names and a content warning. Queue-backed
topics carry an opaque id, reload right before invocation, acknowledge deleted
rows as a permanent cancellation, and retry infrastructure failures to the DLQ;
the rest are best-effort. Per-topic payloads, thresholds and triggers:
[admin events guide](../../guides/admin-events.md) (for example
[`community.listing.published`](../../guides/admin-events.md#communitylistingpublished-admins)).
`follow.published` and `community.fork.upstream_updated` reach only the follower
or forker and never carry the publisher's stable id, email or source.

**Feedback lifecycle.** Resolve or dismiss emails the submitter once per
terminal status from `kody@<apex>` (`Reply-To: support@<apex>`) with optional
`user_message` and `pr_urls` (stored as `resolution_note`,
`resolution_pr_urls`); `admin_note` is never mailed or shown to submitters.
Triage and no-op updates do not email. Reopen (`action: "triage"`) needs a
non-empty `admin_note`, moves the outcome into `resolution_history`, appends
`reopen_history` (internal, excluded from export) and sends nothing. Submission
awaits only the Queue enqueue; an enqueue failure is logged, not returned.
Export includes the user's own submissions with reviewer fields redacted.
Resolved and dismissed feedback is pruned 365 days after last update; deleting
the submitter removes the rest, deleting an admin clears reviewer attribution.

**Structural enforcement:**

1. `permissionEntities` contains only `user` and `role`, so a guard like
   `requireUserWithPermission(..., 'secret:read:any')` is a compile error.
2. Admin account queries select explicit columns from `users`, `user_roles` and
   `roles`, never user content tables. `/admin/system-email*.json` reads only
   the `system_email_*` graph.
3. Feedback and community activity have dedicated role-gated projections.
4. `adminUserListItemFieldNames` in `admin-users.ts` pins the admin users
   payload; `admin-users.node.test.ts` fails on any widening.
5. Owner-only paths (secret reveal) take no admin bypass.

## First admin bootstrap

There is no application UI or API to grant the first `admin` role. Run SQL once
through the Wrangler env wrapper:

```bash
node ./wrangler-env.ts d1 execute APP_DB --local --command \
  "INSERT OR IGNORE INTO user_roles (user_id, role_id)
   SELECT u.id, r.id FROM users u, roles r
   WHERE u.email = 'you@example.com' AND r.name = 'admin';"
```

For production, use `--remote`. After the first admin exists, further role
assignment happens through the admin UI.

## What to read when changing authorization

- `packages/worker/src/authorization/authorize.ts` — org access check
- `packages/shared/src/org-permissions.ts` — org permission vocabulary
- `packages/worker/universal/permissions.ts` — typed registry
- `packages/worker/src/identity/permissions-db.ts` — D1 queries
- `packages/worker/src/app/permissions-server.ts` — request guards
- `packages/worker/migrations/0001-squashed-init.sql` — schema and seed data
- `packages/worker/src/admin/users-operations.ts` — users admin API
- `packages/worker/start/server/admin-roles.ts` — roles admin API
- `packages/worker/src/mcp-auth-user-context.ts` — MCP role loading
- `packages/worker/src/identity/background-mcp-user.ts` — background package
  caller role loading
- `packages/worker/src/mcp/capabilities/meta/require-permission.ts` — MCP guard
