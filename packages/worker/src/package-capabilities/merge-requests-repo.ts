const packageMergeRequestStatuses = [
	'open',
	'merged',
	'rejected',
	'closed',
] as const

export type PackageMergeRequestStatus =
	(typeof packageMergeRequestStatuses)[number]

export const KODY_PACKAGE_MIGRATION_ACTOR_ID = 'kody'

export type PackageMergeRequest = {
	id: string
	packageId: string
	ownerUserId: string
	branch: string
	baseCommit: string
	headCommit: string
	absorbedUpstreamCommit: string | null
	title: string
	description: string
	requestedByUserId: string
	codemodId: string | null
	status: PackageMergeRequestStatus
	rejectReason: string | null
	resolvedByUserId: string | null
	mergedCommit: string | null
	createdAt: string
	resolvedAt: string | null
}

const columns = `id, package_id, owner_user_id, branch, base_commit, head_commit,
	absorbed_upstream_commit, title, description, requested_by_user_id, codemod_id, status, reject_reason,
	resolved_by_user_id, merged_commit, created_at, resolved_at`

function nullableText(value: unknown) {
	return value == null ? null : String(value)
}

function readStatus(value: unknown): PackageMergeRequestStatus {
	const status = packageMergeRequestStatuses.find((known) => known === value)
	if (!status) {
		throw new Error(`Unknown package merge request status: ${String(value)}`)
	}
	return status
}

function mapRow(row: Record<string, unknown>): PackageMergeRequest {
	const text = (key: string) => String(row[key])
	return {
		id: text('id'),
		packageId: text('package_id'),
		ownerUserId: text('owner_user_id'),
		branch: text('branch'),
		baseCommit: text('base_commit'),
		headCommit: text('head_commit'),
		absorbedUpstreamCommit: nullableText(row['absorbed_upstream_commit']),
		title: text('title'),
		description: text('description'),
		requestedByUserId: text('requested_by_user_id'),
		codemodId: nullableText(row['codemod_id']),
		status: readStatus(row['status']),
		rejectReason: nullableText(row['reject_reason']),
		resolvedByUserId: nullableText(row['resolved_by_user_id']),
		mergedCommit: nullableText(row['merged_commit']),
		createdAt: text('created_at'),
		resolvedAt: nullableText(row['resolved_at']),
	}
}

export async function insertPackageMergeRequest(
	db: D1Database,
	input: {
		id?: string
		packageId: string
		ownerUserId: string
		branch: string
		baseCommit: string
		headCommit: string
		absorbedUpstreamCommit?: string
		title: string
		description: string
		requestedByUserId: string
		codemodId?: string | null
		now?: string
	},
): Promise<PackageMergeRequest | null> {
	const id = input.id ?? crypto.randomUUID()
	const createdAt = input.now ?? new Date().toISOString()
	const result = await db
		.prepare(
			`INSERT OR IGNORE INTO package_merge_requests (
				id, package_id, owner_user_id, branch, base_commit, head_commit,
				absorbed_upstream_commit, title, description, requested_by_user_id, codemod_id, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			input.packageId,
			input.ownerUserId,
			input.branch,
			input.baseCommit,
			input.headCommit,
			input.absorbedUpstreamCommit ?? null,
			input.title,
			input.description,
			input.requestedByUserId,
			input.codemodId ?? null,
			createdAt,
		)
		.run()
	if ((result.meta.changes ?? 0) === 0) return null
	return {
		id,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		branch: input.branch,
		baseCommit: input.baseCommit,
		headCommit: input.headCommit,
		absorbedUpstreamCommit: input.absorbedUpstreamCommit ?? null,
		title: input.title,
		description: input.description,
		requestedByUserId: input.requestedByUserId,
		codemodId: input.codemodId ?? null,
		status: 'open',
		rejectReason: null,
		resolvedByUserId: null,
		mergedCommit: null,
		createdAt,
		resolvedAt: null,
	}
}

export async function insertMergedPackageMergeRequestHistory(
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		branch: string
		baseCommit: string
		headCommit: string
		title: string
		description: string
		requestedByUserId: string
		codemodId: string
		mergedCommit: string
		now?: string
	},
): Promise<PackageMergeRequest> {
	const id = crypto.randomUUID()
	const now = input.now ?? new Date().toISOString()
	await db
		.prepare(
			`INSERT INTO package_merge_requests (
				id, package_id, owner_user_id, branch, base_commit, head_commit,
				title, description, requested_by_user_id, codemod_id, status,
				reject_reason, resolved_by_user_id, merged_commit, created_at, resolved_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'merged', NULL, NULL, ?, ?, ?)`,
		)
		.bind(
			id,
			input.packageId,
			input.ownerUserId,
			input.branch,
			input.baseCommit,
			input.headCommit,
			input.title,
			input.description,
			input.requestedByUserId,
			input.codemodId,
			input.mergedCommit,
			now,
			now,
		)
		.run()
	return {
		id,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		branch: input.branch,
		baseCommit: input.baseCommit,
		headCommit: input.headCommit,
		absorbedUpstreamCommit: null,
		title: input.title,
		description: input.description,
		requestedByUserId: input.requestedByUserId,
		codemodId: input.codemodId,
		status: 'merged',
		rejectReason: null,
		resolvedByUserId: null,
		mergedCommit: input.mergedCommit,
		createdAt: now,
		resolvedAt: now,
	}
}

export async function getPackageMergeRequest(
	db: D1Database,
	input: { id: string; packageId: string; ownerUserId: string },
): Promise<PackageMergeRequest | null> {
	const row = await db
		.prepare(
			`SELECT ${columns} FROM package_merge_requests
			WHERE id = ? AND package_id = ? AND owner_user_id = ? LIMIT 1`,
		)
		.bind(input.id, input.packageId, input.ownerUserId)
		.first<Record<string, unknown>>()
	return row ? mapRow(row) : null
}

export async function getPackageMergeRequestForOwner(
	db: D1Database,
	input: { id: string; ownerUserId: string },
): Promise<PackageMergeRequest | null> {
	const row = await db
		.prepare(
			`SELECT ${columns} FROM package_merge_requests
			WHERE id = ? AND owner_user_id = ? LIMIT 1`,
		)
		.bind(input.id, input.ownerUserId)
		.first<Record<string, unknown>>()
	return row ? mapRow(row) : null
}

export async function countOpenPackageMergeRequests(
	db: D1Database,
	input: { packageId: string; ownerUserId: string },
): Promise<number> {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM package_merge_requests
			 WHERE package_id = ? AND owner_user_id = ? AND status = 'open'`,
		)
		.bind(input.packageId, input.ownerUserId)
		.first<{ count: number }>()
	return row?.count ?? 0
}

