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
	type CompiledAccess,
} from '#worker/authorization/access-compile.ts'
import { checkEnablementContinuity } from '#worker/enablements/run-gate.ts'
import { loadTriggerPicks } from '#worker/enablements/credential-mapping-pause.ts'
import { listEnablementsForOrg } from '#worker/enablements/repo.ts'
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
	createdAt: string
	reveal?: boolean
}
type PlannedGrant = {
	id: string
	resource: Resource
	member: Member
	permissions: ReadonlyArray<OrgPermission>
}
type SnapshotPage = {
	planned: number
	grants: Array<PlannedGrant>
	next: string | null
	capturedAt?: string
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

function existedAt(createdAt: string, cutoff: string) {
	const timestamp = createdAt.includes('T')
		? createdAt
		: `${createdAt.replace(' ', 'T')}Z`
	return !(Date.parse(timestamp) > Date.parse(cutoff))
}

async function loadCutover(db: D1Database) {
	const snapshot = await db
		.prepare('SELECT captured_at FROM unified_permission_cutover WHERE id = 1')
		.first<{ captured_at: string }>()
	if (!snapshot) throw new Error('Unified permissions cutover time is missing.')
	return snapshot.captured_at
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
	const { results: domainCreators } = await auditDatabaseFromEnvOrThrow(env)
		.prepare(
			`SELECT resource_type, resource_id, actor_user_id FROM org_audit_events
		WHERE org_id = ? AND result = 'success' AND action IN ('memory.created', 'job.created') AND actor_user_id IS NOT NULL
		ORDER BY created_at ASC, id ASC`,
		)
		.bind(orgId)
		.all<{
			resource_type: 'job' | 'memory'
			resource_id: string
			actor_user_id: string
		}>()
	for (const row of domainCreators) {
		const key = resourceGrantKey(row.resource_type, row.resource_id)
		if (!creators.has(key)) creators.set(key, row.actor_user_id)
	}
	const tables = [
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
	const results = await env.APP_DB.batch<{
		id: string
		creator: string | null
		created_at: string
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
				createdAt: row.created_at,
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
			createdAt: job.created_at,
			creator:
				job.created_by_user_id ??
				creators.get(resourceGrantKey('job', job.id)) ??
				orgId,
		})
	}
	return [...resources.values()]
}

