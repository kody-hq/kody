/**
 * The fields a credential owns for the opt-in types (ADR 0068): its provider,
 * how a scoped client places it (`inject`), and, for the `url`, `login`, and
 * `signing` kinds, its kind, hosts, and login exchange. Ordinary Key
 * placeholders use fill placement, not `inject`. A Key with an approved
 * request profile uses it through a scoped client instead.
 *
 * Field updates here are audited. Hosts are supplied with the value or edited
 * through the dedicated website host flow for eligible Keys and connections.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getDomain, getPublicSuffix } from 'tldts'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	credentialFillPlacementOptInSql,
	type StoredCredentialApproval,
} from '#worker/secrets/repo.ts'
import {
	type OrgAuditWriter,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'
import { getOrgCredential, type OrgCredential } from './credential-ids.ts'
import { assertCredentialManagedInOrg } from './personal-credentials.ts'
import { bodyPlacementSchema } from './body-placement.ts'
import { formPlacementSchema } from './form-placement.ts'
import { pathPlacementSchema } from './path-placement.ts'
import { credentialCompositionSchema } from './credential-composition.ts'
import { credentialHostsAllow } from './credential-request.ts'
import {
	type CredentialFillPlacement,
	readCredentialFillPlacement,
	serializeCredentialFillPlacement,
} from './fill-placement.ts'
import {
	type FillPlacementOptIn,
	fillPlacementOptInFromPlacement,
	ownerFillPlacementOptInStatement,
	readFillPlacementOptIn,
} from './fill-placement-opt-ins.ts'
import {
	addedPlacementParts,
	assertPermanentPlacementPart,
	endUnknownPlacementGrantsStatement,
	everyFillPlacementPart,
	settleExpiredTemporaryGrants,
	type TemporaryChange,
	type TemporaryGrantPlacementPart,
	temporaryPlacementGrantStatement,
} from './temporary-grants.ts'
import { loginExchangeSchema } from './login-resolver.ts'
import {
	assertOptInCredentialValue,
	type OptInStoredCredentialKind,
	optInStoredCredentialKinds,
} from './opt-in-credential-value.ts'

export {
	type CredentialFillPlacement,
	credentialFillPlacementSchema,
	defaultNewCredentialFillPlacement,
	readCredentialFillPlacement,
	serializeCredentialFillPlacement,
} from './fill-placement.ts'

/** RFC 9110 token characters for HTTP field names. */
const httpFieldNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export const credentialProviderSchema = z
	.string()
	.regex(
		/^[a-z0-9-]{1,64}$/,
		'A provider is a slug: lowercase letters, numbers, and hyphens (for example "github").',
	)

export const credentialInjectSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('header'),
		name: z.string().regex(httpFieldNamePattern),
		format: z
			.string()
			.max(200)
			.refine((format) => format.split('{value}').length === 2, {
				message: 'An inject format holds "{value}" exactly once.',
			}),
	}),
	z.strictObject({
		kind: z.literal('basic'),
		valueAs: z.enum(['username', 'password']),
		other: z.string().max(200).default(''),
	}),
	z.strictObject({
		kind: z.literal('query'),
		param: z.string().min(1).max(100),
	}),
	z.discriminatedUnion('mediaType', [bodyPlacementSchema, formPlacementSchema]),
	pathPlacementSchema,
	credentialCompositionSchema,
])

export type CredentialInject = z.infer<typeof credentialInjectSchema>

export const defaultCredentialInject: CredentialInject = {
	kind: 'header',
	name: 'Authorization',
	format: 'Bearer {value}',
}

export { type OptInStoredCredentialKind, optInStoredCredentialKinds }

const hostLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const bareHostPattern = new RegExp(
	`^(?:\\*\\.)?${hostLabel}(?:\\.${hostLabel})+$`,
)

/**
 * A bare host or one wildcard level, lowercased. Anything URL-shaped (scheme,
 * port, path, userinfo) is refused rather than reduced to its hostname, so a
 * host list never looks narrower than what it allows.
 */
function normalizeCredentialHost(host: string) {
	const candidate = host.trim().toLowerCase()
	if (!bareHostPattern.test(candidate)) return null
	if (candidate.startsWith('*.')) {
		// `*.github.io` would reach every site on the suffix, not one owner's hosts.
		const base = candidate.slice(2)
		const options = { allowPrivateDomains: true }
		if (getPublicSuffix(base, options) === base || !getDomain(base, options)) {
			return null
		}
	}
	return candidate
}

