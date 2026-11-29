import {
	packageSecurityAuditGrades,
	packageSecurityAuditRequestSources,
	packageSecurityAuditReviewerActors,
	packageSecurityAuditSourceCoverages,
	packageSecurityAuditUnknown,
	packageSecurityAuditVerdicts,
	type PackageSecurityAuditGrade,
	type PackageSecurityAuditRequestSource,
	type PackageSecurityAuditReviewerActor,
	type PackageSecurityAuditSourceCoverage,
	type PackageSecurityAuditVerdict,
} from '#universal/package-security-audit-rubric.ts'

export type PackageSecurityAuditRecord = {
	id: string
	packageId: string
	ownerUserId: string
	publishedCommit: string
	fingerprint: string
	/** Computed by the server from `grades` (rows from before the rubric keep theirs). */
	verdict: PackageSecurityAuditVerdict
	summary: string
	/** Free-text auditor name from before the rubric; new rows record model and harness. */
	auditorLabel: string | null
	/** Null for a row recorded before the rubric. */
	rubricVersion: string | null
	/** Null for a row recorded before the rubric. */
	grades: Array<PackageSecurityAuditGrade> | null
	packageVersion: string
	model: string
	harnessName: string
	harnessVersion: string
	sourceCoverage: PackageSecurityAuditSourceCoverage
	reviewerActor: PackageSecurityAuditReviewerActor
	requestSource: PackageSecurityAuditRequestSource
	startedAt: string
	recordedByUserId: string
	recordedAt: string
	createdAt: string
}

const selectColumns = `id, package_id, owner_user_id, published_commit, fingerprint,
	verdict, summary, auditor_label, rubric_version, grades_json,
	package_version, model, harness_name, harness_version, source_coverage,
	reviewer_actor, request_source, started_at, recorded_by_user_id,
	recorded_at, created_at`

function oneOf<const T extends string>(
	values: ReadonlyArray<T>,
	value: unknown,
	fallback: T,
): T {
	return values.includes(value as T) ? (value as T) : fallback
}

function text(value: unknown): string {
	return typeof value === 'string' && value.length > 0
		? value
		: packageSecurityAuditUnknown
}

function optionalText(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined
}

function parseGrades(value: unknown): Array<PackageSecurityAuditGrade> | null {
	if (typeof value !== 'string') return null
	let parsed: unknown
	try {
		parsed = JSON.parse(value)
	} catch {
		return null
	}
	if (!Array.isArray(parsed)) return null
	return parsed.flatMap((entry): Array<PackageSecurityAuditGrade> => {
		if (!entry || typeof entry !== 'object') return []
		const row = entry as Record<string, unknown>
		if (typeof row['id'] !== 'string') return []
		const evidence = optionalText(row['evidence'])
		const fix = optionalText(row['fix'])
		const note = optionalText(row['note'])
		return [
			{
				id: row['id'],
				grade: oneOf(packageSecurityAuditGrades, row['grade'], 'not_checked'),
				...(evidence ? { evidence } : {}),
				...(fix ? { fix } : {}),
				...(note ? { note } : {}),
			},
		]
	})
}

function mapRow(row: Record<string, unknown>): PackageSecurityAuditRecord {
	const auditorLabel = row['auditor_label']
	const rubricVersion = row['rubric_version']
	return {
		id: String(row['id']),
		packageId: String(row['package_id']),
		ownerUserId: String(row['owner_user_id']),
		publishedCommit: String(row['published_commit']),
		fingerprint: String(row['fingerprint']),
		verdict: oneOf(packageSecurityAuditVerdicts, row['verdict'], 'fix_first'),
		summary: String(row['summary']),
		auditorLabel:
			typeof auditorLabel === 'string' && auditorLabel.length > 0
				? auditorLabel
				: null,
		rubricVersion:
			typeof rubricVersion === 'string' && rubricVersion.length > 0
				? rubricVersion
				: null,
		grades: parseGrades(row['grades_json']),
		packageVersion: text(row['package_version']),
		model: text(row['model']),
		harnessName: text(row['harness_name']),
		harnessVersion: text(row['harness_version']),
		sourceCoverage: oneOf(
			packageSecurityAuditSourceCoverages,
			row['source_coverage'],
			'unknown',
		),
		reviewerActor: oneOf(
			packageSecurityAuditReviewerActors,
			row['reviewer_actor'],
			'unknown',
		),
		requestSource: oneOf(
			packageSecurityAuditRequestSources,
			row['request_source'],
			'unknown',
		),
		startedAt: text(row['started_at']),
		recordedByUserId: String(row['recorded_by_user_id']),
		recordedAt: String(row['recorded_at']),
		createdAt: String(row['created_at']),
	}
}

export async function insertPackageSecurityAudit(
	db: D1Database,
	record: Omit<PackageSecurityAuditRecord, 'createdAt'>,
): Promise<PackageSecurityAuditRecord> {
	const createdAt = record.recordedAt
	await db
		.prepare(
			`INSERT INTO package_security_audits (${selectColumns})
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			record.id,
			record.packageId,
			record.ownerUserId,
			record.publishedCommit,
			record.fingerprint,
			record.verdict,
			record.summary,
			record.auditorLabel,
			record.rubricVersion,
			record.grades ? JSON.stringify(record.grades) : null,
			record.packageVersion,
			record.model,
			record.harnessName,
			record.harnessVersion,
			record.sourceCoverage,
			record.reviewerActor,
			record.requestSource,
			record.startedAt,
			record.recordedByUserId,
			record.recordedAt,
			createdAt,
		)
		.run()
	return { ...record, createdAt }
}

export async function getLatestPackageSecurityAudit(
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		publishedCommit: string
		fingerprint: string
	},
): Promise<PackageSecurityAuditRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${selectColumns}
			FROM package_security_audits
			WHERE package_id = ? AND owner_user_id = ?
				AND published_commit = ? AND fingerprint = ?
			ORDER BY recorded_at DESC
			LIMIT 1`,
		)
		.bind(
			input.packageId,
			input.ownerUserId,
			input.publishedCommit,
			input.fingerprint,
		)
		.first()
	return row ? mapRow(row) : null
}

/** Commit of the most recent audit of an earlier published version. */
export async function getPreviousAuditedCommit(
	db: D1Database,
	input: { packageId: string; ownerUserId: string; publishedCommit: string },
): Promise<string | null> {
	const row = await db
		.prepare(
			`SELECT published_commit
			FROM package_security_audits
			WHERE package_id = ? AND owner_user_id = ? AND published_commit != ?
			ORDER BY recorded_at DESC
			LIMIT 1`,
		)
		.bind(input.packageId, input.ownerUserId, input.publishedCommit)
		.first<{ published_commit: string }>()
	return row?.published_commit ?? null
}

/** Latest audit of a published commit, whatever fingerprint it reviewed. */
export async function getLatestPackageSecurityAuditForCommit(
	db: D1Database,
	input: { packageId: string; ownerUserId: string; publishedCommit: string },
): Promise<PackageSecurityAuditRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${selectColumns}
			FROM package_security_audits
			WHERE package_id = ? AND owner_user_id = ? AND published_commit = ?
			ORDER BY recorded_at DESC
			LIMIT 1`,
		)
		.bind(input.packageId, input.ownerUserId, input.publishedCommit)
		.first()
	return row ? mapRow(row) : null
}