export async function listPackageMergeRequests(
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		status?: PackageMergeRequestStatus
	},
): Promise<Array<PackageMergeRequest>> {
	const statement =
		input.status === undefined
			? db
					.prepare(
						`SELECT ${columns} FROM package_merge_requests
						WHERE package_id = ? AND owner_user_id = ?
						ORDER BY created_at DESC, id DESC`,
					)
					.bind(input.packageId, input.ownerUserId)
			: db
					.prepare(
						`SELECT ${columns} FROM package_merge_requests
						WHERE package_id = ? AND owner_user_id = ? AND status = ?
						ORDER BY created_at DESC, id DESC`,
					)
					.bind(input.packageId, input.ownerUserId, input.status)
	const { results } = await statement.all<Record<string, unknown>>()
	return results.map(mapRow)
}

export async function listOrgOpenPackageMergeRequests(
	db: D1Database,
	ownerUserId: string,
) {
	const { results } = await db
		.prepare(
			`SELECT mr.id, mr.title, p.id AS packageId, p.kody_id AS kodyId,
				p.name AS packageName
			FROM package_merge_requests AS mr
			JOIN saved_packages AS p
				ON p.id = mr.package_id AND p.user_id = mr.owner_user_id
			LEFT JOIN entity_sources AS es
				ON es.id = p.source_id AND es.user_id = p.user_id
				AND es.entity_kind = 'package' AND es.entity_id = p.id
			WHERE mr.owner_user_id = ? AND mr.status = 'open'
				AND p.deleted_at IS NULL AND (es.id IS NULL OR es.deleted_at IS NULL)
			ORDER BY mr.created_at DESC, mr.id DESC`,
		)
		.bind(ownerUserId)
		.all<{
			id: string
			title: string
			packageId: string
			kodyId: string
			packageName: string
		}>()
	return results
}

export async function getPackageMergeRequestForBranch(
	db: D1Database,
	input: { packageId: string; ownerUserId: string; branch: string },
): Promise<PackageMergeRequest | null> {
	const row = await db
		.prepare(
			`SELECT ${columns} FROM package_merge_requests
			WHERE package_id = ? AND owner_user_id = ? AND branch = ?
				AND status = 'open' LIMIT 1`,
		)
		.bind(input.packageId, input.ownerUserId, input.branch)
		.first<Record<string, unknown>>()
	return row ? mapRow(row) : null
}

export async function updatePackageMergeRequestDraft(
	db: D1Database,
	input: {
		id: string
		packageId: string
		ownerUserId: string
		title: string
		description: string
	},
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE package_merge_requests SET title = ?, description = ?
			WHERE id = ? AND package_id = ? AND owner_user_id = ? AND status = 'open'`,
		)
		.bind(
			input.title,
			input.description,
			input.id,
			input.packageId,
			input.ownerUserId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function refreshPackageMergeRequestHead(
	db: D1Database,
	input: {
		id: string
		packageId: string
		ownerUserId: string
		headCommit: string
		baseCommit?: string
	},
): Promise<boolean> {
	const assignments = ['head_commit = ?']
	const values: Array<unknown> = [input.headCommit]
	if (input.baseCommit !== undefined) {
		assignments.push('base_commit = ?')
		values.push(input.baseCommit)
	}
	const changedCondition =
		input.baseCommit === undefined
			? 'head_commit <> ?'
			: '(head_commit <> ? OR base_commit <> ?)'
	values.push(
		input.id,
		input.packageId,
		input.ownerUserId,
		input.headCommit,
		...(input.baseCommit === undefined ? [] : [input.baseCommit]),
	)
	const result = await db
		.prepare(
			`UPDATE package_merge_requests SET ${assignments.join(', ')}
			WHERE id = ? AND package_id = ? AND owner_user_id = ? AND status = 'open'
				AND ${changedCondition}`,
		)
		.bind(...values)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function resolvePackageMergeRequest(
	db: D1Database,
	input: {
		id: string
		packageId: string
		ownerUserId: string
		status: Exclude<PackageMergeRequestStatus, 'open'>
		resolvedByUserId?: string | null
		rejectReason?: string | null
		mergedCommit?: string | null
		baseCommit?: string
		now?: string
	},
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE package_merge_requests
			SET status = ?, reject_reason = ?, resolved_by_user_id = ?,
				base_commit = COALESCE(?, base_commit),
				merged_commit = ?, resolved_at = ?
			WHERE id = ? AND package_id = ? AND owner_user_id = ? AND status = 'open'`,
		)
		.bind(
			input.status,
			input.rejectReason ?? null,
			input.resolvedByUserId ?? null,
			input.baseCommit ?? null,
			input.mergedCommit ?? null,
			input.now ?? new Date().toISOString(),
			input.id,
			input.packageId,
			input.ownerUserId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}
