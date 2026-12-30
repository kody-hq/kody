import * as Sentry from '@sentry/cloudflare'
import { packagePreferences, preferredPick } from './credential-preferences.ts'
import { normalizeHost } from '#worker/secrets/allowed-hosts.ts'
import { sealTokenHandle } from './sealed-token.ts'
import { recordMintedToken } from './legacy-fill-audit.ts'
/**
 * The host half of the `credential()` scoped client (ADR 0068).
 *
 * `openCredentialClient` resolves a need key (or an exact name) to one
 * credential the actor can Use and returns a signed, run-scoped handle with
 * the credential's name, scope, kind, and hosts. It reads no value. Every use
 * of the handle (a gateway fetch, `sign`, `callTool`, an OAuth refresh) goes
 * through `resolveCredential`, which authorizes and audits it again.
 *
 * Errors are structured: a `code` from the ADR's table and `retryWith`, a
 * list of ready-to-retry picks (empty when there is nothing to retry with).
 * No error carries a value, and option lists hold only credentials the actor
 * can Use.
 */
import {
	isMcpCallEnvelope,
	type McpCallEnvelope,
} from '#worker/mcp-client/call-envelope.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	isFetchCapableCredentialKind,
	packageCredentialKindValues,
	type PackageCredentialKind,
} from '#worker/package-registry/types.ts'
import {
	enablementIdOf,
	getBackgroundTeamOrgBinding,
} from '#worker/request-context/request-context.ts'
import {
	buildCredentialCreateUrl,
	type CredentialCreateLinkInput,
} from '#universal/credential-contracts.ts'
import { buildNeedCreateUrl } from './need-create-url.ts'
import { loadLegacyMigrationApprovalKeys } from './legacy-migration-approvals.ts'
import {
	readGrandfatheredBinding,
	type GrandfatheredCredentialBinding,
} from './grandfathered-credential-binding.ts'
import {
	appVisitorOwnsPinnedConnection,
	listAppVisitorCredentialPicks,
	type loadAppVisitorCredentialRequests,
} from './app-visitor-credentials.ts'
import {
	assertCredentialUsesDeclared,
	CredentialNeedUndeclaredError,
	type credentialNeedUndeclaredCode,
	isPackageCredentialUseLimited,
} from './credential-need-enforcement.ts'
import {
	CredentialClientHandleError,
	signCredentialClientHandle,
	verifyCredentialClientHandle,
	type CredentialClientHandle,
} from './credential-client-handle.ts'
import {
	findCredentialById,
	listUsableCredentials,
	liveUsableCredentials,
	type UsableCredential,
} from './credential-candidates.ts'
import type {
	CredentialCallMap,
	CredentialPick,
	NamedCredentialPick,
} from './credential-call-map.ts'
import {
	type CredentialMappingRowTarget,
	loadCredentialMappings,
} from './credential-mappings.ts'
import {
	acceptsPublisherCredential,
	isRecordedCredentialPublisher,
	resolveDeclaredCredentialNeed,
	type CredentialNeedMappingLayers,
} from './resolve-declared-credential-need.ts'
import {
	loadPackageNeeds,
	mappedCredentialFits,
	mappedCredentialFitsNeed,
	type NeedTarget,
	needTarget,
} from './credential-need-fit.ts'
import {
	savedCredentialNeeds,
	type SavedCredentialNeed,
} from './credential-needs.ts'
import {
	CredentialLoginFailedError,
	CredentialLoginNeedsReconnectError,
	CredentialLoginRetryLaterError,
	CredentialNotFoundError,
	CredentialRequestRefusedError,
} from './credential-request.ts'
import type {
	CredentialTarget,
	ClientPlacement as CredentialResolverPlacement,
	ResolvedClientPlacement,
	ResolveCredentialInput,
} from './credential-resolver.ts'
import { resolveCredential } from './resolve-credential.ts'
import { findNeedNearMisses, type NeedNearMiss } from './need-near-misses.ts'
import {
	signingOperationTypes,
	type SigningOperation,
} from './signing-resolver.ts'
import { findPackageAppGrantCredentialMapping } from '#app/package-app-oauth-grants.ts'

export type CredentialClientErrorCode =
	| 'credential_unbound'
	| 'credential_ambiguous'
	| 'credential_not_found'
	| 'credential_denied'
	| 'credential_rate_limited'
	| 'credential_need_unknown'
	| typeof credentialNeedUndeclaredCode
	| 'host_not_allowed'
	| 'insecure_transport'
	| 'invalid_request'
	| 'raw_signing_off'
	| 'login_failed'
	| 'login_retry_later'
	| 'login_needs_reconnect'

export type CredentialClientOption = {
	name: string
	scope: UsableCredential['scope']
	kind: PackageCredentialKind
	hosts: Array<string>
}

/** One ready-to-retry pick: a call-map entry, or `credential.named`. */
export type CredentialClientRetry = {
	credentials?: Record<string, { id: string }>
	named?: { name: string; scope: UsableCredential['scope'] }
}

export type CredentialClientErrorBody = {
	code: CredentialClientErrorCode
	message: string
	retryWith: Array<CredentialClientRetry>
	options?: Array<CredentialClientOption>
	possibleMatches?: Array<CredentialClientOption>
	/** Absolute creation link; always set for unbound, ambiguous, and not-found errors. */
	createUrl?: string
	/** Absolute review link when a change is already waiting on the owner. */
	approvalUrl?: string
	/** Seconds until a login's exchange may run again after it failed. */
	retryAfterSeconds?: number
	/**
	 * Set when the profile this runs as was not granted the credential (ADR
	 * 0092, 0104), so who it acts for can fix it with a grant or approval.
	 */
	profileDenied?: true
}

export class CredentialClientError extends McpCallerError {
	readonly body: CredentialClientErrorBody
	constructor(body: CredentialClientErrorBody) {
		// The code leads the message so a fetch rejection, which carries only
		// the message, still says which error it is.
		super(`[${body.code}] ${body.message}`)
		this.name = 'CredentialClientError'
		this.body = body
	}
}

function refusal(
	code: CredentialClientErrorCode,
	message: string,
	extra: Partial<CredentialClientErrorBody> = {},
) {
	// The link rides in the message too: a fetch rejection carries only that.
	const text = extra.createUrl
		? `${message} Create one at ${extra.createUrl}`
		: extra.approvalUrl
			? `${message} Review the pending change at ${extra.approvalUrl}.`
			: message
	return new CredentialClientError({
		code,
		message: text,
		retryWith: [],
		...extra,
	})
}

/**
 * The structured error for a failure from the door, else null. With a
 * `baseUrl`, a not-found error from the door carries a creation link for
 * `orgSlug`'s org.
 */
export function toCredentialClientError(
	error: unknown,
	options: { baseUrl?: string; orgSlug?: string | null } = {},
) {
	if (error instanceof CredentialClientError) return error
	if (error instanceof CredentialNeedUndeclaredError) {
		return refusal(
			error.code,
			error.detail,
			error.approvalUrl ? { approvalUrl: error.approvalUrl } : {},
		)
	}
	if (error instanceof CredentialRequestRefusedError) {
		return refusal(error.code, error.message)
	}
	if (error instanceof CredentialNotFoundError) {
		return refusal(
			'credential_not_found',
			error.message,
			options.baseUrl
				? {
						createUrl: buildCredentialCreateUrl(options.baseUrl, {
							orgSlug: options.orgSlug,
						}),
					}
				: {},
		)
	}
	if (error instanceof CredentialLoginRetryLaterError) {
		return refusal('login_retry_later', error.message, {
			retryAfterSeconds: error.retryAfterSeconds,
		})
	}
	if (error instanceof CredentialLoginNeedsReconnectError) {
		return refusal('login_needs_reconnect', error.message)
	}
	if (error instanceof CredentialLoginFailedError) {
		return refusal(
			'login_failed',
			error.message,
			error.retryAfterSeconds === null
				? {}
				: { retryAfterSeconds: error.retryAfterSeconds },
		)
	}
	if (error instanceof CredentialClientHandleError) {
		return refusal('invalid_request', error.message)
	}
	if (error instanceof AuthorizationError) {
		return refusal(
			'credential_denied',
			error.message,
			error.code === 'profile_grant' || error.code === 'profile_inactive'
				? { profileDenied: true }
				: {},
		)
	}
	return null
}

