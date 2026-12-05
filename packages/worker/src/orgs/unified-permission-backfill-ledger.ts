import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import { z } from 'zod'
import {
	credentialPreflightBlockerSql,
	verifiedUnifiedPermissionCoverageStatement,
} from './unified-permission-coverage.ts'

type BackfillPhase = 'inventory' | 'apply' | 'verify' | 'complete'

export type BackfillProgress = {
	org_id: string
	workflow_id: string
	phase: BackfillPhase
	cursor_json: string | null
	sequence: number
	planned: number
	applied: number
	failed_at: string | null
	updated_at: string
}

export const backfillProgressSchema = z.object({
	org_id: z.string(),
	workflow_id: z.string(),
	phase: z.enum(['inventory', 'apply', 'verify', 'complete']),
	cursor_json: z.string().nullable(),
	sequence: z.number(),
	planned: z.number(),
	applied: z.number(),
	failed_at: z.string().nullable(),
	updated_at: z.string(),
})

export async function requestPermissionBackfill(
	env: Env,
	orgId: string,
	actorUserId?: string,
) {
	const progress = await readBackfillProgress(env.APP_DB, orgId)
	if (progress?.phase === 'complete') {
		const stale =
			await env.APP_DB.prepare(`SELECT 1 FROM unified_permission_coverage AS c
				JOIN orgs o ON o.id = c.org_id
				WHERE c.org_id = ? AND c.activated_at IS NULL
					AND (c.verified_epoch <> o.access_epoch OR ${credentialPreflightBlockerSql})
					${andActiveOrgSql('o')}`)
				.bind(orgId)
				.first()
		if (!stale) return { workflowId: progress.workflow_id, progress }
	} else if (progress && !progress.failed_at) {
		const instance = await env.UNIFIED_PERMISSION_BACKFILL.get(
			progress.workflow_id,
		)
		const { status } = await instance.status()
		if (!['errored', 'terminated', 'complete'].includes(status))
			return { workflowId: progress.workflow_id, progress }
		if (!(await markBackfillFailed(env.APP_DB, progress))) {
			const latest = await readBackfillProgress(env.APP_DB, orgId)
			if (latest && !latest.failed_at)
				return { workflowId: latest.workflow_id, progress: latest }
		}
	}
	const instance = await env.UNIFIED_PERMISSION_BACKFILL.create({
		params: { orgId, ...(actorUserId ? { actorUserId } : {}) },
	})
	return { workflowId: instance.id, progress }
}

export async function readBackfillProgress(db: D1Database, orgId: string) {
	return db
		.prepare(
			'SELECT * FROM unified_permission_backfill_ledger WHERE org_id = ?',
		)
		.bind(orgId)
		.first<BackfillProgress>()
}

export async function startOrResumeBackfill(input: {
	db: D1Database
	orgId: string
	workflowId: string
}) {
	return input.db
		.prepare(`INSERT INTO unified_permission_backfill_ledger
			(org_id, workflow_id, phase, updated_at)
			SELECT id, ?, 'inventory', ? FROM orgs o WHERE id = ?
			${andActiveOrgSql('o')}
			ON CONFLICT (org_id) DO UPDATE SET
				workflow_id = excluded.workflow_id,
				phase = CASE WHEN unified_permission_backfill_ledger.phase = 'complete'
					THEN 'verify' ELSE unified_permission_backfill_ledger.phase END,
				failed_at = NULL,
				updated_at = excluded.updated_at
			WHERE (unified_permission_backfill_ledger.phase <> 'complete'
				AND (unified_permission_backfill_ledger.failed_at IS NOT NULL
				OR unified_permission_backfill_ledger.workflow_id = excluded.workflow_id))
				OR (unified_permission_backfill_ledger.phase = 'complete' AND EXISTS (
					SELECT 1 FROM unified_permission_coverage c JOIN orgs o ON o.id = c.org_id
					WHERE c.org_id = excluded.org_id AND c.activated_at IS NULL
						AND (c.verified_epoch <> o.access_epoch OR ${credentialPreflightBlockerSql})
				))
			RETURNING *`)
		.bind(input.workflowId, new Date().toISOString(), input.orgId)
		.first<BackfillProgress>()
}