/** Exact hosts or one wildcard level (`*.example.com`). */
export const credentialHostsSchema = z
	.array(z.string().min(1).max(253))
	.min(1)
	.max(20)
	.superRefine((hosts, ctx) => {
		for (const host of hosts) {
			if (normalizeCredentialHost(host)) continue
			ctx.addIssue({
				code: 'custom',
				message: `"${host}" is not a bare host. Use an exact host such as api.example.com or one wildcard level under a registrable domain such as *.example.com (not *.github.io), with no scheme, port, or path.`,
			})
		}
	})

/** Lowercased, deduplicated hosts from input `credentialHostsSchema` accepted. */
export function normalizeCredentialHosts(hosts: ReadonlyArray<string>) {
	return [
		...new Set(
			hosts
				.map(normalizeCredentialHost)
				.filter((host): host is string => host !== null),
		),
	]
}

export { loginExchangeSchema }
export { assertOptInCredentialValue }

export function assertLoginExchangeOnHosts(input: {
	exchangeUrl: string
	hosts: ReadonlyArray<string>
}) {
	let url: URL
	try {
		url = new URL(input.exchangeUrl)
	} catch {
		throw new McpCallerError('The login exchange url is not a valid URL.')
	}
	if (url.protocol !== 'https:') {
		throw new McpCallerError('The login exchange url must use https://.')
	}
	if (url.username || url.password) {
		throw new McpCallerError(
			'The login exchange url cannot carry a username or password.',
		)
	}
	if (!credentialHostsAllow(input.hosts, url.hostname)) {
		throw new McpCallerError(
			"The login exchange url's host must be one of the credential's hosts.",
		)
	}
}

const fieldTables = {
	secret: 'secret_entries',
	integration: 'user_integrations',
	'mcp-server': 'mcp_server_settings',
	vault: 'secret_provider_bindings',
} as const satisfies Record<OrgCredential['kind'], string>

/** Tables that store placeholder fill placement (not MCP servers). */
const placementFieldTables = {
	secret: 'secret_entries',
	integration: 'user_integrations',
	vault: 'secret_provider_bindings',
} as const satisfies Partial<Record<OrgCredential['kind'], string>>

const storedKindValues = ['secret', ...optInStoredCredentialKinds] as const

export type StoredCredentialKindValue = (typeof storedKindValues)[number]

function parseStoredKind(value: unknown): StoredCredentialKindValue {
	const kind = storedKindValues.find((candidate) => candidate === value)
	if (!kind) throw new Error(`Unknown stored credential kind: ${String(value)}`)
	return kind
}

/**
 * A login credential's session token is placed by header or query only; the
 * login resolver has no Basic placement, so refuse it at write time.
 */
export function assertInjectFitsKind(input: {
	kind: StoredCredentialKindValue
	inject: CredentialInject
}) {
	if (
		input.kind !== 'secret' &&
		(input.inject.kind === 'body' ||
			input.inject.kind === 'path' ||
			input.inject.kind === 'composition')
	) {
		throw new McpCallerError(
			'An approved request placement requires a Key credential.',
		)
	}
	if (
		input.kind === 'login' &&
		input.inject.kind !== 'header' &&
		input.inject.kind !== 'query'
	) {
		throw new McpCallerError(
			'A login credential places its session token in a header or query parameter, not basic auth.',
		)
	}
}

function parseInject(injectJson: string | null | undefined): CredentialInject {
	return readCredentialInject(injectJson) ?? defaultCredentialInject
}

/** A stored `inject_json`, or null when it is not a valid inject. */
export function readCredentialInject(
	injectJson: string | null | undefined,
): CredentialInject | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(injectJson ?? 'null')
	} catch {
		return null
	}
	const inject = credentialInjectSchema.safeParse(parsed)
	return inject.success ? inject.data : null
}

export type CredentialFieldsUpdate = {
	provider?: string | null
	inject?: CredentialInject
	/**
	 * Placeholder fill placement. `undefined` leaves the stored value alone;
	 * `null` clears it back to anywhere.
	 */
	placement?: CredentialFillPlacement | null
}

export type CredentialFields = {
	credential: OrgCredential
	provider: string | null
	inject: CredentialInject
	/** Null means anywhere (placeholders may fill any request part). */
	placement: CredentialFillPlacement | null
}

