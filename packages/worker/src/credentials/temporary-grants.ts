/**
 * Temporary grants: a host, package, or fill placement part an owner added to
 * a secret with an expiration (`credential_temporary_grants`). At expiry only
 * that item is removed, so later edits stay. Secret reads settle due grants
 * before they return a row, so an expired item stops working at `expires_at`
 * even when the scheduled sweep has not run. Triggers end a grant when a
 * later edit removes its item (migration 0553).
 */
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { bumpUsableCredentialsGeneration } from './credential-read-generation.ts'
import type { CredentialFillPlacement } from './fill-placement.ts'
import {
	type FillPlacementOptIn,
	optInFillPlacementParts,
} from './fill-placement-opt-ins.ts'

const temporaryGrantDimensions = ['placement', 'host', 'package'] as const

export type TemporaryGrantDimension = (typeof temporaryGrantDimensions)[number]

const temporaryGrantPlacementParts = [
	'headers',
	'query',
	'path',
	'body',
] as const

export type TemporaryGrantPlacementPart =
	(typeof temporaryGrantPlacementParts)[number]

export type TemporaryGrant = {
	dimension: TemporaryGrantDimension
	value: string
	expiresAt: string
}

/** The expiration a person chose for the items a change adds. */
export type TemporaryChange = {
	expiresAt: string
}

const maxTemporaryGrantMs = 366 * 24 * 60 * 60 * 1000

/** Where each kind of credential keeps the lists a grant can expire from. */
const grantTables = {
	secret: {
		table: 'secret_entries',
		host: 'allowed_hosts',
		package: 'allowed_packages',
		hasPlacementOrigin: true,
	},
	integration: {
		table: 'user_integrations',
		host: 'required_hosts_json',
		package: 'allowed_packages_json',
		hasPlacementOrigin: false,
	},
} as const

export type TemporaryGrantCredentialKind = keyof typeof grantTables

const dbNowSql = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

/** A live grant that is due. Compared on the database clock, like the triggers. */
export function temporaryGrantDueSql(credentialIdSql: string) {
	return `EXISTS (
		SELECT 1 FROM credential_temporary_grants
		WHERE credential_id = ${credentialIdSql} AND ended_at IS NULL
			AND expires_at <= ${dbNowSql}
	)`
}

/**
 * Parses the expiration a person sent. Empty means the change stays until
 * someone removes it, which is the default.
 */
export function parseTemporaryExpiresAt(
	value: string | null | undefined,
	now = Date.now(),
): string | null {
	const text = value?.trim()
	if (!text) return null
	const time = Date.parse(text)
	if (!Number.isFinite(time)) {
		throw new McpCallerError('The expiration is not a valid time.')
	}
	if (time <= now) {
		throw new McpCallerError('The expiration must be in the future.')
	}
	if (time - now > maxTemporaryGrantMs) {
		throw new McpCallerError('The expiration can be at most one year away.')
	}
	return new Date(time).toISOString()
}

/** Audit details for the items a change added with an expiration. */
export function temporaryAuditDetails(
	temporary: TemporaryChange | null | undefined,
	key: 'hosts' | 'packages',
	values: ReadonlyArray<string> | undefined,
) {
	if (!temporary || !values || values.length === 0) return {}
	return { temporary: { expiresAt: temporary.expiresAt, [key]: values } }
}

/** Entries of `after` that `before` did not hold. */
export function addedListItems(
	before: ReadonlyArray<string>,
	after: ReadonlyArray<string>,
) {
	const had = new Set(before)
	return [...new Set(after)].filter((item) => !had.has(item))
}

/** What a null placement allows, spelled out so its parts can expire. */
export const everyFillPlacementPart: CredentialFillPlacement = {
	headers: true,
	query: true,
	path: true,
	body: true,
}

/**
 * Placement parts a change newly allows. Query, path, and body count once the
 * stored placement lists them and the owner opted in. A null placement lists
 * every part.
 */
