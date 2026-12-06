// soft-delete-read-filter: opt-out — revoked grant rows prevent re-granting.
import {
	isGrantablePermission,
	permissionsForCreator,
} from '@kody-internal/shared/grant-presets.ts'
import {
	orgPermissions,
	type OrgGrantResourceType,
	type OrgPermission,
	type OrgResourceType,
} from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { z } from 'zod'
import {
	compileAccessForConfer,
	resourceGrantKey,
} from '#worker/authorization/access-compile.ts'
import { verifyEnablementPermissionPage } from '#worker/enablements/run-gate.ts'
import { fileStoreRpc } from '#worker/files/client.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import { insertBackfillGrant } from './access-writes.ts'
import {
	auditDatabaseFromEnvOrThrow,
	orgAuditWriterForPerson,
} from './org-audit.ts'
import {
	checkpointBackfill,
	completeVerifiedBackfill,
	stageBackfillInventoryPage,
	type BackfillProgress,
} from './unified-permission-backfill-ledger.ts'
import { preflightEnablementCredentials } from './unified-permission-credential-preflight.ts'
import { pageEnablementsForPermissionBackfill } from '#worker/enablements/repo.ts'

const source = 'unified-resource-permissions'
type Member = { user_id: string; role: OrgRole }
type Resource = {
	type: OrgGrantResourceType
	id: string
	family: OrgResourceType
	creator: string | null
	createdAt: string
	reveal?: boolean
}

const noImplicitPermission = new Set<OrgPermission>([
	'execution_context:execute',
	'execution_context:command',
	'machine_capability:use',
])

function floorPermissions(resource: Resource) {
	return orgPermissions.filter(
		(permission) =>
			isGrantablePermission(resource.family, permission) &&
			!noImplicitPermission.has(permission) &&
			(permission !== 'secret:read' || resource.reveal),
	)
}

const inventoryTables = [
	[
		`SELECT id, NULL AS creator, created_at FROM saved_packages WHERE user_id = ? AND deleted_at IS NULL`,
		'package',
		'package',
	],
	[
		`SELECT id, NULL AS creator, created_at FROM saved_packages WHERE user_id = ? AND has_app = 1 AND deleted_at IS NULL`,
		'app',
		'app',
	],
	[
		`SELECT e.id, NULL AS creator, e.created_at FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
		WHERE b.user_id = ? AND b.deleted_at IS NULL AND e.deleted_at IS NULL`,
		'credential',
		'secret',
		true,
	],
	[
		`SELECT id, NULL AS creator, created_at FROM secret_provider_bindings WHERE user_id = ? AND deleted_at IS NULL`,
		'credential',
		'secret',
		true,
	],
	[
		`SELECT id, NULL AS creator, created_at FROM user_integrations WHERE user_id = ? AND deleted_at IS NULL`,
		'credential',
		'integration',
	],
	[
		`SELECT id, NULL AS creator, created_at FROM user_oauth_apps WHERE user_id = ? AND deleted_at IS NULL`,
		'credential',
		'integration',
	],
	[
		`SELECT id, NULL AS creator, created_at FROM mcp_server_settings WHERE user_id = ? AND deleted_at IS NULL`,
		'credential',
		'integration',
	],
	[
		`SELECT id, NULL AS creator, created_at FROM mcp_memories WHERE user_id = ? AND deleted_at IS NULL AND status IN ('active', 'archived')`,
		'memory',
		'memory',
	],
	[
		`SELECT id, NULL AS creator, created_at FROM email_inboxes WHERE user_id = ? AND deleted_at IS NULL`,
		'email',
		'email',
	],
	[
		`SELECT id, operator_user_id AS creator, created_at FROM execution_contexts WHERE org_id = ? AND revoked_at IS NULL`,
		'execution_context',
		'execution_context',
	],
	[
		`SELECT c.id, NULL AS creator, a.created_at FROM execution_context_org_attachments a JOIN execution_contexts c ON c.id = a.context_id
		WHERE a.org_id = ? AND c.revoked_at IS NULL`,
		'execution_context',
		'execution_context',
	],
	[
		`SELECT mc.id, NULL AS creator, mc.created_at FROM machine_capabilities mc
		JOIN execution_contexts c ON c.id = mc.context_id
		WHERE mc.removed_at IS NULL AND c.revoked_at IS NULL AND (
			c.org_id = ?1 OR EXISTS (
				SELECT 1 FROM execution_context_org_attachments a WHERE a.context_id = c.id AND a.org_id = ?1
			)
		)`,
		'machine_capability',
		'machine_capability',
	],
] as const

