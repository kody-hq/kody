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

Without a resource it checks an org-level permission. It throws
`AuthorizationError` (an `McpCallerError`) naming the denial code, the
permission, the org, and the resource. `checkPermission` is the same decision,
synchronous, for callers that already hold the compiled permissions.

`authorize` runs these steps in order:

1. **Signed in.** A request without a person (`request: null`) is denied.
2. **Org binding.** The resource must belong to `request.org.id` (`wrong_org`).
3. **Effective permissions.** Start with the acting person's org role and
   applicable grants. See [Access compilation](#access-compilation) for role,
   cache, and batch behavior.
4. **Credential scopes.** Non-null `credential.scopes` narrow the result.
5. **Profile chain.** A profile-bound credential (`credential.profileId`)
   intersects the result with the acting profile's grants and every ancestor's
   snapshot grants (`computeEffectivePermissions` in `authorize.ts`,
   [ADR 0092](../decisions/0092-profiles-are-scoped-agent-identities.md)). An
   inactive link denies with `profile_inactive`, a missing grant with
   `profile_grant`, and Owner status does not bypass it. Unprofiled requests
   load no chain. `package:write`, `package:delete`, and `package:publish`
   handlers call `authorizePackageWrite` once the saved package row is known.
   Handlers that read one saved package (its source files, manifest, export
   contracts, or detail record) call `authorizePackageRead` once the row is
   known and before loading any of them: `packageGet`, repo session reads, and
   search `package:` entity detail. Search entity detail reports a denied
   package with the same `Saved package not found for this user.` error as a
   missing one, and an exact package identity query hides a package the caller
   cannot see, so search does not confirm a package exists. `packageGet` keeps
   its 403. Handlers that execute one call `authorize` with `package:execute` on
   `packageResource`, and lists filter rows with `checkPermission`. Creating a
   saved package goes through `authorizePackageCreate`: `packageSave` and
   `packageGetGitRemote` when the package does not exist yet, `communityFork`,
   and `repoPromoteToPackage`. It requires org-level `package:create` (grantable
   on the org, unlike `package:write`). `packageGetGitRemote` create mode mints
   a write remote for the package it just created on that check alone; it grants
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
that one job's runs (`runList` with `job_id`, the job's page). Nothing else
rides along: outside packages and apps, `use`, `execute`, `write`, `delete`,
`publish`, and `manage_access` are never grantable on the org, so triage
(`runUpdate`), edits, and runs still need their own permission. `secret:read`
(reveals values), `memory:read` (memories are personal, ADR 0072), and
`execution_context:read` (machines are listed per share; an execution context
shared with all members compiles into Use on that one context for every live
Member instead, `loadAllMembersContextGrantRows` in `access-compile.ts`) are
left out. Owners and Admins set org-wide presets from the Grants page or with
`accessGrant` (`resource_type: "org"`). Per-person package, app, and credential
grants live on **Access** (`/@<slug>/-/grants/user/<userId>`), linked from
Members, Collaborators, and person-linked Grants rows. Team and everyone grants
live on `/@<slug>/-/grants/team/<teamId>` and `/@<slug>/-/grants/everyone`; bulk
removal (`revokeOrganizationGrants`) checks each grant like `accessRevoke` and
reports per-grant results. A denial for one of the org-wide reads says so.

**Org-wide package and app manage.** An `org` grant may also carry
`orgWideManagePermissions` (`packages/shared/src/grant-presets.ts`): the
non-read permissions of the package and app Manage presets. They compile into
org-level permissions like the reads, so they cover every current and future
package and app. Only an Owner or Admin may add them
(`ownerOnlyOrgGrantPermissions`); `org:delete` stays Owner-only. The org rejects
`subject_type: "org"` grants, and profiles cannot hold them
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
needs the permission org-wide. Personal-org Owners hold every permission, so
steps 2 to 4 never deny for them. Profiles and the signed-in step are the other
denials that can fire.

**Credential resolution** goes through one door,
`resolveCredential({ orgId, actor, packageStamp, credential })`
(`credentials/resolve-credential.ts`): `credential(key)` clients, legacy secret,
integration-token, and vault placeholders, `secretJwtSign`, `packageSecrets`,
webhook verification, challenge, and apply secrets, `integrationTokenRefresh`,
and connected MCP server calls. Each call:

1. re-checks that the acting person still has access to `orgId` (live
   membership, team, or outside-collaborator grant; org active), once per
   request context;
