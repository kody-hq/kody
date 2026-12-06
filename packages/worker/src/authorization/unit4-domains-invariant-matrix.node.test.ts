import { DatabaseSync } from 'node:sqlite'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { FileMetadata } from '#universal/files.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { authorizeEmailMessageInbox } from '#worker/email/authorize-email-message.ts'
import { ensureDefaultEmailInbox } from '#worker/email/default-inbox.ts'
import {
	createEmailInbox,
	createEmailInboxAddress,
} from '#worker/email/repo.ts'
import {
	loadContextAccess,
	type ExecutionContextRow,
	canManageContext,
} from '#worker/execution-contexts/store.ts'
import { setSharing, removeShare } from '#worker/execution-contexts/service.ts'
import { listMemoryReadersForOrgMemory } from '#mcp/memory/memory-personalize.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { seedActivatedPermissionCoverage } from '#worker/test-support/activated-permission-coverage.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { fileTreePermission } from '#worker/files/tree-access.ts'
import { computeEffectivePermissions } from './authorize.ts'

const jobMocks = vi.hoisted(() => {
	const baseJob = {
		id: 'package-job:pkg-1:daily',
		name: 'daily',
		sourceId: 'src-1',
		publishedCommit: 'abc123',
		storageId: 'job:1',
		schedule: { type: 'interval', every: '1h' },
		scheduleSummary: 'Every 1h',
		timezone: 'UTC',
		enabled: true,
		killSwitchEnabled: false,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		nextRunAt: '2026-01-01T01:00:00.000Z',
		runCount: 0,
		successCount: 0,
		errorCount: 0,
		runHistory: [],
	}
	return {
		runJobNowViaManager: vi.fn(async () => ({
			job: baseJob,
			execution: { ok: true, durationMs: 5, logs: [], result: {} },
		})),
		updateJob: vi.fn(async (input: { body: { id: string } }) => ({
			...baseJob,
			id: input.body.id,
			killSwitchEnabled: true,
		})),
		listWorkflowRunPageForUser: vi.fn(),
		cancelWorkflowRunForUser: vi.fn(async () => ({
			outcome: 'cancelled' as const,
			run: { id: 'wf-1', status: 'cancelled' as const },
		})),
		bulkUpdateRunErrorTriage: vi.fn(async () => ({
			matchedRunIds: ['run-1'],
			updatedCount: 1,
			hasMore: false,
		})),
	}
})

vi.mock('#worker/jobs/manager-client.ts', () => ({
	runJobNowViaManager: jobMocks.runJobNowViaManager,
}))
vi.mock('#worker/jobs/service.ts', () => ({
	updateJob: jobMocks.updateJob,
}))
vi.mock('#worker/enablements/job-enablement-hint.ts', () => ({
	resolveCronJobEnablementHint: async () => null,
}))
vi.mock('#worker/package-runtime/package-workflows.ts', () => ({
	listWorkflowRunPageForUser: jobMocks.listWorkflowRunPageForUser,
	cancelWorkflowRunForUser: jobMocks.cancelWorkflowRunForUser,
}))
vi.mock('#worker/run-records/service.ts', () => ({
	bulkUpdateRunErrorTriage: jobMocks.bulkUpdateRunErrorTriage,
}))

const { jobRunNowCapability } =
	await import('#mcp/capabilities/jobs/job-run-now.ts')
const { jobUpdateCapability } =
	await import('#mcp/capabilities/jobs/job-update.ts')
const { workflowCancelCapability } =
	await import('#mcp/capabilities/jobs/workflow-cancel.ts')
const { runUpdateBulkCapability } =
	await import('#mcp/capabilities/runs/run-update-bulk.ts')
const { runAccountJobNow, setAccountJobKillSwitch } =
	await import('#worker/app/handlers/account-jobs.ts')

let schemaSqlCache: Array<string> | null = null
function createMigratedDb() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	if (!schemaSqlCache) {
		const template = new DatabaseSync(':memory:', {
			enableForeignKeyConstraints: false,
		})
		applyAllMigrations(template, new URL('../../migrations/', import.meta.url))
		schemaSqlCache = (
			template
				.prepare(
					`SELECT sql FROM sqlite_master
					 WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
					 ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END`,
				)
				.all() as Array<{ sql: string }>
		).map((r) => r.sql)
		template.close()
	}
	for (const sql of schemaSqlCache) sqlite.exec(sql)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