/** What every client call needs from the run. */
export type CredentialClientContext = {
	env: Env
	callerContext: McpCallerContext
	/** The run (or CapabilityProxy credential) handles are bound to. */
	binding: string
	/** The package whose needs and sharing apply, or null for ad hoc code. */
	packageId: string | null
	/** The caller's picks for this run, by need key. */
	callMap?: CredentialCallMap | null
	/**
	 * The run's pinned needs as `validateCredentialCallMap` sees them. When
	 * set, a key missing here reads as a provider: a package's latest publish
	 * never adds needs the run's entry closures did not pin.
	 */
	runNeeds?: () => Promise<ReadonlyMap<string, SavedCredentialNeed>>
	/**
	 * The run's entry packages, from the host (run package context or a
	 * host-signed binding), never from sandbox arguments. Stored mappings and
	 * creation links for a need use the entry whose closure pins it, so a
	 * dependency's `credential(key)` reads the entry package's mappings (ADR
	 * 0068 amendment 2026-10-27). Unset means the calling package's own.
	 */
	runEntries?: () => Promise<RunCredentialEntries | null>
	/**
	 * Package-app runs only (ADR 0068 amendment 2026-10-24): how new handles
	 * are stamped, and who a stamped handle resolves as on each use.
	 */
	packageAppAuthority?: PackageAppCredentialAuthority | null
	waitUntil?: (promise: Promise<unknown>) => void
}

type PackageAppCredentialHandleIssue =
	| { runsAs: true }
	| { visitorNeed: string }
	| { executorNeed: string }

export type PackageAppCredentialAuthority = {
	/** Opened as the app's runs-as person, or on a visitor's own need. */
	issue: { runsAs: true } | { visitorNeed: string } | null
	/** The live runs-as person, or null when nobody runs the app. */
	runsAsRequest: () => Promise<RequestContext | null>
	/** The visitor, or null unless their live consent covers `needKey`. */
	visitorNeedRequest: (needKey: string) => Promise<RequestContext | null>
	visitorNeedGrant: (
		needKey: string,
	) => Promise<{ request: RequestContext; grantId: string } | null>
	executorCredentialRequests?: (
		request: RequestContext,
	) => Promise<Awaited<ReturnType<typeof loadAppVisitorCredentialRequests>>>
	/** The org that owns the app: checks declarations with no acting request. */
	orgId?: string
}

export type OpenedCredentialClient = {
	handle: string
	key: string | null
	name: string
	scope: UsableCredential['scope']
	kind: PackageCredentialKind
	hosts: Array<string>
	/** Set when an explicit pick has no provider and could resolve on its own. */
	hint?: string
}

type Picked = {
	remember?: () => Promise<boolean>
	credential: UsableCredential
	hint: string | null
	grandfathered?: GrandfatheredCredentialBinding
	packageAppIssue?: PackageAppCredentialHandleIssue | null
	packageAppRequest?: RequestContext
}

const maxKeyLength = 100

function requireActorRequest(ctx: CredentialClientContext): RequestContext {
	const request = ctx.callerContext.request
	if (!request?.actor) {
		throw refusal(
			'credential_denied',
			'Credentials resolve only for a person. This run has no acting person.',
		)
	}
	return request
}

function readText(value: unknown, field: string) {
	const text = typeof value === 'string' ? value.trim() : ''
	if (!text || text.length > maxKeyLength) {
		throw refusal(
			'invalid_request',
			`${field} must be a non-empty string of at most ${maxKeyLength} characters.`,
		)
	}
	return text
}

function readScope(value: unknown): NamedCredentialPick['scope'] {
	if (value == null) return null
	if (value === 'org' || value === 'personal') return value
	throw refusal('invalid_request', 'scope must be "org" or "personal".')
}

function toOption(credential: UsableCredential): CredentialClientOption {
	return {
		name: credential.name,
		scope: credential.scope,
		kind: credential.kind,
		hosts: credential.hosts,
	}
}

/** `"work" (org), "work" (personal)`: names and scopes to pick from. */
function describeOptions(credentials: ReadonlyArray<UsableCredential>) {
	return credentials
		.map((credential) => `"${credential.name}" (${credential.scope})`)
		.join(', ')
}

function retryFor(key: string | null, credential: UsableCredential) {
	const pick = { name: credential.name, scope: credential.scope }
	return {
		...(key ? { credentials: { [key]: { id: credential.id } } } : {}),
		named: pick,
	}
}

export type RunCredentialEntries = {
	/** Entry package ids in precedence order. */
	packageIds: ReadonlyArray<string>
	/** For each pinned need key, the first entry whose closure declares it. */
	entryByKey: ReadonlyMap<string, string>
}

/**
 * The package whose stored mappings and creation link apply to `key`: the
 * calling package when it is an entry itself (or no entries are known),
 * else the first entry whose pinned closure has the key. Declared-use checks
 * and bound Keys still use the calling package.
 */
async function mappingPackageIdFor(ctx: CredentialClientContext, key: string) {
	if (!ctx.packageId) return null
	const entries = ctx.runEntries ? await ctx.runEntries() : null
	if (!entries || entries.packageIds.includes(ctx.packageId)) {
		return ctx.packageId
	}
	return entries.entryByKey.get(key) ?? ctx.packageId
}

async function loadNeed(ctx: CredentialClientContext, key: string) {
	if (ctx.runNeeds) return (await ctx.runNeeds()).get(key) ?? null
	if (!ctx.packageId) return null
	const needs = await loadPackageNeeds({
		env: ctx.env,
		orgId: requireActorRequest(ctx).org.id,
		packageId: ctx.packageId,
		request: requireActorRequest(ctx),
	})
	return needs.find((need) => need.key === key) ?? null
}

/** The creation link for an unbound need, naming its package when known. */
async function createUrlForNeed(
	ctx: CredentialClientContext,
	input: { key: string; provider: string; need: SavedCredentialNeed | null },
) {
	const packageId = await mappingPackageIdFor(ctx, input.key)
	const saved = packageId
		? await getSavedPackageById(ctx.env.APP_DB, {
				userId: requireActorRequest(ctx).org.id,
				packageId,
			})
		: null
	return buildNeedCreateUrl({
		db: ctx.env.APP_DB,
		baseUrl: ctx.callerContext.baseUrl,
		orgSlug: requireActorRequest(ctx).org.slug,
		key: input.key,
		provider: input.provider,
		need: input.need,
		packageKodyId: saved?.kodyId ?? null,
	})
}

/**
 * `credential.named` works only in ad hoc code and in a package of the
 * actor's personal org that is not listed in Community.
 */
async function assertNamedAllowed(ctx: CredentialClientContext) {
	if (!ctx.packageId) return
	const request = requireActorRequest(ctx)
	const user = ctx.callerContext.user
	// Equal-id fixtures and stamped distinct signup orgs both count as personal.
	const personal =
		getBackgroundTeamOrgBinding(user)?.org.id !== request.org.id &&
		(request.org.id ===
			personalOrgIdForPerson({
				userId: request.actor!.userId,
				personalOrgId: ctx.callerContext.user?.personalOrgId,
			}) ||
			(await isPersonalOrg(ctx.env.APP_DB, request.org.id)))
	const listed = personal
		? await ctx.env.APP_DB.prepare(
				`SELECT 1 AS listed FROM community_listings
				WHERE package_id = ? AND status = 'active' AND deleted_at IS NULL
				LIMIT 1`,
			)
				.bind(ctx.packageId)
				.first<{ listed: number }>()
		: null
	const limited =
		personal && !listed
			? await isPackageCredentialUseLimited({
					env: ctx.env,
					request,
					orgId: request.org.id,
					packageId: ctx.packageId,
				})
			: true
	if (limited) {
		throw refusal(
			'credential_denied',
			'credential.named works only in ad hoc execute and in unshared packages of your personal org. Declare the credential in kody.credentials and call credential(key) instead.',
		)
	}
}

