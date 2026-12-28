import {
	number,
	nullable,
	object,
	parseSafe,
	string,
	type InferOutput,
} from 'remix/data-schema'
import {
	formatApiToken,
	generateApiTokenId,
	generateApiTokenSecret,
	parseApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	runAppDbBatchWithOrgAudit,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import {
	apiTokenScopeIncludes,
	normalizeApiTokenScopes,
	readStoredApiTokenScopes,
	type ApiTokenScope,
} from './scopes.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
export const apiTokenPolicy = {
	minIdleTtlSeconds: 60,
	/** ADR 0056: idle timeout at most 14 days. */
	maxIdleTtlSeconds: 14 * 24 * 60 * 60,
	/** ADR 0056: absolute lifetime at most 3 months. */
	maxMaxLifetimeSeconds: 90 * 24 * 60 * 60,
	maxActiveTokensPerUser: 500,
	reclaimIdleSeconds: 24 * 60 * 60,
	/**
	 * Profile-bound tokens (ADR 0092) are a separate pool, so a burst of
	 * sub-agent handoffs never reclaims the person's own tokens.
	 */
	maxActiveProfileTokensPerUser: 500,
	maxNameLength: 100,
	/**
	 * Sliding-expiry writes are skipped when they would extend the expiry by
	 * less than this (or a quarter of the idle TTL, whichever is smaller).
	 */
	touchDebounceSeconds: 60,
	/** Revoked or expired rows are deleted this long after they stop working. */
	inactiveRetentionSeconds: 7 * 24 * 60 * 60,
} as const

/**
 * Input aliases for required token lifetimes. Sugar only: never stored on the
 * token. `short` suits single-task agents; `long` is the policy maximum.
 */
export const apiTokenLifetimeAliases = {
	short: {
		idleTtlSeconds: 60 * 60,
		maxLifetimeSeconds: 24 * 60 * 60,
	},
	long: {
		idleTtlSeconds: apiTokenPolicy.maxIdleTtlSeconds,
		maxLifetimeSeconds: apiTokenPolicy.maxMaxLifetimeSeconds,
	},
} as const

export type ApiTokenLifetimeAlias = keyof typeof apiTokenLifetimeAliases

export const apiTokenLifetimeAliasNames = Object.keys(
	apiTokenLifetimeAliases,
) as Array<ApiTokenLifetimeAlias>

export type ResolvedApiTokenLifetime = {
	idleTtlSeconds: number
	maxLifetimeSeconds: number
	/** CLI flags that reproduce this choice (alias or explicit pair). */
	cliFlags: string
}

export function apiTokenLifetimeMissingError(surface: 'api' | 'cli') {
	if (surface === 'cli') {
		return (
			'Token lifetime is required. Pass --lifetime short|long, or both ' +
			`--idle-ttl-seconds <n> and --max-lifetime-seconds <n> ` +
			`(idle ${apiTokenPolicy.minIdleTtlSeconds}-${apiTokenPolicy.maxIdleTtlSeconds}s, ` +
			`max age up to ${apiTokenPolicy.maxMaxLifetimeSeconds}s). ` +
			'Single-task agents should use --lifetime short.'
		)
	}
	return (
		'Token lifetime is required. Pass lifetime: "short"|"long", or both ' +
		`idle_ttl_seconds and max_lifetime_seconds ` +
		`(idle ${apiTokenPolicy.minIdleTtlSeconds}-${apiTokenPolicy.maxIdleTtlSeconds}, ` +
		`max age up to ${apiTokenPolicy.maxMaxLifetimeSeconds}). ` +
		'Single-task agents should use lifetime: "short".'
	)
}

/**
 * Resolve a required lifetime choice. Aliases expand to idle/max seconds;
 * the label is not kept. Rejects missing, mixed, or over-limit values.
 */
export function resolveApiTokenLifetime(input: {
	lifetime?: string | null
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
	missingError?: string
}): ResolvedApiTokenLifetime {
	const missingError = input.missingError ?? apiTokenLifetimeMissingError('api')
	const aliasRaw =
		typeof input.lifetime === 'string' ? input.lifetime.trim() : ''
	const hasAlias = aliasRaw.length > 0
	const hasIdle = input.idleTtlSeconds !== undefined
	const hasMax = input.maxLifetimeSeconds !== undefined

	if (!hasAlias && !hasIdle && !hasMax) {
		throw new McpCallerError(missingError)
	}
	if (hasAlias && (hasIdle || hasMax)) {
		throw new McpCallerError(
			'Pass lifetime: "short"|"long", or both idle_ttl_seconds and max_lifetime_seconds, not both forms.',
		)
	}
	if (hasAlias) {
		if (!Object.hasOwn(apiTokenLifetimeAliases, aliasRaw)) {
			throw new McpCallerError(
				`lifetime must be "short" or "long" (got ${JSON.stringify(aliasRaw)}).`,
			)
		}
		const alias = aliasRaw as ApiTokenLifetimeAlias
		const resolved = apiTokenLifetimeAliases[alias]
		return {
			idleTtlSeconds: resolved.idleTtlSeconds,
			maxLifetimeSeconds: resolved.maxLifetimeSeconds,
			cliFlags: `--lifetime ${alias}`,
		}
	}
	if (!hasIdle || !hasMax) {
		throw new McpCallerError(
			'When not using lifetime: "short"|"long", both idle_ttl_seconds and max_lifetime_seconds are required.',
		)
	}
	const idleTtlSeconds = readRequiredInteger({
		value: input.idleTtlSeconds!,
		min: apiTokenPolicy.minIdleTtlSeconds,
		max: apiTokenPolicy.maxIdleTtlSeconds,
		field: 'idle_ttl_seconds',
	})
	const maxLifetimeSeconds = readRequiredInteger({
		value: input.maxLifetimeSeconds!,
		min: idleTtlSeconds,
		max: apiTokenPolicy.maxMaxLifetimeSeconds,
		field: 'max_lifetime_seconds',
	})
	return {
		idleTtlSeconds,
		maxLifetimeSeconds,
		cliFlags: `--idle-ttl-seconds ${idleTtlSeconds} --max-lifetime-seconds ${maxLifetimeSeconds}`,
	}
}

const apiTokenCreatedVia = [
	'api',
	'mcp-api',
	'cli-bootstrap',
	'cli-login',
	'agent-registration',
	'oidc-exchange',
	'mobile-widget',
] as const
export type ApiTokenCreatedVia = (typeof apiTokenCreatedVia)[number]

/** How the token picks an org on each request. */
const apiTokenOrgBindings = ['org', 'user'] as const
export type ApiTokenOrgBinding = (typeof apiTokenOrgBindings)[number]

const apiTokenRowSchema = object({
	id: string(),
	user_id: string(),
	org_id: string(),
	name: string(),
	token_hash: string(),
	scopes_json: string(),
	idle_ttl_seconds: number(),
	expires_at: string(),
	max_expires_at: string(),
	created_via: string(),
	created_at: string(),
	updated_at: string(),
	last_used_at: nullable(string()),
	rotated_at: nullable(string()),
	revoked_at: nullable(string()),
	profile_id: nullable(string()),
})

type ApiTokenRow = InferOutput<typeof apiTokenRowSchema>

export type ApiTokenRecord = Omit<ApiTokenRow, 'scopes_json'> & {
	scopes: Array<ApiTokenScope>
	/**
	 * `org`: fixed to `org_id` (legacy / explicit). `user`: person-owned; each
	 * request picks an org via `?org=` (default personal).
	 * Permanent: org-bound and legacy-scoped tokens stay valid until they expire or are revoked.
	 */
	org_binding: ApiTokenOrgBinding
}

export type ApiTokenStatus = 'active' | 'expired' | 'revoked'

/** Public token metadata. Never includes the plaintext or its hash. */
export type ApiTokenView = {
	id: string
	name: string
	org_id: string
	org_binding: ApiTokenOrgBinding
	scopes: Array<ApiTokenScope>
	status: ApiTokenStatus
	idle_ttl_seconds: number
	expires_at: string
	max_expires_at: string
	created_via: string
	created_at: string
	last_used_at: string | null
	rotated_at: string | null
	revoked_at: string | null
	/** Profile (ADR 0092) this token acts as; null is the live mirror. */
	profile_id: string | null
}

export type ApiTokenSecretView = ApiTokenView & {
	/** Shown once. Store it; Kody keeps only a hash. */
	token: string
	token_type: 'Bearer'
}

function readOrgBinding(value: unknown): ApiTokenOrgBinding {
	if (value === 'user') return 'user'
	return 'org'
}

function mapRow(row: Record<string, unknown>): ApiTokenRecord {
	// org_id is required. A missing value must not be coerced to user_id.
	if (typeof row.org_id !== 'string' || !row.org_id.trim()) {
		throw new Error('Invalid API token record: org_id is required')
	}
	const parsed = parseSafe(apiTokenRowSchema, {
		...row,
		profile_id: typeof row.profile_id === 'string' ? row.profile_id : null,
	})
	if (!parsed.success) {
		const message = parsed.issues.map((issue) => issue.message).join(', ')
		throw new Error(`Invalid API token record: ${message}`)
	}
	const { scopes_json, ...rest } = parsed.value
	return {
		...rest,
		org_binding: readOrgBinding(row.org_binding),
		scopes: readStoredApiTokenScopes(scopes_json),
	}
}

export function getApiTokenStatus(
	record: ApiTokenRecord,
	now: Date = new Date(),
): ApiTokenStatus {
	if (record.revoked_at) return 'revoked'
	return Date.parse(record.expires_at) > now.getTime() ? 'active' : 'expired'
}

export function toApiTokenView(
	record: ApiTokenRecord,
	now: Date = new Date(),
): ApiTokenView {
	return {
		id: record.id,
		name: record.name,
		org_id: record.org_id,
		org_binding: record.org_binding,
		scopes: record.scopes,
		status: getApiTokenStatus(record, now),
		idle_ttl_seconds: record.idle_ttl_seconds,
		expires_at: record.expires_at,
		max_expires_at: record.max_expires_at,
		created_via: record.created_via,
		created_at: record.created_at,
		last_used_at: record.last_used_at,
		rotated_at: record.rotated_at,
		revoked_at: record.revoked_at,
		profile_id: record.profile_id ?? null,
	}
}

function addSeconds(date: Date, seconds: number) {
	return new Date(date.getTime() + seconds * 1000)
}

function slidingExpiry(input: {
	now: Date
	idleTtlSeconds: number
	maxExpiresAt: string
}) {
	const idleExpiry = addSeconds(input.now, input.idleTtlSeconds).getTime()
	return new Date(
		Math.min(idleExpiry, Date.parse(input.maxExpiresAt)),
	).toISOString()
}

function readRequiredInteger(input: {
	value: number
	min: number
	max: number
	field: string
}) {
	if (
		!Number.isInteger(input.value) ||
		input.value < input.min ||
		input.value > input.max
	) {
		throw new McpCallerError(
			`${input.field} must be an integer between ${input.min} and ${input.max}.`,
		)
	}
	return input.value
}

function readTokenName(name: string) {
	const trimmed = name.trim()
	if (!trimmed) throw new McpCallerError('Token name is required.')
	if (trimmed.length > apiTokenPolicy.maxNameLength) {
		throw new McpCallerError(
			`Token name must be at most ${apiTokenPolicy.maxNameLength} characters.`,
		)
	}
	return trimmed
}

async function hashSecret(secret: string) {
	return sha256Hex(secret)
}

async function pruneInactiveApiTokens(input: {
	db: D1Database
	userId: string
	now: Date
}) {
	const cutoff = addSeconds(
		input.now,
		-apiTokenPolicy.inactiveRetentionSeconds,
	).toISOString()
	await input.db
		.prepare(
			`DELETE FROM api_tokens
			WHERE user_id = ?
				AND (revoked_at < ? OR expires_at < ?)${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, cutoff, cutoff)
		.run()
}

type ApiTokenPool = 'person' | 'profile'

function apiTokenPoolCap(pool: ApiTokenPool) {
	return pool === 'profile'
		? apiTokenPolicy.maxActiveProfileTokensPerUser
		: apiTokenPolicy.maxActiveTokensPerUser
}

async function countActiveApiTokens(input: {
	db: D1Database
	userId: string
	now: Date
	pool: ApiTokenPool
}) {
	const row = await input.db
		.prepare(
			`SELECT COUNT(*) AS count
			FROM api_tokens
			WHERE ${activeTokenSql(input.pool)}${andLiveDeletedAtSql()}`,
		)
		.bind(
			...activeTokenBindings(input.pool, input.userId, input.now.toISOString()),
		)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

export class PersonalApiTokenCapError extends McpCallerError {
	constructor() {
		super(
			`This account has reached the ${apiTokenPolicy.maxActiveTokensPerUser} active API token cap. Not enough tokens idle for more than 24 hours can be reclaimed. Revoke an old token in Account > API tokens or with kody api tokenRevoke --params '{"token_id":"<id>"}', then retry.`,
		)
	}
}

const lastTokenActivitySql =
	'MAX(COALESCE(last_used_at, created_at), COALESCE(rotated_at, created_at))'

const profileTokenStatusSql = `(
		WITH RECURSIVE chain(id, parent_profile_id, expires_at) AS (
			SELECT id, parent_profile_id, expires_at FROM profiles
			WHERE id = api_tokens.profile_id AND org_id = api_tokens.org_id AND revoked_at IS NULL
			UNION
			SELECT p.id, p.parent_profile_id, p.expires_at
			FROM profiles p JOIN chain ON p.id = chain.parent_profile_id
			WHERE p.org_id = api_tokens.org_id AND p.revoked_at IS NULL
		)
		SELECT CASE
			WHEN NOT EXISTS (SELECT 1 FROM chain WHERE parent_profile_id IS NULL) THEN 'revoked'
			WHEN EXISTS (SELECT 1 FROM chain WHERE expires_at <= ?) THEN 'expired'
			ELSE 'active'
		END
	)`

function activeTokenSql(pool: ApiTokenPool) {
	const active = 'user_id = ? AND revoked_at IS NULL AND expires_at > ?'
	if (pool === 'person') return `${active} AND profile_id IS NULL`
	return `${active} AND profile_id IS NOT NULL AND ${profileTokenStatusSql} = 'active'`
}

function activeTokenBindings(pool: ApiTokenPool, userId: string, now: string) {
	return pool === 'profile' ? [userId, now, now] : [userId, now]
}

async function mintByReclaimingIdleTokens(input: {
	db: D1Database
	auditDb?: D1Database
	userId: string
	pool: ApiTokenPool
	now: Date
	newTokenId: string
	excludeTokenId?: string
	persist: (
		reclaim: {
			ids: Array<string>
			cutoff: string
		},
		statements: Array<D1PreparedStatement>,
	) => Promise<boolean>
}) {
	const { db, userId, now, pool } = input
	const nowIso = now.toISOString()
	const cutoff = addSeconds(
		now,
		-apiTokenPolicy.reclaimIdleSeconds,
	).toISOString()
	const cap = apiTokenPoolCap(pool)
	const needed = (await countActiveApiTokens(input)) - cap + 1
	if (needed <= 0) return 'unavailable'
	const { results: victims } = await db
		.prepare(
			`SELECT id, org_id FROM api_tokens
			WHERE ${activeTokenSql(pool)}
				AND ${lastTokenActivitySql} < ? AND id <> ?${andLiveDeletedAtSql()}
			ORDER BY ${lastTokenActivitySql}, id
			LIMIT ?`,
		)
		.bind(
			...activeTokenBindings(pool, userId, nowIso),
			cutoff,
			input.excludeTokenId ?? '',
			needed,
		)
		.all<{ id: string; org_id: string }>()
	if (victims.length !== needed) return 'unavailable'
	if (!input.auditDb) throw new Error('Missing AUDIT_DB for API token reclaim.')
	const writer = {
		appDb: db,
		db: input.auditDb,
		actorUserId: null,
		actorUsername: null,
		credentialKind: null,
		credentialId: null,
	}
	const auditPlans = victims.map((victim) =>
		planOrgAuditOutbox(writer, {
			orgId: victim.org_id,
			action: 'token.api_token.reclaimed',
			resourceType: 'api_token',
			resourceId: victim.id,
			targetUserId: userId,
			details: {
				reason:
					pool === 'person'
						? 'personal_token_cap_idle'
						: 'profile_token_cap_idle',
				revoker: 'platform',
				cap,
			},
		}),
	)
	const inserted = await input.persist(
		{ ids: victims.map(({ id }) => id), cutoff },
		victims.flatMap((victim, index) => [
			db
				.prepare(
					`UPDATE api_tokens SET revoked_at = ?, updated_at = ?
				 WHERE id = ?${andLiveDeletedAtSql()}
				   AND EXISTS (SELECT 1 FROM api_tokens WHERE id = ?${andLiveDeletedAtSql()})`,
				)
				.bind(nowIso, nowIso, victim.id, input.newTokenId),
			orgAuditOutboxInsertStatement(db, auditPlans[index]!, {
				onlyIfChanged: true,
			}),
		]),
	)
	if (!inserted) return 'retry'
	for (const plan of auditPlans) {
		await commitOrgAuditOutbox(writer, plan)
	}
	return 'minted'
}

/**
 * The token doing the minting, when a token mints a token. A child token can
 * never hold scopes the parent lacks or outlive the parent's absolute expiry.
 * A profile-bound parent can only mint tokens for the same profile.
 */
export type ApiTokenMintParent = {
	scopes: ReadonlyArray<ApiTokenScope>
	maxExpiresAt: string
	/** Profile the parent acts as; a child must stay on a profile too. */
	profileId?: string | null
}

export async function mintApiToken(input: {
	db: D1Database
	bootstrapCodeId?: string
	auditDb?: D1Database
	userId: string
	/**
	 * Org this token is bound to when `orgBinding` is `org`. Defaults to the
	 * caller's personal org (`userId`). Ignored for auth when `orgBinding` is
	 * `user` (still stored as the personal org for NOT NULL / display).
	 */
	orgId?: string
	/**
	 * `org` (default): fixed org from `orgId`. `user`: person-owned; each
	 * request selects an org via `?org=` (default personal).
	 */
	orgBinding?: ApiTokenOrgBinding
	name: string
	scopes: ReadonlyArray<unknown>
	idleTtlSeconds: number
	maxLifetimeSeconds: number
	createdVia: ApiTokenCreatedVia
	parent?: ApiTokenMintParent
	/**
	 * Profile (ADR 0092) the token acts as. The caller has already checked the
	 * minter may act for it (`resolveProfileTokenTarget`).
	 */
	profileId?: string | null
	/** Earliest expiry across the profile chain; the token never outlives it. */
	profileMaxExpiresAt?: string | null
	/** Never reclaimed when the active-token pool is full. */
	excludeTokenId?: string
	now?: Date
}): Promise<ApiTokenSecretView> {
	const now = input.now ?? new Date()
	const name = readTokenName(input.name)
	const orgBinding: ApiTokenOrgBinding =
		input.orgBinding === 'user' ? 'user' : 'org'
	const orgId =
		orgBinding === 'user'
			? await loadPersonalOrgIdForPerson(
					input.db,
					personIdFromStored(input.userId),
				)
			: input.orgId?.trim() || input.userId
	let scopes: Array<ApiTokenScope>
	try {
		scopes = normalizeApiTokenScopes(input.scopes)
	} catch (error) {
		throw new McpCallerError(
			error instanceof Error ? error.message : String(error),
		)
	}
	if (scopes.length === 0) {
		throw new McpCallerError('At least one scope is required.')
	}
	const parent = input.parent
	if (parent) {
		const missing = scopes.filter(
			(scope) => !apiTokenScopeIncludes(parent.scopes, scope),
		)
		if (missing.length > 0) {
			throw new McpCallerError(
				`A token cannot grant scopes it does not hold: ${missing.join(', ')}.`,
			)
		}
	}
	const profileId = input.profileId?.trim() || null
	if (parent?.profileId && !profileId) {
		throw new McpCallerError(
			'A profile-bound token can only mint tokens for itself or its sub-profiles.',
		)
	}
	if (profileId && orgBinding !== 'org') {
		throw new McpCallerError(
			'A profile token is bound to the profile\'s org; org_binding must be "org".',
		)
	}
	const idleTtlSeconds = readRequiredInteger({
		value: input.idleTtlSeconds,
		min: apiTokenPolicy.minIdleTtlSeconds,
		max: apiTokenPolicy.maxIdleTtlSeconds,
		field: 'idle_ttl_seconds',
	})
	const maxLifetimeSeconds = readRequiredInteger({
		value: input.maxLifetimeSeconds,
		min: idleTtlSeconds,
		max: apiTokenPolicy.maxMaxLifetimeSeconds,
		field: 'max_lifetime_seconds',
	})
	let maxExpiresAtMs = addSeconds(now, maxLifetimeSeconds).getTime()
	if (parent) {
		maxExpiresAtMs = Math.min(maxExpiresAtMs, Date.parse(parent.maxExpiresAt))
	}
	if (profileId && input.profileMaxExpiresAt) {
		maxExpiresAtMs = Math.min(
			maxExpiresAtMs,
			Date.parse(input.profileMaxExpiresAt),
		)
	}
	if (maxExpiresAtMs <= now.getTime()) {
		throw new McpCallerError(
			'The resulting API token would already be expired (absolute max expiry is not in the future).',
		)
	}
	const maxExpiresAt = new Date(maxExpiresAtMs).toISOString()

	await pruneInactiveApiTokens({ db: input.db, userId: input.userId, now })
	const pool: ApiTokenPool = profileId ? 'profile' : 'person'
	const tokenId = generateApiTokenId()
	const secret = generateApiTokenSecret()
	const nowIso = now.toISOString()
	const bootstrapAvailableSql =
		'SELECT 1 FROM cli_credential_bootstrap_codes WHERE id = ? AND consumed_at IS NULL AND expires_at > ?'
	const record: ApiTokenRecord = {
		id: tokenId,
		user_id: input.userId,
		org_id: orgId,
		org_binding: orgBinding,
		name,
		token_hash: await hashSecret(secret),
		scopes,
		idle_ttl_seconds: idleTtlSeconds,
		expires_at: slidingExpiry({ now, idleTtlSeconds, maxExpiresAt }),
		max_expires_at: maxExpiresAt,
		created_via: input.createdVia,
		created_at: nowIso,
		updated_at: nowIso,
		last_used_at: null,
		rotated_at: null,
		revoked_at: null,
		profile_id: profileId,
	}
	const insert = (reclaim?: { ids: Array<string>; cutoff: string }) =>
		input.db
			.prepare(
				`INSERT INTO api_tokens (
				id,
				user_id,
				org_id,
				org_binding,
				name,
				token_hash,
				scopes_json,
				idle_ttl_seconds,
				expires_at,
				max_expires_at,
				created_via,
				created_at,
				updated_at,
				profile_id
			) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE (SELECT COUNT(*) FROM api_tokens WHERE ${activeTokenSql(pool)}${andLiveDeletedAtSql()}) ${reclaim ? '= ?' : '< ?'}
			${
				reclaim
					? `AND (SELECT COUNT(*) FROM api_tokens WHERE ${activeTokenSql(pool)}${andLiveDeletedAtSql()}
						AND id IN (SELECT value FROM json_each(?)) AND ${lastTokenActivitySql} < ?) = ?`
					: ''
			}
			${input.bootstrapCodeId ? `AND EXISTS (${bootstrapAvailableSql})` : ''}`,
			)
			.bind(
				record.id,
				record.user_id,
				record.org_id,
				record.org_binding,
				record.name,
				record.token_hash,
				JSON.stringify(record.scopes),
				record.idle_ttl_seconds,
				record.expires_at,
				record.max_expires_at,
				record.created_via,
				record.created_at,
				record.updated_at,
				record.profile_id,
				...activeTokenBindings(pool, input.userId, nowIso),
				apiTokenPoolCap(pool) + (reclaim ? reclaim.ids.length - 1 : 0),
				...(reclaim
					? [
							...activeTokenBindings(pool, input.userId, nowIso),
							JSON.stringify(reclaim.ids),
							reclaim.cutoff,
							reclaim.ids.length,
						]
					: []),
				...(input.bootstrapCodeId ? [input.bootstrapCodeId, nowIso] : []),
			)
	const persist = async (
		reclaim?: { ids: Array<string>; cutoff: string },
		statements: Array<D1PreparedStatement> = [],
	) => {
		const mint = insert(reclaim)
		if (!input.bootstrapCodeId && !reclaim)
			return Boolean((await mint.run()).meta.changes)
		const [inserted] = await input.db.batch([
			mint,
			...(input.bootstrapCodeId
				? [
						input.db
							.prepare(
								`UPDATE cli_credential_bootstrap_codes SET consumed_at = ?
					 WHERE id = ? AND changes() = 1`,
							)
							.bind(nowIso, input.bootstrapCodeId),
					]
				: []),
			...statements,
		])
		return Boolean(inserted?.meta.changes)
	}
	let inserted = await persist()
	for (let attempts = 0; !inserted && attempts < 2; attempts++) {
		const result = await mintByReclaimingIdleTokens({
			...input,
			now,
			pool,
			newTokenId: tokenId,
			persist,
		})
		inserted = result === 'minted' || (await persist())
		if (result === 'unavailable') break
	}
	if (!inserted) {
		if (
			input.bootstrapCodeId &&
			!(await input.db
				.prepare(bootstrapAvailableSql)
				.bind(input.bootstrapCodeId, nowIso)
				.first())
		) {
			throw new McpCallerError('CLI bootstrap code was already redeemed.')
		}
		if (pool === 'person') throw new PersonalApiTokenCapError()
		throw new McpCallerError(
			`This account has reached the ${apiTokenPoolCap(pool)} active profile token cap. Not enough tokens idle for more than 24 hours can be reclaimed. Revoke an old profile token before minting another.`,
		)
	}
	return {
		...toApiTokenView(record, now),
		token: formatApiToken({ tokenId, secret }),
		token_type: 'Bearer',
	}
}

export async function getApiTokenRecord(input: {
	db: D1Database
	userId: string
	tokenId: string
}) {
	const row = await input.db
		.prepare(
			`SELECT * FROM api_tokens WHERE id = ? AND user_id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(input.tokenId, input.userId)
		.first<Record<string, unknown>>()
	return row ? mapRow(row) : null
}

export async function listApiTokens(input: {
	db: D1Database
	userId: string
	includeInactive?: boolean
	now?: Date
}) {
	const now = input.now ?? new Date()
	const rows = await input.db
		.prepare(
			`SELECT *, CASE WHEN profile_id IS NOT NULL THEN ${profileTokenStatusSql} END AS profile_status
			FROM api_tokens
			WHERE user_id = ?${andLiveDeletedAtSql()}
			ORDER BY created_at DESC, id ASC`,
		)
		.bind(now.toISOString(), input.userId)
		.all<Record<string, unknown>>()
	return (rows.results ?? [])
		.map((row) => {
			const view = toApiTokenView(mapRow(row), now)
			const profileStatus = row['profile_status']
			if (
				view.status === 'active' &&
				(profileStatus === 'revoked' || profileStatus === 'expired')
			)
				view.status = profileStatus
			return view
		})
		.filter((view) => input.includeInactive || view.status === 'active')
}

export async function revokeApiToken(input: {
	db: D1Database
	userId: string
	tokenId: string
	now?: Date
	audit?: OrgAuditWriter
	reason?: 'explicit_token_id' | 'explicit_current_token'
}) {
	const nowIso = (input.now ?? new Date()).toISOString()
	const statement = input.db
		.prepare(
			`UPDATE api_tokens
			SET revoked_at = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND revoked_at IS NULL${andLiveDeletedAtSql()}`,
		)
		.bind(nowIso, nowIso, input.tokenId, input.userId)
	if (input.audit) {
		const record = await getApiTokenRecord(input)
		if (!record || record.revoked_at) return false
		const { changed } = await runAppDbBatchWithOrgAudit({
			appDb: input.db,
			audit: input.audit,
			statements: [statement],
			onlyIfChanged: true,
			event: {
				orgId: record.org_id,
				action: 'token.api_token.revoked',
				resourceType: 'api_token',
				resourceId: record.id,
				targetUserId: record.user_id,
				details: { reason: input.reason ?? 'explicit_token_id' },
			},
		})
		return changed
	}
	const result = await statement.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Replace the secret of an active token. The previous plaintext stops
 * working immediately; scopes and the absolute expiry are unchanged.
 */
export async function rotateApiToken(input: {
	db: D1Database
	userId: string
	tokenId: string
	now?: Date
}): Promise<ApiTokenSecretView | null> {
	const now = input.now ?? new Date()
	const record = await getApiTokenRecord(input)
	if (!record || getApiTokenStatus(record, now) !== 'active') return null
	const secret = generateApiTokenSecret()
	const nowIso = now.toISOString()
	const rotated: ApiTokenRecord = {
		...record,
		token_hash: await hashSecret(secret),
		expires_at: slidingExpiry({
			now,
			idleTtlSeconds: record.idle_ttl_seconds,
			maxExpiresAt: record.max_expires_at,
		}),
		rotated_at: nowIso,
		updated_at: nowIso,
	}
	const result = await input.db
		.prepare(
			`UPDATE api_tokens
			SET token_hash = ?, expires_at = ?, rotated_at = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND token_hash = ? AND revoked_at IS NULL${andLiveDeletedAtSql()}`,
		)
		.bind(
			rotated.token_hash,
			rotated.expires_at,
			rotated.rotated_at,
			rotated.updated_at,
			record.id,
			record.user_id,
			record.token_hash,
		)
		.run()
	if ((result.meta.changes ?? 0) === 0) return null
	return {
		...toApiTokenView(rotated, now),
		token: formatApiToken({ tokenId: record.id, secret }),
		token_type: 'Bearer',
	}
}

export type ApiTokenAuthenticationFailure =
	| 'malformed'
	| 'unknown'
	| 'revoked'
	| 'expired'

export type ApiTokenAuthentication =
	| { ok: true; record: ApiTokenRecord }
	| {
			ok: false
			reason: ApiTokenAuthenticationFailure
			/** Present when the token id resolved to a stored row. */
			record?: ApiTokenRecord
	  }

export async function authenticateApiToken(input: {
	db: D1Database
	token: string
	now?: Date
}): Promise<ApiTokenAuthentication> {
	const parsed = parseApiToken(input.token)
	if (!parsed) return { ok: false, reason: 'malformed' }
	const row = await input.db
		.prepare(
			`SELECT * FROM api_tokens WHERE id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(parsed.tokenId)
		.first<Record<string, unknown>>()
	if (!row) return { ok: false, reason: 'unknown' }
	const record = mapRow(row)
	const hashMatches = await timingSafeEqualString(
		await hashSecret(parsed.secret),
		record.token_hash,
	)
	// Wrong secret must not expose the owner record: CapabilityProxy observe-only
	// metering uses `record.user_id` as meteringUserId, and attributing a guess
	// to the owner corrupts their api_call error metrics.
	if (!hashMatches) return { ok: false, reason: 'unknown' }
	const status = getApiTokenStatus(record, input.now)
	switch (status) {
		case 'active':
			return { ok: true, record }
		case 'revoked':
			return { ok: false, reason: 'revoked', record }
		case 'expired':
			return { ok: false, reason: 'expired', record }
		default: {
			const exhaustive: never = status
			throw new Error(`Unexpected API token status: ${String(exhaustive)}`)
		}
	}
}

/**
 * The token as it stands after a successful request at `now`: `expires_at`
 * slid forward by the idle TTL, capped at the absolute expiry. After the first
 * use, returns `null` when the extension is smaller than the debounce window, so hot tokens do
 * not write D1 on every call. The window is at most a quarter of the idle
 * TTL, so a token in use always keeps at least three quarters of it.
 */
export function slideApiTokenExpiry(
	record: ApiTokenRecord,
	now: Date = new Date(),
): ApiTokenRecord | null {
	const expiresAt = slidingExpiry({
		now,
		idleTtlSeconds: record.idle_ttl_seconds,
		maxExpiresAt: record.max_expires_at,
	})
	const debounceMs =
		Math.min(apiTokenPolicy.touchDebounceSeconds, record.idle_ttl_seconds / 4) *
		1000
	if (
		record.last_used_at !== null &&
		now.getTime() - Date.parse(record.last_used_at) < debounceMs &&
		Date.parse(expiresAt) - Date.parse(record.expires_at) < debounceMs
	) {
		return null
	}
	return { ...record, expires_at: expiresAt, last_used_at: now.toISOString() }
}

/** Persist a record returned by `slideApiTokenExpiry`. */
export async function touchApiToken(input: {
	db: D1Database
	record: ApiTokenRecord
	now?: Date
}) {
	const usedAt = input.record.last_used_at ?? new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE api_tokens
			SET expires_at = ?, last_used_at = ?
			WHERE id = ? AND token_hash = ? AND revoked_at IS NULL
				AND expires_at > COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
				AND (last_used_at IS NULL OR last_used_at < ?)${andLiveDeletedAtSql()}`,
		)
		.bind(
			input.record.expires_at,
			usedAt,
			input.record.id,
			input.record.token_hash,
			input.now?.toISOString() ?? null,
			usedAt,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function recordApiTokenUse(input: {
	db: D1Database
	/**
	 * The database for a write the caller does not wait for, when `db` is one
	 * made for the request's checks. A write the caller waits for, and the
	 * read after it, always use `db`.
	 */
	deferredDb?: D1Database
	record: ApiTokenRecord
	waitUntil?: (promise: Promise<unknown>) => void
	deferredErrorLabel: string
}): Promise<ApiTokenRecord | null> {
	const { db, record } = input
	const now = new Date()
	const slid = slideApiTokenExpiry(record, now)
	if (!slid) return record
	const activityAt = Math.max(
		Date.parse(record.last_used_at ?? record.created_at),
		Date.parse(record.rotated_at ?? record.created_at),
	)
	// Only activity already recorded inside the protection window can defer.
	const defers =
		activityAt > now.getTime() - apiTokenPolicy.reclaimIdleSeconds * 1000
	const touch = touchApiToken({
		db: defers ? (input.deferredDb ?? db) : db,
		record: slid,
	})
	if (defers) {
		const deferred = touch.catch((error: unknown) =>
			reportHandledError(input.deferredErrorLabel, error),
		)
		if (input.waitUntil) input.waitUntil(deferred)
		else void deferred
		return slid
	}
	if (await touch) return slid
	const current = await getApiTokenRecord({
		db,
		userId: record.user_id,
		tokenId: record.id,
	})
	if (
		current?.token_hash === record.token_hash &&
		getApiTokenStatus(current) === 'active' &&
		current.last_used_at !== null &&
		current.last_used_at >= now.toISOString()
	) {
		return current
	}
	return null
}

/** When a token was issued, for password-change lockout. */
export function getApiTokenIssuedAtMs(record: ApiTokenRecord) {
	return Date.parse(record.rotated_at ?? record.created_at)
}

export function apiTokenIdleTtlDescription() {
	return (
		`Tokens require an explicit lifetime: lifetime "short" ` +
		`(${apiTokenLifetimeAliases.short.idleTtlSeconds}s idle / ` +
		`${apiTokenLifetimeAliases.short.maxLifetimeSeconds}s max) or "long" ` +
		`(${apiTokenLifetimeAliases.long.idleTtlSeconds}s idle / ` +
		`${apiTokenLifetimeAliases.long.maxLifetimeSeconds}s max), or both ` +
		`idle_ttl_seconds (${apiTokenPolicy.minIdleTtlSeconds}-` +
		`${apiTokenPolicy.maxIdleTtlSeconds}) and max_lifetime_seconds ` +
		`(up to ${apiTokenPolicy.maxMaxLifetimeSeconds}). Each successful ` +
		`request slides expires_at forward, never past max_expires_at. ` +
		`At most ${apiTokenPolicy.maxActiveTokensPerUser} active tokens per ` +
		`account in each token pool. A mint at the cap may reclaim the least ` +
		`recently active tokens only after more than 24 hours of inactivity, ` +
		`never the caller's own token. If too few qualify, the mint is refused.`
	)
}