type Checkpoint = {
	db: D1Database
	previous: BackfillProgress
	phase: BackfillPhase
	cursorJson: string | null
	planned: number
	applied: number
}

function checkpointStatement(input: Checkpoint) {
	return input.db
		.prepare(`UPDATE unified_permission_backfill_ledger SET
			phase = ?, cursor_json = ?, sequence = sequence + 1,
			planned = planned + ?, applied = applied + ?, updated_at = ?
			WHERE org_id = ? AND workflow_id = ? AND sequence = ?
				AND failed_at IS NULL AND phase <> 'complete'
			RETURNING *`)
		.bind(
			input.phase,
			input.cursorJson,
			input.planned,
			input.applied,
			new Date().toISOString(),
			input.previous.org_id,
			input.previous.workflow_id,
			input.previous.sequence,
		)
}

export async function checkpointBackfill(input: Checkpoint) {
	return checkpointStatement(input).first<BackfillProgress>()
}

export async function completeVerifiedBackfill(
	db: D1Database,
	previous: BackfillProgress,
	epoch: number,
) {
	const { org_id: orgId, workflow_id: workflowId, sequence } = previous
	const [, complete] = await db.batch<BackfillProgress>([
		verifiedUnifiedPermissionCoverageStatement({
			db,
			orgId,
			epoch,
			verifiedAt: new Date().toISOString(),
			checkpoint: { workflowId, sequence },
		}),
		db
			.prepare(`UPDATE unified_permission_backfill_ledger SET phase = 'complete',
			sequence = sequence + 1, cursor_json = NULL, updated_at = ?1
			WHERE org_id = ?2 AND workflow_id = ?3 AND sequence = ?4
			AND phase = 'verify' AND failed_at IS NULL AND changes() = 1 RETURNING *`)
			.bind(new Date().toISOString(), orgId, workflowId, sequence),
	])
	return complete?.results[0] ?? null
}

export async function stageBackfillInventoryPage(input: {
	db: D1Database
	previous: BackfillProgress
	source: number
	nextCursor: object | null
	resources: ReadonlyArray<{
		type: string
		id: string
		family: string
		creator: string | null
		createdAt: string
		reveal?: boolean
	}>
}) {
	const { db, previous } = input
	if (previous.phase !== 'inventory' || input.resources.length > 25)
		throw new Error('Invalid unified permission inventory checkpoint.')
	const results = await db.batch<BackfillProgress>([
		...input.resources.map((resource) =>
			db
				.prepare(`INSERT INTO unified_permission_backfill_inventory
					(org_id, resource_type, resource_id, source, family, creator_user_id, created_at, reveal)
					SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE EXISTS (
						SELECT 1 FROM unified_permission_backfill_ledger
						WHERE org_id = ?1 AND workflow_id = ?9 AND sequence = ?10
							AND phase = 'inventory' AND failed_at IS NULL
					)
					ON CONFLICT (org_id, resource_type, resource_id) DO UPDATE SET
						identity_conflict = unified_permission_backfill_inventory.identity_conflict OR
							unified_permission_backfill_inventory.family <> excluded.family OR
							(excluded.resource_type = 'credential' AND
							 unified_permission_backfill_inventory.source <> excluded.source)`)
				.bind(
					previous.org_id,
					resource.type,
					resource.id,
					input.source,
					resource.family,
					resource.creator,
					resource.createdAt,
					resource.reveal ? 1 : 0,
					previous.workflow_id,
					previous.sequence,
				),
		),
		checkpointStatement({
			db,
			previous,
			phase: input.nextCursor === null ? 'apply' : 'inventory',
			cursorJson:
				input.nextCursor === null ? null : JSON.stringify(input.nextCursor),
			planned: 0,
			applied: 0,
		}),
	])
	return results.at(-1)?.results[0] ?? null
}

export async function markBackfillFailed(
	db: D1Database,
	progress: BackfillProgress,
) {
	const now = new Date().toISOString()
	return db
		.prepare(`UPDATE unified_permission_backfill_ledger SET
			failed_at = ?1, updated_at = ?1
			WHERE org_id = ?2 AND workflow_id = ?3 AND sequence = ?4
				AND failed_at IS NULL AND phase <> 'complete'
			RETURNING *`)
		.bind(now, progress.org_id, progress.workflow_id, progress.sequence)
		.first<BackfillProgress>()
}