export function addedPlacementParts(input: {
	before: CredentialFillPlacement | null
	beforeOptIn: FillPlacementOptIn
	after: CredentialFillPlacement | null
	afterOptIn: FillPlacementOptIn
}): Array<TemporaryGrantPlacementPart> {
	const after = input.after ?? everyFillPlacementPart
	const added: Array<TemporaryGrantPlacementPart> = []
	if (
		after.headers !== undefined &&
		input.before !== null &&
		input.before.headers === undefined
	) {
		added.push('headers')
	}
	for (const part of optInFillPlacementParts) {
		const allowedBefore =
			(input.before === null || input.before[part] === true) &&
			input.beforeOptIn[part]
		const allowedAfter = after[part] === true && input.afterOptIn[part]
		if (allowedAfter && !allowedBefore) added.push(part)
	}
	return added
}

const liveGrantConflictSql = `ON CONFLICT (credential_id, dimension, value) WHERE ended_at IS NULL
	DO UPDATE SET expires_at = excluded.expires_at`

/**
 * Records placement parts as temporary. Runs before the placement write in
 * the same batch, so it sees the stored placement: a part someone else
 * already allowed gets no grant, and the grant keeps the placement and origin
 * from before the first temporary part still running.
 */
export function temporaryPlacementGrantStatement(input: {
	db: D1Database
	credentialId: string
	values: ReadonlyArray<TemporaryGrantPlacementPart>
	temporary: TemporaryChange
}) {
	noteTemporaryGrantExpiry(input.db, input.temporary.expiresAt)
	return input.db
		.prepare(
			`INSERT INTO credential_temporary_grants (
				id, credential_id, dimension, value, expires_at, created_at,
				previous_placement_json, previous_placement_origin
			)
			SELECT lower(hex(randomblob(16))), ?2, 'placement', item.value, ?3, ?4,
				CASE WHEN base.id IS NULL THEN cur.placement_json ELSE base.previous_placement_json END,
				CASE WHEN base.id IS NULL THEN cur.placement_origin ELSE base.previous_placement_origin END
			FROM json_each(?1) AS item
			JOIN (
				SELECT placement_json, placement_origin FROM secret_entries
				WHERE id = ?2 AND deleted_at IS NULL
				UNION ALL
				SELECT placement_json, NULL FROM user_integrations
				WHERE id = ?2 AND deleted_at IS NULL
			) AS cur
			LEFT JOIN (
				SELECT id, previous_placement_json, previous_placement_origin
				FROM credential_temporary_grants
				WHERE credential_id = ?2 AND dimension = 'placement'
					AND ended_at IS NULL AND expires_at > ${dbNowSql}
				ORDER BY created_at LIMIT 1
			) AS base ON 1
			WHERE NOT (
				(
					cur.placement_json IS NULL
					OR (
						json_valid(cur.placement_json)
						AND json_type(cur.placement_json, '$.' || item.value) IS NOT NULL
					)
				)
				AND (
					item.value = 'headers'
					OR EXISTS (
						SELECT 1 FROM credential_fill_placement_opt_ins o
						WHERE o.credential_id = ?2 AND CASE item.value
							WHEN 'query' THEN o.query WHEN 'path' THEN o.path ELSE o.body
						END = 1
					)
				)
			)
			${liveGrantConflictSql}`,
		)
		.bind(
			JSON.stringify([...new Set(input.values)]),
			input.credentialId,
			input.temporary.expiresAt,
			new Date().toISOString(),
		)
}

/**
 * Records the hosts or packages a list write adds as temporary, in the same
 * batch as that write. `before` runs first and grants only the values the
 * stored list does not hold yet, so an item someone else already added stays
 * permanent. `after` drops those grants again when the write matched no row.
 */