function pickOne(input: {
	key: string | null
	candidates: Array<UsableCredential>
	possibleMatches: Array<UsableCredential>
	/** Credentials named like the need that did not match it, with fixes. */
	nearMisses?: Array<NeedNearMiss>
	describe: string
	/** Set unless exactly one candidate matches: the error's creation link. */
	createUrl?: string
}) {
	const [only, second] = input.candidates
	if (only && !second) return only
	if (!only) {
		const nearMisses = input.nearMisses ?? []
		throw refusal(
			'credential_unbound',
			`No credential you can use matches ${input.describe}.${
				nearMisses.length > 0
					? nearMisses.map((miss) => ` ${miss.hint}`).join('')
					: input.possibleMatches.length > 0
						? ' Some matching credentials have no provider; pick one by id, or set its provider with credentialUpdate so it resolves on its own.'
						: ''
			}`,
			{
				retryWith: input.possibleMatches.map((match) =>
					retryFor(input.key, match),
				),
				possibleMatches: input.possibleMatches.map(toOption),
				...(input.createUrl ? { createUrl: input.createUrl } : {}),
			},
		)
	}
	throw refusal(
		'credential_ambiguous',
		`More than one credential you can use matches ${input.describe}: ${describeOptions(input.candidates)}. Pick a credential id.`,
		{
			retryWith: input.candidates.map((candidate) =>
				retryFor(input.key, candidate),
			),
			options: input.candidates.map(toOption),
			...(input.createUrl ? { createUrl: input.createUrl } : {}),
		},
	)
}

/**
 * A package need's stored layers. Interactive runs have no trigger override;
 * a trigger run acts as its enabler.
 *
 * Concurrent opens share one mappings read via the microtask batcher
 * (KODY-AZ). Sequential opens on the same request reuse a request-scoped
 * unfiltered scope load (KODY-BF / queue consumers).
 */
async function loadNeedMappingLayers(
	ctx: CredentialClientContext,
	input: { request: RequestContext; key: string; packageId: string | null },
): Promise<CredentialNeedMappingLayers> {
	const { packageId } = input
	if (!packageId) return {}
	const enablementId = enablementIdOf(input.request)
	const rows = await loadCredentialMappings({
		db: ctx.env.APP_DB,
		orgId: input.request.org.id,
		packageId,
		personId: input.request.actor!.userId,
		enablementIds: enablementId ? [enablementId] : [],
		needKey: input.key,
		request: input.request,
	})
	const layer = (target: CredentialMappingRowTarget['target']) =>
		rows.find((row) => row.target.target === target)?.credentialIds ?? null
	return {
		trigger: layer('enablement'),
		mine: layer('mine'),
		org: layer('org'),
		grandfatheredJson: rows.find((row) => row.target.target === 'org')
			?.grandfatheredJson,
	}
}

async function readMappedNeed(
	resolved: NonNullable<
		ReturnType<typeof resolveDeclaredCredentialNeed>['mapping']
	>,
	input: { key: string; createUrl: () => Promise<string> },
): Promise<Array<UsableCredential>> {
	const where =
		resolved.source === 'trigger'
			? 'this trigger'
			: resolved.source === 'mine'
				? 'your default'
				: 'the org default'
	switch (resolved.status) {
		case 'ready':
			return resolved.credentials
		case 'none':
			throw refusal(
				'credential_unbound',
				`Need "${input.key}" is mapped to no credential on purpose (${where}). Change that mapping in the package's credential settings, or create a credential and map it.`,
				{ createUrl: await input.createUrl() },
			)
		case 'unusable':
			throw refusal(
				'credential_not_found',
				`The credential mapped to need "${input.key}" for ${where} is gone or you can no longer use it. Map another credential to it in the package's trigger settings.`,
				{ createUrl: await input.createUrl() },
			)
		default: {
			const exhaustive: never = resolved
			throw new Error(`Unhandled mapping status: ${JSON.stringify(exhaustive)}`)
		}
	}
}

/** With a `link`, a name with no match carries a creation link. */
function findByName(
	usable: ReadonlyArray<UsableCredential>,
	pick: NamedCredentialPick,
	key: string | null,
	link?: { baseUrl: string } & CredentialCreateLinkInput,
) {
	const matches = usable.filter(
		(credential) =>
			credential.name === pick.name &&
			(!pick.scope || credential.scope === pick.scope),
	)
	if (matches.length === 0) {
		throw refusal(
			'credential_not_found',
			`No credential named "${pick.name}" that you can use${pick.scope ? ` in ${pick.scope} scope` : ''}.`,
			link
				? {
						createUrl: buildCredentialCreateUrl(link.baseUrl, {
							...link,
							name: pick.name,
						}),
					}
				: {},
		)
	}
	// Package-bound Keys share scope `org` with user-scope Keys. Name picks
	// (call map / credential.named) keep the historical user-scope Key when
	// both exist; package Keys fill declared needs via auto-pick instead.
	const unbound = matches.filter((credential) => credential.packageId == null)
	const candidates = unbound.length > 0 ? unbound : matches
	return pickOne({
		key,
		candidates,
		possibleMatches: [],
		describe: `the name "${pick.name}"`,
	})
}

/**
 * An explicit call-map pick (resolution rule 2): the kind filter must match,
 * and the provider must match when both sides have one.
 */
function pickExplicit(input: {
	key: string
	pick: CredentialPick
	usable: ReadonlyArray<UsableCredential>
	target: NeedTarget
	baseUrl: string
	orgSlug: string | null
}): Picked {
	const { kind, provider, match } = input.target
	const pick = input.pick
	const credential =
		'id' in pick
			? input.usable.find((candidate) => candidate.id === pick.id)
			: findByName(input.usable, pick, input.key, {
					baseUrl: input.baseUrl,
					orgSlug: input.orgSlug,
					...(match === 'exact' && kind
						? { kind, kindMode: 'required' as const }
						: {}),
				})
	if (!credential) {
		throw refusal(
			'credential_not_found',
			`No credential with the selected id that you can use for "${input.key}".`,
		)
	}
	if (match === 'exact' && kind && credential.kind !== kind) {
		throw refusal(
			'invalid_request',
			`credentials.${input.key} picks "${credential.name}", a ${credential.kind} credential; this need takes a ${kind} credential.`,
		)
	}
	if (
		match === 'fetch-capable' &&
		!isFetchCapableCredentialKind(credential.kind)
	) {
		throw refusal(
			'invalid_request',
			`credentials.${input.key} picks "${credential.name}", a ${credential.kind} credential; this need takes any fetch-capable credential (secret, oauth, or login).`,
		)
	}
	if (credential.provider && credential.provider !== provider) {
		throw refusal(
			'invalid_request',
			`credentials.${input.key} picks "${credential.name}", whose provider is "${credential.provider}"; this need takes provider "${provider}".`,
		)
	}
	return {
		credential,
		hint: credential.provider
			? null
			: `"${credential.name}" has no provider. Set its provider to "${provider}" with credentialUpdate so it resolves without a pick.`,
	}
}