async function createTeamFixture() {
	const { sqlite, db } = createMigratedDb()
	const audit = createTestOrgAuditWriter({ appDb: db })
	const ownerId = testStableUserIdFromEmail('owner@team.example')
	const adminId = testStableUserIdFromEmail('admin@team.example')
	const memberId = testStableUserIdFromEmail('member@team.example')
	const outsideId = testStableUserIdFromEmail('outside@other.example')
	const now = '2026-01-01T00:00:00.000Z'
	const people = [
		[1, 'owner', 'owner@team.example', ownerId],
		[2, 'admin', 'admin@team.example', adminId],
		[3, 'member', 'member@team.example', memberId],
		[4, 'outside', 'outside@other.example', outsideId],
	] as const
	for (const [id, username, email, stableId] of people) {
		sqlite
			.prepare(
				`INSERT INTO users (
					id, email, username, stable_user_id, password_hash, email_verified_at, created_at, updated_at
				) VALUES (?, ?, ?, ?, 'hash', ?, ?, ?)`,
			)
			.run(id, email, username, stableId, now, now, now)
		await provisionPersonalOrg(db, { stableUserId: stableId, username })
	}
	const org = { id: 'org-unit4-team', slug: 'unit4-team' }
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES (?, ?, 'Unit 4 Team', ?, ?)`,
		)
		.run(org.id, org.slug, now, now)
	await seedActivatedPermissionCoverage(db, org.id)
	for (const [uid, role] of [
		[ownerId, 'owner'],
		[adminId, 'admin'],
		[memberId, 'member'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`,
			)
			.run(org.id, uid, role, now)
	}
	const env = { APP_DB: db } as unknown as Env

	function requestFor(
		userId: string,
		role: 'owner' | 'admin' | 'member' | null,
		opts: {
			scopes?: ReadonlyArray<OrgPermission> | null
			profileId?: string | null
		} = {},
	): RequestContext {
		return {
			org: { id: ownerIdFromStored(org.id), slug: org.slug },
			actor: { userId: personIdFromStored(userId), username: null },
			membership: role ? { role } : null,
			attribution: { kind: 'user', userId: personIdFromStored(userId) },
			credential: opts.scopes
				? {
						kind: 'api-token',
						id: 'tok-1',
						orgId: ownerIdFromStored(org.id),
						scopes: [...opts.scopes],
					}
				: {
						kind: 'session',
						id: 'sess-1',
						orgId: ownerIdFromStored(org.id),
						scopes: null,
					},
			...(opts.profileId ? { profile: { id: opts.profileId } } : {}),
		}
	}

	function mcpCtxFor(
		userId: string,
		role: 'owner' | 'admin' | 'member' | null,
		opts: {
			scopes?: ReadonlyArray<OrgPermission> | null
			profileId?: string | null
		} = {},
	) {
		const callerContext = createMcpCallerContext({
			baseUrl: 'https://example.com',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored(userId),
				email: `${userId}@team.example`,
				displayName: userId,
			},
			orgBinding: {
				org: { id: ownerIdFromStored(org.id), slug: org.slug },
				role,
			},
			...(opts.profileId ? { profileId: opts.profileId } : {}),
		})
		if (opts.scopes && callerContext.request) {
			callerContext.request = {
				...callerContext.request,
				credential: {
					kind: 'api-token',
					id: 'tok-1',
					orgId: ownerIdFromStored(org.id),
					scopes: [...opts.scopes],
				},
			}
		}
		return { env, callerContext }
	}

	return {
		sqlite,
		db,
		env,
		audit,
		org,
		ownerId,
		adminId,
		memberId,
		outsideId,
		requestFor,
		mcpCtxFor,
	}
}