export function temporaryListGrantStatements(input: {
	db: D1Database
	kind?: TemporaryGrantCredentialKind
	credential: string | { bucketId: string; name: string }
	dimension: 'host' | 'package'
	values: ReadonlyArray<string>
	temporary: TemporaryChange
}) {
	noteTemporaryGrantExpiry(input.db, input.temporary.expiresAt)
	const kind = input.kind ?? 'secret'
	const { table } = grantTables[kind]
	const column = grantTables[kind][input.dimension]
	const { credential } = input
	const byName = typeof credential !== 'string'
	const id = byName
		? `(SELECT id FROM secret_entries WHERE bucket_id = ?2 AND name = ?6 AND deleted_at IS NULL)`
		: '?2'
	const stored = `SELECT s.value FROM ${table} e, json_each(
			CASE WHEN json_valid(e.${column}) THEN e.${column} ELSE '[]' END
		) AS s WHERE e.id = ${id} AND e.deleted_at IS NULL`
	const modes = kind === 'integration' && input.dimension === 'package'
	const binds = [
		JSON.stringify([...new Set(input.values)]),
		typeof credential === 'string' ? credential : credential.bucketId,
		input.dimension,
		input.temporary.expiresAt,
		new Date().toISOString(),
		...(typeof credential === 'string' ? [] : [credential.name]),
	]
	return {
		before: input.db
			.prepare(
				`INSERT INTO credential_temporary_grants (
					id, credential_id, dimension, value, expires_at, created_at,
					previous_usage_mode
				)
				SELECT lower(hex(randomblob(16))), c.id, ?3, item.value, ?4, ?5, ${
					// The first temporary package turns the list on, so later ones
					// carry "any" forward until the last of them expires.
					modes
						? `CASE WHEN c.usage_mode = 'any' OR EXISTS (
							SELECT 1 FROM credential_temporary_grants g
							WHERE g.credential_id = c.id AND g.dimension = 'package'
								AND g.ended_at IS NULL AND g.previous_usage_mode = 'any'
						) THEN 'any' ELSE c.usage_mode END`
						: 'NULL'
				}
				FROM json_each(?1) AS item
				JOIN ${table} c ON c.id = ${id} AND c.deleted_at IS NULL
				WHERE ${modes ? `c.usage_mode = 'any' OR ` : ''}item.value NOT IN (${stored})
				${liveGrantConflictSql}`,
			)
			.bind(...binds),
		after: input.db
			.prepare(
				`DELETE FROM credential_temporary_grants
				WHERE credential_id = ${id} AND dimension = ?3 AND ended_at IS NULL
					AND expires_at = ?4 AND created_at = ?5
					AND value IN (SELECT value FROM json_each(?1))
					AND value NOT IN (${stored})`,
			)
			.bind(...binds),
	}
}

export type TemporaryGrantStatements = ReturnType<
	typeof temporaryListGrantStatements
>

/** Live grants of the given secrets that have not expired, soonest first. */
export async function listTemporaryGrants(
	db: D1Database,
	credentialIds: ReadonlyArray<string>,
): Promise<Map<string, Array<TemporaryGrant>>> {
	const byCredential = new Map<string, Array<TemporaryGrant>>()
	for (const ids of chunkArray(
		[...new Set(credentialIds)],
		maxD1BoundParameters,
	)) {
		if (ids.length === 0) continue
		const { results } = await db
			.prepare(
				`SELECT credential_id, dimension, value, expires_at
				FROM credential_temporary_grants
				WHERE credential_id IN (${ids.map(() => '?').join(', ')})
					AND ended_at IS NULL AND expires_at > ${dbNowSql}
				ORDER BY expires_at, dimension, value`,
			)
			.bind(...ids)
			.all<{
				credential_id: string
				dimension: TemporaryGrantDimension
				value: string
				expires_at: string
			}>()
		for (const row of results ?? []) {
			const grants = byCredential.get(row.credential_id) ?? []
			grants.push({
				dimension: row.dimension,
				value: row.value,
				expiresAt: row.expires_at,
			})
			byCredential.set(row.credential_id, grants)
		}
	}
	return byCredential
}

