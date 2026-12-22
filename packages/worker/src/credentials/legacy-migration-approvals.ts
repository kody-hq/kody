import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import {
	findExactServingRollback,
	readLegacyMigrationEvidence,
	readLegacyPlaceholderBaseline,
	scanLegacyPlaceholderSites,
} from './legacy-migration-sites.ts'
import {
	legacyMigrationOutcomeSchema,
	type LegacyMigrationOutcome,
	type LegacyMigrationRefusal,
} from './legacy-migration-outcomes.ts'
import type { LegacyMigrationCandidate } from './prove-legacy-migration-bindings.ts'

const migrationAuditAction = 'package.serving.legacy_credential_migration'
const livePackageSource = `
	FROM saved_packages p
	JOIN entity_sources s ON s.id = p.source_id AND s.entity_id = p.id AND s.user_id = p.user_id
	WHERE p.id = ?1 AND p.user_id = ?2 AND p.deleted_at IS NULL AND s.deleted_at IS NULL
		AND s.entity_kind = 'package'`

const mappingHistoryNeed = `json_extract(json_extract(o.payload_json, '$.detailsJson'), '$.needKey')`
const mappingHistoryRows = `FROM org_audit_outbox o
	WHERE o.org_id = ?2
		AND json_extract(o.payload_json, '$.resourceId') = ?1
		AND json_extract(o.payload_json, '$.action') = 'credential.mapping.update'`
const pendingMappingHistory = `SELECT 1 ${mappingHistoryRows}
		AND (${mappingHistoryNeed} IS NULL OR ${mappingHistoryNeed} IN (?6, ?15))`

async function loadAuditedMappingHistory(env: Env, source: EntitySourceRow) {
	const pending = await env.APP_DB.prepare(
		`SELECT ${mappingHistoryNeed} AS need_key ${mappingHistoryRows}`,
	)
		.bind(source.entity_id, source.user_id)
		.all<{ need_key: string | null }>()
	const { results } = await env.AUDIT_DB.prepare(
		`SELECT json_extract(details_json, '$.needKey') AS need_key
		FROM org_audit_events WHERE org_id = ? AND resource_type = 'package'
			AND resource_id = ? AND action = 'credential.mapping.update'`,
	)
		.bind(source.user_id, source.entity_id)
		.all<{ need_key: string | null }>()
	return {
		pending: new Set(pending.results.map(({ need_key }) => need_key)),
		delivered: new Set(results.map(({ need_key }) => need_key)),
	}
}

function sourceForMigrationCandidate(
	source: EntitySourceRow,
	candidate: LegacyMigrationCandidate,
) {
	return {
		...source,
		manifest_path: candidate.manifestPath,
		source_root: candidate.sourceRoot,
	}
}