/** The visitor's mapped credentials for an executor need, under their live grant. */
async function resolveExecutorNeedPicks(
	ctx: CredentialClientContext,
	key: string,
	need: NonNullable<Awaited<ReturnType<typeof loadNeed>>>,
	mode: 'one' | 'many',
): Promise<Array<Picked>> {
	const grant = await ctx.packageAppAuthority?.visitorNeedGrant(key)
	const picks = grant
		? await listAppVisitorCredentialPicks({
				env: ctx.env,
				requests: (await ctx.packageAppAuthority?.executorCredentialRequests?.(
					grant.request,
				)) ?? { personal: grant.request, team: null },
				packageId: ctx.packageId,
			})
		: []
	const credentialIds = grant
		? await findPackageAppGrantCredentialMapping({
				db: ctx.env.APP_DB,
				grantId: grant.grantId,
				needKey: key,
			})
		: []
	const mapped = credentialIds
		.map((id) => picks.find(({ credential }) => credential.id === id))
		.filter(
			(pick): pick is (typeof picks)[number] =>
				pick !== undefined &&
				mappedCredentialFits(pick.credential, needTarget(key, need)),
		)
	if (mapped.length === 0) {
		throw refusal(
			'credential_unbound',
			`Credential need "${key}" is not connected. Sign in with Kody and allow need:${key} to choose credentials.`,
		)
	}
	return (mode === 'one' ? mapped.slice(0, 1) : mapped).map(
		({ credential, request }) => ({
			credential,
			hint: null,
			packageAppRequest: request,
		}),
	)
}

async function resolveKey(
	ctx: CredentialClientContext,
	key: string,
	usable: ReadonlyArray<UsableCredential>,
	mode: 'one' | 'many',
): Promise<Array<Picked>> {
	const runNeed = await loadNeed(ctx, key)
	// The run's needs can come from a sibling entry, so the calling package's
	// own closure decides; a key only it declares resolves as it declares it.
	const declared = ctx.packageId
		? await assertCredentialUsesDeclared({
				env: ctx.env,
				request: requireActorRequest(ctx),
				orgId: requireActorRequest(ctx).org.id,
				packageId: ctx.packageId,
				references: [{ use: 'key', key }],
			}).catch((error: unknown) => {
				throw toCredentialClientError(error) ?? error
			})
		: null
	const declaredNeed = declared?.get(key)
	const need =
		runNeed ??
		(declaredNeed ? (savedCredentialNeeds([declaredNeed])[0] ?? null) : null)
	const isVisitorNeedAuthority = Boolean(
		ctx.packageAppAuthority?.issue &&
		'visitorNeed' in ctx.packageAppAuthority.issue,
	)
	const withPackageAppIssue = (picked: Array<Picked>) =>
		isVisitorNeedAuthority
			? picked.map((item) => ({
					...item,
					packageAppIssue:
						need?.supplier === 'executor'
							? ({ executorNeed: key } as const)
							: ({ visitorNeed: key } as const),
				}))
			: picked
	// An app's runs-as person is not the executor; each visitor picks theirs.
	if (
		ctx.packageAppAuthority?.issue &&
		'runsAs' in ctx.packageAppAuthority.issue &&
		need?.supplier === 'executor'
	) {
		throw refusal(
			'credential_denied',
			`Credential need "${key}" is supplied by each app visitor; use credential.visitor("${key}")`,
		)
	}
	if (
		ctx.packageAppAuthority?.issue &&
		'visitorNeed' in ctx.packageAppAuthority.issue &&
		need?.supplier === 'publisher'
	) {
		throw refusal(
			'credential_denied',
			`Credential need "${key}" is supplied by the publisher; use credential("${key}")`,
		)
	}
	if (isVisitorNeedAuthority && need?.supplier === 'executor') {
		return withPackageAppIssue(
			await resolveExecutorNeedPicks(ctx, key, need, mode),
		)
	}
	const target = needTarget(key, need)
	const picks = ctx.callMap?.get(key)
	if (!picks) {
		// Mappings belong to declared needs; a row left by a removed need is ignored.
		const resolution = need
			? await (async () => {
					const request = requireActorRequest(ctx)
					const packageId = await mappingPackageIdFor(ctx, key)
					const [layers, isPublisher] = await Promise.all([
						loadNeedMappingLayers(ctx, { request, key, packageId }),
						need.supplier === 'publisher' && packageId
							? isRecordedCredentialPublisher({
									db: ctx.env.APP_DB,
									orgId: request.org.id,
									packageId,
									personId: request.actor?.userId ?? null,
								})
							: false,
					])
					const resolution = resolveDeclaredCredentialNeed(
						need,
						usable,
						layers,
						isPublisher,
					)
					if (
						isPublisher &&
						request.credential.profileId &&
						!resolution.mapping &&
						layers.org?.some((id) => !usable.some((held) => held.id === id))
					) {
						const orgIds = layers.org
						const personUsable =
							await listCredentialCandidatesWithoutProfile(ctx)
						if (
							personUsable.some(
								(credential) =>
									credential.scope === 'personal' &&
									orgIds.includes(credential.id) &&
									!usable.some((held) => held.id === credential.id) &&
									acceptsPublisherCredential(need, credential, isPublisher) &&
									mappedCredentialFitsNeed(credential, need),
							)
						) {
							throw profileCredentialDenied(ctx, key)
						}
					}
					return { ...resolution, grandfatheredJson: layers.grandfatheredJson }
				})()
			: null
		if (resolution?.mapping) {
			const restricted =
				resolution.mapping.source === 'org'
					? resolution.grandfatheredJson
					: undefined
			const grandfathered =
				restricted === undefined
					? undefined
					: readGrandfatheredBinding(restricted)
			if (grandfathered === null)
				throw refusal(
					'credential_unbound',
					'This credential mapping needs owner review.',
				)
			const mapped = await readMappedNeed(resolution.mapping, {
				key,
				createUrl: () =>
					createUrlForNeed(ctx, { key, provider: target.provider, need }),
			})
			return withPackageAppIssue(
				(mode === 'one' ? mapped.slice(0, 1) : mapped).map((credential) => ({
					credential,
					hint: null,
					...(grandfathered ? { grandfathered } : {}),
				})),
			)
		}
		if (need) {
			const request = requireActorRequest(ctx)
			const mappingPackageId = await mappingPackageIdFor(ctx, key)
			const packageIds = new Set([mappingPackageId, ctx.packageId])
			const pending = await Promise.all(
				[...packageIds].flatMap((packageId) =>
					packageId
						? [
								loadLegacyMigrationApprovalKeys({
									db: ctx.env.APP_DB,
									orgId: request.org.id,
									packageId,
									needKey: key,
								}),
							]
						: [],
				),
			)
			if (pending.some((keys) => keys.has(key))) {
				throw refusal(
					'credential_unbound',
					`Credential need "${key}" requires the package owner's approval after a legacy credential migration.`,
				)
			}
		}
		const auto = resolution?.auto ?? {
			autoPick: null as UsableCredential | null,
			candidates: usable.filter(
				(candidate) => candidate.provider === target.provider,
			),
			possibleMatches: [] as Array<UsableCredential>,
		}
		if (
			need &&
			resolution?.auto &&
			ctx.packageId &&
			!ctx.packageAppAuthority &&
			need.supplier !== 'publisher' &&
			!need.ownerCredentialForVisitors
		) {
			const request = requireActorRequest(ctx)
			const entry = await mappingPackageIdFor(ctx, key)
			const preferences = entry
				? await packagePreferences(
						ctx.env.APP_DB,
						request,
						entry,
						ctx.packageId,
					)
				: null
			const { source, credential } = preferredPick(
				need,
				resolution.auto,
				preferences,
			)
			Sentry.metrics?.count('credential.package_selection', 1, {
				attributes: { source, selected: Boolean(credential) },
			})
			if ((!credential || credential.expired) && source !== 'auto')
				throw refusal(
					'credential_unbound',
					'Choose an available credential for this need on the package Credentials tab.',
				)
			if (credential) {
				const remember =
					preferences &&
					!credential.expired &&
					(source === 'auto' || source === 'packageKey')
						? () => preferences.remember(need, credential.id)
						: undefined
				return [{ credential, hint: null, remember }]
			}
		}
		if (auto.autoPick) {
			return withPackageAppIssue([{ credential: auto.autoPick, hint: null }])
		}
		const createUrl = await createUrlForNeed(ctx, {
			key,
			provider: target.provider,
			need,
		})
		const credential = pickOne({
			key,
			candidates: auto.candidates,
			possibleMatches: auto.possibleMatches,
			nearMisses: need
				? findNeedNearMisses(need, resolution?.usable ?? usable)
				: [],
			describe: target.describe,
			createUrl,
		})
		return withPackageAppIssue([{ credential, hint: null }])
	}
	if (mode === 'one' && picks.length === 0) {
		throw refusal(
			'credential_unbound',
			`The credentials map picks no credential for "${key}".`,
			{
				createUrl: await createUrlForNeed(ctx, {
					key,
					provider: target.provider,
					need,
				}),
			},
		)
	}
	const picked = new Map<string, Picked>()
	for (const pick of picks) {
		const one = pickExplicit({
			key,
			pick,
			usable,
			target,
			baseUrl: ctx.callerContext.baseUrl,
			orgSlug: requireActorRequest(ctx).org.slug,
		})
		picked.set(one.credential.id, one)
	}
	const all = [...picked.values()].map((one) => one.credential)
	if (mode === 'one' && all.length > 1) {
		throw refusal(
			'invalid_request',
			`The credentials map picks ${all.length} credentials for "${key}": ${describeOptions(all)}. Pick one of them for credential("${key}"), or call credentials("${key}") to get all of them.`,
			{
				retryWith: all.map((credential) => retryFor(key, credential)),
				options: all.map(toOption),
			},
		)
	}
	return withPackageAppIssue([...picked.values()])
}