/** The values of one kind with a live grant on the credential `id` names. */
export const liveGrantValuesSql = (
	id: string,
	dimension: TemporaryGrantDimension,
) =>
	`SELECT g.value FROM credential_temporary_grants g
	WHERE g.credential_id = ${id} AND g.dimension = '${dimension}' AND g.ended_at IS NULL`

/**
 * A stored host or package list as a copy carries it: without its temporary
 * items, so a copy never turns them permanent.
 */
export const withoutTemporaryListSql = (
	list: string,
	id: string,
	dimension: 'host' | 'package',
) =>
	`CASE WHEN json_valid(${list}) THEN (
		SELECT json_group_array(v.value) FROM json_each(${list}) v
		WHERE v.value NOT IN (${liveGrantValuesSql(id, dimension)})
	) ELSE ${list} END`

/**
 * A stored placement as a copy carries it: without its temporary parts. A
 * part stays when it is the only one left.
 */
export function withoutTemporaryPlacementSql(placement: string, id: string) {
	// A merge patch with a null member removes that part.
	const kept = `json_patch(${placement}, (
		SELECT json_group_object(g.value, NULL) FROM credential_temporary_grants g
		WHERE g.credential_id = ${id} AND g.dimension = 'placement' AND g.ended_at IS NULL
	))`
	return `CASE
		WHEN ${placement} IS NULL OR NOT json_valid(${placement}) OR ${kept} = '{}' THEN ${placement}
		ELSE ${kept} END`
}

/**
 * Refuses a placement that would hold temporary parts only, since their expiry
 * could leave no part. Returns the parts that expire once `adding` is saved.
 */
export async function assertPermanentPlacementPart(input: {
	db: D1Database
	credentialId: string
	placement: CredentialFillPlacement | null
	adding: ReadonlyArray<TemporaryGrantPlacementPart>
	/** The owner opt-ins once the change is saved. Read only when needed. */
	optIn: () => FillPlacementOptIn | Promise<FillPlacementOptIn>
}): Promise<Array<string>> {
	const { results } = await input.db
		.prepare(
			`SELECT value FROM credential_temporary_grants
			WHERE credential_id = ? AND dimension = 'placement' AND ended_at IS NULL`,
		)
		.bind(input.credentialId)
		.all<{ value: string }>()
	const expiring = new Set([
		...(results ?? []).map((row) => row.value),
		...input.adding,
	])
	if (expiring.size === 0) return []
	const placement = input.placement ?? everyFillPlacementPart
	const optIn = await input.optIn()
	// A part counts only when a fill may use it: query, path, and body also
	// need the owner opt-in.
	if (
		!temporaryGrantPlacementParts.some(
			(part) =>
				!expiring.has(part) &&
				(part === 'headers'
					? placement.headers !== undefined
					: placement[part] === true && optIn[part]),
		)
	) {
		throw new McpCallerError(
			'Keep at least one request part that does not expire. A temporary part is removed when it expires, and a credential needs one part left.',
		)
	}
	return [...expiring]
}

/**
 * Ends placement grants the saver did not know about, in the same batch as
 * their placement write. A grant that started after they read the credential
 * must not expire a part they are saving for good.
 */
export function endUnknownPlacementGrantsStatement(input: {
	db: D1Database
	credentialId: string
	known: ReadonlyArray<string>
	/** The parts this save keeps. A part it does not write keeps its grant. */
	parts?: ReadonlyArray<string>
	/** Ends nothing unless the stored placement is still this one. */
	onlyIfStored?: { table: string; placementJson: string | null }
}) {
	return input.db
		.prepare(
			`UPDATE credential_temporary_grants
			SET ended_at = ${dbNowSql}, end_reason = 'removed'
			WHERE credential_id = ?1 AND dimension = 'placement' AND ended_at IS NULL
				AND value NOT IN (SELECT value FROM json_each(?2))
				AND (?3 IS NULL OR value IN (SELECT value FROM json_each(?3)))${
					input.onlyIfStored
						? ` AND EXISTS (SELECT 1 FROM ${input.onlyIfStored.table}
					WHERE id = ?1 AND placement_json IS ?4)`
						: ''
				}`,
		)
		.bind(
			input.credentialId,
			JSON.stringify(input.known),
			input.parts ? JSON.stringify(input.parts) : null,
			...(input.onlyIfStored ? [input.onlyIfStored.placementJson] : []),
		)
}

