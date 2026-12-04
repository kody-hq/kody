// soft-delete-read-filter: opt-out — revoked grant rows prevent re-granting.
import {
	isGrantablePermission,
	permissionsForCreator,
} from '@kody-internal/shared/grant-presets.ts'
import {
	orgPermissions,
	orgRolePermissions,
	type OrgGrantResourceType,
	type OrgPermission,
	type OrgResourceType,
} from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	compileAccessForConfer,
	resourceGrantKey,
} from '#worker/authorization/access-compile.ts'
import { checkEnablementContinuity } from '#worker/enablements/run-gate.ts'
import { fileStoreRpc } from '#worker/files/client.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import { insertBackfillGrant } from './access-writes.ts'
import { listCreations } from './creator-access-backfill.ts'
import {
	auditDatabaseFromEnvOrThrow,
	orgAuditWriterForPerson,
} from './org-audit.ts'

const source = 'unified-resource-permissions'
const pageSize = 25
type Member = { user_id: string; role: OrgRole }
type Resource = {
	type: OrgGrantResourceType
	id: string
	family: OrgResourceType
	creator: string | null
	reveal?: boolean
}

const noImplicitPermission = new Set<OrgPermission>([
	'execution_context:execute',
	'execution_context:command',
	'machine_capability:use',
	'integration:read',
])

function floorPermissions(resource: Resource) {
	return orgPermissions.filter(
		(permission) =>
			isGrantablePermission(resource.family, permission) &&
			!noImplicitPermission.has(permission) &&
			(permission !== 'secret:read' || resource.reveal),
	)
}

async function inventory(env: Env, orgId: string): Promise<Array<Resource>> {
	const ownerId = ownerIdFromStored(orgId)
	const creations = await listCreations(auditDatabaseFromEnvOrThrow(env), orgId)
	const creators = new Map(
		creations.map((entry) => [
			resourceGrantKey(entry.kind, entry.resourceId),
			entry.creatorUserId,
		]),
	)
	const { results: memoryCreators } = await auditDatabaseFromEnvOrThrow(env)
		.prepare(
			`SELECT resource_id, actor_user_id FROM org_audit_events
		WHERE org_id = ? AND result = 'success' AND action = 'memory.created' AND actor_user_id IS NOT NULL
		ORDER BY created_at DESC, id DESC`,
		)
		.bind(orgId)
		.all<{ resource_id: string; actor_user_id: string }>()
	for (const row of memoryCreators)
		creators.set(resourceGrantKey('memory', row.resource_id), row.actor_user_id)
	const tables = [
		[
			`SELECT id, NULL AS creator FROM saved_packages WHERE user_id = ? AND deleted_at IS NULL`,
			'package',
			'package',
		],
		[
			`SELECT id, NULL AS creator FROM saved_packages WHERE user_id = ? AND has_app = 1 AND deleted_at IS NULL`,
			'app',
			'app',
		],
		[
			`SELECT e.id, NULL AS creator FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
			WHERE b.user_id = ? AND b.deleted_at IS NULL AND e.deleted_at IS NULL`,
			'credential',
			'secret',
			true,
		],
		[
			`SELECT id, NULL AS creator FROM secret_provider_bindings WHERE user_id = ? AND deleted_at IS NULL`,
			'credential',
			'secret',
			true,
		],
		[
			`SELECT id, NULL AS creator FROM user_integrations WHERE user_id = ? AND deleted_at IS NULL`,
			'credential',
			'integration',
		],
		[
			`SELECT id, NULL AS creator FROM mcp_server_settings WHERE user_id = ? AND deleted_at IS NULL`,
			'credential',
			'integration',
		],
		[
			`SELECT id, NULL AS creator FROM mcp_memories WHERE user_id = ? AND deleted_at IS NULL AND status IN ('active', 'archived')`,
			'memory',
			'memory',
		],
		[
			`SELECT id, NULL AS creator FROM email_inboxes WHERE user_id = ? AND deleted_at IS NULL`,
			'email',
			'email',
		],
		[
			`SELECT id, operator_user_id AS creator FROM execution_contexts WHERE org_id = ? AND revoked_at IS NULL`,
			'execution_context',
			'execution_context',
		],
		[
			`SELECT c.id, NULL AS creator FROM execution_context_org_attachments a JOIN execution_contexts c ON c.id = a.context_id
			WHERE a.org_id = ? AND c.revoked_at IS NULL`,
			'execution_context',
			'execution_context',
		],
	] as const
	const results = await env.APP_DB.batch<{
		id: string
		creator: string | null
	}>(tables.map(([sql]) => env.APP_DB.prepare(sql).bind(orgId)))
	const resources = new Map<string, Resource>()
	const add = (resource: Resource) => {
		const key = resourceGrantKey(resource.type, resource.id)
		const previous = resources.get(key)
		if (
			previous &&
			(previous.family !== resource.family || resource.type === 'credential')
		) {
			throw new Error(`Ambiguous resource in permission inventory: ${key}`)
		}
		if (!previous) resources.set(key, resource)
	}
	for (const [index, [, type, family, reveal]] of tables.entries()) {
		for (const row of results[index]?.results ?? []) {
			const auditKey = resourceGrantKey(
				type === 'app' ? 'package' : type,
				row.id,
			)
			add({
				type,
				family,
				id: row.id,
				creator: row.creator ?? creators.get(auditKey) ?? null,
				reveal,
			})
		}
	}
	const files = await withDeadline(
		{ label: 'file permission inventory', timeoutMs: 15_000 },
		() => fileStoreRpc(env, ownerId).permissionBackfillInventory(ownerId),
	)
	for (const file of files) {
		add({ ...file, type: 'file', family: 'file' })
	}
	for (const job of await jobsData(env).listJobsForUser({ userId: orgId })) {
		if (job.deleting_at) continue
		add({
			id: job.id,
			type: 'job',
			family: 'job',
			creator: job.created_by_user_id ?? orgId,
		})
	}
	return [...resources.values()]
}