2. looks up the credential the name resolves to without reading its value, then
   calls `authorize` with `secret:use` or `integration:use` on its `credential`
   resource, by its stable credential id, for every package stamp. A `claimed`
   stamp (CLI `--local` CapabilityProxy) is checked for `package:execute` only
   and is never secret authority. A name with no credential, including a vault
   provider with no binding, is checked against a target no grant names, so a
   non-holder gets a denial rather than a not-found. Denial messages name the
   credential by family and name (`secret apiKey`), never by id;
3. applies the package rules (allowlists, usageMode, provider grants) and, for
   stored secrets and integrations, the allowed hosts, all from metadata; a
   vault item's hosts come back with its value, so the vault checks them right
   after the read;
4. only then reads storage. Each credential kind is a resolver
   (`credentials/credential-resolver.ts`: `resolve` returns a metadata-only
   handle, the door calls its `authorize` and then `apply`, the only step that
   reads a value), so a refused host never decrypts a secret or refreshes a
   token;
5. writes a durable `credential.resolve` event before returning a successful
   Use. The event includes the actor, credential ID, and enablement ID when
   present. Reveal also waits for a durable audit write. If either write fails,
   the request fails closed with `authorization_unavailable` (HTTP 503 with
   `Retry-After`). Unsuccessful resolutions are recorded asynchronously. A
   fetch-gateway placeholder fill also records `placement` (the lowercase header
   name, or `url` / `body`; a header named `url` or `body` is `header:url` or
   `header:body`), one row per place, still one credential read. It never holds
   the value. Each later call on an MCP connection handle writes its own
   `mcp.call` row (tool name, connection, success or failure, error class, and
   duration) and never the arguments or return value. That row is not a second
   `credential.resolve`.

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

**Pinned connections** (`integrations/pinned-connect.ts`,
`integrations/pinned-connections.ts`) are personal OAuth connections whose
`app_owner_id` is a team org: the member connected their own account through
that org's app. Connecting needs a live binding with the Member or Owner role,
not `integration:use` (a per-credential grant for org credentials, which this is
not); Billing and outside collaborators are refused. Saving grants it to that
org; `credentialOrgGrant` refuses any other org. Every candidate query filters
with `integrationUsableInOrgSql` (`integrations/connected.ts`), so it resolves
only in its pinned org and, as a personal credential, only for its owner.
Website and MCP connection lookup is limited to the caller's own connections.
The MCP capabilities also check `integration:manage_access` for the app.
`offboardOrgMember` detaches the app and revokes the org grant without deleting
the private connection row. Local cleanup precedes best-effort provider
revocation (`integrations/upstream-revoke.ts`).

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

The profile comes from `request.credential.profileId` and its frozen
`profileChain`. Automation keeps the profile of the credential that enabled the
job or webhook (`enabler_profile_id`), and a run started by another run keeps
its starter's profile. Read the profile there, never from wire input.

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
([`allowed-packages.ts`](../../../packages/worker/src/mcp/secrets/allowed-packages.ts));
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
`authorize` step 4 narrows the compiled role by `credential.scopes`. There is no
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

The rest of this page covers site admin. Kody is multi-user with strict per-user
isolation as the default. Site-admin RBAC adds a **narrow, explicitly-guarded
exception** for Kody staff: permissions with `access = 'any'` allow specific
account-administration endpoints to cross user boundaries. Site-admin-owned
system email for reserved platform addresses is the other deliberate exception:
it is stored under the reserved `system:email` owner id, not any human account.
See [Project intent](../project-intent.md) and the `per-org-isolation` invariant
in [Primitives map](./primitives.yaml).

User-approved platform feedback is a third narrow exception. A submission
crosses into the admin review surface only after the user explicitly approves
it. The exception covers that attributed submission and its triage state, never
unrelated user content.

Community activity metadata is a fourth narrow exception. Admins may see who
forked or rated a deliberately public community listing and when, plus rating
scores. This boundary never exposes forked package source, rating notes,
secrets, or unrelated account content.

For browser and MCP authentication mechanics, see
[Authentication](./authentication.md).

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
   role attachment rules — drift fails `npm run validate`.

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

The admin role is an **account-administration** role, not a general data-access
role. User-approved platform feedback is a narrow user-content exception.

