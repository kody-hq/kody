/**
 * Turning a cron enablement on must also turn its job row on. The scheduler
 * picks a job only when the row is enabled, then runs once per on enablement,
 * so an on enablement on a disabled job never runs. Real migrated APP_DB with
 * the jobs-worker schema, a real team org, membership, and grants.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { getJobRowById, insertJobRow } from '@kody-internal/shared/jobs/repo.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import { buildPackageJobId } from '#worker/jobs/package-job-id.ts'
import type { JobRecord } from '#worker/jobs/types.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { insertFixtureGrant } from '#worker/test-support/resource-grant-fixture.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyMigrations } from '#worker/test-support/account-export.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { disableEnablement, listEnablementsForInstance } from './repo.ts'
import { listToggleAudit } from '#worker/jobs/toggle-audit.ts'
import {
	disableEnablementForCaller,
	enableTriggerForCaller,
	enableTriggerWithJobForCaller,
} from './service.ts'

const mocks = vi.hoisted(() => ({
	loadPackageManifestBySourceId: vi.fn(),
}))

vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(mocks.loadPackageManifestBySourceId),
)

const now = '2026-10-11T00:00:00.000Z'
const jobName = 'daily'
const staleNextRunAt = '2026-10-01T11:15:00.000Z'

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(now)
})

afterEach(() => {
	vi.useRealTimers()
})

async function insertAccount(
	db: D1Database,
	input: { email: string; username: string },
) {
	const stableUserId = testStableUserIdFromEmail(input.email)
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id)
			 VALUES (?, ?, 'test-password-hash', ?, ?)`,
		)
		.bind(input.username, input.email, now, stableUserId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		username: input.username,
		createdAt: now,
	})
	return personIdFromStored(stableUserId)
}

async function setup(job: Partial<JobRecord> = {}) {
	const sqlite = new DatabaseSync(':memory:')
	applyMigrations(sqlite)
	const db = createD1FromSqlite(sqlite)
	const ownerId = await insertAccount(db, {
		email: 'owner@acme.example',
		username: 'owner',
	})
	const beaId = await insertAccount(db, {
		email: 'bea@acme.example',
		username: 'bea',
	})
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: ownerId,
			audit: createTestOrgAuditWriter(),
			slug: 'quillworks',
			displayName: 'Acme',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const teamOrg = await db
		.prepare(`SELECT id FROM orgs WHERE slug = 'quillworks'`)
		.first<{ id: string }>()
	const orgId = ownerIdFromStored(teamOrg!.id)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(orgId, beaId, now)
		.run()
	await db
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES ('pkg-shared', ?, '@acme/pkg-shared', 'pkg-shared', '', 'source-pkg-shared')`,
		)
		.bind(orgId)
		.run()
	// Bea may run pkg-shared (Use) but holds no job:write.
	await upsertGrant({
		db,
		orgId,
		subject: { type: 'user', id: beaId },
		preset: 'use',
		permissions: null,
		createdByUserId: ownerId,
		audit: createTestOrgAuditWriter(),
		resourceType: 'package',
		resourceId: 'pkg-shared',
	})
	mocks.loadPackageManifestBySourceId.mockImplementation(
		async ({ sourceId }: { sourceId: string }) => ({
			manifest: {
				name: sourceId,
				kody: {
					id: sourceId,
					description: sourceId,
					jobs: {
						[jobName]: {
							entry: './src/job.ts',
							schedule: { type: 'interval', every: '1h' },
						},
					},
				},
			},
		}),
	)
	const jobId = buildPackageJobId('pkg-shared', jobName)
	insertFixtureGrant(sqlite, {
		orgId,
		personId: ownerId,
		resourceType: 'package',
		resourceId: 'pkg-shared',
		permissions: ['package:read', 'package:execute', 'package:write'],
	})
	insertFixtureGrant(sqlite, {
		orgId,
		personId: ownerId,
		resourceType: 'job',
		resourceId: jobId,
		permissions: ['job:read', 'job:execute', 'job:write'],
	})
	const record: JobRecord = {
		version: 1,
		id: jobId,
		userId: orgId,
		name: jobName,
		sourceId: 'source-pkg-shared',
		publishedCommit: 'commit-1',
		storageId: `job-storage-${jobId}`,
		schedule: { type: 'interval', every: '1h' },
		timezone: 'UTC',
		enabled: false,
		killSwitchEnabled: false,
		expiresAt: null,
		createdAt: now,
		updatedAt: now,
		nextRunAt: staleNextRunAt,
		runCount: 0,
		successCount: 0,
		errorCount: 0,
		...job,
	}
	await insertJobRow({
		db,
		userId: orgId,
		job: record,
		callerContextJson: '{}',
	})
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		APP_BASE_URL: 'https://kody.example',
		...createInMemoryUserMeterEnv().env,
	} as unknown as Env
	const people = {
		owner: { userId: ownerId, username: 'owner' },
		bea: { userId: beaId, username: 'bea' },
	} as const
	const enable = async (person: keyof typeof people) => {
		const row = await db
			.prepare(
				`SELECT role FROM org_memberships
				 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
			)
			.bind(orgId, people[person].userId)
			.first<{ role: OrgRole }>()
		return enableTriggerForCaller({
			env,
			baseUrl: 'https://kody.example',
			request: deriveRequestContext({
				user: people[person],
				source: { kind: 'session' },
				orgBinding: {
					org: { id: orgId, slug: 'quillworks' },
					role: row?.role ?? null,
				},
			}),
			packageIdOrKodyId: 'pkg-shared',
			kind: 'cron',
			name: jobName,
		})
	}
	const readJob = async () => (await getJobRowById(db, orgId, jobId))!.record
	const requestFor = async (person: keyof typeof people) => {
		const row = await db
			.prepare(
				`SELECT role FROM org_memberships
				 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
			)
			.bind(orgId, people[person].userId)
			.first<{ role: OrgRole }>()
		return deriveRequestContext({
			user: people[person],
			source: { kind: 'session' },
			orgBinding: {
				org: { id: orgId, slug: 'quillworks' },
				role: row?.role ?? null,
			},
		})
	}
	return { db, env, orgId, jobId, enable, readJob, requestFor, sqlite, beaId }
}

test('enablementEnable turns a disabled cron job on and schedules it from now', async () => {
	const t = await setup()
	expect(await t.enable('owner')).toMatchObject({
		triggerKind: 'cron',
		state: 'on',
	})
	const job = await t.readJob()
	expect(job.enabled).toBe(true)
	expect(job.nextRunAt).toBe('2026-10-11T01:00:00.000Z')
})

test('re-enabling an enablement that is already on still turns its disabled job on', async () => {
	const t = await setup()
	const first = await t.enable('owner')
	// The job is turned off later (jobUpdate enabled:false keeps the enablement on).
	await t.db
		.prepare(`UPDATE jobs SET enabled = 0, next_run_at = ? WHERE id = ?`)
		.bind(staleNextRunAt, t.jobId)
		.run()
	const again = await t.enable('owner')
	expect(again.id).toBe(first.id)
	const job = await t.readJob()
	expect(job.enabled).toBe(true)
	expect(job.nextRunAt).not.toBe(staleNextRunAt)
})

test('turning an enablement back on after it was turned off turns the job on', async () => {
	const t = await setup()
	const first = await t.enable('owner')
	await disableEnablement({ db: t.db, orgId: t.orgId, id: first.id })
	await t.db
		.prepare(`UPDATE jobs SET enabled = 0, next_run_at = ? WHERE id = ?`)
		.bind(staleNextRunAt, t.jobId)
		.run()
	expect(await t.enable('owner')).toMatchObject({ state: 'on' })
	expect((await t.readJob()).enabled).toBe(true)
})

test('a member without job:write gets their enablement but the job stays as its writers left it', async () => {
	const t = await setup()
	expect(await t.enable('bea')).toMatchObject({ state: 'on' })
	const job = await t.readJob()
	expect(job.enabled).toBe(false)
	expect(job.nextRunAt).toBe(staleNextRunAt)
	const live = await listEnablementsForInstance({
		db: t.db,
		orgId: t.orgId,
		triggerKind: 'cron',
		instanceId: t.jobId,
	})
	expect(live).toHaveLength(1)
})

async function enableWithJob(
	t: Awaited<ReturnType<typeof setup>>,
	person: 'owner' | 'bea',
) {
	return await enableTriggerWithJobForCaller({
		env: t.env,
		baseUrl: 'https://kody.example',
		request: await t.requestFor(person),
		packageIdOrKodyId: 'pkg-shared',
		kind: 'cron',
		name: jobName,
	})
}

test('a member without job:write is told the job stayed off, why, and how to get it', async () => {
	const t = await setup()
	const { enablement, job } = await enableWithJob(t, 'bea')
	expect(enablement.state).toBe('on')
	expect(job).toMatchObject({
		jobId: t.jobId,
		state: 'left_off',
		missingPermission: 'job:write',
	})
	expect(job?.message).toContain('job:write')
	expect(job?.message).toContain('Ask an Owner')
	expect((await t.readJob()).enabled).toBe(false)
})

test('the job outcome says armed for job:write holders and already_on when nothing was needed', async () => {
	const t = await setup()
	expect((await enableWithJob(t, 'owner')).job).toMatchObject({
		state: 'armed',
		missingPermission: null,
		message: null,
	})
	// The job is on now, so a member without job:write is not warned.
	expect((await enableWithJob(t, 'bea')).job).toMatchObject({
		state: 'already_on',
		missingPermission: null,
		message: null,
	})
})

test('write access to an unrelated job does not arm this job', async () => {
	const t = await setup()
	insertFixtureGrant(t.sqlite, {
		orgId: t.orgId,
		personId: t.beaId,
		resourceType: 'job',
		resourceId: 'another-job',
		permissions: ['job:write'],
	})
	expect((await enableWithJob(t, 'bea')).job).toMatchObject({
		state: 'left_off',
		missingPermission: 'job:write',
	})
	expect((await t.readJob()).enabled).toBe(false)
})

test('an expired job stays off', async () => {
	const t = await setup({ expiresAt: '2026-10-02T00:00:00.000Z' })
	await t.enable('owner')
	expect((await t.readJob()).enabled).toBe(false)
})

test('turning a cron enablement on audits the enablement and the job it armed', async () => {
	const t = await setup()
	const enablement = await t.enable('owner')
	const entries = await listToggleAudit({ env: t.env, orgId: t.orgId })
	expect(entries).toHaveLength(2)
	expect(entries).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				resource: 'enablement',
				resourceId: enablement.id,
				from: 'off',
				to: 'on',
				source: 'web',
				actorKind: 'person',
				actorUsername: 'owner',
				jobId: t.jobId,
				name: jobName,
				triggerKind: 'cron',
			}),
			expect.objectContaining({
				resource: 'job',
				resourceId: t.jobId,
				from: 'off',
				to: 'on',
				source: 'enablement',
				actorKind: 'person',
				actorUsername: 'owner',
				reason: 'Turned on with its enablement.',
			}),
		]),
	)
})

test('a member without job:write audits only their enablement, not the job', async () => {
	const t = await setup()
	await t.enable('bea')
	const entries = await listToggleAudit({ env: t.env, orgId: t.orgId })
	expect(entries.map((entry) => entry.resource)).toEqual(['enablement'])
})

test('turning an enablement off records who, from where, and the reason', async () => {
	const t = await setup()
	const enablement = await t.enable('owner')
	await disableEnablementForCaller({
		env: t.env,
		request: await t.requestFor('owner'),
		enablementId: enablement.id,
		reason: 'Pausing while the API is down',
	})
	// A second turn-off changes nothing and records nothing.
	await disableEnablementForCaller({
		env: t.env,
		request: await t.requestFor('owner'),
		enablementId: enablement.id,
	})
	const offs = (
		await listToggleAudit({ env: t.env, orgId: t.orgId, jobId: t.jobId })
	).filter((entry) => entry.to === 'off')
	expect(offs).toEqual([
		expect.objectContaining({
			resource: 'enablement',
			from: 'on',
			to: 'off',
			source: 'web',
			actorUsername: 'owner',
			reason: 'Pausing while the API is down',
		}),
	])
})