async function readFields(db: D1Database, credential: OrgCredential) {
	const isSecret = credential.kind === 'secret'
	const hasPlacement = credential.kind in placementFieldTables
	const row = await db
		.prepare(
			`SELECT provider, inject_json${isSecret ? ', kind' : ''}${
				hasPlacement ? ', placement_json' : ''
			}
			FROM ${fieldTables[credential.kind]} WHERE id = ?`,
		)
		.bind(credential.id)
		.first<{
			provider: string | null
			inject_json: string
			kind?: string
			placement_json?: string | null
		}>()
	return {
		credential,
		provider: row?.provider ?? null,
		inject: parseInject(row?.inject_json),
		placement: hasPlacement
			? readCredentialFillPlacement(row?.placement_json)
			: null,
		placementJson: row?.placement_json ?? null,
		storedKind: isSecret ? parseStoredKind(row?.kind) : null,
	}
}

/**
 * Sets `provider`, `inject`, and/or placeholder `placement` on one credential
 * of `orgId`, committed together with its audit event. The caller has already
 * authorized the manager's write permission.
 */
export async function updateCredentialFields(input: {
	db: D1Database
	orgId: OwnerId
	credentialId: string
	pinnedOrgId?: OwnerId
	update: CredentialFieldsUpdate
	audit: OrgAuditWriter
	/**
	 * How a secret placement change was chosen. Account UI passes `owner`
	 * (default); MCP `credentialUpdate` passes `explicit`.
	 */
	placementOrigin?: 'owner' | 'explicit'
	/**
	 * The owner saved this placement on the website, so its query, path, and
	 * body parts count as opted in (`true`), or exactly the parts given. Only
	 * website handlers set it.
	 */
	ownerOptIn?: true | FillPlacementOptIn
	/**
	 * The parts this change newly allows expire then. Website handlers only,
	 * for a secret's placement.
	 */
	temporary?: TemporaryChange | null
	/**
	 * The placement the caller's widening check ran against. The update is
	 * refused when the stored placement no longer matches it.
	 */
	expectedPlacement?: CredentialFillPlacement | null
}): Promise<CredentialFields> {
	const credential = await getOrgCredential(
		input.db,
		input.orgId,
		input.credentialId,
	)
	if (!credential?.live) {
		throw new McpCallerError('No credential with that id in this org.')
	}
	await assertCredentialManagedInOrg(
		input.db,
		input.orgId,
		credential,
		input.pinnedOrgId,
	)
	const touchesProviderOrInject =
		input.update.provider !== undefined || input.update.inject !== undefined
	const touchesPlacement = input.update.placement !== undefined
	if (credential.kind === 'vault') {
		if (touchesProviderOrInject) {
			throw new McpCallerError(
				'A vault binding takes its inject from each reference; it has no provider or inject to set. Only placement may change.',
			)
		}
		if (!touchesPlacement) {
			throw new McpCallerError(
				'A vault binding takes its inject from each reference; it has no provider or inject to set.',
			)
		}
	}
	if (credential.kind === 'mcp-server' && touchesPlacement) {
		throw new McpCallerError(
			'MCP servers have no placeholder fill placement; only provider can change.',
		)
	}
	const takesTemporary =
		credential.kind === 'secret' || credential.kind === 'integration'
	if (takesTemporary) {
		await settleExpiredTemporaryGrants(input.db, [credential.id])
	}
	const before = await readFields(input.db, credential)
	if (
		input.expectedPlacement !== undefined &&
		JSON.stringify(before.placement) !== JSON.stringify(input.expectedPlacement)
	) {
		throw new McpCallerError('Credential changed. Read it and try again.')
	}
	const provider =
		input.update.provider === undefined
			? before.provider
			: input.update.provider
	const inject = input.update.inject ?? before.inject
	const placement =
		input.update.placement === undefined
			? before.placement
			: // Null means every part. Spell them out so the added ones can expire.
				input.temporary && input.update.placement === null
				? everyFillPlacementPart
				: input.update.placement
	if (
		credential.kind !== 'secret' &&
		credential.kind !== 'vault' &&
		JSON.stringify(inject) !== JSON.stringify(defaultCredentialInject)
	) {
		throw new McpCallerError(
			'OAuth connections and MCP servers always send their token as `Authorization: Bearer {value}`; only provider can change.',
		)
	}
	if (before.storedKind) {
		assertInjectFitsKind({ kind: before.storedKind, inject })
	}
	const placementTable =
		placementFieldTables[credential.kind as keyof typeof placementFieldTables]
	const setsPlacement = placementTable !== undefined && touchesPlacement
	/** Only secret_entries stores placement_origin (owner edit marker). */
	const setsSecretPlacementOrigin =
		setsPlacement && credential.kind === 'secret'
	const columns = ['provider = ?']
	const values: Array<string | null> = [provider]
	if (input.update.inject !== undefined) {
		columns.push('inject_json = ?')
		values.push(JSON.stringify(inject))
	}
	if (setsPlacement) {
		columns.push('placement_json = ?')
		values.push(serializeCredentialFillPlacement(placement))
	}
	if (setsSecretPlacementOrigin) {
		columns.push('placement_origin = ?')
		values.push(input.placementOrigin ?? 'owner')
	}
	// A checked placement is enforced at the write itself, on the stored text
	// read above, so an expiry in between cannot be written over.
	const guarded =
		input.expectedPlacement !== undefined && placementTable !== undefined
	if (guarded && input.ownerOptIn) {
		throw new Error('An owner opt-in cannot ride on a checked placement write.')
	}
	const statement = input.db
		.prepare(
			`UPDATE ${fieldTables[credential.kind]} SET ${columns.join(', ')}
			WHERE id = ? AND deleted_at IS NULL${
				guarded ? ' AND placement_json IS ?' : ''
			}`,
		)
		.bind(...values, credential.id, ...(guarded ? [before.placementJson] : []))
	const ownerOptIn =
		setsPlacement && input.ownerOptIn
			? input.ownerOptIn === true
				? fillPlacementOptInFromPlacement(placement)
				: input.ownerOptIn
			: null
	let temporaryParts: Array<TemporaryGrantPlacementPart> = []
	let knownTemporaryParts: Array<string> | null = null
	if (setsPlacement && takesTemporary) {
		if (input.temporary) {
			const beforeOptIn = await readFillPlacementOptIn(input.db, credential.id)
			temporaryParts = addedPlacementParts({
				before: before.placement,
				beforeOptIn,
				after: placement,
				afterOptIn: ownerOptIn ?? beforeOptIn,
			})
		}
		knownTemporaryParts = await assertPermanentPlacementPart({
			db: input.db,
			credentialId: credential.id,
			placement,
			adding: temporaryParts,
			optIn: () =>
				ownerOptIn ?? readFillPlacementOptIn(input.db, credential.id),
		})
	} else if (input.temporary) {
		throw new McpCallerError(
			'Only a Key or a connected account can take a temporary placement change.',
		)
	}
	const details: Record<string, unknown> = {
		credentialKind: credential.kind,
	}
	if (touchesProviderOrInject) {
		details.provider = { before: before.provider, after: provider }
		details.inject = {
			before: injectWithoutRequestDetails(before.inject),
			after: injectWithoutRequestDetails(inject),
		}
	}
	if (setsPlacement) {
		details.placement = { before: before.placement, after: placement }
	}
	if (input.temporary && temporaryParts.length > 0) {
		details.temporary = {
			expiresAt: input.temporary.expiresAt,
			placement: temporaryParts,
		}
	}
	const { changed } = await runAppDbBatchWithOrgAudit({
		appDb: input.db,
		audit: input.audit,
		onlyIfChanged: guarded,
		statements: [
			...(knownTemporaryParts
				? [
						endUnknownPlacementGrantsStatement({
							db: input.db,
							credentialId: credential.id,
							known: knownTemporaryParts,
							...(guarded
								? {
										onlyIfStored: {
											table: fieldTables[credential.kind],
											placementJson: before.placementJson,
										},
									}
								: {}),
						}),
					]
				: []),
			// Before the write, so the grant records the placement it changes.
			...(input.temporary && temporaryParts.length > 0
				? [
						temporaryPlacementGrantStatement({
							db: input.db,
							credentialId: credential.id,
							values: temporaryParts,
							temporary: input.temporary,
						}),
					]
				: []),
			statement,
			...(ownerOptIn
				? [
						ownerFillPlacementOptInStatement({
							db: input.db,
							credentialId: credential.id,
							optIn: ownerOptIn,
						}),
					]
				: []),
		],
		event: {
			orgId: input.orgId,
			action: 'credential.fields_updated',
			resourceType: 'credential',
			resourceId: credential.id,
			details,
		},
	})
	if (guarded && !changed) {
		throw new McpCallerError('Credential changed. Read it and try again.')
	}
	return { credential, provider, inject, placement }
}