export async function evaluateLegacyMigration(input: {
	env: Env
	source: EntitySourceRow
	commit: string
	candidate?: LegacyMigrationCandidate
}) {
	const { env, source, commit } = input
	if (!source.serving_commit || source.serving_commit === commit) return null
	const [next, baseline] = await Promise.all([
		input.candidate ??
			readLegacyPlaceholderBaseline({
				env,
				source,
				servingCommit: commit,
			}),
		readLegacyPlaceholderBaseline({
			env,
			source,
			servingCommit: source.serving_commit,
		}),
	])
	if (!next) return null
	const nextSource = sourceForMigrationCandidate(source, next)
	const evidence = await readLegacyMigrationEvidence({
		env,
		source: nextSource,
		nextCommit: commit,
		files: next.files,
		baseline,
	})
	const outcomes: Array<LegacyMigrationOutcome> = []
	type Proof = Awaited<
		ReturnType<
			(typeof import('./prove-legacy-migration-bindings.ts'))['proveLegacyMigrationBindings']
		>
	>[number]
	let proofs: Array<Proof> = []
	if (evidence.status !== 'compared' || !baseline) {
		const { manifestContent: content } = packageSourceFiles({
			source: nextSource,
			files: next.files,
		})
		if (content) {
			try {
				const manifest = parseAuthoredPackageJson({
					content,
					mode: 'published',
				})
				for (const needKey of Object.keys(manifest.kody.credentials ?? {}))
					outcomes.push({
						needKey,
						outcome: 'unverified',
						reason: 'baseline_unavailable',
					})
			} catch {
				// No validated need keys are available.
			}
		}
		return { evidence, proofs, outcomes }
	}
	const refusals = new Map<string, LegacyMigrationRefusal>()
	const affected = evidence.complete
		? evidence.needKeys
		: evidence.declaredNeedKeys
	if (evidence.complete && evidence.needKeys.length) {
		try {
			const { proveLegacyMigrationBindings } =
				await import('./prove-legacy-migration-bindings.ts')
			const bindings = await proveLegacyMigrationBindings({
				env,
				source,
				baseline,
				next,
				evidence,
				onRefusal: (key, reason) => refusals.set(key, reason),
			})
			if (bindings.length) {
				let history: Awaited<ReturnType<typeof loadAuditedMappingHistory>>
				try {
					history = await loadAuditedMappingHistory(env, source)
				} catch (error) {
					reportHandledError('legacy-migration-mapping-history', error)
					for (const { needKey } of bindings)
						refusals.set(needKey, 'audit_unavailable')
					return {
						evidence,
						proofs,
						outcomes: affected.map((needKey) =>
							migrationOutcome(
								needKey,
								refusals.get(needKey) ?? 'audit_unavailable',
							),
						),
					}
				}
				proofs = (
					await Promise.all(
						bindings.map(async (proof) => {
							const { needKey, legacyNeed, legacyMapped } = proof
							if (
								history.pending.has(null) ||
								history.pending.has(needKey) ||
								history.pending.has(legacyNeed) ||
								history.delivered.has(null) ||
								history.delivered.has(needKey) ||
								(!legacyMapped && history.delivered.has(legacyNeed)) ||
								(await hasLegacyMigrationOwnerDecision(
									env.APP_DB,
									source,
									needKey,
									legacyNeed,
									evidence.servingCommit,
								))
							) {
								refusals.set(needKey, 'owner_decision')
								return null
							}
							return proof
						}),
					)
				).filter((proof) => proof !== null)
			}
		} catch (error) {
			reportHandledError('legacy-migration-proof', error)
		}
	}
	for (const needKey of affected) {
		outcomes.push(
			migrationOutcome(
				needKey,
				!evidence.complete
					? 'incomplete_scan'
					: proofs.some((proof) => proof.needKey === needKey)
						? null
						: (refusals.get(needKey) ?? 'evidence_unavailable'),
			),
		)
	}
	return { evidence, proofs, outcomes }
}

function migrationOutcome(
	needKey: string,
	reason: LegacyMigrationRefusal | null,
): LegacyMigrationOutcome {
	return {
		needKey,
		reason,
		outcome:
			reason === null
				? 'eligible'
				: reason === 'existing_mapping'
					? 'existing_mapping'
					: reason === 'baseline_unavailable' || reason === 'incomplete_scan'
						? 'unverified'
						: 'approval_required',
	}
}

const removalDecision = `SELECT 1 FROM credential_mapping_removals
	WHERE package_id = ?1 AND org_id = ?2 AND need_key IN (?6, ?15)`
const deniedDecision = `SELECT 1 FROM credential_mapping_proposals cp
	JOIN approval_bundle_decisions d ON d.item_key = 'credential-picks:' || cp.id
	JOIN approval_bundles b ON b.id = d.bundle_id AND b.org_id = cp.org_id
	WHERE cp.package_id = ?1 AND cp.org_id = ?2 AND d.decision = 'denied'`
const pendingApprovalDecision = `SELECT 1 FROM legacy_credential_migration_approvals a
	WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.source_id = ?3
		AND a.commit_sha = ?14 AND a.need_key = ?6 AND a.approved = 0`

async function hasLegacyMigrationOwnerDecision(
	db: D1Database,
	source: EntitySourceRow,
	needKey: string,
	legacyNeed: string,
	servingCommit: string,
) {
	const row = await db
		.prepare(
			`SELECT EXISTS (${removalDecision}) OR EXISTS (${deniedDecision})
			OR EXISTS (${pendingApprovalDecision}) AS blocked`,
		)
		.bind(
			source.entity_id,
			source.user_id,
			source.id,
			null,
			null,
			needKey,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			servingCommit,
			legacyNeed,
		)
		.first<{ blocked: number }>()
	return row?.blocked !== 0
}

