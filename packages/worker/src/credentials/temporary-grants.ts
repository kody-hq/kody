/**
 * Temporary grants: a host, package, or fill placement part an owner added to
 * a secret with an expiration (`credential_temporary_grants`). At expiry only
 * that item is removed, so later edits stay. Secret reads settle due grants
 * before they return a row, so an expired item stops working at `expires_at`
 * even when the scheduled sweep has not run. Triggers end a grant when a
 * later edit removes its item (migration 0546).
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

export const temporaryGrantPlacementParts = [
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

/**
 * Placement parts a change newly allows. Query, path, and body count once the
 * stored placement lists them and the owner opted in. A null placement
 * already allowed every listed part.
 */
export function addedPlacementParts(input: {
	before: CredentialFillPlacement | null
	beforeOptIn: FillPlacementOptIn
	after: CredentialFillPlacement | null
	afterOptIn: FillPlacementOptIn
}): Array<TemporaryGrantPlacementPart> {
	if (input.after === null) return []
	const added: Array<TemporaryGrantPlacementPart> = []
	if (
		input.after.headers !== undefined &&
		input.before !== null &&
		input.before.headers === undefined
	) {
		added.push('headers')
	}
	for (const part of optInFillPlacementParts) {
		const allowedBefore =
			(input.before === null || input.before[part] === true) &&
			input.beforeOptIn[part]
		const allowedAfter = input.after[part] === true && input.afterOptIn[part]
		if (allowedAfter && !allowedBefore) added.push(part)
	}
	return added
}

/**
 * One statement that records `values` as temporary on a secret. With
 * `onlyIfChanged` it writes only when the statement just before it in the
 * batch changed a row. Granting an item that is already temporary moves its
 * expiration.
 */
export function temporaryGrantInsertStatement(input: {
	db: D1Database
	credentialId: string
	dimension: TemporaryGrantDimension
	values: ReadonlyArray<string>
	temporary: TemporaryChange
	onlyIfChanged?: boolean
	at?: string
}) {
	const previous =
		input.dimension === 'placement'
			? `COALESCE(
					(SELECT placement_json FROM secret_entries WHERE id = ?2),
					(SELECT placement_json FROM user_integrations WHERE id = ?2)
				),
				(SELECT placement_origin FROM secret_entries WHERE id = ?2)`
			: 'NULL, NULL'
	return input.db
		.prepare(
			`INSERT INTO credential_temporary_grants (
				id, credential_id, dimension, value, expires_at, created_at,
				previous_placement_json, previous_placement_origin
			)
			SELECT lower(hex(randomblob(16))), ?2, ?3, item.value, ?4, ?5,
				${previous}
			FROM json_each(?1) AS item
			WHERE ${input.onlyIfChanged ? 'changes() > 0' : 'true'}
			ON CONFLICT (credential_id, dimension, value) WHERE ended_at IS NULL
			DO UPDATE SET expires_at = excluded.expires_at`,
		)
		.bind(
			JSON.stringify([...new Set(input.values)]),
			input.credentialId,
			input.dimension,
			input.temporary.expiresAt,
			input.at ?? new Date().toISOString(),
		)
}

/**
 * Records temporary hosts or packages after the write that added them. Only
 * values the secret holds now are recorded, so a lost race records nothing.
 */
export async function recordTemporaryListGrants(input: {
	db: D1Database
	credentialId: string
	dimension: 'host' | 'package'
	values: ReadonlyArray<string>
	temporary: TemporaryChange
	kind?: TemporaryGrantCredentialKind
	/** A connected account's usage mode before the change. */
	previousUsageMode?: string
}) {
	if (input.values.length === 0) return
	const tables = grantTables[input.kind ?? 'secret']
	const column = tables[input.dimension]
	await input.db
		.prepare(
			`INSERT INTO credential_temporary_grants (
				id, credential_id, dimension, value, expires_at, created_at,
				previous_usage_mode
			)
			SELECT lower(hex(randomblob(16))), ?2, ?3, item.value, ?4, ?5, ?6
			FROM json_each(?1) AS item
			WHERE item.value IN (
				SELECT stored.value FROM ${tables.table} e,
					json_each(CASE WHEN json_valid(e.${column}) THEN e.${column} ELSE '[]' END) AS stored
				WHERE e.id = ?2 AND e.deleted_at IS NULL
			)
			ON CONFLICT (credential_id, dimension, value) WHERE ended_at IS NULL
			DO UPDATE SET expires_at = excluded.expires_at`,
		)
		.bind(
			JSON.stringify([...new Set(input.values)]),
			input.credentialId,
			input.dimension,
			input.temporary.expiresAt,
			new Date().toISOString(),
			input.previousUsageMode ?? null,
		)
		.run()
}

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