function injectWithoutRequestDetails(inject: CredentialInject) {
	return inject.kind === 'body' ||
		inject.kind === 'path' ||
		inject.kind === 'composition'
		? { kind: inject.kind }
		: inject
}

export async function readCredentialFields(input: {
	db: D1Database
	credential: OrgCredential
}): Promise<CredentialFields & { placementJson: string | null }> {
	const { credential, provider, inject, placement, placementJson } =
		await readFields(input.db, input.credential)
	return { credential, provider, inject, placement, placementJson }
}

const placementChangedMarker = 'credential placement changed'

/**
 * Fails the batch it leads when the stored placement is no longer the text
 * that was read, so nothing after it is applied to a newer placement.
 */
export function storedPlacementGuardStatement(input: {
	db: D1Database
	credential: OrgCredential
	placementJson: string | null
}) {
	return input.db
		.prepare(
			`SELECT CASE WHEN EXISTS (
				SELECT 1 FROM ${fieldTables[input.credential.kind]}
				WHERE id = ?1 AND deleted_at IS NULL AND placement_json IS ?2
			) THEN 1 ELSE json_extract('${placementChangedMarker}', '$') END`,
		)
		.bind(input.credential.id, input.placementJson)
}

/** Reruns a guarded batch failure as the caller error to show. */
export function rethrowStoredPlacementChange(error: unknown): never {
	// SQLite reports the malformed text, which is the marker.
	if (error instanceof Error && /malformed JSON/i.test(error.message)) {
		throw new McpCallerError('Credential changed. Read it and try again.')
	}
	throw error
}