export async function planServingLegacyMigrationApprovals(input: {
	env: Env
	source: EntitySourceRow
	commit: string
}) {
	const { env, source, commit } = input
	if (!source.serving_commit || source.serving_commit === commit) return []
	const next = await readLegacyPlaceholderBaseline({
		env,
		source,
		servingCommit: commit,
	})
	if (!next) return []
	const nextSource = sourceForMigrationCandidate(source, next)
	const rollback = await findExactServingRollback({
		env,
		source: nextSource,
		files: next.files,
	})
	if (rollback.kind === 'unavailable') {
		const { files } = packageSourceFiles({
			source: nextSource,
			files: next.files,
		})
		const scan = await scanLegacyPlaceholderSites(files)
		if (!scan.complete || scan.sites.size > 0)
			throw new Error('Could not verify legacy credential rollback history.')
	}
	const db = env.APP_DB
	const guarded = `EXISTS (SELECT 1 ${livePackageSource}
		AND s.id = ?3 AND s.published_commit = ?4 AND s.serving_commit = ?4)`
	const copyPending = (from: string, needKeys: ReadonlyArray<string> | null) =>
		db
			.prepare(
				`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			SELECT ?2, ?1, ?3, ?4, a.need_key, a.baseline_commit_sha
			FROM legacy_credential_migration_approvals a
			WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.source_id = ?3
				AND a.commit_sha = ?5 AND a.approved = 0
				AND (?6 IS NULL OR a.need_key IN (SELECT value FROM json_each(?6)))
				AND ${guarded}
			ON CONFLICT DO NOTHING`,
			)
			.bind(
				source.entity_id,
				source.user_id,
				source.id,
				commit,
				from,
				needKeys === null ? null : JSON.stringify(needKeys),
			)
	if (rollback.kind === 'match') return [copyPending(rollback.commit, null)]
	const evaluated = await evaluateLegacyMigration({ ...input, candidate: next })
	if (!evaluated) return []
	const { evidence, proofs, outcomes } = evaluated
	const mappingIds = new Map(
		proofs.map(({ needKey }) => [needKey, crypto.randomUUID()]),
	)
	const auditOutcomes = outcomes.map((outcome) =>
		prepareMigrationOutcomeAudit({
			env,
			source,
			commit,
			outcome,
			guarded,
			mappingId: mappingIds.get(outcome.needKey),
		}),
	)
	if (
		evidence.status !== 'compared' ||
		!evidence.complete ||
		!evidence.declaredNeedKeys.length
	)
		return auditOutcomes
	return [
		copyPending(evidence.servingCommit, evidence.declaredNeedKeys),
		db
			.prepare(
				`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			SELECT ?2, ?1, ?3, ?4, keys.value, ?5
			FROM json_each(?6) keys
			WHERE ${guarded}
			ON CONFLICT DO NOTHING`,
			)
			.bind(
				source.entity_id,
				source.user_id,
				source.id,
				commit,
				evidence.servingCommit,
				JSON.stringify(evidence.needKeys),
			),
		...proofs.flatMap(
			({
				needKey,
				credentialId,
				credentialName,
				credentialWriteFence,
				kind,
				legacyNeed,
				legacyMapped,
				restriction,
			}) => {
				const audit = planOrgAuditOutbox(
					{
						appDb: db,
						db: env.AUDIT_DB,
						actorUserId: null,
						actorUsername: null,
						credentialId: null,
						credentialKind: null,
					},
					{
						orgId: source.user_id,
						action: 'credential.mapping.update',
						resourceType: 'package',
						resourceId: source.entity_id,
						details: {
							needKey,
							reason: 'legacy_migration_grandfathered',
							baselineCommit: evidence.servingCommit,
							servingCommit: commit,
						},
					},
				)
				return [
					db
						.prepare(
							`INSERT INTO credential_mappings (
						id, org_id, package_id, need_key, target, person_user_id, enablement_id,
						credential_ids_json, grandfathered_json, created_at, updated_at
					)
					SELECT ?5, ?2, ?1, ?6, 'org', '', '', ?7, ?8, ?9, ?9
					WHERE ${guarded}
						AND NOT EXISTS (SELECT 1 FROM credential_mappings
							WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?6)
						AND NOT EXISTS (${removalDecision})
						AND NOT EXISTS (${pendingMappingHistory})
						AND NOT EXISTS (${deniedDecision})
						AND (?16 = 0 OR (
							(SELECT COUNT(*) FROM credential_mappings
								WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?15) = 1
							AND EXISTS (SELECT 1 FROM credential_mappings
								WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?15
									AND target = 'org' AND grandfathered_json IS NULL
									AND credential_ids_json = ?7)
						))
						AND (?16 <> 0 OR NOT EXISTS (SELECT 1 FROM credential_mappings
							WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?15))
						AND NOT EXISTS (${pendingApprovalDecision})
						AND EXISTS (SELECT 1 FROM credentials
							WHERE id = ?10 AND org_id = ?2 AND name = ?11 AND kind = ?12 AND deleted_at IS NULL)
						AND (SELECT COUNT(*) FROM credentials
							WHERE org_id = ?2 AND name = ?11 AND kind = ?12 AND deleted_at IS NULL) = 1
						AND EXISTS (SELECT 1 FROM ${kind === 'secret' ? 'secret_entries' : 'user_integrations'}
							WHERE id = ?10 AND policy_changed_at = ?13)
					ON CONFLICT DO NOTHING`,
						)
						.bind(
							source.entity_id,
							source.user_id,
							source.id,
							commit,
							mappingIds.get(needKey)!,
							needKey,
							JSON.stringify([credentialId]),
							JSON.stringify(restriction),
							audit.payload.createdAt,
							credentialId,
							credentialName,
							kind === 'oauth' ? 'integration' : 'secret',
							credentialWriteFence,
							evidence.servingCommit,
							legacyNeed,
							legacyMapped ? 1 : 0,
						),
					orgAuditOutboxInsertStatement(db, audit, { onlyIfChanged: true }),
				]
			},
		),
		...auditOutcomes,
	]
}