async function listCredentialCandidatesWithoutProfile(
	ctx: CredentialClientContext,
) {
	const request = requireActorRequest(ctx)
	return liveUsableCredentials(
		await listUsableCredentials({
			env: ctx.env,
			request: {
				...request,
				credential: {
					...request.credential,
					profileId: null,
					profileChain: null,
					profileOrgId: null,
				},
			},
			packageId: ctx.packageId,
		}),
	)
}

function profileCredentialDenied(ctx: CredentialClientContext, key: string) {
	const app =
		ctx.packageAppAuthority?.issue && 'runsAs' in ctx.packageAppAuthority.issue
	return refusal(
		'credential_denied',
		app
			? `Credential need "${key}" resolves to a credential this app's access does not include. The app acts for its publisher through its own profile, and an owner approves the access it asks for on the package approval page. Until an owner approves it, or after an owner denies it, this call fails.`
			: `Credential need "${key}" resolves to a credential the profile this runs as was not granted. The person it acts for can grant it under Agent profiles (/account/profiles).`,
		{ profileDenied: true },
	)
}

/**
 * `resolveKey` over what the request can use. Through a profile (ADR 0092),
 * a credential the profile was not granted is left out of that, which would
 * read as unbound; when the person it acts for could fill the need, the
 * refusal says the profile's access lacks it instead. An app's profile
 * (ADR 0104) gets its owner's fix: approve the app's access.
 */
async function resolveKeyThroughProfile(
	ctx: CredentialClientContext,
	key: string,
	mode: 'one' | 'many',
) {
	const request = requireActorRequest(ctx)
	const usable = liveUsableCredentials(
		await listUsableCredentials({
			env: ctx.env,
			request,
			packageId: ctx.packageId,
		}),
	)
	try {
		return await resolveKey(ctx, key, usable, mode)
	} catch (error) {
		if (
			!request.credential.profileId ||
			!(error instanceof CredentialClientError) ||
			(error.body.code !== 'credential_unbound' &&
				error.body.code !== 'credential_not_found')
		) {
			throw error
		}
		const personUsable = await listCredentialCandidatesWithoutProfile(ctx)
		const withheld = personUsable.some(
			(credential) => !usable.some((held) => held.id === credential.id),
		)
		if (!withheld) throw error
		// Only to learn whether the person could fill it; nothing is issued.
		const asPerson = await resolveKey(ctx, key, personUsable, mode).then(
			() => ({ ok: true }) as const,
			(failure: unknown) => ({ ok: false, failure }) as const,
		)
		if (!asPerson.ok) throw error
		throw profileCredentialDenied(ctx, key)
	}
}

async function issueClient(
	ctx: CredentialClientContext,
	key: string | null,
	{
		credential: picked,
		hint,
		packageAppRequest,
		grandfathered,
		remember,
	}: Picked,
	options: {
		packageAppIssue?: PackageAppCredentialHandleIssue | null
	} = {},
): Promise<OpenedCredentialClient> {
	if (!ctx.binding.trim()) {
		throw refusal(
			'invalid_request',
			'credential() cannot open a client here: this call has no request-scoped credential client binding, so the client could never be used. Call credential() while handling a request or run.',
		)
	}
	const request = packageAppRequest ?? requireActorRequest(ctx)
	if (picked.kind === 'mcp' && picked.scope === 'personal') {
		throw refusal(
			'credential_denied',
			'A personal MCP server cannot be used through credential() yet. Connect it in the org instead.',
		)
	}
	const handle = await signCredentialClientHandle({
		env: ctx.env,
		handle: {
			id: picked.id,
			kind: picked.kind,
			name: picked.name,
			scope: picked.scope,
			org: request.org.id,
			actor: request.actor!.userId,
			binding: ctx.binding,
			...(grandfathered ? { grandfathered } : {}),
			...('packageAppIssue' in options
				? (options.packageAppIssue ?? {})
				: (ctx.packageAppAuthority?.issue ?? {})),
		},
	})
	// Profile probes resolve without issuing a client. Only a real open can win the first-pick race.
	if (remember && !(await remember()))
		throw refusal(
			'credential_unbound',
			'The saved credential changed. Retry the run.',
		)
	return {
		handle,
		key,
		name: picked.name,
		scope: picked.scope,
		kind: picked.kind,
		hosts: picked.hosts,
		...(hint ? { hint } : {}),
	}
}

export async function openCredentialClient(
	ctx: CredentialClientContext,
	input: { key?: unknown; name?: unknown; scope?: unknown },
): Promise<OpenedCredentialClient> {
	if (input.name != null) {
		const request = requireActorRequest(ctx)
		const usable = liveUsableCredentials(
			await listUsableCredentials({
				env: ctx.env,
				request,
				packageId: ctx.packageId,
			}),
		)
		await assertNamedAllowed(ctx)
		const pick = {
			name: readText(input.name, 'A credential name'),
			scope: readScope(input.scope),
		}
		return await issueClient(ctx, null, {
			credential: findByName(usable, pick, null, {
				baseUrl: ctx.callerContext.baseUrl,
				orgSlug: request.org.slug,
			}),
			hint: null,
		})
	}
	const key = readText(input.key, 'A credential key')
	// A visitor from outside the app's org has no acting request there; only
	// their own executor credentials, under their live grant, can open.
	if (
		!ctx.callerContext.request?.actor &&
		ctx.packageAppAuthority?.issue &&
		'visitorNeed' in ctx.packageAppAuthority.issue
	) {
		const need = await loadNeed(ctx, key)
		if (need?.supplier === 'executor') {
			const orgId = ctx.packageAppAuthority.orgId
			if (!orgId) requireActorRequest(ctx)
			// The run's needs are the entry app's; the opening package itself
			// must declare the key too.
			await assertCredentialUsesDeclared({
				env: ctx.env,
				request: null,
				orgId: orgId!,
				packageId: ctx.packageId,
				references: [{ use: 'key', key }],
			}).catch((error: unknown) => {
				throw toCredentialClientError(error) ?? error
			})
			const [picked] = await resolveExecutorNeedPicks(ctx, key, need, 'one')
			return await issueClient(ctx, key, picked!, {
				packageAppIssue: { executorNeed: key },
			})
		}
	}
	const picked = await resolveKeyThroughProfile(ctx, key, 'one')
	return await issueClient(
		ctx,
		key,
		picked[0]!,
		'packageAppIssue' in picked[0]!
			? { packageAppIssue: picked[0]!.packageAppIssue }
			: {},
	)
}