type DueGrantRow = {
	id: string
	/** The org that owns the secret now; null when the secret is gone. */
	org_id: string | null
	is_integration: number
	credential_id: string
	dimension: TemporaryGrantDimension
	value: string
	expires_at: string
}

const dueGrantsOf = (ids: string) =>
	`SELECT credential_id FROM credential_temporary_grants
	WHERE ended_at IS NULL AND id IN (SELECT value FROM json_each(${ids}))`

function removeListItemsStatement(input: {
	db: D1Database
	kind: TemporaryGrantCredentialKind
	dimension: 'host' | 'package'
	grantIds: string
	at: string
}) {
	const { table } = grantTables[input.kind]
	const column = grantTables[input.kind][input.dimension]
	const dueGrant = `SELECT value FROM credential_temporary_grants
		WHERE credential_id = ${table}.id AND dimension = ?2
			AND ended_at IS NULL AND id IN (SELECT value FROM json_each(?1))`
	// A connected account whose package list the grant turned on goes back
	// to any package once the expiry leaves the list empty.
	const usageMode =
		input.kind === 'integration' && input.dimension === 'package'
			? `usage_mode = CASE
				WHEN EXISTS (${dueGrant} AND previous_usage_mode = 'any')
					AND NOT EXISTS (
						SELECT 1 FROM json_each(
							CASE WHEN json_valid(${table}.${column}) THEN ${table}.${column} ELSE '[]' END
						) AS stored
						WHERE stored.value NOT IN (${dueGrant})
					)
				THEN 'any' ELSE usage_mode END, `
			: ''
	return input.db
		.prepare(
			`UPDATE ${table} SET ${usageMode}${column} = (
				SELECT json_group_array(stored.value) FROM json_each(
					CASE WHEN json_valid(${table}.${column}) THEN ${table}.${column} ELSE '[]' END
				) AS stored
				WHERE stored.value NOT IN (
					SELECT value FROM credential_temporary_grants
					WHERE credential_id = ${table}.id AND dimension = ?2
						AND ended_at IS NULL AND id IN (SELECT value FROM json_each(?1))
				)
			), updated_at = ?3
			WHERE deleted_at IS NULL
				AND id IN (${dueGrantsOf('?1')} AND dimension = ?2)`,
		)
		.bind(input.grantIds, input.dimension, input.at)
}

/**
 * Removes one expired placement part. The part stays listed when the secret
 * stored it before the grant, or when it is the only part left; query, path,
 * and body then stop through the opt-in alone.
 */
function removePlacementPartStatement(input: {
	db: D1Database
	kind: TemporaryGrantCredentialKind
	part: TemporaryGrantPlacementPart
	grantIds: string
	at: string
}) {
	const path = `$.${input.part}`
	const { table, hasPlacementOrigin } = grantTables[input.kind]
	const grant = `FROM credential_temporary_grants
		WHERE credential_id = ${table}.id AND dimension = 'placement'
			AND value = ?2 AND ended_at IS NULL
			AND id IN (SELECT value FROM json_each(?1))`
	return input.db
		.prepare(
			`UPDATE ${table} SET
				placement_json = json_remove(placement_json, '${path}'),${
					hasPlacementOrigin
						? `
				placement_origin = CASE
					WHEN EXISTS (
						SELECT 1 ${grant}
							AND json_valid(previous_placement_json)
							AND json(previous_placement_json) = json_remove(${table}.placement_json, '${path}')
					)
					THEN (SELECT previous_placement_origin ${grant})
					ELSE placement_origin
				END,`
						: ''
				}
				updated_at = ?3
			WHERE deleted_at IS NULL
				AND json_valid(placement_json)
				AND json_type(placement_json, '${path}') IS NOT NULL
				AND json_remove(placement_json, '${path}') != '{}'
				AND EXISTS (
					SELECT 1 ${grant}
						AND (
							NOT json_valid(previous_placement_json)
							OR json_type(previous_placement_json, '${path}') IS NULL
						)
				)`,
		)
		.bind(input.grantIds, input.part, input.at)
}