function prepareMigrationOutcomeAudit(input: {
	env: Env
	source: EntitySourceRow
	commit: string
	outcome: LegacyMigrationOutcome
	guarded: string
	mappingId: string | undefined
}) {
	const { env, source, commit, outcome, guarded, mappingId } = input
	const { payload } = planOrgAuditOutbox(
		{
			appDb: env.APP_DB,
			db: env.AUDIT_DB,
			actorUserId: null,
			actorUsername: null,
			credentialKind: null,
			credentialId: null,
		},
		{
			orgId: source.user_id,
			action: migrationAuditAction,
			resourceType: 'package',
			resourceId: source.entity_id,
			details: {
				...outcome,
				servingCommit: commit,
				baselineCommit: source.serving_commit,
			},
		},
	)
	const details = JSON.parse(payload.detailsJson!)
	const withOutcome = (value: Partial<LegacyMigrationOutcome>) =>
		JSON.stringify({
			...payload,
			detailsJson: JSON.stringify({ ...details, ...value }),
		})
	return env.APP_DB.prepare(
		`INSERT INTO org_audit_outbox (id, org_id, payload_json, created_at)
		SELECT ?5, ?2, CASE WHEN ?6 IS NOT NULL AND EXISTS (
			SELECT 1 FROM credential_mappings WHERE id = ?6
		) THEN ?7 ELSE ?8 END, ?9 WHERE ${guarded}`,
	).bind(
		source.entity_id,
		source.user_id,
		source.id,
		commit,
		payload.id,
		mappingId ?? null,
		withOutcome({ outcome: 'bound', reason: null }),
		withOutcome(
			mappingId
				? { outcome: 'approval_required', reason: 'write_guard_refused' }
				: {},
		),
		payload.createdAt,
	)
}