export type StoredCredentialPlacement = {
	id: string
	kind: StoredCredentialKindValue
	allowedHosts: Array<string>
	loginExchange: z.infer<typeof loginExchangeSchema> | null
	provider: string | null
	inject: CredentialInject
	injectUnreadable?: true
	placement: CredentialFillPlacement | null
}

type ReadStoredCredentialPlacementInput = {
	db: D1Database
	orgId: OwnerId
	name: string
}

/**
 * The kind, hosts, login exchange, provider, inject, and fill placement of
 * `orgId`'s live user-scope secret `name`, never its value. Null when there
 * is no such secret.
 */
export async function readStoredCredentialPlacement(
	input: ReadStoredCredentialPlacementInput,
): Promise<StoredCredentialPlacement | null> {
	return (
		(await readStoredCredentialPlacementWithApproval(input))?.placement ?? null
	)
}

export async function readStoredCredentialPlacementWithApproval(
	input: ReadStoredCredentialPlacementInput,
) {
	const row = await input.db
		.prepare(
			`SELECT e.id, e.kind, e.allowed_hosts, e.allowed_packages,
				e.config_json, e.provider, e.inject_json, e.placement_json,
				e.placement_origin, e.updated_at,
				${credentialFillPlacementOptInSql('e.id')} AS fill_placement_opt_in
			FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
			WHERE b.user_id = ? AND b.scope = 'user' AND b.binding_key = ''
				AND e.name = ? AND e.deleted_at IS NULL AND b.deleted_at IS NULL`,
		)
		.bind(input.orgId, input.name)
		.first<StoredCredentialApproval>()
	if (!row) return null
	const hosts = z.array(z.string()).safeParse(JSON.parse(row.allowed_hosts))
	const exchange = row.config_json
		? loginExchangeSchema.safeParse(JSON.parse(row.config_json))
		: null
	const inject = readCredentialInject(row.inject_json)
	return {
		approval: row,
		placement: {
			id: row.id,
			kind: parseStoredKind(row.kind),
			allowedHosts: hosts.success ? hosts.data : [],
			loginExchange: exchange?.success ? exchange.data : null,
			provider: row.provider,
			inject: inject ?? defaultCredentialInject,
			...(inject === null ? { injectUnreadable: true } : {}),
			placement: readCredentialFillPlacement(row.placement_json),
		} satisfies StoredCredentialPlacement,
	}
}