const inventoryPageSize = 25
const applyMemberPageSize = 8
const fileSource = inventoryTables.length
const jobSource = fileSource + 1
const inventoryCursorSchema = z.object({
	source: z.number().int().min(0).max(jobSource),
	after: z.string().nullable(),
})
type InventoryCursor = z.infer<typeof inventoryCursorSchema>

const applyCursorSchema = z.object({
	type: z.string(),
	id: z.string(),
	afterMember: z.string().nullable(),
})

const verifyCursorSchema = z.object({
	epoch: z.number(),
	resource: applyCursorSchema.nullable().optional(),
	after: z.string(),
})

export async function verifyNextUnifiedPermissionPage(
	env: Env,
	previous: BackfillProgress,
) {
	if (previous.phase !== 'verify' || previous.failed_at !== null)
		throw new Error('Backfill ledger is not ready to verify grants.')
	const db = env.APP_DB
	const orgId = previous.org_id
	const org = await db
		.prepare(
			`SELECT o.access_epoch, EXISTS (SELECT 1 FROM unified_permission_backfill_inventory i
		 WHERE i.org_id = o.id AND i.identity_conflict = 1) AS ambiguous
		 FROM orgs o WHERE o.id = ? ${andActiveOrgSql('o')}`,
		)
		.bind(orgId)
		.first<{ access_epoch: number; ambiguous: number }>()
	if (!org) throw new Error('The organization is not active.')
	if (org.ambiguous)
		throw new Error('Ambiguous resource identities prevent activation.')
	const cursor =
		previous.cursor_json === null
			? { epoch: org.access_epoch, after: '' }
			: verifyCursorSchema.parse(JSON.parse(previous.cursor_json))
	if (cursor.epoch !== org.access_epoch)
		return checkpointBackfill({
			db,
			previous,
			phase: 'verify',
			cursorJson: null,
			planned: 0,
			applied: 0,
		})
	if (cursor.resource !== undefined || previous.cursor_json === null) {
		const page = await processResourcePage(
			env,
			previous,
			cursor.resource ?? null,
			{ verify: true },
		)
		return checkpointBackfill({
			db,
			previous,
			phase: 'verify',
			planned: 0,
			applied: 0,
			cursorJson: JSON.stringify({
				epoch: cursor.epoch,
				after: '',
				...(page.next ? { resource: page.next } : {}),
			}),
		})
	}
	const enablements = await pageEnablementsForPermissionBackfill(
		db,
		orgId,
		cursor.after,
	)
	const reportedCredentialFailures = new Set<string>()
	for (const enablement of enablements) {
		const { applied, verified, unresolved } =
			await preflightEnablementCredentials(env, enablement, cursor.epoch)
		if (!verified || unresolved) reportedCredentialFailures.add(enablement.id)
		if (applied) {
			return checkpointBackfill({
				db,
				previous,
				phase: 'verify',
				cursorJson: null,
				planned: applied,
				applied,
			})
		}
	}
	const page = await verifyEnablementPermissionPage(env, orgId, cursor.after)
	if (
		page.failures.some(
			(failure) =>
				!failure.credential || !reportedCredentialFailures.has(failure.id),
		)
	)
		throw new Error(
			'One or more enablements would lose access after activation.',
		)
	if (page.next === null) {
		const complete = await completeVerifiedBackfill(db, previous, cursor.epoch)
		if (complete) return complete
	}
	return checkpointBackfill({
		db,
		previous,
		phase: 'verify',
		planned: 0,
		applied: 0,
		cursorJson:
			page.next === null
				? null
				: JSON.stringify({ epoch: cursor.epoch, after: page.next }),
	})
}

type StagedResource = {
	resource_type: OrgGrantResourceType
	resource_id: string
	family: OrgResourceType
	creator_user_id: string | null
	reveal: number
	identity_conflict: number
}

export async function applyNextUnifiedPermissionPage(
	env: Env,
	previous: BackfillProgress,
	actorUserId?: string,
) {
	if (previous.phase !== 'apply' || previous.failed_at !== null)
		throw new Error('Backfill ledger is not ready to apply grants.')
	const cursor =
		previous.cursor_json === null
			? null
			: applyCursorSchema.parse(JSON.parse(previous.cursor_json))
	const page = await processResourcePage(env, previous, cursor, {
		verify: false,
		actorUserId,
	})
	return checkpointBackfill({
		db: env.APP_DB,
		previous,
		phase: page.next ? 'apply' : 'verify',
		cursorJson: page.next ? JSON.stringify(page.next) : null,
		planned: page.planned,
		applied: page.applied,
	})
}