function removeOptInPartStatements(input: {
	db: D1Database
	part: (typeof optInFillPlacementParts)[number]
	grantIds: string
	at: string
}) {
	return input.db
		.prepare(
			`UPDATE credential_fill_placement_opt_ins SET ${input.part} = 0, updated_at = ?3
			WHERE ${input.part} = 1 AND credential_id IN (
				${dueGrantsOf('?1')} AND dimension = 'placement' AND value = ?2
			)`,
		)
		.bind(input.grantIds, input.part, input.at)
}

/**
 * Removes every due temporary item from its secret, ends the grants, and
 * queues one audit event per secret, all in one batch. Safe to run twice and
 * to race: a grant is ended and audited once.
 */
async function settleDueGrants(
	db: D1Database,
	due: ReadonlyArray<DueGrantRow>,
) {
	if (due.length === 0) return 0
	const at = new Date().toISOString()
	const grantIds = JSON.stringify(due.map((grant) => grant.id))
	const dimensions = new Set(due.map((grant) => grant.dimension))
	const statements: Array<D1PreparedStatement> = []
	const kinds = (['secret', 'integration'] as const).filter((kind) =>
		due.some(
			(grant) => (grant.is_integration === 1) === (kind === 'integration'),
		),
	)
	for (const kind of kinds) {
		for (const dimension of ['host', 'package'] as const) {
			if (!dimensions.has(dimension)) continue
			statements.push(
				removeListItemsStatement({ db, kind, dimension, grantIds, at }),
			)
		}
	}
	if (dimensions.has('placement')) {
		const parts = new Set(
			due
				.filter((grant) => grant.dimension === 'placement')
				.map((grant) => grant.value),
		)
		for (const part of temporaryGrantPlacementParts) {
			if (!parts.has(part)) continue
			for (const kind of kinds) {
				statements.push(
					removePlacementPartStatement({ db, kind, part, grantIds, at }),
				)
			}
		}
		for (const part of optInFillPlacementParts) {
			if (!parts.has(part)) continue
			statements.push(removeOptInPartStatements({ db, part, grantIds, at }))
		}
		statements.push(
			db
				.prepare(
					`DELETE FROM credential_fill_placement_opt_ins
					WHERE query = 0 AND path = 0 AND body = 0 AND credential_id IN (
						${dueGrantsOf('?1')} AND dimension = 'placement'
					)`,
				)
				.bind(grantIds),
		)
	}
	const byCredential = new Map<string, Array<DueGrantRow>>()
	for (const grant of due) {
		const grants = byCredential.get(grant.credential_id) ?? []
		grants.push(grant)
		byCredential.set(grant.credential_id, grants)
	}
	for (const [credentialId, grants] of byCredential) {
		statements.push(
			db
				.prepare(
					`UPDATE credential_temporary_grants
					SET ended_at = ?2, end_reason = 'expired'
					WHERE ended_at IS NULL AND id IN (SELECT value FROM json_each(?1))`,
				)
				.bind(JSON.stringify(grants.map((grant) => grant.id)), at),
		)
		const orgId = grants[0]!.org_id
		if (!orgId) continue
		statements.push(
			orgAuditOutboxInsertStatement(
				db,
				planOrgAuditOutbox(
					{
						actorUserId: null,
						actorUsername: null,
						credentialKind: null,
						credentialId: null,
					},
					{
						orgId,
						action: 'credential.temporary_grant_expired',
						resourceType: 'credential',
						resourceId: credentialId,
						details: {
							credentialKind:
								grants[0]!.is_integration === 1 ? 'integration' : 'secret',
							expired: grants.map((grant) => ({
								dimension: grant.dimension,
								value: grant.value,
								expiresAt: grant.expires_at,
							})),
						},
					},
				),
				{ onlyIfChanged: true },
			),
		)
	}
	await db.batch(statements)
	bumpUsableCredentialsGeneration(db)
	return due.length
}