test('jobs UI and MCP both require owning package:execute for run and package:write for update', async () => {
	const f = await createTeamFixture()
	const packageId = 'pkg-alpha'
	const jobId = buildPackageJobId(packageId, 'daily')
	const uiUser = (uid: string, role: 'owner' | 'admin' | 'member') =>
		({
			email: `${uid}@team.example`,
			mcpUser: {
				userId: personIdFromStored(uid),
				email: `${uid}@team.example`,
				displayName: uid,
			},
			request: f.requestFor(uid, role),
		}) as Parameters<typeof runAccountJobNow>[0]['user']

	// Admin can run the job without separate job or package grants.
	await expect(
		jobRunNowCapability.handler({ id: jobId }, f.mcpCtxFor(f.adminId, 'admin')),
	).resolves.toMatchObject({ execution: { ok: true } })
	await expect(
		runAccountJobNow({
			env: f.env,
			user: uiUser(f.adminId, 'admin'),
			id: jobId,
			request: new Request('https://example.com'),
		}),
	).resolves.toMatchObject({ status: 200 })

	// Member with ONLY job:execute (missing package:execute) is denied on both MCP and UI
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'job',
		resourceId: jobId,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['job:execute', 'job:write'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		jobRunNowCapability.handler(
			{ id: jobId },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).rejects.toThrow(/Missing package:execute/)
	await expect(
		runAccountJobNow({
			env: f.env,
			user: uiUser(f.memberId, 'member'),
			id: jobId,
			request: new Request('https://example.com'),
		}),
	).rejects.toThrow(/Missing package:execute/)
	await expect(
		jobUpdateCapability.handler(
			{ id: jobId, kill_switch_enabled: true },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).rejects.toThrow(/Missing package:write/)
	await expect(
		setAccountJobKillSwitch({
			env: f.env,
			user: uiUser(f.memberId, 'member'),
			id: jobId,
			killSwitchEnabled: true,
			request: new Request('https://example.com'),
		}),
	).rejects.toThrow(/Missing package:write/)

	// Granting package:execute unlocks run (MCP & UI) while update still needs package:write
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'package',
		resourceId: packageId,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['package:execute'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		jobRunNowCapability.handler(
			{ id: jobId },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).resolves.toMatchObject({ execution: { ok: true } })
	await expect(
		runAccountJobNow({
			env: f.env,
			user: uiUser(f.memberId, 'member'),
			id: jobId,
			request: new Request('https://example.com'),
		}),
	).resolves.toMatchObject({ status: 200 })
	await expect(
		jobUpdateCapability.handler(
			{ id: jobId, kill_switch_enabled: true },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).rejects.toThrow(/Missing package:write/)

	// Granting package:write unlocks update on both MCP and UI
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'package',
		resourceId: packageId,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['package:execute', 'package:write'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		jobUpdateCapability.handler(
			{ id: jobId, kill_switch_enabled: true },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).resolves.toMatchObject({ job_id: jobId })
	await expect(
		setAccountJobKillSwitch({
			env: f.env,
			user: uiUser(f.memberId, 'member'),
			id: jobId,
			killSwitchEnabled: true,
			request: new Request('https://example.com'),
		}),
	).resolves.toMatchObject({ status: 200 })

	f.sqlite.close()
})

test('workflowRunCancel authorizes on concrete package target and is Owner-only for inline runs', async () => {
	const f = await createTeamFixture()
	// Package workflow run: requires package:execute on pkg-wf
	jobMocks.listWorkflowRunPageForUser.mockResolvedValue({
		workflows: [{ id: 'pkgwf-1', packageId: 'pkg-wf', sourceId: null }],
		nextCursor: null,
	})
	await expect(
		workflowCancelCapability.handler(
			{ id: 'pkgwf-1' },
			f.mcpCtxFor(f.adminId, 'admin'),
		),
	).resolves.toMatchObject({ cancelled: true })

	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'package',
		resourceId: 'pkg-wf',
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['package:execute'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		workflowCancelCapability.handler(
			{ id: 'pkgwf-1' },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).resolves.toMatchObject({ cancelled: true })

	// Inline workflow run (no packageId / sourceId): Owner-only; Admin without org-wide job:execute is denied
	jobMocks.listWorkflowRunPageForUser.mockResolvedValue({
		workflows: [{ id: 'dynwf-1', packageId: null, sourceId: null }],
		nextCursor: null,
	})
	await expect(
		workflowCancelCapability.handler(
			{ id: 'dynwf-1' },
			f.mcpCtxFor(f.adminId, 'admin'),
		),
	).rejects.toThrow(/Missing job:execute/)
	await expect(
		workflowCancelCapability.handler(
			{ id: 'dynwf-1' },
			f.mcpCtxFor(f.ownerId, 'owner'),
		),
	).resolves.toMatchObject({ cancelled: true })
	// Token without job:execute scope cannot cancel inline run even as Owner
	await expect(
		workflowCancelCapability.handler(
			{ id: 'dynwf-1' },
			f.mcpCtxFor(f.ownerId, 'owner', { scopes: ['job:read'] }),
		),
	).rejects.toThrow(/job:execute|scope|denied|Missing/i)

	f.sqlite.close()
})

test('email inbox-less message resolves owning inbox by address or falls back to Owner-only; default inbox grants creator access', async () => {
	const f = await createTeamFixture()
	const inbox = await createEmailInbox({
		db: f.db,
		userId: f.org.id,
		name: 'support',
		description: '',
	})
	await createEmailInboxAddress({
		db: f.db,
		inboxId: inbox.id,
		userId: f.org.id,
		address: 'support@inbox.example',
		localPart: 'support',
		domain: 'inbox.example',
	})
	// Grant member email:write on support inbox
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'email',
		resourceId: inbox.id,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['email:write'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	// Inbox-less inbound message addressed to support@inbox.example authorizes against support inbox
	await expect(
		authorizeEmailMessageInbox({
			env: f.env,
			request: f.requestFor(f.memberId, 'member'),
			ownerId: ownerIdFromStored(f.org.id),
			message: {
				inboxId: null,
				direction: 'inbound',
				toAddresses: ['support@inbox.example'],
				fromAddress: 'customer@elsewhere.example',
			},
			permission: 'email:write',
		}),
	).resolves.toBeUndefined()
	// Admin without grant on support inbox is denied
	await expect(
		authorizeEmailMessageInbox({
			env: f.env,
			request: f.requestFor(f.adminId, 'admin'),
			ownerId: ownerIdFromStored(f.org.id),
			message: {
				inboxId: null,
				direction: 'inbound',
				toAddresses: ['support@inbox.example'],
				fromAddress: 'customer@elsewhere.example',
			},
			permission: 'email:write',
		}),
	).rejects.toThrow(/Missing email:write/)

	// Truly inbox-less message (no matching inbox): Owner allowed, Admin without org-wide grant denied
	await expect(
		authorizeEmailMessageInbox({
			env: f.env,
			request: f.requestFor(f.ownerId, 'owner'),
			ownerId: ownerIdFromStored(f.org.id),
			message: { inboxId: null, direction: 'inbound', toAddresses: [] },
			permission: 'email:write',
		}),
	).resolves.toBeUndefined()
	await expect(
		authorizeEmailMessageInbox({
			env: f.env,
			request: f.requestFor(f.adminId, 'admin'),
			ownerId: ownerIdFromStored(f.org.id),
			message: { inboxId: null, direction: 'inbound', toAddresses: [] },
			permission: 'email:write',
		}),
	).rejects.toThrow(/Missing email:write/)

	// Default inbox provisioning grants creator access
	const provisioned = await ensureDefaultEmailInbox({
		db: f.db,
		userId: f.org.id,
		actorPersonId: f.ownerId,
		username: 'unit4-team',
		domain: 'inbox.example',
	})
	expect(provisioned).toBeTruthy()
	const creatorGrant = f.sqlite
		.prepare(
			`SELECT preset FROM grants
			 WHERE org_id = ? AND resource_type = 'email' AND resource_id = ?
			   AND subject_type = 'user' AND subject_id = ? AND deleted_at IS NULL`,
		)
		.get(f.org.id, provisioned!.inbox.id, f.ownerId) as
		| { preset: string }
		| undefined
	expect(creatorGrant?.preset).toBe('manage')

	f.sqlite.close()
})

test('execution-context delegation enforces assertCanConfer, expiry caps, operator-only commands, and rejects ungranted Admin', async () => {
	const f = await createTeamFixture()
	const now = '2026-01-01T00:00:00.000Z'
	const contextId = 'ec_unit4'
	f.sqlite
		.prepare(
			`INSERT INTO execution_contexts (
				id, name, org_id, operator_user_id, all_members, public_key_jwk, thumbprint, created_at
			) VALUES (?, 'macbook', ?, ?, 0, '{}', 'thumb-1', ?)`,
		)
		.run(contextId, f.org.id, f.ownerId, now)
	f.sqlite
		.prepare(
			`INSERT INTO execution_context_org_attachments (
				context_id, org_id, attached_by_user_id, created_at
			) VALUES (?, ?, ?, ?)`,
		)
		.run(contextId, f.org.id, f.ownerId, now)

	const row = (await f.db
		.prepare(`SELECT * FROM execution_contexts WHERE id = ?`)
		.bind(contextId)
		.first<ExecutionContextRow>())!
	const envWithAudit = { ...f.env, AUDIT_DB: f.db } as unknown as Env

	// Ungranted Admin cannot manage or share the context
	const adminAccess = await loadContextAccess(f.db, row, {
		orgId: f.org.id,
		userId: f.adminId,
	})
	expect(canManageContext(adminAccess)).toBe(false)
	expect(adminAccess.permissions.has('execution_context:command')).toBe(false)

	// Member with ONLY execution_context:manage_access cannot confer 'use' (which includes read/execute)
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'execution_context',
		resourceId: contextId,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['execution_context:manage_access'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	const callerFor = (uid: string, role: 'owner' | 'admin' | 'member') => ({
		env: envWithAudit,
		request: f.requestFor(uid, role),
		callerContext: f.mcpCtxFor(uid, role).callerContext,
		orgId: f.org.id,
		userId: uid,
	})

	await expect(
		setSharing(callerFor(f.memberId, 'member'), contextId, {
			add: [
				{
					subject: { type: 'user', id: f.adminId },
					preset: 'use',
				},
			],
		}),
	).rejects.toThrow(/confer|permission|Missing|grant/i)

	// Member with finite Manage grant cannot confer permanent all_members
	const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'execution_context',
		resourceId: contextId,
		subject: { type: 'user', id: f.memberId },
		preset: 'manage',
		permissions: null,
		expiresAt: tomorrow,
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		setSharing(callerFor(f.memberId, 'member'), contextId, {
			allMembers: true,
		}),
	).rejects.toThrow(/expir|permanent|confer|grant/i)

	// Operator can share 'manage' with Admin, and Admin still CANNOT run host commands (operator-only)
	await setSharing(callerFor(f.ownerId, 'owner'), contextId, {
		add: [{ subject: { type: 'user', id: f.adminId }, preset: 'manage' }],
	})
	const sharedAdminAccess = await loadContextAccess(f.db, row, {
		orgId: f.org.id,
		userId: f.adminId,
	})
	expect(canManageContext(sharedAdminAccess)).toBe(true)
	expect(sharedAdminAccess.permissions.has('execution_context:command')).toBe(
		false,
	)

	// Operator can remove Admin's share
	const adminGrantRow = f.sqlite
		.prepare(
			`SELECT id FROM grants
			 WHERE org_id = ? AND resource_type = 'execution_context' AND resource_id = ?
			   AND subject_type = 'user' AND subject_id = ? AND deleted_at IS NULL`,
		)
		.get(f.org.id, contextId, f.adminId) as { id: string }
	await removeShare(callerFor(f.ownerId, 'owner'), contextId, adminGrantRow.id)
	const afterRevoke = await loadContextAccess(f.db, row, {
		orgId: f.org.id,
		userId: f.adminId,
	})
	expect(canManageContext(afterRevoke)).toBe(false)

	f.sqlite.close()
})

test('restricted file ancestor blocks ungranted Admin and memory reader list excludes ungranted Owner/Admin', async () => {
	const f = await createTeamFixture()
	const adminEffective = await computeEffectivePermissions({
		env: f.env,
		request: f.requestFor(f.adminId, 'admin'),
	})
	const baseMeta = {
		name: 'item',
		mediaType: 'text/plain',
		revisionId: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		revisions: [],
	}
	expect(
		fileTreePermission(
			adminEffective,
			new Map<string, FileMetadata>([
				['folder-1', { ...baseMeta, id: 'folder-1', accessMode: 'restricted' }],
				[
					'doc-1',
					{
						...baseMeta,
						id: 'doc-1',
						parentId: 'folder-1',
						accessMode: 'inherit',
					},
				],
			]),
			'file:read',
			'doc-1',
		),
	).toBe(false)

	// Memory readers list excludes ungranted Owner and Admin
	f.sqlite
		.prepare(
			`INSERT INTO mcp_memories (
				id, user_id, status, subject, summary, details, created_at, updated_at
			) VALUES ('mem-1', ?, 'active', 'S', 'Sum', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
		)
		.run(f.org.id)
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'memory',
		resourceId: 'mem-1',
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['memory:read'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	const readers = await listMemoryReadersForOrgMemory({
		db: f.db,
		orgId: f.org.id,
		memoryId: 'mem-1',
	})
	expect(readers).toEqual([personIdFromStored(f.memberId)])

	f.sqlite.close()
})

test('runUpdateBulk without job_id or package_id filter is Owner-only and instructs others to filter by job or package', async () => {
	const f = await createTeamFixture()
	const packageId = 'pkg-bulk'
	const jobId = buildPackageJobId(packageId, 'nightly')

	// Unfiltered (run_ids or surface-only filter) succeeds for Owner
	await expect(
		runUpdateBulkCapability.handler(
			{ run_ids: ['run-1'], triage: 'ignored' },
			f.mcpCtxFor(f.ownerId, 'owner'),
		),
	).resolves.toMatchObject({ updated_count: 1 })
	await expect(
		runUpdateBulkCapability.handler(
			{ filter: { surface: 'job' }, triage: 'ignored' },
			f.mcpCtxFor(f.ownerId, 'owner'),
		),
	).resolves.toMatchObject({ updated_count: 1 })

	// Unfiltered is denied for Owner when token lacks job:write scope
	await expect(
		runUpdateBulkCapability.handler(
			{ run_ids: ['run-1'], triage: 'ignored' },
			f.mcpCtxFor(f.ownerId, 'owner', { scopes: ['job:read'] }),
		),
	).rejects.toThrow(/job:write|scope|Missing/i)

	// Unfiltered is denied for Admin and Member with clear guidance to filter by job or package
	await expect(
		runUpdateBulkCapability.handler(
			{ run_ids: ['run-1'], triage: 'ignored' },
			f.mcpCtxFor(f.adminId, 'admin'),
		),
	).rejects.toThrow(/filter\.job_id or filter\.package_id/i)
	await expect(
		runUpdateBulkCapability.handler(
			{ filter: { surface: 'job' }, triage: 'ignored' },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).rejects.toThrow(/filter\.job_id or filter\.package_id/i)

	// Filtered by job_id requires both job:write and owning package:write
	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'job',
		resourceId: jobId,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['job:write'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		runUpdateBulkCapability.handler(
			{ filter: { job_id: jobId }, triage: 'ignored' },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).rejects.toThrow(/Missing package:write/)

	await upsertGrant({
		db: f.db,
		orgId: f.org.id,
		resourceType: 'package',
		resourceId: packageId,
		subject: { type: 'user', id: f.memberId },
		preset: null,
		permissions: ['package:write'],
		createdByUserId: f.ownerId,
		audit: f.audit,
	})
	await expect(
		runUpdateBulkCapability.handler(
			{ filter: { job_id: jobId }, triage: 'ignored' },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).resolves.toMatchObject({ updated_count: 1 })
	await expect(
		runUpdateBulkCapability.handler(
			{ filter: { package_id: packageId }, triage: 'ignored' },
			f.mcpCtxFor(f.memberId, 'member'),
		),
	).resolves.toMatchObject({ updated_count: 1 })

	f.sqlite.close()
})