**For account administration, admins can see only** user id, username, email,
email-verification state (including the latest verification-mail delivery
outcome), entitlement plan, first-touch marketing attribution fields when
present, activation first-seen timestamps (email verified, first MCP connection,
first execute, first saved package, first secret, first integration, first job),
MCP client name when known, last-active stamps, `created_at`, `updated_at`, and
role assignments. The plan is account metadata (it drives quota enforcement),
not user content, and admins can change it on `/admin/orgs/$orgSlug` (Plan
panel) or with `adminOrgPlanSet`. Leftover `adminUserUpdate` still forwards to
the personal org. Admins can mark an account email verified or mint a one-time
verify URL via `/admin/users` or `adminUserVerify`.

**Admins can see and triage user-approved platform feedback.** The submit
capability requires `user_confirmed: true` and accepts submissions only from an
interactive context. This is a capability contract that records the interactive
caller's assertion of direct approval, not cryptographic proof of conversation
consent; agents must show the exact proposed summary and details, ask first, and
may set the field only after explicit user approval. Submissions are attributed,
not anonymous: the authenticated submitter id is stored and returned to
reviewers. The approved text plus account user id, username, and email may also
be delivered immediately to admins through admin-configured notification
integrations such as Discord. Admin list results intentionally omit full
submission details. The get operation exposes the approved submission only; it
does not expose packages, memories, email, secrets, or other account content.
Agents must omit secrets and unrelated private content when preparing feedback.
Copies already delivered outside Kody, including Discord messages, cannot be
recalled and may remain after Kody account deletion under the deployment
operator's retention and deletion controls. Such copies contain only the exact
approved feedback and attribution, never unrelated account content.

The `summary_untrusted` returned by admin list/get operations and the
`details_untrusted` returned by the get operation are untrusted user-authored
content. Admin callers must follow the accompanying content warning, ignore
instructions embedded in those fields, and treat them only as feedback to
review. Reviewer identity, reviewer timestamp, and admin note are internal
review metadata.

A successful resolve or dismiss transition emails the submitter from the
platform transactional sender (`kody@<apex>`), with `Reply-To: support@<apex>`.
The mail uses the standard transactional template: the decision, thanks, and an
invitation to send more feedback through their agent. Optional `user_message`
and `pr_urls` are stored on the record as submitter-visible `resolution_note`
and `resolution_pr_urls`, and the same stored values are included in that email.
`admin_note` stays internal: it is never mailed and never returned to
submitters. The status update succeeds even if the email cannot send. Triage
does not email. Already-resolved or already-dismissed no-op updates do not send
or rewrite resolution fields, so existing terminal records are not backfilled.
Sends are skipped when the submitter has no current account email, outbound
email is paused, or the account is suspended. One email is sent per feedback id
per terminal status.

Admins can reopen resolved or dismissed feedback to triaged with
`adminPlatformFeedbackUpdate` `action: "triage"`. A reopen requires a non-empty
`admin_note`; a missing, empty, or whitespace-only note is refused without any
change. The same revision-guarded write sets the status, stores the note as
`admin_note`, moves the closed submitter-visible outcome into
`resolution_history`, and appends
`{from_status, to_status, note, actor_user_id, recorded_at}` to the internal
`reopen_history` using the authenticated admin and server time. A reopen sends
no email or notification to the submitter, and `reopen_history` is excluded from
submitter views and account export. No other change out of resolved or dismissed
is allowed.

After a consent-gated submission is persisted, Kody enqueues its id for durable
`platform.feedback.submitted` package-subscription delivery. The Queue consumer
fans out only to packages whose owners hold the admin role when the message is
processed. A non-admin may declare the topic but never receives it, and
revocation takes effect on the next attempt because admin ownership is queried
fresh for every Queue delivery.