/**
 * A secret row as a copy should carry it: without its temporary hosts,
 * packages, and placement parts, so a copy never turns them permanent. A
 * placement part stays when it is the only part left.
 */
export async function withoutTemporaryItems<
	Row extends {
		id: string
		allowed_hosts: string
		allowed_packages: string
		placement_json: string | null
	},
>(db: D1Database, row: Row): Promise<Row> {
	const { results } = await db
		.prepare(
			`SELECT dimension, value FROM credential_temporary_grants
			WHERE credential_id = ? AND ended_at IS NULL`,
		)
		.bind(row.id)
		.all<{ dimension: TemporaryGrantDimension; value: string }>()
	const grants = results ?? []
	if (grants.length === 0) return row
	const valuesOf = (dimension: TemporaryGrantDimension) =>
		new Set(
			grants
				.filter((grant) => grant.dimension === dimension)
				.map((grant) => grant.value),
		)
	const withoutList = (json: string, temporary: Set<string>) => {
		if (temporary.size === 0) return json
		try {
			const parsed: unknown = JSON.parse(json)
			if (!Array.isArray(parsed)) return json
			return JSON.stringify(
				parsed.filter(
					(item) => typeof item !== 'string' || !temporary.has(item),
				),
			)
		} catch {
			return json
		}
	}
	let placementJson = row.placement_json
	const parts = valuesOf('placement')
	if (placementJson && parts.size > 0) {
		try {
			const placement = JSON.parse(placementJson) as Record<string, unknown>
			const kept = Object.fromEntries(
				Object.entries(placement).filter(([part]) => !parts.has(part)),
			)
			if (Object.keys(kept).length > 0) placementJson = JSON.stringify(kept)
		} catch {
			// An unreadable placement is left as stored.
		}
	}
	return {
		...row,
		allowed_hosts: withoutList(row.allowed_hosts, valuesOf('host')),
		allowed_packages: withoutList(row.allowed_packages, valuesOf('package')),
		placement_json: placementJson,
	}
}

/**
 * Placement parts with a live grant, for refusing an edit that would leave a
 * secret with temporary parts only (the expiry could then leave no part).
 */
export async function liveTemporaryPlacementParts(
	db: D1Database,
	credentialId: string,
): Promise<Array<string>> {
	const { results } = await db
		.prepare(
			`SELECT value FROM credential_temporary_grants
			WHERE credential_id = ? AND dimension = 'placement' AND ended_at IS NULL`,
		)
		.bind(credentialId)
		.all<{ value: string }>()
	return (results ?? []).map((row) => row.value)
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

/**
 * Whether any grant is due, anywhere. Most reads have nothing due, so this one
 * indexed lookup comes before joining the credential tables.
 */
async function anyTemporaryGrantDue(db: D1Database) {
	const due = await db
		.prepare(
			`SELECT 1 AS due FROM credential_temporary_grants
			WHERE ended_at IS NULL AND expires_at <= ${dbNowSql} LIMIT 1`,
		)
		.first<{ due: number }>()
	return due !== null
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

/** Settles the due grants of every secret in one bucket, before a list write. */
export async function settleExpiredTemporaryGrantsInBucket(
	db: D1Database,
	bucketId: string,
) {
	if (!(await anyTemporaryGrantDue(db))) return 0
	const { results } = await db
		.prepare(
			`SELECT ${dueGrantColumns} FROM credential_temporary_grants
			WHERE ended_at IS NULL AND expires_at <= ${dbNowSql}
				AND credential_id IN (SELECT id FROM secret_entries WHERE bucket_id = ? AND deleted_at IS NULL)
			LIMIT 200`,
		)
		.bind(bucketId)
		.all<DueGrantRow>()
	return await settleDueGrants(db, results ?? [])
}

/**
 * Settles an org's due grants. For reads that do not go through the secret
 * repo, such as credential lists and copies.
 */
export async function settleExpiredTemporaryGrantsForOrg(
	db: D1Database,
	orgId: string,
) {
	if (!(await anyTemporaryGrantDue(db))) return 0
	const { results } = await db
		.prepare(
			`SELECT ${dueGrantColumns} FROM credential_temporary_grants
			WHERE ended_at IS NULL AND expires_at <= ${dbNowSql}
				AND credential_id IN (
					SELECT e.id FROM secret_entries e
					JOIN secret_buckets b ON b.id = e.bucket_id
					WHERE b.user_id = ?1 AND e.deleted_at IS NULL AND b.deleted_at IS NULL
					UNION ALL
					SELECT i.id FROM user_integrations i
					WHERE i.user_id = ?1 AND i.deleted_at IS NULL
				)
			LIMIT 200`,
		)
		.bind(orgId)
		.all<DueGrantRow>()
	return await settleDueGrants(db, results ?? [])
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