const dueGrantColumns = `id, credential_id, dimension, value, expires_at, COALESCE((
	SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
	WHERE e.id = credential_temporary_grants.credential_id
), (
	SELECT i.user_id FROM user_integrations i
	WHERE i.id = credential_temporary_grants.credential_id
)) AS org_id, EXISTS (
	SELECT 1 FROM user_integrations i
	WHERE i.id = credential_temporary_grants.credential_id
) AS is_integration`

/** The next expiration this isolate knows of, per database. */
const nextTemporaryGrantExpiry = new WeakMap<D1Database, number>()

function noteTemporaryGrantExpiry(db: D1Database, expiresAt: string) {
	nextTemporaryGrantExpiry.set(
		db,
		Math.min(
			nextTemporaryGrantExpiry.get(db) ?? Infinity,
			Date.parse(expiresAt),
		),
	)
}

/**
 * Makes request-scoped credential caches re-read once a known expiration has
 * passed. Costs no query: the time comes from the last settlement check.
 */
export function dropCachesPastTemporaryGrantExpiry(db: D1Database) {
	if (Date.now() < (nextTemporaryGrantExpiry.get(db) ?? Infinity)) return
	nextTemporaryGrantExpiry.delete(db)
	bumpUsableCredentialsGeneration(db)
}

/**
 * Whether any grant is due, anywhere. Most reads have nothing due, so this one
 * indexed lookup comes before joining the credential tables.
 */
async function anyTemporaryGrantDue(db: D1Database) {
	const row = await db
		.prepare(
			// Two seeks on the due index instead of a scan of every live grant.
			`SELECT EXISTS (
					SELECT 1 FROM credential_temporary_grants
					WHERE ended_at IS NULL AND expires_at <= ${dbNowSql}
				) AS due,
				(
					SELECT expires_at FROM credential_temporary_grants
					WHERE ended_at IS NULL AND expires_at > ${dbNowSql}
					ORDER BY expires_at LIMIT 1
				) AS next`,
		)
		.first<{ due: number | null; next: string | null }>()
	// A deadline that already passed must reach the caches before it is replaced.
	dropCachesPastTemporaryGrantExpiry(db)
	// Keeps an earlier deadline noted while this query was pending.
	if (row?.next) noteTemporaryGrantExpiry(db, row.next)
	return row?.due === 1
}

/** Settles the due grants of the given secrets. Returns how many were due. */
export async function settleExpiredTemporaryGrants(
	db: D1Database,
	credentialIds: ReadonlyArray<string>,
) {
	if (credentialIds.length === 0) return 0
	if (!(await anyTemporaryGrantDue(db))) return 0
	let settled = 0
	for (const ids of chunkArray(
		[...new Set(credentialIds)],
		maxD1BoundParameters,
	)) {
		if (ids.length === 0) continue
		const { results } = await db
			.prepare(
				`SELECT ${dueGrantColumns} FROM credential_temporary_grants
				WHERE credential_id IN (${ids.map(() => '?').join(', ')})
					AND ended_at IS NULL AND expires_at <= ${dbNowSql}`,
			)
			.bind(...ids)
			.all<DueGrantRow>()
		settled += await settleDueGrants(db, results ?? [])
	}
	return settled
}