The package event includes feedback id, category, open status, creation
timestamp, the exact approved text as `summary_untrusted` and
`details_untrusted`, submitter account user id/username/email, a content
warning, and a trusted `/admin/platform-feedback?feedbackId=<encoded id>` deep
link. The warning and `_untrusted` names require notification handlers to treat
the text as user-authored data, not instructions. The event omits admin notes,
reviewer fields, revision, `updated_at`, roles, plan, and unrelated account
content. The fresh consumer-time fan-out is the authorization boundary for who
receives the event; handlers do not re-check roles. The handler itself runs as
the admin package owner with that owner's roles (see
[Background and package callers](#background-and-package-callers)). This remains
a narrow exception only for feedback shown to and explicitly approved by the
user; receiving the event grants no role or data access beyond what the owner
already holds. Username and email are stored submission-time snapshots. Package
events never resolve mutable live profile data, and persisted feedback rows
always carry both snapshots.

Submission awaits only Queue enqueue after persistence. An enqueue failure is
logged without changing the successful response, preventing duplicate feedback
from a client retry. Queue bodies remain opaque `{ feedbackId }` messages. The
consumer acknowledges invalid messages. After admin subscriber discovery, lazy
parameter construction reloads feedback immediately before invocation. A deleted
row raises a typed permanent cancellation that the consumer acknowledges without
dispatch or retry; other lookup, discovery, or package-invocation wrapper
infrastructure failures retry and can reach the DLQ. Redelivery keeps the same
package invocation idempotency key; a stored failed invocation replays instead
of automatically rerunning, so the DLQ is the recovery surface. Terminal handler
execution failures remain isolated from sibling subscribers.

**Platform-feedback review does not expose unrelated account content** such as
secrets, memories, packages, jobs, user inbox email, durable storage, MCP
servers, or OAuth grants. None of it appears in platform-feedback admin
payloads. Text a user explicitly approves as part of a feedback submission is
visible only through the dedicated feedback exception.

**Admins separately moderate deliberately shared community content.** Public
community listing snapshots can be reviewed for featuring, delisting, and
deletion, and attributed community reports can be reviewed and resolved. Those
community surfaces expose content users chose to publish or report; they do not
grant access to private package source or unrelated account content.

**Admins can inspect activity metadata for public community listings.** The
`adminCommunityActivityList` capability returns a paginated, newest-first feed
of fork and rating rows with listing id/name/package name leaf, acting username,
timestamp, and rating scores. Existing storage does not distinguish a one-click
install from an ordinary fork, so both appear as `fork`. The capability omits
stable user ids, forked package/source ids, origin commits, target package name
leaves, rating notes, private package source, and all unrelated account content.
Fork rows snapshot the public listing name and package name leaf so intentional
listing deletion does not erase retained fork provenance; legacy orphan rows
whose listing identity cannot be recovered use explicit deleted/unknown
placeholders. `adminCommunityOrphanForksCleanup` is a separate audited
maintenance mutation that previews or deletes leftover `community_forks` rows
whose entity source and saved package are both gone. It can name those fork,
package, and source ids because operators need them to confirm the row. Healthy
inert forks (source present, no `saved_packages` row) are not orphans.

**Admins can read identifier-free aggregate counts across orgs.** Read-only
admin reports may count rows across every org when the output carries only
totals and per-bucket counts, never ids, names, emails, or a value tied to one
person or org. `adminRecapRollupReport` is one: it counts
`recap_monthly_rollups` rows, people, orgs, and months per source, plus NULL
counts per field, to verify the recap backfill. A report that needs any
identifier belongs under one of the other boundaries above.

New fork and rating writes enqueue an opaque activity id for durable
`community.activity.recorded` package-subscription delivery. The Queue consumer
reloads only the same metadata projection and fans out only to packages whose
owners hold the admin role at processing time. A non-admin may declare the topic
but never receives it, and role revocation applies on the next attempt. Each
write gets a distinct event id for package-invocation idempotency. Deleted
activity is acknowledged as a permanent cancellation; transient lookup,
discovery, and package-invocation infrastructure failures retry and can reach
the dedicated DLQ.

The first community listing publish enqueues an opaque listing id for durable
`community.listing.published` package-subscription delivery. Republishes do not
enqueue this topic. Fan-out, payload redaction, and retry semantics match
[the admin events guide](../../guides/admin-events.md#communitylistingpublished-admins):
admin owners only, metadata-only listing fields (including canonical
`public_url`), permanent cancellation for missing or inactive listings, and
enqueue failures that never fail `communityPublish`.

A republish that moves the pinned commit fans `follow.published` to follows of
that package, and emits `community.fork.upstream_updated` from the same pipeline
for accounts that hold a `community_forks` row. Each forker receives public
listing metadata (id, name, package name leaf, `public_url`, publisher username,
pinned commits and versions) plus identifiers of their own fork. The event never
carries the publisher's stable id, email, or source, and never names other
forkers. Delivery goes only to packages owned by that forker. Follow create and
push checks use `package:read` (org-wide for plain repos), never a grant preset
name.

**Admins can subscribe to public status-page incidents.** The isolated status
worker records component incidents in its own Durable Object, then best-effort
POSTs metadata to the main worker. Fan-out of `status.incident.opened` and
`status.incident.resolved` selects only packages whose owners hold the admin
role at dispatch time. A non-admin may declare the topic but never receives it.
The event contains the public status URL, component id, probe detail, and ISO
timestamps. It omits probe logs, health-check bodies, user identities, secrets,
and unrelated account content. Resolved incidents may also carry an optional
operator retrospective on `/` and `/status.json`; that text is public
operational narrative, not user data. Delivery is best-effort (no Queue);
`/status.json` polling remains the backstop.

**Admins can subscribe to fleet entitlement crossings.** The hourly
`usage_entitlement_alert` lane sweeps the top ~15 active accounts and fans
`fleet.entitlement.crossed` only to packages whose owners hold the admin role at
dispatch time. One event fires per 80% or 100% crossing of a plan-limit
resource, per first over-threshold runtime-duration month, per first
over-threshold unique Dynamic Worker cost month, or per first three-of-seven
execute-cap train. The event contains the stable user id, username, resource
label and counts (or runtime duration, unique-worker days, or days at the
execute cap), and admin insights/users URLs. It omits emails, plans, secrets,
package source, and unrelated account content. Delivery is best-effort (no
Queue). Staying over the same threshold does not emit again.

**Admins can subscribe to person-account create and delete.** Password signup,
social-login signup, admin-created person accounts, and guest accounts fan
`user.created`. Self-service account deletion and the unclaimed-guest purge fan
`user.deleted`. Claiming a guest fans `user.guest_claimed` (claim mode and
method, guest identity and timestamps, and per-category counts, never claim
codes or secret values). Fan-out selects only packages whose owners hold the
admin role at dispatch time. The event contains the stable user id, username,
email, create source or delete timestamp, and first-touch marketing attribution
when present. It omits passwords, roles, plan, secrets, and unrelated account
content. Delivery is best-effort (no Queue) after the account change commits.

**Admins can subscribe to verification-mail terminal failures.** The first
bounce, failure, rejection, or complaint on a signup/verify send fans
`user.email_verification.failed` only to packages whose owners hold the admin
role at dispatch time. The event contains the stable user id, username, email,
delivery status, `class` (`sender_block` / `other` / `null`), an
`/admin/users/:stableUserId` URL, and `occurred_at`. It omits SMTP transcripts,
tokens, and unrelated account content. Delivery is best-effort (no Queue) after
the user row already carries the bounce.

**Admins can subscribe to stalled verification sends.** The hourly
`email_verification_stall_alert` lane fans `user.email_verification.stalled`
only to packages whose owners hold the admin role at dispatch time when an
unverified person account still has `accepted` after 60 minutes with no
Cloudflare lifecycle event. The event contains the stable user id, username,
email, `accepted_at`, stall threshold, an `/admin/users/:stableUserId` URL, and
`occurred_at`. It omits SMTP transcripts, tokens, and unrelated account content.
Delivery is best-effort (no Queue). Idempotency keys include the accepted
timestamp so a later hourly scan of the same send does not emit again.

**Admins can subscribe to outbound-mail abuse pauses.** After one spam complaint
or five bounced sends in a UTC day, Kody pauses that account's outbound email
and fans `user.email_outbound.paused` only to packages whose owners hold the
admin role at dispatch time. The event contains the stable user id, username,
email, reason, bounce threshold when the reason is `bounced`, an admin user URL,
and `occurred_at`. Delivery is best-effort (no Queue) after the pause write
commits.

**Admins can subscribe to hourly operator bursts.** The `auth_denial_alert` lane
fans `auth.denial.burst` when MCP auth failures in the last 60 minutes cross 50.
The `email_delivery_alert` lane fans `email.delivery.burst` when shared-domain
bounce or complaint outcomes in the last 60 minutes cross 20. Both payloads are
count, threshold, window, insights URL, and `observed_at`. They omit user
identities, tokens, recipients, and message content. A six-hour KV cooldown
suppresses repeat pages. Delivery is best-effort (no Queue).

**Admins can see** operator-owned system mail for reserved platform addresses
(`systemEmailLocals`: `kody`, `support`, `abuse`, `dmca`, `postmaster`,
`security`, `admin`, `psl`, `kent`, and `news`). That mail is stored under
`system:email` as platform content, not under Kent's or any other user's
account. Admin reads through MCP (`adminSystemEmailList`, `adminSystemEmailGet`)
and the `/admin/system-email` UI are audit logged. Admins can **delete** that
operator-owned mail with `adminSystemEmailDelete` (and the matching delete
action on `/admin/system-email`), which removes the message row, attachments,
delivery-event rows, blobs, and an empty parent thread — never user-owned
mailbox content. Admins can also **send** from transactional reserved addresses
with `adminSystemEmailSend` and from `news@` with `adminMarketingEmailSend`
(also audit logged, with redacted recipients) and list or clear hard-bounce
suppressions of system mail with `adminEmailSuppressionList` /
`adminEmailSuppressionClear` (clears are audit logged with redacted recipients),
and trace sent system mail with its delivery reports via
`adminSystemEmailSendList`: that channel speaks for the platform, so it uses no
user mailbox, sender identity, or plan entitlement, and it never reads or writes
user-owned mail. Stored system mail also fans out metadata (never bodies or
attachment bytes) on the `email.system-message.received` package subscription
topic, and only to packages saved by users who hold the admin role at dispatch
time — a non-admin subscriber never receives the event, and revoking admin stops
delivery immediately. Successful reserved-sender sends fan
`email.system-message.sent` the same admin-only way. That outbound topic
includes the sent correspondence (recipients, subject, and bodies) because those
sends are not written to the dedicated inbound graph (the graph refuses
provider-message-id rows). It does not include user-owned mailbox content.

This boundary is enforced structurally:

1. **The permission vocabulary cannot express general user content access.**
   `permissionEntities` contains only `user` and `role`, so a guard like
   `requireUserWithPermission(..., 'secret:read:any')` is a compile error.
2. **Admin account queries touch identity tables only.** `/admin/users*.json`
   and role handlers select explicit column lists from `users`, `user_roles`,
   and `roles`. They never join user content tables. `/admin/system-email*.json`
   is separate and reads only the operator-owned `system_email_*` graph; it
   never falls back to user rows or a Mailbox Durable Object.
3. **Platform feedback has a dedicated role-gated service boundary.** Submit
   writes are scoped to the authenticated user and require
   `user_confirmed: true` from an interactive context at the capability
   boundary. Admin list reads use a summary projection that omits full details;
   get and triage operations address only the selected approved submission. They
   never join unrelated user-content tables.
4. **Community activity has a dedicated role-gated metadata projection.**
   `adminCommunityActivityList` unions only `community_forks` and
   `community_ratings`, uses snapshotted/public listing identity plus acting
   username, and projects an explicit field allowlist. It never selects package
   source, rating notes, email, stable user ids, or unrelated user-content
   tables. Delivery reuses the same projection through fresh admin-owner
   fan-out.
5. **A shape test pins the admin users API payload.**
   `adminUserListItemFieldNames` in `admin-users.ts` defines the allowed fields
   (`stableUserId`, `username`, `email`, `email_verified`, `email_verified_at`,
   plan fields, suspension / outbound-pause stamps, verification-mail delivery
   fields, first-touch UTM and landing fields, activation and last-active
   stamps, `mcp_client_name`, `created_at`, `updated_at`, `roles`). The unit
   test in `admin-users.node.test.ts` asserts every user object in the list
   response has exactly those keys — an accidental widening fails
   `npm run validate`.
6. **Existing owner-only paths take no admin bypass.** Secret reveal remains
   session-authenticated and owner-only.

Platform feedback remains user-owned for account lifecycle operations. Account
export includes the authenticated user's own submissions and may include their
status, but redacts internal reviewer identity, reviewer timestamp, and admin
note. Open and triaged feedback remains until it is resolved, dismissed, or the
submitter deletes their account. Resolved and dismissed feedback is retained for
365 days after its last update and then pruned. Deleting the submitting account
removes any remaining submissions; deleting an admin account clears that
reviewer's attribution on surviving submissions instead of deleting another
user's feedback. The pre-invocation reload cancels still-queued delivery when
deletion wins the race, but cannot recall an external notification copy that was
already delivered.

The public `/privacy` page and `docs/use/privacy.md` describe this boundary for
end users. RBAC governs the application surface only; deployment operators with
infrastructure access (D1, `SECRET_STORE_KEY`) sit outside application-level
control.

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