async function loadOrgPlan(env: Env, orgId: string) {
	const db = env.APP_DB
	const [resources, membersResult, grantsResult] = await Promise.all([
		inventory(env, orgId),
		db
			.prepare(`SELECT m.user_id, m.role FROM org_memberships m
			JOIN users u ON u.stable_user_id = m.user_id
			WHERE m.org_id = ? AND m.deleted_at IS NULL AND u.deleted_at IS NULL
			AND u.deleting_at IS NULL AND u.suspended_at IS NULL`)
			.bind(orgId)
			.all<Member>(),
		// Both live and revoked grants are relevant: do not restore a revoked grant.
		db
			.prepare(`SELECT subject_id, resource_type, resource_id, backfill_source, deleted_at
			FROM grants WHERE org_id = ? AND subject_type = 'user'`)
			.bind(orgId)
			.all<{
				subject_id: string
				resource_type: string
				resource_id: string
				backfill_source: string | null
				deleted_at: string | null
			}>(),
	])
	const key = (userId: string, type: string, id: string) =>
		JSON.stringify([type, id, userId])
	const prior = new Map<
		string,
		{ any: boolean; tagged: boolean; liveTagged: boolean }
	>()
	for (const grant of grantsResult.results) {
		const id = key(grant.subject_id, grant.resource_type, grant.resource_id)
		const state = prior.get(id) ?? {
			any: false,
			tagged: false,
			liveTagged: false,
		}
		state.any = true
		if (grant.backfill_source === source) {
			state.tagged = true
			state.liveTagged ||= grant.deleted_at === null
		}
		prior.set(id, state)
	}
	const members = membersResult.results
	const privileged = members.filter(
		(member) => member.role === 'owner' || member.role === 'admin',
	)
	const byId = new Map(members.map((member) => [member.user_id, member]))
	const permanent = new Map<
		string,
		Awaited<ReturnType<typeof compileAccessForConfer>>['through']
	>()
	const now = new Date().toISOString()
	for (const member of privileged) {
		const { through } = await compileAccessForConfer({
			db,
			orgId: ownerIdFromStored(orgId),
			userId: member.user_id,
			now,
			through: null,
		})
		permanent.set(member.user_id, through)
	}
	const plan = []
	for (const resource of resources) {
		const creator = resource.creator ? byId.get(resource.creator) : null
		const subjects =
			creator && !privileged.includes(creator)
				? [...privileged, creator]
				: privileged
		for (const member of subjects) {
			const id = key(member.user_id, resource.type, resource.id)
			const existing = prior.get(id)
			if (existing?.tagged) continue
			const hasFloor = member.role === 'owner' || member.role === 'admin'
			const access = permanent.get(member.user_id)
			const permissions = hasFloor
				? floorPermissions(resource).filter(
						(permission) =>
							!access?.orgPermissions.has(permission) &&
							!access?.resourcePermissions
								.get(resourceGrantKey(resource.type, resource.id))
								?.has(permission),
					)
				: existing?.any
					? []
					: permissionsForCreator(resource.family, resource.reveal)
			if (permissions.length) plan.push({ id, resource, member, permissions })
		}
	}
	plan.sort((left, right) =>
		left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
	)
	return {
		plan,
		resources,
		privileged,
		written: Array.from(prior.values()).filter((state) => state.liveTagged)
			.length,
	}
}