async function readServingLegacyMigrationOutcomes(input: {
	env: Env
	orgId: string
	packageId: string
	commit: string
}) {
	const { env, orgId, packageId, commit } = input
	const pending = await env.APP_DB.prepare(
		`SELECT json_extract(payload_json, '$.detailsJson') AS details, created_at
		FROM org_audit_outbox WHERE org_id = ?
			AND json_extract(payload_json, '$.action') = ?
			AND json_extract(payload_json, '$.resourceId') = ?
			AND json_extract(json_extract(payload_json, '$.detailsJson'), '$.servingCommit') = ?
		ORDER BY created_at DESC, rowid DESC`,
	)
		.bind(orgId, migrationAuditAction, packageId, commit)
		.all<{ details: string; created_at: string }>()
	const delivered = await env.AUDIT_DB.prepare(
		`SELECT details_json AS details, created_at FROM org_audit_events WHERE org_id = ? AND action = ?
			AND resource_type = 'package' AND resource_id = ?
			AND json_extract(details_json, '$.servingCommit') = ?
		ORDER BY created_at DESC, rowid DESC`,
	)
		.bind(orgId, migrationAuditAction, packageId, commit)
		.all<{ details: string; created_at: string }>()
	const outcomes = new Map<string, LegacyMigrationOutcome>()
	const newestFirst = [...pending.results, ...delivered.results].sort((a, b) =>
		b.created_at.localeCompare(a.created_at),
	)
	for (const { details } of newestFirst) {
		const parsed = legacyMigrationOutcomeSchema.safeParse(JSON.parse(details))
		if (parsed.success && !outcomes.has(parsed.data.needKey))
			outcomes.set(parsed.data.needKey, parsed.data)
	}
	return [...outcomes.values()]
}

export async function servingLegacyMigrationPublishFields(
	input: Parameters<typeof readServingLegacyMigrationOutcomes>[0],
) {
	if (!input.env.AUDIT_DB) return {}
	try {
		const outcomes = await readServingLegacyMigrationOutcomes(input)
		return outcomes.length ? { legacy_credential_migration: outcomes } : {}
	} catch (error) {
		reportHandledError('read-publish-legacy-migration-outcomes', error)
		return {}
	}
}

export async function loadLegacyMigrationApprovalKeys(input: {
	db: D1Database
	orgId: OwnerId
	packageId: string
	needKey?: string
	commit?: string | null
}) {
	const rows = await input.db
		.prepare(
			`SELECT a.need_key FROM legacy_credential_migration_approvals a
		WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.approved = 0
			AND (?3 IS NULL OR a.need_key = ?3)
			AND EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = a.source_id AND a.commit_sha = COALESCE(?4, s.serving_commit, s.published_commit))`,
		)
		.bind(
			input.packageId,
			input.orgId,
			input.needKey ?? null,
			input.commit ?? null,
		)
		.all<{ need_key: string }>()
	return new Set(rows.results.map(({ need_key }) => need_key))
}

export function prepareAssertLegacyMigrationServingCommit(input: {
	db: D1Database
	orgId: OwnerId
	packageId: string
	sourceId: string
	commit: string
	needsRevision: string | null
}) {
	return input.db
		.prepare(
			`SELECT CASE WHEN EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = ?3 AND s.serving_commit = ?4)
				AND (SELECT revision FROM package_app_credential_needs
					WHERE package_id = ?1 AND org_id = ?2 AND source_id = ?3
						AND published_commit = ?4) IS ?5
				THEN 1 ELSE json('legacy migration serving needs changed') END AS unchanged`,
		)
		.bind(
			input.packageId,
			input.orgId,
			input.sourceId,
			input.commit,
			input.needsRevision,
		)
}

export function prepareApproveLegacyMigrationNeeds(input: {
	db: D1Database
	orgId: OwnerId
	packageId: string
	commit: string
	needKeys: ReadonlyArray<string>
}) {
	return input.db
		.prepare(
			`UPDATE legacy_credential_migration_approvals AS a
		SET approved = 1
		WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.commit_sha = ?3
			AND a.approved = 0 AND a.need_key IN (SELECT value FROM json_each(?4))
			AND EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = a.source_id AND s.serving_commit = ?3)`,
		)
		.bind(
			input.packageId,
			input.orgId,
			input.commit,
			JSON.stringify(input.needKeys),
		)
}