/**
 * `credentials(key)`: every pick the call map gives for the key, or the one
 * candidate when it gives none (a `multiple` need never gets "all of them").
 */
export async function openCredentialClients(
	ctx: CredentialClientContext,
	input: { key?: unknown },
): Promise<Array<OpenedCredentialClient>> {
	const key = readText(input.key, 'A credential key')
	const picked = await resolveKeyThroughProfile(ctx, key, 'many')
	return await Promise.all(
		picked.map((one) =>
			issueClient(
				ctx,
				key,
				one,
				'packageAppIssue' in one
					? { packageAppIssue: one.packageAppIssue }
					: {},
			),
		),
	)
}

/**
 * Every need the run's entry packages declare, by key, first entry wins.
 * Pass entries only (see `credentialNeedsEntryPackageIds`): an entry's
 * closure pins its static dependencies' needs, so a dependency's later
 * publish never adds or replaces them.
 */
export async function loadRunCredentialNeeds(input: {
	env: Env
	/** The run's org; needs load without an acting person. */
	orgId: string
	packageIds: ReadonlyArray<string>
	request?: RequestContext | null
}): Promise<ReadonlyMap<string, SavedCredentialNeed>> {
	const { needs } = await loadRunCredentialNeedEntries(input)
	return needs
}

/**
 * `loadRunCredentialNeeds` plus, per key, the entry that pinned it (the same
 * first-entry-wins rule), for mapping selection.
 */
export async function loadRunCredentialNeedEntries(input: {
	env: Env
	orgId: string
	packageIds: ReadonlyArray<string>
	request?: RequestContext | null
}): Promise<{
	needs: ReadonlyMap<string, SavedCredentialNeed>
	entries: RunCredentialEntries
}> {
	const needLists = await Promise.all(
		input.packageIds.map((packageId) =>
			loadPackageNeeds({
				env: input.env,
				orgId: input.orgId,
				packageId,
				request: input.request,
			}),
		),
	)
	const needs = new Map<string, SavedCredentialNeed>()
	const entryByKey = new Map<string, string>()
	needLists.forEach((list, index) => {
		for (const need of list) {
			if (needs.has(need.key)) continue
			needs.set(need.key, need)
			entryByKey.set(need.key, input.packageIds[index]!)
		}
	})
	return { needs, entries: { packageIds: [...input.packageIds], entryByKey } }
}

/**
 * Validates a call map before code runs (resolution rule 4). Every pick must
 * resolve. A key no package in the run declares is an error when `strict`
 * (an invoke) and a warning otherwise (ad hoc code reads it as a provider).
 */
export async function validateCredentialCallMap(input: {
	env: Env
	request: RequestContext | null
	map: CredentialCallMap
	packageIds: ReadonlyArray<string>
	strict: boolean
	/** Origin for creation links on a pick with no match. */
	baseUrl: string
}): Promise<{
	warnings: Array<string>
	map: ReadonlyMap<string, ReadonlyArray<{ id: string }>>
}> {
	return await withClientErrors(input, async () => {
		const request = input.request
		if (!request?.actor) {
			throw refusal(
				'credential_denied',
				'A credentials map needs a person. This run has no acting person.',
			)
		}
		const entryPackageIds = input.packageIds
		const [baseUsable, needLists, boundLists] = await Promise.all([
			listUsableCredentials({
				env: input.env,
				request,
				packageId: null,
			}).then(liveUsableCredentials),
			Promise.all(
				entryPackageIds.map(async (packageId) => ({
					packageId,
					needs: await loadPackageNeeds({
						env: input.env,
						orgId: request.org.id,
						packageId,
						request,
					}),
				})),
			),
			Promise.all(
				entryPackageIds.map(async (packageId) => ({
					packageId,
					bound: liveUsableCredentials(
						await listUsableCredentials({
							env: input.env,
							request,
							packageId,
						}),
					).filter((credential) => credential.packageId === packageId),
				})),
			),
		])
		const needs = new Map<string, SavedCredentialNeed>()
		const needDeclaredBy = new Map<string, Array<string>>()
		for (const { packageId, needs: list } of needLists) {
			for (const need of list) {
				if (!needs.has(need.key)) needs.set(need.key, need)
				const owners = needDeclaredBy.get(need.key) ?? []
				owners.push(packageId)
				needDeclaredBy.set(need.key, owners)
			}
		}
		const boundByPackage = new Map(
			boundLists.map(({ packageId, bound }) => [packageId, bound]),
		)
		const warnings: Array<string> = []
		const map = new Map<string, Array<{ id: string }>>()
		for (const [key, picks] of input.map) {
			const need = needs.get(key) ?? null
			if (need?.supplier === 'publisher') {
				throw refusal(
					'invalid_request',
					`Credential need "${need.key}" is supplied by the publisher. Only the org-level mapping can set it.`,
				)
			}
			if (!need) {
				const declared = [...needs.keys()]
				const message = `credentials.${key} is not a need ${
					entryPackageIds.length > 0
						? 'any package in this run declares'
						: 'of this code'
				}${declared.length > 0 ? ` (declared: ${declared.join(', ')})` : ''}.`
				if (input.strict) {
					throw refusal('credential_need_unknown', message)
				}
				warnings.push(
					`${message} It applies only to credential("${key}") calls, which read "${key}" as a provider.`,
				)
			}
			const target = needTarget(key, need)
			// Keep package-bound Keys inside the declaring package's pool so a
			// multi-entry run cannot pick package A's Key for package B's need.
			const owners = needDeclaredBy.get(key) ?? []
			const pools =
				owners.length > 0
					? owners.map((packageId) => [
							...baseUsable,
							...(boundByPackage.get(packageId) ?? []),
						])
					: [baseUsable]
			const resolved: Array<{ id: string }> = []
			for (const pick of picks) {
				let lastError: unknown
				const candidateIds = new Set<string>()
				for (const usable of pools) {
					try {
						const { credential } = pickExplicit({
							key,
							pick,
							usable,
							target,
							baseUrl: input.baseUrl,
							orgSlug: request.org.slug,
						})
						candidateIds.add(credential.id)
					} catch (error) {
						lastError = error
					}
				}
				if (candidateIds.size === 0) throw lastError
				if (candidateIds.size !== 1) {
					throw refusal(
						'credential_ambiguous',
						`More than one credential matches credentials.${key} across this run's packages. Select a credential id.`,
					)
				}
				resolved.push({ id: [...candidateIds][0]! })
			}
			map.set(key, resolved)
		}
		return { warnings, map }
	})
}

type HandleContext = Pick<
	CredentialClientContext,
	'env' | 'callerContext' | 'binding' | 'packageAppAuthority'
>

/** A verified handle and who the door resolves it as. */
type HandleUse = {
	handle: CredentialClientHandle
	/** The viewer, or the app's credential authority for a visitor handle. */
	request: RequestContext
	auditDetails?: Record<string, string | null>
}

/**
 * A stamped handle resolves as the live runs-as person or consented
 * visitor. Each use re-checks live consent, and executor handles also
 * re-check the credential mapping on that grant. `ownerCredentialForVisitors`
 * on a handle is ignored.
 */