async function processResourcePage(
	env: Env,
	previous: BackfillProgress,
	cursor: z.infer<typeof applyCursorSchema> | null,
	options: { verify: true } | { verify: false; actorUserId?: string },
) {
	const db = env.APP_DB
	const orgId = previous.org_id
	const resource = await db
		.prepare(
			`SELECT resource_type, resource_id, family, creator_user_id, reveal, identity_conflict
		 FROM unified_permission_backfill_inventory WHERE org_id = ?1
		 AND ((resource_type, resource_id) > (?2, ?3)
			OR (?4 IS NOT NULL AND (resource_type, resource_id) = (?2, ?3)))
		 ORDER BY resource_type, resource_id LIMIT 1`,
		)
		.bind(
			orgId,
			cursor?.type ?? '',
			cursor?.id ?? '',
			cursor?.afterMember ?? null,
		)
		.first<StagedResource>()
	const advance = (
		next: z.infer<typeof applyCursorSchema> | null,
		planned = 0,
		applied = 0,
	) => ({ next, planned, applied })
	if (!resource) return advance(null)
	const target = { type: resource.resource_type, id: resource.resource_id }
	if (resource.identity_conflict || target.type === 'credential')
		return advance({ ...target, afterMember: null })
	const afterMember =
		cursor?.type === target.type && cursor.id === target.id
			? cursor.afterMember
			: null
	const creator =
		target.type === 'execution_context' ? null : resource.creator_user_id
	const { results: members } = await db
		.prepare(
			`SELECT m.user_id, m.role,
			EXISTS (SELECT 1 FROM grants g WHERE g.org_id = ?1 AND g.resource_type = ?2
			 AND g.resource_id = ?3 AND g.subject_type = 'user' AND g.subject_id = m.user_id) AS has_grant,
			EXISTS (SELECT 1 FROM grants g WHERE g.org_id = ?1 AND g.resource_type = ?2
			 AND g.resource_id = ?3 AND g.subject_type = 'user' AND g.subject_id = m.user_id
			 AND g.backfill_source = ?4) AS has_backfill,
			EXISTS (SELECT 1 FROM grants g WHERE g.org_id = ?1 AND g.resource_type = ?2
			 AND g.resource_id = ?3 AND g.subject_type = 'user' AND g.subject_id = m.user_id
			 AND g.backfill_source = ?4 AND g.deleted_at IS NULL) AS has_live_backfill
		 FROM org_memberships m JOIN users u ON u.stable_user_id = m.user_id
		 WHERE m.org_id = ?1 AND m.user_id > ?5 AND m.deleted_at IS NULL
		 AND u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL
		 AND (m.role IN ('owner', 'admin') OR m.user_id = ?6)
		 ORDER BY m.user_id LIMIT ?7`,
		)
		.bind(
			orgId,
			target.type,
			target.id,
			source,
			afterMember ?? '',
			creator,
			applyMemberPageSize,
		)
		.all<
			Member & {
				has_grant: number
				has_backfill: number
				has_live_backfill: number
			}
		>()

	let planned = 0
	let applied = 0
	const now = new Date().toISOString()
	for (const member of members) {
		if (member.has_backfill && !options.verify) {
			planned += 1
			applied += member.has_live_backfill
			continue
		}
		const privileged = member.role === 'owner' || member.role === 'admin'
		const permissions = privileged
			? await compileAccessForConfer({
					db,
					orgId: ownerIdFromStored(orgId),
					userId: member.user_id,
					now,
					through: null,
					resource: target,
					includeManagedResourceFloor: true,
				}).then(({ through }) =>
					floorPermissions({
						...target,
						family: resource.family,
						creator,
						createdAt: now,
						reveal: Boolean(resource.reveal),
					}).filter(
						(permission) =>
							!through.orgPermissions.has(permission) &&
							!through.resourcePermissions
								.get(resourceGrantKey(target.type, target.id))
								?.has(permission),
					),
				)
			: member.has_grant
				? []
				: permissionsForCreator(resource.family, Boolean(resource.reveal))
		if (permissions.length === 0) continue
		if (options.verify)
			throw new Error('A resource would lose access after activation.')
		planned += 1
		const { changed } = await insertBackfillGrant({
			db,
			audit: orgAuditWriterForPerson(env, {
				userId: options.actorUserId ?? null,
			}),
			orgId,
			resourceType: target.type,
			resourceId: target.id,
			subject: { type: 'user', id: member.user_id },
			permissions,
			backfillSource: source,
			createdByUserId: options.actorUserId ?? member.user_id,
			expectedRole: member.role,
		})
		if (changed) applied += 1
	}
	return advance(
		{
			...target,
			afterMember:
				members.length === applyMemberPageSize ? members.at(-1)!.user_id : null,
		},
		planned,
		applied,
	)
}