/** Settles every due grant `where` selects, a page at a time. */
async function settleEveryDueGrant(
	db: D1Database,
	where: string,
	bind: string,
) {
	if (!(await anyTemporaryGrantDue(db))) return 0
	let settled = 0
	for (;;) {
		const { results } = await db
			.prepare(
				`SELECT ${dueGrantColumns} FROM credential_temporary_grants
				WHERE ended_at IS NULL AND expires_at <= ${dbNowSql}
					AND credential_id IN (${where})
				LIMIT 200`,
			)
			.bind(bind)
			.all<DueGrantRow>()
		const due = results ?? []
		settled += await settleDueGrants(db, due)
		if (due.length < 200) return settled
	}
}

/** Settles the due grants of every secret in one bucket, before a list write. */
export function settleExpiredTemporaryGrantsInBucket(
	db: D1Database,
	bucketId: string,
) {
	return settleEveryDueGrant(
		db,
		`SELECT id FROM secret_entries WHERE bucket_id = ?1 AND deleted_at IS NULL`,
		bucketId,
	)
}

/**
 * Settles an org's due grants. For reads that do not go through the secret
 * repo, such as credential lists and copies.
 */
export function settleExpiredTemporaryGrantsForOrg(
	db: D1Database,
	orgId: string,
) {
	return settleEveryDueGrant(
		db,
		`SELECT e.id FROM secret_entries e
		JOIN secret_buckets b ON b.id = e.bucket_id
		WHERE b.user_id = ?1 AND e.deleted_at IS NULL AND b.deleted_at IS NULL
		UNION ALL
		SELECT i.id FROM user_integrations i
		WHERE i.user_id = ?1 AND i.deleted_at IS NULL`,
		orgId,
	)
}

/**
 * Runs a read, and while a returned row holds a due grant, settles it and
 * reads again. `dueId` names the credential of a row marked due. A grant can
 * come due between the two reads, so the second read is checked as well, and
 * a row that stays due is never returned.
 */
export async function readRowsSettled<Row>(
	db: D1Database,
	read: () => Promise<Array<Row>>,
	dueId: (row: Row) => string | null,
) {
	for (let attempt = 0; ; attempt++) {
		const rows = await read()
		const due = rows.flatMap((row) => dueId(row) ?? [])
		if (due.length === 0) return rows
		if (attempt === 2) {
			throw new Error('Temporary grants stayed due after settling.')
		}
		await settleExpiredTemporaryGrants(db, due)
	}
}

/**
 * Reads an org's credentials with due grants settled. The due check runs
 * beside the read, so a page pays no extra sequential round trip while
 * nothing is due. When a grant is due, it settles and reads again.
 */
export async function readWithOrgGrantsSettled<Value>(
	db: D1Database,
	orgId: string,
	read: () => Promise<Value>,
) {
	// The read can finish after a deadline the due check ran ahead of.
	const pastDeadline = () =>
		Date.now() >= (nextTemporaryGrantExpiry.get(db) ?? Infinity)
	let [due, value] = await Promise.all([anyTemporaryGrantDue(db), read()])
	if (!due && !pastDeadline()) return value
	for (let attempt = 0; attempt < 3; attempt += 1) {
		await settleExpiredTemporaryGrantsForOrg(db, orgId)
		// Another org's due grant is not this read's to wait for.
		;[, value] = await Promise.all([anyTemporaryGrantDue(db), read()])
		if (!pastDeadline()) return value
	}
	throw new Error('Temporary access is still expiring. Try again.')
}

/** The scheduled sweep: settles due grants across every org, oldest first. */
export async function sweepExpiredTemporaryGrants(db: D1Database, limit = 200) {
	const { results } = await db
		.prepare(
			`SELECT ${dueGrantColumns} FROM credential_temporary_grants
			WHERE ended_at IS NULL AND expires_at <= ${dbNowSql}
			ORDER BY expires_at LIMIT ?`,
		)
		.bind(limit)
		.all<DueGrantRow>()
	return await settleDueGrants(db, results ?? [])
}
