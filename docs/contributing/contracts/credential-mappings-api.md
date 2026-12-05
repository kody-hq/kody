# Credential mappings, approval, and creation links contract

API contract between the data and runtime half and the UI half (creation page,
credentials list, package Credentials / Default mappings / Triggers tabs,
approval page). Builds on
[ADR 0068](../decisions/0068-credentials-own-placement-scoped-clients.md) and
its
[credential mappings amendment](../decisions/0068-credentials-own-placement-scoped-clients.md#amendment-2026-10-13-credential-mappings).
Types, URL codecs and sample payloads:
[`credential-contracts.ts`](../../../packages/worker/universal/credential-contracts.ts).
"Credentials" covers Keys (secrets), OAuth integrations, MCP servers, and the
opt-in `url`, `login` and `signing` kinds.

## Rules every surface keeps

- No surface returns, logs or displays a credential value.
- A mapping grants nothing: a run still needs the actor's Use on the credential
  plus `package:execute`, checked at run time.
- Option lists hold only credentials the viewer can Use.
- Agents only **propose**; a signed-in person must click Approve.
- Legacy secret placeholders resolve the mapped credential ID first, then the
  name; legacy integration-token placeholders resolve by name
  ([sunset amendment](../decisions/0068-credentials-own-placement-scoped-clients.md#amendment-2026-11-19-credential-reference-sunset)).
- Hosted and `--local` runs resolve identically on the host; values never reach
  the local machine.
- Supplier-aware needs (`supplier: "publisher" | "executor"`, `required` valid
  only for executor, default `true`): publisher needs take org mappings only;
  executor needs take visitor grant mappings only in package-app consent, never
  org mappings or fallback for a visitor. Legacy needs are unchanged.

## Vocabulary

| Term              | Meaning                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Need              | One key of a package's `kody.credentials` closure (`key`, optional `kind`, `provider`, `description`, `multiple`, `supplier`, `required`).                         |
| Credential ref    | `{ id, name, scope, kind }`. `scope` is `org` (owned by the org) or `personal` (the viewer's own credential granted to this org).                                  |
| Mapping           | The ordered credential refs chosen for one need. `[]` means "none on purpose". At most one ref unless the need is `multiple` (then at most 16).                    |
| Default mapping   | A package's ad hoc default for one need. Two layers: `org` (set by a package manager, org credentials only) and `mine` (the viewer's own override).                |
| Trigger instance  | One declared trigger of a package as one person runs it: a schedule (`cron`, `kody.jobs`), a `subscription` topic, or a minted `webhook`. Backed by an enablement. |
| Trigger mapping   | A per-instance override for one need. A need with no override inherits the enabler's default mapping.                                                              |
| Effective mapping | What a run would use for a need right now, with where it came from.                                                                                                |

## Resolution order

First step that yields a mapping wins for `credential(key)`:

1. **Call map** (`credentials` on `execute` / `packageInvoke` / CLI; interactive
   runs only, #3599).
2. **Trigger mapping** of the run's enablement.
3. **Default mapping**: `mine`, then `org`.
4. **Auto-resolve**: exactly one candidate (ADR 0068 rule 3).

Steps 2 and 3 read the run's entry package even when a dependency calls (the
caller if it is an entry, else the first entry whose pinned closure has the key;
amendment 2026-10-27). Ad hoc code skips them.

| Supplier and run                                           | Resolution                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publisher`, package-owned run                             | Org mapping, then existing publisher resolution rules.                                                                                                  |
| `publisher`, visitor run through `credential.visitor(key)` | Refused with `credential_denied` and `Credential need "<key>" is supplied by the publisher; use credential("<key>")`.                                   |
| `executor`, direct or trigger run                          | Existing call, trigger, default, and auto-resolution order.                                                                                             |
| `executor`, package-app visitor run                        | Only the credential IDs in the visitor's live grant mapping for that need. There is no publisher, personal-default, org-mapping, or automatic fallback. |

With supplier-aware semantics off, supplier and required change nothing. With
them on, violating writes are refused:

| Write                                      | Code              | Message                                                                                        |
| ------------------------------------------ | ----------------- | ---------------------------------------------------------------------------------------------- |
| publisher need outside `default` / `org`   | `not_allowed`     | `Credential need "<key>" is supplied by the publisher. Only the org-level mapping can set it.` |
| executor need to `default` / `org`         | `not_allowed`     | `Credential need "<key>" is supplied by the executor. Org-level mappings cannot set it.`       |
| `execute` call map naming a publisher need | `invalid_request` | `Credential need "<key>" is supplied by the publisher. Only the org-level mapping can set it.` |

**Visitor grants:** consent stores executor selections as
`package_app_grant_credential_mappings` (grant and need, IDs only). Revoking
`need:<key>` removes that row; revoking the app removes all. Runtime rechecks
the live grant and the visitor's Use.

- Required executor needs are checked before direct runs and app serving: HTTP
  409 `credential_required`,
  `Required credential need "<key>" is not connected. Connect need:<key> before running this package.`
  App serving sends the visitor through Sign in with Kody consent for
  `need:<key>`.
- No live grant mapping in a visitor app: `credential_unbound`,
  `Credential need "<key>" is not connected. Sign in with Kody and allow need:<key> to choose credentials.`

**Unusable refs:**

- Trigger mapping: a ref the enabler lost Use on, or that no longer fits kind or
  provider, pauses the enablement before the run (`credential_access` on
  Waiting) and never falls through; the next event resumes once all are usable
  ([paused](#paused-on-a-trigger-mapping)).
- Default mapping: unusable refs are skipped and an empty layer counts as
  absent, so an org default to a shared bot does not break members without Use.
- `[]` at any step stops resolution (`credential_unbound` with a creation link).

## Shared types

```ts
export const credentialKinds = [
	'secret',
	'oauth',
	'mcp',
	'url',
	'login',
	'signing',
] as const
export type CredentialKind = (typeof credentialKinds)[number]
export type CredentialScope = 'org' | 'personal'

export type CredentialRef = {
	id: string
	name: string
	scope: CredentialScope
	kind: CredentialKind
}

/** A pick as an agent or a form sends it: by name (optionally scoped) or id. */
export type CredentialPick =
	{ name: string; scope?: CredentialScope } | { id: string }

export type CredentialMappingLayer = 'org' | 'mine'

export type CredentialTriggerKind = 'cron' | 'subscription' | 'webhook'
export type CredentialTriggerRef = {
	kind: CredentialTriggerKind
	name: string
}

export type StoredCredentialMapping = {
	/** `[]` is "none on purpose". */
	credentials: Array<CredentialRef>
	/** Refs the viewer can no longer Use (deleted or Use revoked); ids only. */
	unusableIds: Array<string>
	updatedAt: string
	updatedBy: { username: string } | null
}

export type CredentialMappingSource =
	'call' | 'trigger' | 'mine' | 'org' | 'auto' | 'none'

export type EffectiveCredentialMapping = {
	source: CredentialMappingSource
	/**
	 * - `ready`: a run would use `credentials`.
	 * - `none`: mapped to `[]` on purpose; the need is unbound.
	 * - `unbound`: nothing mapped and no provider match. Credentials of the
	 *   right kind with no provider sit in `candidates` as possible matches a
	 *   mapping could link.
	 * - `ambiguous`: nothing mapped and several candidates (`candidates`).
	 * - `unusable`: a trigger mapping names a credential the enabler cannot Use.
	 * - `expired`: bound to a Key whose expiry has passed (still listed; not
	 *   missing). A sole auto-pick sits in `credentials`; several expired-only
	 *   matches for a non-`multiple` need sit in `candidates` with empty
	 *   `credentials`. Runtime still refuses to fill expired values.
	 */
	status: 'ready' | 'none' | 'unbound' | 'ambiguous' | 'unusable' | 'expired'
	credentials: Array<CredentialRef>
	candidates: Array<CredentialRef>
	/** Absolute creation link; set when status is neither `ready` nor `expired`. */
	createUrl: string | null
}

export type CredentialMappingTarget =
	| { type: 'default'; layer: CredentialMappingLayer }
	| { type: 'trigger'; trigger: CredentialTriggerRef }

export type CredentialMappingChange = {
	target: CredentialMappingTarget
	needKey: string
	/** `null` clears the override (inherit); `[]` is "none on purpose". */
	credentials: Array<CredentialPick> | null
}
```

## Credential creation link

```
GET /@<org>/-/credentials/new?kind=<kind>&kindMode=hint|required&...
```

Org-scoped link agents hand to people (no org picker); runtime errors build it
when the org is known ([runtime errors](#runtime-errors)). Legacy
`/connect/credential` and `/connect/secret-set` redirect here (signup org when
the link has no org).

| Param                | Meaning                                                                                                                                                                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`               | One of `credentialKinds`. Absent: the chooser starts on `secret`.                                                                                                                                                                                    |
| `kindMode`           | `hint` (default): `kind` is preselected and the kind chooser is shown. `required`: the kind is locked and no chooser is shown. Ignored without `kind`.                                                                                               |
| `name`               | Prefilled credential name.                                                                                                                                                                                                                           |
| `provider`           | Prefilled provider slug (`^[a-z0-9-]+$`).                                                                                                                                                                                                            |
| `description`        | Prefilled description.                                                                                                                                                                                                                               |
| `allowedHosts`       | Prefills the editable host list. Pass comma-separated hosts or repeat the parameter (also supported on `/connect/secret-set`). For a Key, use public host names.                                                                                     |
| `forPackage`, `need` | The package (kody id) and need key this credential is for. After saving, the page offers the approval link that maps it as the default. (`package` is taken: `/connect/secret-set` reads it as an allowed package id.)                               |
| `loginExchange`      | For `kind=login`: the `login_exchange` JSON (`url`, `bodyFormat`, `body`, `tokenPath`, ...) the need expects. The page asks only for the login fields its `body` names (`{email}`, `{password}`, ...). Without it, the person fills in the exchange. |
| anything else        | Passed through unchanged to the reused form: `/connect/secret-set` params (`scope`, `packageId`, `expiresAt`, `allowedPackages`) or `/connect/oauth` params (`authorizeUrl`, `tokenUrl`, `scopes`, `flow`, ...).                                     |

The page saves `secret`, `url`, `login` and `signing` through `saveSecret`
(validates `kind`, `hosts`, `loginExchange` exactly like `secretSet`), so the
person types the value and no agent holds it. `oauth` hands off to
`/connect/oauth` with the query plus `org=<org>` (redirect URI stays org-less);
`mcp` goes to `/@<org>/-/mcp-servers/new`.

Build with `buildCredentialCreateHref(input)` or
`buildCredentialCreateUrl(baseUrl, input)` (for example
`allowedHosts: ['api.example.com', 'uploads.example.com']`); parse with
`parseCredentialCreateQuery(search)`. A nonempty host field replaces a Key's
allowlist; an empty one keeps current hosts and gives a new Key none.

## Credentials list API

Website: `loadCredentialsPage`. MCP / Open API: `credentialList`
(`GET /v1/credentials`, `kinds` instead of `kind`), same filters and
`credentials` array. Package code cannot call it.

| Filter          | Values                                                                                |
| --------------- | ------------------------------------------------------------------------------------- |
| `q`             | Case-insensitive substring of name, provider, description, or host.                   |
| `kind`          | One of `credentialKinds`; repeatable.                                                 |
| `scope`         | `org` or `personal`.                                                                  |
| `packageScoped` | `true`: only package-scoped Keys; `false`: exclude them.                              |
| `locked`        | `true`: only credentials locked to packages; or a package id: locked to that package. |

```ts
export type CredentialListItem = {
	id: string
	kind: CredentialKind
	name: string
	scope: CredentialScope
	provider: string | null
	description: string
	hosts: Array<string>
	/** Placement through a scoped client; null when the kind has none. */
	inject:
		| { kind: 'header'; name: string; format: string }
		| { kind: 'basic'; valueAs: 'username' | 'password'; other: string }
		| { kind: 'query'; param: string }
		| null
	/** Package-scoped Key: the package it belongs to. */
	packageId: string | null
	/** Non-empty when locked to these packages (allowed packages / usage mode). */
	lockedToPackageIds: Array<string>
	expiresAt: string | null
	createdAt: string
	updatedAt: string
	status: 'ok' | 'expired' | 'needs_attention' | 'disabled'
	statusMessage: string | null
	/** MCP servers only. */
	mcp: { url: string; enabled: boolean } | null
}

export type CredentialListResponse = {
	ok: true
	credentials: Array<CredentialListItem>
}
```

- MCP servers list as `kind: 'mcp'`, `hosts: [<server hostname>]`, `mcp.url`;
  `status` is stored state, not a live probe.
- Session-scoped Keys are hidden; `personal` rows are only the viewer's own
  grants to this org.
- Org binding: a same-origin fetch from an `/@slug/-/…` page binds that org
  (Secrets section gate applies); otherwise the signup org.
- Keys need `secret:use`; OAuth and MCP rows need `integration:read` (org-wide
  or on that credential).

## Package credentials API

```
GET  /profiles/:username/packages/:kodyId/credentials.json
POST /profiles/:username/packages/:kodyId/credentials.json
```

Feeds the package Credentials, Default mappings, and Triggers tabs. Requires
`package:execute` on the package; anything else is a 404.

```ts
export type PackageCredentialNeedView = {
	key: string
	/** Null when the manifest omits `kind` (any fetch-capable kind). */
	kind: CredentialKind | null
	provider: string
	description: string
	multiple: boolean
	/** Who supplies the need when `package-credential-suppliers` is on. */
	supplier?: 'publisher' | 'executor'
	/** Executor needs only. Defaults to required. */
	required?: boolean
	/** The dependency that declared an inherited need. */
	from?: string
	defaults: {
		org: StoredCredentialMapping | null
		mine: StoredCredentialMapping | null
	}
	/** What an interactive run by the viewer would use. */
	effective: EffectiveCredentialMapping
	/** What the viewer may pick for this need. */
	options: Array<CredentialRef>
	/** Always set: the creation link for this need. */
	createUrl: string
}

export type PackageTriggerInstanceView = {
	enablement: {
		id: string
		state: 'on' | 'paused' | 'off'
		enabledByYou: boolean
		emailSender?: (CredentialProposalSender & { narrowable: boolean }) | null
	}
	canEdit: boolean
	endpointId?: string | null
	instanceLabel?: string | null
	mappings: Array<{
		needKey: string
		override: StoredCredentialMapping | null
		effective: EffectiveCredentialMapping
	}>
}

export type PackageTriggerView = {
	trigger: CredentialTriggerRef
	/** First minted webhook endpoint id, job id, or package id; null for an unminted webhook. */
	instanceId: string | null
	/** Selected enablement for the trigger card; use instances for per-copy data. */
	enablement: {
		id: string
		state: 'on' | 'paused' | 'off'
		enabledByYou: boolean
	} | null
	/** Only the enabler edits; true when the viewer is (or would become) it. */
	canEdit: boolean
	mappings: Array<{
		needKey: string
		override: StoredCredentialMapping | null
		effective: EffectiveCredentialMapping
	}>
	/** The viewer's rows, including any off rows returned by the query, or one read-only webhook row. */
	instances: Array<PackageTriggerInstanceView>
	/**
	 * The UI can offer another copy of a cron or non-email subscription,
	 * or mint another webhook URL when the card is editable and already has one.
	 */
	canAddInstance: boolean
	hasApprovedOffEnablement?: boolean
}

export type PackageCredentialsView = {
	ok: true
	package: { id: string; kodyId: string; canManage: boolean }
	needs: Array<PackageCredentialNeedView>
	triggers: Array<PackageTriggerView>
	/** Credentials locked to this package, plus its package-scoped Keys. */
	locked: Array<CredentialListItem>
	/** Every need, per default and per trigger, whose effective status is not `ready` or `none`. */
	incomplete: Array<{
		needKey: string
		where:
			| { type: 'default' }
			| {
					type: 'trigger'
					trigger: CredentialTriggerRef
					enablementId?: string
			  }
		status: 'unbound' | 'ambiguous' | 'unusable'
		/** Unbound only: credentials of the right kind with no provider that a pick could link. */
		possibleMatches?: Array<CredentialRef>
	}>
}
```

- The
  [view builder](../../../packages/worker/src/credentials/package-credential-mappings.ts)
  groups minted webhook URLs under their trigger; read `endpointId`,
  `instanceLabel` and mappings from the instance row. Inbound email rows use
  `emailSender` and add sender rules through Approve, not `canAddInstance`.
  `hasApprovedOffEnablement` means an off row has an approval on record, not
  that settings still match.
- Credentials tab includes inventory, Triggers tab the webhook reapproval
  indicator; unscoped includes both. The website overview loads picker choices
  lazily via `buildPackageMappingPickerChoices` (with the signing-eligible
  subset for webhooks).
- Webhook signing checks org defaults and the instance's mappings against the
  [mapped-secret lookup](../../../packages/worker/src/credentials/webhook-secret-lookup.ts);
  ineligible ids show as unusable. The
  [resolver](../../../packages/worker/src/credentials/secret-resolvers.ts) takes
  stored secrets and, by id, stored signing credentials.

`POST { changes?: Array<CredentialMappingChange>, enablements?: Array<{ trigger, state: 'on'|'off', enablementId?, createInstance? }> }`
(session only; MCP and API tokens cannot reach it) applies website edits and
toggles the viewer's enablements (`enablementEnable` / `enablementDisable`;
`createInstance: true` adds a cron or non-email subscription copy), returning
the updated view. Changes use Approve's validator and writer and are atomic;
mapping writes run before enablement actions. A trigger target may carry
`enablementId` or `createInstance: true`.

| Response                             | When                                                                                                                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404`                                | `:username` (org slug) not the viewer's org or grant, or no `package:execute`                                                                                                    |
| `400 { ok: false, error }`           | Both arrays missing or empty, over 64 changes or 16 enablement actions, or wrong shape                                                                                           |
| `400 PackageCredentialsWriteFailure` | `{ ok: false, errors: Array<{ needKey, target, code, message, createUrl? }> }` with approval codes, including vanished `trigger_unknown` / `webhook_not_minted`; nothing written |
| `409 { ok: false, error }`           | A webhook was turned on by someone else between read and write                                                                                                                   |

- `off` needs an `enablementId` the viewer owns on this package matching
  `trigger`; `on` with `enablementId` is idempotent only for a live row and
  never revives `off`.
- Repeated edits of one need and target: last wins (set then clear on an off
  trigger never turns it on).
- Another person's webhook shows `enabledByYou: false`, `canEdit: false`, no
  `mappings`.
- `incomplete` covers defaults plus triggers the viewer turned on.
- Every mapping write, including Approve, records one
  `credential.mapping.update` org audit event (actor, automation credential,
  package, trigger, need, old and new ids; never values).

Who can write:

| Target             | Allowed                                                                                                                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default` / `org`  | Package managers. Refs must be org credentials the writer can Use.                                                                                                                                                            |
| `default` / `mine` | Anyone with `package:execute`. Refs must be credentials they can Use.                                                                                                                                                         |
| `trigger`          | The enabler only. Writing a trigger mapping for a trigger the writer has not enabled turns it on for them (webhooks must be minted first, and minting alone never turns one on; a webhook another person enabled is refused). |

Validation per change: need is in the published closure; each ref exists and the
writer can Use it; kind matches if declared (else any fetch-capable kind:
`secret`, `oauth`, `login`); provider matches when both have one; one ref unless
`multiple`.

## Mapping proposals and the approval page

### Proposal URL

```
GET /@:username/:kodyId/approve-credentials?<proposal>
```

`<proposal>` is a query string an agent can build by hand:

| Param                            | Meaning                                                                |
| -------------------------------- | ---------------------------------------------------------------------- |
| `default[<need>]`                | Org-layer default mapping for `<need>`.                                |
| `mine[<need>]`                   | The approver's own default mapping for `<need>`.                       |
| `trigger[<kind>:<name>][<need>]` | Trigger mapping for the approver's instance of a trigger.              |
| `enable=<kind>:<name>`           | Turn a trigger on for the approver with no mapping. Repeatable.        |
| `reason`                         | Optional agent note (at most 500 characters), shown as untrusted text. |

Each mapping param repeats once per credential:

- Values: `work`, `org:work`, `personal:work` or `id:<credentialId>`. Names
  starting with `org:`, `personal:`, `id:` or `name:` use `name:<name>`
  (`name:id:abc` is the credential named `id:abc`).
- A single empty value (`default[github]=`) maps to `[]`. An empty value beside
  others, or an invalid pick (`org:`), is a proposal error, never `[]`.
- Inside brackets, `%`, `[` and `]` are percent-encoded twice (`%25`, `%5B`,
  `%5D`): cron `daily]backup` is `trigger[cron:daily%5Dbackup][github]` after
  decoding. The codecs handle this.

`enable` splits at the first colon (`enable=subscription:acme.thing:happened`),
needs no bracket encoding, and counts once per distinct value. It reaches
Approve for triggers without needs: minting a webhook never turns it on, so the
mint returns `enable=webhook:<name>`.

`sender_kind` / `sender_value` set who an inbound-email subscription runs for:
`member` (person `user_id` from `orgMemberList`; shown as "one org member" with
the id under Details), `address` (normalized email), `domain` (bare) or
`any_authenticated` (ignores value). Approving
`enable=subscription:email.message.received` or `email.message.quarantined`
stores it. `enablementEnable` refuses those topics and points here, unless
re-enabling the caller's own off rule unchanged since approval.

At most 64 mapping params (a param's repeated values count once). Param names
that decode to the same target and need (`default[github]` and
`default[git%68ub]`) are one param. Example:

```
/@acme/pr-digest/approve-credentials?default[github]=org:acme-bot&trigger[cron:daily][slack]=team-slack&reason=Daily%20digest%20posts%20to%20Slack
```

Codecs: `buildCredentialApprovalHref(input)` and
`parseCredentialApprovalQuery(url)`.

### Approval API

```
GET  /profiles/:username/packages/:kodyId/approve-credentials.json?<proposal>
POST /profiles/:username/packages/:kodyId/approve-credentials.json?<proposal>
```

```ts
export type CredentialApprovalErrorCode =
	| 'need_unknown'
	| 'trigger_unknown'
	| 'credential_not_found'
	| 'credential_ambiguous'
	| 'kind_mismatch'
	| 'provider_mismatch'
	| 'too_many'
	| 'not_allowed'
	| 'webhook_not_minted'
	| 'webhook_other_enabler'
	| 'email_approval_required'

export type CredentialApprovalChangeView = {
	target: CredentialMappingTarget
	needKey: string
	need: {
		kind: CredentialKind | null
		provider: string
		description: string
		multiple: boolean
	} | null
	/** The stored override today; null means it inherits. */
	before: Array<CredentialRef> | null
	after: Array<CredentialRef>
	/** Approving turns this trigger on for the approver. */
	willEnable: boolean
	error: {
		code: CredentialApprovalErrorCode
		message: string
		createUrl?: string
	} | null
}

/** A trigger the proposal turns on with no mapping of its own. */
export type CredentialApprovalEnableView = {
	trigger: CredentialTriggerRef
	/** False when it is already on (or paused) for the approver: a no-op. */
	willEnable: boolean
	error: { code: CredentialApprovalErrorCode; message: string } | null
}

export type CredentialApprovalView = {
	ok: true
	package: { id: string; kodyId: string }
	reason: string | null
	/** False when any change or enable has an error, or on parse errors. */
	canApprove: boolean
	/** Pins what was reviewed: changes resolved to credential ids, and enables. */
	fingerprint: string
	changes: Array<CredentialApprovalChangeView>
	enable: Array<CredentialApprovalEnableView>
	/** Sender stored on an inbound-email enablement. Null when unnamed. */
	sender: {
		kind: 'member' | 'address' | 'domain' | 'any_authenticated'
		value: string | null
	} | null
	/** Proposal-level problems (bad param names, too many params). */
	errors: Array<string>
}
```

```ts
/** Approve refused; nothing was written. `view` is resolved fresh. */
export type CredentialApprovalFailure = {
	ok: false
	error: string
	view: CredentialApprovalView
}

export type CredentialApprovalSuccess = {
	ok: true
	view: CredentialApprovalView
}
```

- `GET` resolves for the signed-in viewer and never writes: 401 without a
  session, 404 when the org or package is invisible or `package:execute` is
  missing.
- `POST { action: 'approve', fingerprint }` re-resolves: `400` when `canApprove`
  is now false; `409` with the fresh view when the fingerprint changed (show it
  and let the person re-approve) or another person enabled the webhook
  meanwhile; otherwise every change, implied enable and `enable` trigger is
  written in one batch, `200` with the new `before`.
- `proposal=<id>` (not a mapping param, kept on GET and POST) names the recorded
  agent proposal. Approve records applied trigger picks on it only when the
  viewer is the person the agent acted for and the link matches the record
  exactly; the write applies regardless.

### `credentialMappingPropose` (MCP / Open API)

Input:

```ts
{
	packageId?: string
	kodyId?: string
	defaults?: Record<string, CredentialPick | Array<CredentialPick>>
	mine?: Record<string, CredentialPick | Array<CredentialPick>>
	triggers?: Array<{
		kind: CredentialTriggerKind
		name: string
		credentials: Record<string, CredentialPick | Array<CredentialPick>>
	}>
	/** Triggers to turn on with no mapping (a webhook with no needs). */
	enable?: Array<{ kind: CredentialTriggerKind; name: string }>
	/**
	 * Sender an inbound-email subscription runs for. Required when `enable`
	 * or a trigger mapping turns on `email.message.received` or
	 * `email.message.quarantined`. `any_authenticated` omits `value`.
	 */
	sender?: {
		kind: 'member' | 'address' | 'domain' | 'any_authenticated'
		value?: string | null
	}
	reason?: string
}
```

Output: `{ approvalUrl, view: CredentialApprovalView, message }`. Validates as
Approve would and never writes a mapping; `canApprove: false` lists fixes. An
approvable proposal from an agent (MCP OAuth client, CLI or API token) is
recorded under it and `approvalUrl` carries `proposal`. Open API:
`POST /v1/credential-proposals`; not callable from package code; an unrunnable
package is "Package not found".

### `credentialTriggerPickSet` (MCP / Open API)

The only agent write of a pick (ADR 0068 amendment 2026-10-13): set one need on
the caller's own instance of one trigger back to a value that agent proposed and
the person approved from its link.

Input:

```ts
{
	packageId?: string
	kodyId?: string
	trigger: { kind: CredentialTriggerKind; name: string }
	needKey: string
	credentials: CredentialPick | Array<CredentialPick> // [] is none on purpose
}
```

Output: `{ trigger, needKey, credentials: Array<CredentialRef>, message }`.

- **Agent** = person plus request credential (`mcp-oauth`, `cli` or `api-token`
  with an id). Browser sessions, triggered runs, package code and id-less
  clients are refused; another client of the same person is another agent.
- **Guard:** picks resolve to ids as in Approve and must equal, in order, an
  approved proposal of this agent for the same package, trigger (and webhook
  endpoint) and need. Unapproved, edited-link and other-agent values are
  refused.
- Writes through `approveCredentialProposal` (same validation, batch and audit).
  Never turns a trigger on; an off trigger is refused.
- Open API `PUT /v1/credential-trigger-picks`. No `enablementUpdate` or
  `enablementEnable { credentials }` writes arbitrary picks.

### Webhook mint and delivery

`webhookUrlMint` / `webhookUrlRotate` return `approval_url` (website:
`approvalUrl`) while no enablement is on or paused, else null; existing
enablements are untouched.

A delivery that runs nothing answers 409:

```ts
{
	ok: false
	error: {
		code: 'enablement_not_on'
		/** Says "not approved" or "paused", and includes the link. */
		message: string
		details?: { approvalUrl: string }
	}
}
```

### Paused on a trigger mapping

The [run gate](../../../packages/worker/src/enablements/run-gate.ts) rebuilds
the request from the live enabler, org binding and stored scopes, pausing for
`org_access` if that fails. Before each run it checks only credentials the
trigger mapping names for declared needs (not defaults, not `[]`); deleted,
un-Usable or no-longer-fitting ones pause:

```ts
pause: {
	reason: 'credential_access'
	permission: null
	resourceType: 'credential-mapping' // enablementMappingPauseResourceType
	resourceId: string // the need key
	credentialId: string // the missing credential
}
```

The next event rechecks and resumes once all are usable (including after a
remap); Waiting names the need. A publish adding needs under live enablements
gets a check note on how they resolve.

## Runtime errors

`CredentialClientError` bodies (`credential()` in package and ad hoc code, CLI
local, CapabilityProxy) gain:

```ts
export type CredentialClientErrorBody = {
	code: CredentialClientErrorCode
	message: string
	retryWith: Array<CredentialClientRetry>
	options?: Array<CredentialClientOption>
	possibleMatches?: Array<CredentialClientOption>
	/** Absolute creation link. Always set for credential_unbound, credential_ambiguous, and credential_not_found. */
	createUrl?: string
}
```

- Messages end `Create one at <createUrl>` for message-only readers.
- `credential_unbound` links `kindMode=required` when the need declares `kind`,
  else `kindMode=hint` (`oauth` plus `platform=<slug>` when a platform OAuth app
  exists, else `secret`), prefilling `provider`, `name` (need key),
  `description`, `forPackage`, `need`, on `/@<org>/-/credentials/new` when the
  org is known.
- `credential_ambiguous` adds the link beside `options` and `retryWith`.
- `credential_not_found` for `credential.named(name)` prefills `name`, no kind.
- Failures fail only that call. A republish-added need that is unbound or
  ambiguous never pauses a trigger; only a credential the trigger mapping names
  can ([paused](#paused-on-a-trigger-mapping)).
- Missing legacy placeholders keep `secret_required` details with `nextStep` at
  `/@<org>/-/credentials/new?kind=secret&kindMode=required&name=NAME` (or the
  legacy `/connect/credential?...` without an org).

## Redirects

These URLs redirect (302, query preserved) to the Credentials UI:

| From                   | To                                    |
| ---------------------- | ------------------------------------- |
| `/@:org/-/secrets`     | `/@:org/-/credentials?kind=secret`    |
| `/@:org/-/mcp-servers` | `/@:org/-/credentials?kind=mcp`       |
| `/connect/secret-set`  | `/connect/credential?kind=secret&...` |

Only index pages redirect: `/@:org/-/secrets/approve`,
`/@:org/-/mcp-servers/:serverId/authorize`,
`/account/mcp-servers/oauth/callback` and `/connect/oauth` (the registered BYO
OAuth redirect URI) keep serving, as do approval links (`names`, `hosts`,
`package_id`, `capability`) and `package=` filters, for which
`credentialRedirectFor(url)` (`universal/credential-redirects.ts`, shared by
router and tests) returns null. The redirect renames legacy `package` to
`allowedPackages` (creation links use `forPackage`).

- Never redirect: `/@:org/-/secret-providers` (vault access is a separate trust
  decision with its own audit) and `/@:org/-/integrations` (OAuth catalog of
  connectable services; redirected from #3708 until restored), whose connections
  link to `/@:org/-/credentials?kind=oauth`.
- Wiring: org index routes and `/connect/secret-set` call
  `credentialRedirectFor` in `beforeLoad` and throw 302. `/connect/credential`
  goes to `/@:org/-/credentials/new` (requested or signup org), query kept;
  `/connect/secret-set` hops through it with `kind=secret`.
- `/account/credentials` (and `/account/credits`) redirect to the signup org.
  `SiteLink`'s `linkNavigation` treats exact routes with `beforeLoad` and no
  component or loader as document navigations so clicks follow the 302.