export async function backfillUnifiedPermissions(input: {
	env: Env
	orgId?: string
	cursor?: { orgId: string; afterGrant: string | null }
	mode: 'dry_run' | 'apply'
	actorUserId?: string
}) {
	const db = input.env.APP_DB
	const orgId = input.orgId
	const cursor = input.cursor
	if (orgId && cursor && cursor.orgId !== orgId)
		throw new Error('Backfill cursor org mismatch.')
	const org = await db
		.prepare(`SELECT o.id FROM orgs o WHERE
		((?1 IS NOT NULL AND o.id = ?1) OR (?1 IS NULL AND o.id > ?2))
		${andActiveOrgSql('o')} ORDER BY o.id LIMIT 1`)
		.bind(
			orgId ?? (cursor?.afterGrant ? cursor.orgId : null),
			cursor?.orgId ?? '',
		)
		.first<{ id: string }>()
	if (!org)
		return {
			orgId: null,
			planned: 0,
			written: 0,
			applied: 0,
			nextCursor: null,
			grants: [],
		}
	const snapshot = await loadOrgPlan(input.env, org.id)
	const complete = await db
		.prepare(
			'SELECT 1 FROM unified_permission_backfill_progress WHERE org_id = ?',
		)
		.bind(org.id)
		.first()
	const afterGrant = cursor?.afterGrant
	const all = snapshot.plan.filter(
		(grant) => !afterGrant || grant.id > afterGrant,
	)
	const page = complete ? [] : all.slice(0, pageSize)
	let applied = 0
	if (input.mode === 'apply' && !complete) {
		const audit = orgAuditWriterForPerson(input.env, {
			userId: input.actorUserId ?? null,
		})
		for (const grant of page) {
			const { changed } = await insertBackfillGrant({
				db,
				audit,
				orgId: org.id,
				resourceType: grant.resource.type,
				resourceId: grant.resource.id,
				subject: { type: 'user', id: grant.member.user_id },
				permissions: grant.permissions,
				backfillSource: source,
				createdByUserId: input.actorUserId ?? grant.member.user_id,
				expectedRole: grant.member.role,
			})
			if (changed) applied += 1
		}
		if (all.length <= page.length) {
			const outstanding = await loadOrgPlan(input.env, org.id)
			if (outstanding.plan.length > 0) {
				throw new Error(
					'Backfill inventory changed; restart this org from the first page.',
				)
			}
			await db
				.prepare(
					`INSERT INTO unified_permission_backfill_progress (org_id, completed_at)
				VALUES (?, ?) ON CONFLICT (org_id) DO NOTHING`,
				)
				.bind(org.id, new Date().toISOString())
				.run()
		}
	}
	const last = page.at(-1)
	return {
		orgId: org.id,
		planned: complete ? 0 : snapshot.plan.length,
		written: snapshot.written,
		applied,
		grants: page,
		nextCursor:
			all.length > page.length && last
				? { orgId: org.id, afterGrant: last.id }
				: orgId
					? null
					: { orgId: org.id, afterGrant: null },
	}
}

export async function verifyUnifiedPermissions(input: {
	env: Env
	orgId: string
}) {
	const { env, orgId } = input
	const { privileged, resources } = await loadOrgPlan(env, orgId)
	const failures = []
	const expectedDeltas = []
	let decisions = 0
	for (const member of privileged) {
		const { current } = await compileAccessForConfer({
			db: env.APP_DB,
			orgId: ownerIdFromStored(orgId),
			userId: member.user_id,
			now: new Date().toISOString(),
			through: null,
		})
		for (const permission of orgRolePermissions) {
			const before = member.role === 'owner' || permission !== 'org:delete'
			const after = current.orgPermissions.has(permission)
			decisions += 1
			if (before !== after)
				failures.push({
					userId: member.user_id,
					permission,
					resource: null,
					before,
					after,
				})
		}
		for (const resource of resources) {
			const key = resourceGrantKey(resource.type, resource.id)
			for (const permission of floorPermissions(resource)) {
				decisions += 1
				const after =
					current.orgPermissions.has(permission) ||
					current.resourcePermissions.get(key)?.has(permission) === true
				if (!after)
					failures.push({
						userId: member.user_id,
						permission,
						resource: key,
						before: true,
						after,
					})
			}
		}
		if (member.role === 'admin') {
			expectedDeltas.push({
				userId: member.user_id,
				kind: 'unmappable_bypass_removed' as const,
			})
			const orgWideAtoms = expectedOrgWideDeltas.filter(
				(permission) => !current.orgPermissions.has(permission),
			)
			for (const permission of orgWideAtoms) {
				expectedDeltas.push({
					userId: member.user_id,
					kind: 'org_wide_floor_removed' as const,
					permission,
				})
			}
		}
	}
	const enablements = await checkEnablementContinuity({ env, orgId })
	return { orgId, decisions, failures, expectedDeltas, enablements }
}

const expectedOrgWideDeltas = [
	'job:read',
	'job:execute',
	'job:write',
	'email:read',
	'email:send',
	'email:write',
	'email:delete',
	'secret:use',
	'secret:write',
	'secret:delete',
	'integration:view',
	'integration:write',
	'integration:delete',
	'integration:manage_access',
	'package:read',
	'package:write',
] as const satisfies ReadonlyArray<OrgPermission>