async function loadOrgPlan(env: Env, orgId: string, capturedAt: string) {
	const db = env.APP_DB
	const [resources, membersResult, grantsResult, enablements] =
		await Promise.all([
			inventory(env, orgId),
			db
				.prepare(`SELECT m.user_id, m.role, snap.role AS cutover_role FROM org_memberships m
			JOIN users u ON u.stable_user_id = m.user_id
			LEFT JOIN unified_permission_cutover_members snap
				ON snap.org_id = m.org_id AND snap.user_id = m.user_id
			WHERE m.org_id = ? AND m.deleted_at IS NULL AND u.deleted_at IS NULL
			AND u.deleting_at IS NULL AND u.suspended_at IS NULL`)
				.bind(orgId)
				.all<Member & { cutover_role: 'owner' | 'admin' | null }>(),
			// Both live and revoked grants are relevant: do not restore a revoked grant.
			db
				.prepare(`SELECT subject_id, resource_type, resource_id, backfill_source
			FROM grants WHERE org_id = ? AND subject_type = 'user'`)
				.bind(orgId)
				.all<{
					subject_id: string
					resource_type: string
					resource_id: string
					backfill_source: string | null
				}>(),
			listEnablementsForOrg({ db, orgId }),
		])
	const dependencies = new Set<string>()
	for (const enablement of enablements) {
		const key = (type: OrgGrantResourceType, id: string) =>
			JSON.stringify([type, id, enablement.enablerUserId])
		dependencies.add(key('package', enablement.packageId))
		if (enablement.triggerKind === 'cron')
			dependencies.add(key('job', enablement.instanceId))
		if (enablement.pause?.credentialId)
			dependencies.add(key('credential', enablement.pause.credentialId))
		for (const pick of await loadTriggerPicks(db, enablement))
			for (const id of pick.ids) dependencies.add(key('credential', id))
	}
	const key = (userId: string, type: string, id: string) =>
		JSON.stringify([type, id, userId])
	const prior = new Map<string, boolean>()
	for (const grant of grantsResult.results) {
		const id = key(grant.subject_id, grant.resource_type, grant.resource_id)
		prior.set(id, prior.get(id) === true || grant.backfill_source === source)
	}
	const members = membersResult.results
	const privileged = members.filter(
		(member) =>
			member.cutover_role &&
			(member.role === 'owner' || member.role === 'admin'),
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
	const plan: Array<PlannedGrant> = []
	for (const resource of resources) {
		if (!existedAt(resource.createdAt, capturedAt)) continue
		const creator =
			resource.creator && resource.type !== 'execution_context'
				? byId.get(resource.creator)
				: null
		const subjects =
			creator && !privileged.includes(creator)
				? [...privileged, creator]
				: privileged
		for (const member of subjects) {
			const id = key(member.user_id, resource.type, resource.id)
			const existing = prior.get(id)
			if (existing === true) continue
			const access = permanent.get(member.user_id)
			const permissions = access
				? floorPermissions(resource).filter(
						(permission) =>
							!access.orgPermissions.has(permission) &&
							!access.resourcePermissions
								.get(resourceGrantKey(resource.type, resource.id))
								?.has(permission),
					)
				: existing !== undefined
					? []
					: permissionsForCreator(resource.family, resource.reveal)
			if (permissions.length) plan.push({ id, resource, member, permissions })
		}
	}
	plan.sort(
		(left, right) =>
			Number(dependencies.has(right.id)) - Number(dependencies.has(left.id)) ||
			(left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
	)
	return { plan }
}

async function snapshotPage(
	env: Env,
	orgId: string,
	afterGrant: string | null,
	capturedAt: string,
) {
	const db = env.APP_DB
	const read = () =>
		db
			.prepare(`SELECT plan_json FROM unified_permission_backfill_snapshots
			WHERE org_id = ? AND after_grant = ?`)
			.bind(orgId, afterGrant ?? '')
			.first<{ plan_json: string }>()
	let saved = await read()
	if (saved) return JSON.parse(saved.plan_json) as SnapshotPage
	if (afterGrant !== null)
		throw new Error('Backfill snapshot cursor not found.')
	const { plan } = await loadOrgPlan(env, orgId, capturedAt)
	const statements = []
	let previous = ''
	for (let offset = 0; offset < Math.max(1, plan.length); offset += pageSize) {
		const grants = plan.slice(offset, offset + pageSize)
		const next = offset + pageSize < plan.length ? grants.at(-1)!.id : null
		const page: SnapshotPage = {
			planned: plan.length,
			grants,
			next,
			capturedAt,
		}
		statements.push(
			db
				.prepare(`INSERT INTO unified_permission_backfill_snapshots (org_id, after_grant, plan_json)
				SELECT ?1, ?2, ?3 WHERE NOT EXISTS (
					SELECT 1 FROM unified_permission_backfill_progress WHERE org_id = ?1
				) AND NOT EXISTS (
					SELECT 1 FROM unified_permission_backfill_snapshots WHERE org_id = ?1 AND after_grant = ''
				)`)
				.bind(orgId, previous, JSON.stringify(page)),
		)
		previous = next ?? ''
	}
	// Insert the first page last so its existence gates the entire atomic batch.
	statements.push(statements.shift()!)
	await db.batch(statements)
	saved = await read()
	return saved ? (JSON.parse(saved.plan_json) as SnapshotPage) : null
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
		.prepare(`SELECT o.id, o.created_at FROM orgs o WHERE
		((?1 IS NOT NULL AND o.id = ?1) OR (?1 IS NULL AND o.id > ?2))
		${andActiveOrgSql('o')} ORDER BY o.id LIMIT 1`)
		.bind(
			orgId ?? (cursor?.afterGrant ? cursor.orgId : null),
			cursor?.orgId ?? '',
		)
		.first<{ id: string; created_at: string }>()
	if (!org)
		return {
			orgId: null,
			planned: 0,
			written: 0,
			applied: 0,
			nextCursor: null,
			grants: [],
		}
	const cutover = await loadCutover(db)
	const complete =
		!existedAt(org.created_at, cutover) ||
		(await db
			.prepare(
				'SELECT 1 FROM unified_permission_backfill_progress WHERE org_id = ?',
			)
			.bind(org.id)
			.first())
	const snapshot: SnapshotPage | null = complete
		? null
		: input.mode === 'apply'
			? await snapshotPage(
					input.env,
					org.id,
					cursor?.afterGrant ?? null,
					cutover,
				)
			: await loadOrgPlan(input.env, org.id, cutover).then(({ plan }) => ({
					planned: plan.length,
					grants: plan,
					next: null,
				}))
	const page = snapshot?.grants ?? []
	let applied = 0
	if (input.mode === 'apply' && snapshot) {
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
		if (snapshot.next === null) {
			await db.batch([
				db
					.prepare(
						`INSERT INTO unified_permission_backfill_progress (org_id, completed_at, captured_at)
				VALUES (?, ?, ?) ON CONFLICT (org_id) DO NOTHING`,
					)
					.bind(org.id, new Date().toISOString(), snapshot.capturedAt ?? null),
				db
					.prepare(
						'DELETE FROM unified_permission_backfill_snapshots WHERE org_id = ?',
					)
					.bind(org.id),
			])
		}
	}
	const written = await db
		.prepare(`SELECT count(*) AS count FROM grants
		WHERE org_id = ? AND backfill_source = ? AND deleted_at IS NULL`)
		.bind(org.id, source)
		.first<{ count: number }>()
	return {
		orgId: org.id,
		planned: snapshot?.planned ?? 0,
		written: (written?.count ?? 0) - applied,
		applied,
		grants: page,
		nextCursor: snapshot?.next
			? { orgId: org.id, afterGrant: snapshot.next }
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
	const db = env.APP_DB
	const [cutover, org] = await Promise.all([
		loadCutover(db),
		db
			.prepare(
				'SELECT created_at FROM orgs WHERE id = ? AND deleted_at IS NULL',
			)
			.bind(orgId)
			.first<{ created_at: string }>(),
	])
	if (!org || !existedAt(org.created_at, cutover))
		return {
			orgId,
			decisions: 0,
			failures: [],
			expectedDeltas: [],
			enablements: [],
		}
	const resources = await inventory(env, orgId)
	const now = new Date().toISOString()
	const { results: privileged } = await db
		.prepare(`SELECT m.user_id, m.role, snap.role AS cutover_role FROM org_memberships m
		JOIN users u ON u.stable_user_id = m.user_id
		JOIN unified_permission_cutover_members snap
			ON snap.org_id = m.org_id AND snap.user_id = m.user_id
		WHERE m.org_id = ? AND m.deleted_at IS NULL AND m.role IN ('owner', 'admin')
		AND u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL`)
		.bind(orgId)
		.all<Member & { cutover_role: 'owner' | 'admin' }>()
	const floorUsers = new Set(privileged.map((member) => member.user_id))
	const compileArgs = (userId: string) => ({
		db,
		orgId: ownerIdFromStored(orgId),
		userId,
		now,
		through: null,
	})
	const baseline = new Map<
		string,
		Promise<Awaited<ReturnType<typeof compileAccessForConfer>>>
	>()
	const withoutBackfill = (userId: string) => {
		let compile = baseline.get(userId)
		if (!compile) {
			compile = compileAccessForConfer({
				...compileArgs(userId),
				excludeBackfillSource: source,
			})
			baseline.set(userId, compile)
		}
		return compile
	}
	const floors = new Map(
		resources
			.filter((resource) => existedAt(resource.createdAt, cutover))
			.map((resource) => [
				resourceGrantKey(resource.type, resource.id),
				new Set(floorPermissions(resource)),
			]),
	)
	const failures = []
	const expectedDeltas = []
	let decisions = 0
	for (const member of privileged) {
		const [{ current }, { current: preexisting }] = await Promise.all([
			compileAccessForConfer(compileArgs(member.user_id)),
			withoutBackfill(member.user_id),
		])
		const rolePermissions = new Set(
			orgRolePermissions.filter(
				(permission) => member.role === 'owner' || permission !== 'org:delete',
			),
		)
		for (const permission of orgPermissions) {
			const before =
				rolePermissions.has(permission) ||
				preexisting.orgPermissions.has(permission)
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
		const keys = new Set([
			...floors.keys(),
			...current.resourcePermissions.keys(),
			...preexisting.resourcePermissions.keys(),
		])
		for (const key of keys) {
			const floor = floors.get(key)
			const oldExact = preexisting.resourcePermissions.get(key)
			const newExact = current.resourcePermissions.get(key)
			for (const permission of orgPermissions) {
				decisions += 1
				const baselineWide = preexisting.orgPermissions.has(permission)
				const before =
					floor?.has(permission) === true ||
					oldExact?.has(permission) === true ||
					baselineWide
				const after =
					newExact?.has(permission) === true ||
					current.orgPermissions.has(permission)
				if (before !== after)
					failures.push({
						userId: member.user_id,
						permission,
						resource: key,
						before,
						after,
					})
			}
		}
		if (member.cutover_role === 'admin') {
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
	const enablements = await checkEnablementContinuity({
		env,
		orgId,
		async referenceAccess(userId): Promise<CompiledAccess> {
			const { current } = await withoutBackfill(userId)
			if (!floorUsers.has(userId)) return current
			const resourcePermissions = new Map(current.resourcePermissions)
			for (const [key, permissions] of floors) {
				resourcePermissions.set(
					key,
					new Set([...permissions, ...(resourcePermissions.get(key) ?? [])]),
				)
			}
			return {
				...current,
				resourcePermissions,
			}
		},
	})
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
	'file:manage_access',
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