export async function stageNextUnifiedPermissionInventory(
	env: Env,
	previous: BackfillProgress,
) {
	if (previous.phase !== 'inventory' || previous.failed_at !== null)
		throw new Error('Backfill ledger is not ready to stage inventory.')
	const cursor =
		previous.cursor_json === null
			? { source: 0, after: null }
			: inventoryCursorSchema.parse(JSON.parse(previous.cursor_json))
	const page = await pageUnifiedPermissionInventory(
		env,
		previous.org_id,
		cursor,
	)
	return stageBackfillInventoryPage({
		db: env.APP_DB,
		previous,
		source: cursor.source,
		nextCursor: page.next,
		resources: page.resources,
	})
}

export async function pageUnifiedPermissionInventory(
	env: Env,
	orgId: string,
	cursor: InventoryCursor = { source: 0, after: null },
): Promise<{ resources: Array<Resource>; next: InventoryCursor | null }> {
	const { source, after } = cursor
	if (source === fileSource) {
		const ownerId = ownerIdFromStored(orgId)
		const page = await withDeadline(
			{ label: 'file permission inventory page', timeoutMs: 15_000 },
			() =>
				fileStoreRpc(env, ownerId).permissionBackfillInventoryPage(
					ownerId,
					after,
					inventoryPageSize,
				),
		)
		return {
			resources: page.resources.map((file) => ({
				...file,
				type: 'file',
				family: 'file',
			})),
			next:
				page.nextCursor === null
					? { source: jobSource, after: null }
					: { source, after: page.nextCursor },
		}
	}
	if (source === jobSource) {
		const jobs = await withDeadline(
			{ label: 'job permission inventory page', timeoutMs: 15_000 },
			() =>
				jobsData(env).listJobPermissionInventory({
					userId: orgId,
					afterId: after,
					limit: inventoryPageSize,
				}),
		)
		return {
			resources: await fillInventoryCreators(
				env,
				orgId,
				jobs.map((job) => ({
					...job,
					type: 'job',
					family: 'job',
				})),
			),
			next:
				jobs.length === inventoryPageSize
					? { source, after: jobs.at(-1)!.id }
					: null,
		}
	}
	const table = inventoryTables[source]
	if (!table) throw new Error('Invalid unified permission inventory source.')
	const [sql, type, family, reveal] = table
	const { results } = await env.APP_DB.prepare(
		`SELECT * FROM (${sql}) WHERE id > ?2 ORDER BY id LIMIT ?3`,
	)
		.bind(orgId, after ?? '', inventoryPageSize)
		.all<{ id: string; creator: string | null; created_at: string }>()
	return {
		resources: await fillInventoryCreators(
			env,
			orgId,
			results.map((row) => ({
				type,
				family,
				id: row.id,
				creator: row.creator,
				createdAt: row.created_at,
				reveal,
			})),
		),
		next:
			results.length === inventoryPageSize
				? { source, after: results.at(-1)!.id }
				: { source: source + 1, after: null },
	}
}

const creatorAuditFilters = {
	package:
		"action = 'package.published' AND CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.firstPublish') = 1 ELSE 0 END",
	credential:
		"action = 'credential.created' AND CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.credentialKind') IN ('secret', 'integration', 'mcp-server') ELSE 0 END",
	job: "action = 'job.created'",
	memory: "action = 'memory.created'",
} as const

async function fillInventoryCreators(
	env: Env,
	orgId: string,
	resources: Array<Resource>,
) {
	const queries = resources.flatMap((resource, index) => {
		if (resource.creator) return []
		const kind = resource.type === 'app' ? 'package' : resource.type
		if (!Object.hasOwn(creatorAuditFilters, kind)) return []
		const filter = creatorAuditFilters[kind as keyof typeof creatorAuditFilters]
		return [
			{
				index,
				query: auditDatabaseFromEnvOrThrow(env)
					.prepare(`SELECT actor_user_id FROM org_audit_events
				WHERE org_id = ? AND resource_type = ? AND resource_id = ?
				AND result = 'success' AND actor_user_id IS NOT NULL AND ${filter}
				ORDER BY created_at, id LIMIT 1`)
					.bind(orgId, kind, resource.id),
			},
		]
	})
	if (queries.length === 0) return resources
	const results = await auditDatabaseFromEnvOrThrow(env).batch<{
		actor_user_id: string
	}>(queries.map(({ query }) => query))
	for (const [i, { index }] of queries.entries()) {
		const resource = resources[index]!
		resource.creator =
			results[i]?.results[0]?.actor_user_id ??
			(resource.type === 'job' ? orgId : null)
	}
	return resources
}