async function readHandle(
	ctx: HandleContext,
	token: unknown,
	kinds: ReadonlyArray<PackageCredentialKind>,
	operation: string,
): Promise<HandleUse> {
	let appRequest: RequestContext | null = null
	let executorGrantId: string | null = null
	const handle = await verifyCredentialClientHandle({
		env: ctx.env,
		token: typeof token === 'string' ? token : '',
		request: ctx.callerContext.request,
		binding: ctx.binding,
		runsAsRequest: async () => {
			const request = (await ctx.packageAppAuthority?.runsAsRequest()) ?? null
			appRequest = request
			return request
		},
		visitorNeedRequest: async (needKey) => {
			const request =
				(await ctx.packageAppAuthority?.visitorNeedGrant(needKey))?.request ??
				(await ctx.packageAppAuthority?.visitorNeedRequest(needKey)) ??
				null
			appRequest = request
			return request
		},
		executorNeedRequest: async ({ executorNeed, org, id }) => {
			const grant =
				await ctx.packageAppAuthority?.visitorNeedGrant(executorNeed)
			if (!grant) return null
			const requests =
				await ctx.packageAppAuthority?.executorCredentialRequests?.(
					grant.request,
				)
			const personal = requests?.personal ?? grant.request
			if (org === personal.org.id) {
				appRequest = personal
			} else if (
				requests?.team?.org.id === org &&
				(await appVisitorOwnsPinnedConnection({
					db: ctx.env.APP_DB,
					team: requests.team,
					credentialId: id,
				}))
			) {
				appRequest = requests.team
			}
			executorGrantId = grant.grantId
			return appRequest
		},
	})
	if (!kinds.includes(handle.kind)) {
		throw refusal(
			'invalid_request',
			`A ${handle.kind} credential has no ${operation}.`,
		)
	}
	if (
		handle.grandfathered &&
		operation !== 'fetch' &&
		!(handle.kind === 'oauth' && operation === 'refresh')
	)
		throw refusal(
			'credential_denied',
			'This grandfathered credential mapping only permits fetch.',
		)
	if (handle.executorNeed) {
		const credentialIds = executorGrantId
			? await findPackageAppGrantCredentialMapping({
					db: ctx.env.APP_DB,
					grantId: executorGrantId,
					needKey: handle.executorNeed,
				})
			: []
		if (!credentialIds.includes(handle.id)) {
			throw refusal(
				'credential_unbound',
				`Credential need "${handle.executorNeed}" is not connected. Sign in with Kody and allow need:${handle.executorNeed} to choose credentials.`,
			)
		}
	}
	if (
		(handle.runsAs || handle.visitorNeed || handle.executorNeed) &&
		appRequest
	) {
		return { handle, request: appRequest }
	}
	return { handle, request: ctx.callerContext.request! }
}

function doorInput<T extends CredentialTarget>(
	ctx: Pick<CredentialClientContext, 'env' | 'callerContext' | 'packageId'>,
	use: HandleUse,
	credential: T,
): ResolveCredentialInput<T> {
	return {
		env: ctx.env,
		orgId: use.request.org.id,
		actor: use.request,
		packageStamp: null,
		runPackageId: ctx.packageId,
		baseUrl: ctx.callerContext.baseUrl,
		...(use.auditDetails ? { auditDetails: use.auditDetails } : {}),
		credential,
	}
}

async function withClientErrors<T>(
	link: {
		baseUrl: string | undefined
		request: RequestContext | null | undefined
	},
	run: () => Promise<T>,
) {
	try {
		return await run()
	} catch (error) {
		throw (
			toCredentialClientError(error, {
				baseUrl: link.baseUrl,
				orgSlug: link.request?.org.slug,
			}) ?? error
		)
	}
}

function readHmacSigningOperation(
	operation: Extract<SigningOperation, { type: 'hmac' }>,
): Extract<SigningOperation, { type: 'hmac' }> {
	if ((operation.message === undefined) === (operation.payload === undefined)) {
		throw refusal(
			'invalid_request',
			'HMAC sign() requires exactly one of message or payload.',
		)
	}
	if (
		operation.algorithm !== 'hmac-sha256' &&
		operation.algorithm !== 'hmac-sha1'
	) {
		throw refusal(
			'invalid_request',
			'HMAC sign() algorithm must be "hmac-sha256" or "hmac-sha1".',
		)
	}
	if (operation.encoding !== 'hex' && operation.encoding !== 'base64') {
		throw refusal(
			'invalid_request',
			'HMAC sign() encoding must be "hex" or "base64".',
		)
	}
	if (operation.prefix !== undefined && typeof operation.prefix !== 'string') {
		throw refusal('invalid_request', 'HMAC sign() prefix must be a string.')
	}
	if (operation.payload === undefined) {
		if (
			typeof operation.message !== 'string' &&
			!(operation.message instanceof ArrayBuffer)
		) {
			throw refusal(
				'invalid_request',
				'HMAC sign() message must be a string or ArrayBuffer.',
			)
		}
		return operation
	}
	const payload = operation.payload
	if (
		!payload ||
		typeof payload !== 'object' ||
		(payload.type !== 'timestamp.body' && payload.type !== 'url.form-sorted')
	) {
		throw refusal(
			'invalid_request',
			'HMAC sign() payload type must be "timestamp.body" or "url.form-sorted".',
		)
	}
	const body = readHmacPayloadBody(payload.body)
	if (payload.type === 'timestamp.body') {
		if (typeof payload.timestamp !== 'string' || !payload.timestamp.trim()) {
			throw refusal(
				'invalid_request',
				'HMAC sign() payload timestamp must be a non-empty string.',
			)
		}
	} else {
		if (
			typeof payload.url !== 'string' ||
			!/^https?:\/\//i.test(payload.url) ||
			!URL.canParse(payload.url)
		) {
			throw refusal(
				'invalid_request',
				'HMAC sign() payload url must be an absolute HTTP(S) URL.',
			)
		}
		if (
			payload.formFields !== undefined &&
			payload.formFields !== 'received' &&
			payload.formFields !== 'dedupe'
		) {
			throw refusal(
				'invalid_request',
				'HMAC sign() payload formFields must be "received" or "dedupe".',
			)
		}
	}
	return { ...operation, payload: { ...payload, body } }
}

function readHmacPayloadBody(body: unknown) {
	if (typeof body === 'string' || body instanceof ArrayBuffer) return body
	if (
		body &&
		typeof body === 'object' &&
		'base64' in body &&
		typeof body.base64 === 'string'
	) {
		try {
			return base64ToBytes(body.base64).buffer
		} catch {
			throw refusal(
				'invalid_request',
				'HMAC sign() payload body has invalid base64.',
			)
		}
	}
	throw refusal(
		'invalid_request',
		'HMAC sign() payload body must be a string or ArrayBuffer.',
	)
}

export async function signWithCredentialClient(
	ctx: CredentialClientContext,
	input: { handle?: unknown; host?: unknown; operation?: unknown },
) {
	return await withClientErrors(ctx.callerContext, async () => {
		const host = readText(input.host, 'sign() host')
		const operation = input.operation as SigningOperation | undefined
		if (
			!operation ||
			typeof operation !== 'object' ||
			!signingOperationTypes.includes(operation.type)
		) {
			throw refusal(
				'invalid_request',
				'sign() takes { type: "jwt" | "hmac" | "http-signature" | "rsa-sha256", ... }.',
			)
		}
		// HMAC may use a Key (`secret`) or a signing credential. JWT signing
		// still requires kind "signing" (key material that never leaves).
		const validatedOperation =
			operation.type === 'hmac'
				? readHmacSigningOperation(operation)
				: operation
		const allowedKinds =
			operation.type === 'hmac'
				? (['signing', 'secret'] as const)
				: (['signing'] as const)
		const use = await readHandle(ctx, input.handle, allowedKinds, 'sign()')
		const result = await resolveCredential(
			doorInput(ctx, use, {
				use: 'signing',
				credentialId: use.handle.id,
				requestHost: host,
				operation: validatedOperation,
			}),
		)
		if (operation.type !== 'jwt') return result
		const client = operation.tokenFormat === 'client'
		const { org } = requireActorRequest(ctx)
		recordMintedToken({
			env: ctx.env,
			orgId: org.id,
			packageId: ctx.packageId,
			waitUntil: ctx.waitUntil,
			helper: 'credential.sign',
			format: client ? 'client' : 'signature',
		})
		if (!client) return result
		const exp = operation.claims.exp
		return {
			jwt_handle: await sealTokenHandle({
				env: ctx.env,
				value: result.signature,
				to: {
					org: org.id,
					binding: ctx.binding,
					domains: [],
					source: 'jwt-sign',
					mintedWith: result.minter ? [result.minter] : [],
				},
				audienceHosts: [normalizeHost(host)],
				expiresInSeconds:
					typeof exp === 'number' ? exp - Math.floor(Date.now() / 1000) : null,
			}),
		}
	})
}

export async function callToolWithCredentialClient(
	ctx: CredentialClientContext,
	input: {
		handle?: unknown
		tool?: unknown
		args?: unknown
		resume?: unknown
		responses?: unknown
	},
): Promise<CallToolResult> {
	return await withClientErrors(ctx.callerContext, async () => {
		const use = await readHandle(ctx, input.handle, ['mcp'], 'callTool()')
		const { handle } = use
		const toolName = readText(input.tool, 'callTool() tool name')
		const args =
			input.args && typeof input.args === 'object' && !Array.isArray(input.args)
				? (input.args as Record<string, unknown>)
				: {}
		const server = await findCredentialById({
			db: ctx.env.APP_DB,
			ownerId: use.request.org.id,
			id: handle.id,
			scope: 'org',
		})
		const connection = await resolveCredential(
			doorInput(ctx, use, {
				use: 'mcp-connection',
				serverId: handle.id,
				serverName: server?.name ?? handle.name,
				waitUntil: ctx.waitUntil,
			}),
		)
		const resume = typeof input.resume === 'string' ? input.resume : undefined
		const responses =
			input.responses &&
			typeof input.responses === 'object' &&
			!Array.isArray(input.responses)
				? (input.responses as Record<string, unknown>)
				: undefined
		// A request for input or a task handle is returned as the tool's
		// structured answer; the caller answers it with `resume`.
		const result =
			resume === undefined && responses === undefined
				? await connection.callTool({ toolName, args })
				: ((await connection.operate({
						operation: {
							type: 'tools.call',
							toolName,
							args,
							resume,
							responses,
						},
					})) as CallToolResult | McpCallEnvelope)
		return isMcpCallEnvelope(result)
			? { content: [], structuredContent: result }
			: result
	})
}

export async function refreshCredentialClient(
	ctx: CredentialClientContext,
	input: { handle?: unknown },
) {
	return await withClientErrors(ctx.callerContext, async () => {
		const use = await readHandle(ctx, input.handle, ['oauth'], 'refresh')
		return await resolveCredential(
			doorInput(ctx, use, {
				use: 'client-oauth-refresh',
				credentialId: use.handle.id,
				userEmail: ctx.callerContext.user?.email,
				waitUntil: ctx.waitUntil,
			}),
		)
	})
}

/** Where a client fetch's credential goes: a header, a query param, or a whole URL. */
export type CredentialClientPlacement =
	| CredentialResolverPlacement
	| { kind: 'url'; url: URL }
	| { kind: 'single-request-login'; headers: Headers }

export type AppliedCredentialClient = {
	placement: CredentialClientPlacement
	substitutedValues: ReadonlyArray<string>
	/** The inject shape with no value, for a 401 / 403 hint. */
	shape: string
	/**
	 * Human-facing provider/credential label for 401/403/429 attribution
	 * (`x-kody-provider-error`). From the signed handle name (provider slug or
	 * credential name).
	 */
	providerLabel: string | null
	/** A login credential's session id (never the session), for a 401 retry. */
	login?: { sessionId: string | null }
}

function providerLabelFromHandleName(name: string) {
	const trimmed = name.trim()
	if (!trimmed) return null
	return trimmed
		.split('-')
		.filter((part) => part.length > 0)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(' ')
}

function fromResolved(
	placed: ResolvedClientPlacement,
	providerLabel: string | null,
): AppliedCredentialClient {
	return {
		placement: placed.placement,
		substitutedValues: placed.substitutedValues,
		shape: placed.shape,
		providerLabel,
	}
}

/**
 * The gateway's half of a client fetch: verify the handle, then resolve where
 * the credential goes on this request through the door. A header or query
 * placement replaces one of that name the code set; a `url` credential
 * replaces the request's origin and base path with its own URL.
 */
export async function applyCredentialClient(input: {
	env: Env
	request: RequestContext | null
	baseUrl: string
	/** The run's package; only the self-publish guard reads it here. */
	packageId: string | null
	binding: string | null | undefined
	/** See `CredentialClientContext.packageAppAuthority`. */
	packageAppAuthority?: PackageAppCredentialAuthority | null
	token: string
	requestUrl: URL
	outboundRequest?: Request
	attestedPackageId?: string
	/** A login session a host answered 401 to; the door drops it and re-mints. */
	rejectedLoginSessionId?: string | null
	registerLogout?: (logout: () => Promise<void>) => void
}): Promise<AppliedCredentialClient> {
	return await withClientErrors(input, async () => {
		const ctx = {
			env: input.env,
			packageId: input.packageId,
			binding: input.binding ?? '',
			packageAppAuthority: input.packageAppAuthority ?? null,
			callerContext: {
				baseUrl: input.baseUrl,
				request: input.request,
			} as McpCallerContext,
		}
		const use = await readHandle(
			ctx,
			input.token,
			packageCredentialKindValues,
			'fetch',
		)
		const { handle } = use
		const { requestUrl } = input
		if (
			handle.grandfathered &&
			!handle.grandfathered.hosts.includes(requestUrl.hostname)
		)
			throw refusal(
				'host_not_allowed',
				'This host was not approved by the grandfathered credential mapping.',
			)
		const providerLabel = providerLabelFromHandleName(handle.name)
		switch (handle.kind) {
			case 'secret':
				return fromResolved(
					await resolveCredential(
						doorInput(ctx, use, {
							use: 'client-key',
							credentialId: handle.id,
							requestUrl,
							grandfathered: handle.grandfathered,
							...(input.outboundRequest
								? { outboundRequest: input.outboundRequest }
								: {}),
							...(input.attestedPackageId
								? { attestedPackageId: input.attestedPackageId }
								: {}),
						}),
					),
					providerLabel,
				)
			case 'oauth':
				return fromResolved(
					await resolveCredential(
						doorInput(ctx, use, {
							use: 'client-oauth',
							credentialId: handle.id,
							requestUrl,
							grandfathered: handle.grandfathered,
						}),
					),
					providerLabel,
				)
			case 'url': {
				const resolved = await resolveCredential(
					doorInput(ctx, use, {
						use: 'url',
						credentialId: handle.id,
						path: `${requestUrl.pathname}${requestUrl.search}`,
					}),
				)
				return {
					placement: { kind: 'url', url: resolved.url },
					substitutedValues: resolved.substitutedValues,
					shape: 'url',
					providerLabel,
				}
			}
			case 'login': {
				const session = await resolveCredential(
					doorInput(ctx, use, {
						use: 'login',
						credentialId: handle.id,
						requestUrl,
						rejectedSessionId: input.rejectedLoginSessionId ?? null,
						registerLogout: input.registerLogout,
					}),
				)
				const { placement } = session
				if (session.singleRequestHeaders) {
					return {
						placement: {
							kind: 'single-request-login',
							headers: session.singleRequestHeaders,
						},
						substitutedValues: session.substitutedValues,
						shape: 'single-request login session',
						providerLabel,
					}
				}
				return {
					placement,
					substitutedValues: session.substitutedValues,
					login: { sessionId: session.sessionId },
					shape:
						placement.kind === 'header'
							? `login session in header ${placement.name}`
							: `login session in query ${placement.param}`,
					providerLabel,
				}
			}
			case 'mcp':
			case 'signing':
				throw refusal(
					'invalid_request',
					`A ${handle.kind} credential has no fetch; use ${handle.kind === 'mcp' ? 'callTool()' : 'sign()'}.`,
				)
			default: {
				const exhaustive: never = handle.kind
				throw new Error(`Unhandled credential kind: ${String(exhaustive)}`)
			}
		}
	})
}
