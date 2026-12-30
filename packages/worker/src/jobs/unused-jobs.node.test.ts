import { readFileSync } from 'node:fs'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { adminPackageJobsPauseCapability } from '#mcp/capabilities/admin/admin-package-jobs-pause.ts'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { planEnablementRuns } from '#worker/enablements/run-gate.ts'
import { isConsumer, recordOutputUse } from './output-use.ts'
import { keepPackageJobs, listIdleJobs } from './idle-job-controls.ts'
import { reviewUnusedJobs } from './unused-jobs.ts'

const send = vi.hoisted(() => vi.fn())
vi.mock('#worker/email/transactional-send-policy.ts', () => ({
	sendGatedTransactionalEmail: send,
}))
const loadRecipients = vi.hoisted(() =>
	vi.fn(async () => [{ email: 'owner@example.com' }]),
)
vi.mock('#worker/orgs/owner-emails.ts', () => ({
	loadOrgOwnerRecipientEmails: loadRecipients,
}))

const owner = {
	org: { id: 'workspace' },
	membership: { role: 'owner' },
	credential: { kind: 'session' },
	attribution: { kind: 'user' },
} as RequestContext
function setup() {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime('2026-08-01T00:00:00Z')
	send.mockResolvedValue({ ok: true })
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`INSERT INTO orgs (id,slug,created_at,updated_at) VALUES ('workspace','workspace','2026-07-01','2026-07-01');
 INSERT INTO saved_packages (id,user_id,name,kody_id,description,source_id,updated_at)
 VALUES ('pkg','workspace','example','example','','src','2026-07-01');
 INSERT INTO enablements (id,org_id,package_id,trigger_kind,trigger_name,instance_id,enabler_user_id,origin,enabled_at,updated_at)
 VALUES ('trigger','workspace','pkg','subscription','daily','pkg','person','enabled','2026-07-01','2026-07-01');`)
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		SENTRY_ENVIRONMENT: 'production',
		APP_BASE_URL: 'https://example.com',
	} as Env
	return { env, sqlite }
}
afterEach(() => {
	vi.useRealTimers()
	send.mockReset()
})
test('a full observation window and delivered warning precede a reversible trigger pause', async () => {
	const { env, sqlite } = setup()
	await reviewUnusedJobs(env)
	expect(send).not.toHaveBeenCalled()
	vi.setSystemTime('2026-08-07T12:00:00Z')
	await reviewUnusedJobs(env)
	expect(send).not.toHaveBeenCalled()
	vi.setSystemTime('2026-08-08T00:00:00Z')
	await Promise.all([reviewUnusedJobs(env), reviewUnusedJobs(env)])
	expect(send).toHaveBeenCalledTimes(1)
	expect(send).toHaveBeenCalledWith(
		expect.objectContaining({
			message: expect.objectContaining({
				to: 'owner@example.com',
				text: expect.stringContaining('/@workspace/-/jobs'),
			}),
		}),
	)
	const [warning] = await listIdleJobs(env, owner)
	expect(warning?.pausedAt).toBeNull()
	expect(await listIdleJobs(env, owner, [])).toEqual([])
	expect(await listIdleJobs(env, owner, ['other'])).toEqual([])
	expect(await listIdleJobs(env, owner, ['pkg'])).toEqual([warning])
	vi.setSystemTime('2026-08-10T12:00:00Z')
	await reviewUnusedJobs(env)
	expect((await listIdleJobs(env, owner))[0]?.pausedAt).toBeNull()
	vi.setSystemTime('2026-08-11T00:00:00Z')
	await reviewUnusedJobs(env)
	expect((await listIdleJobs(env, owner))[0]?.pausedAt).toBeTruthy()
	const plan = await planEnablementRuns({
		env,
		orgId: 'workspace',
		packageId: 'pkg',
		trigger: { kind: 'subscription', instanceId: 'pkg', triggerName: 'daily' },
	})
	expect(plan.runs).toEqual([])
	expect(plan.skipped[0]?.reason).toBe('paused')
	expect(
		(await listIdleJobs(env, { ...owner, membership: null }))[0],
	).toMatchObject({ canManage: false, pausedAt: expect.any(String) })
	const input = { packageId: 'pkg', warnedAt: warning!.warnedAt }
	await expect(
		keepPackageJobs(env.APP_DB, { ...owner, membership: null }, input),
	).rejects.toThrow('owners')
	await keepPackageJobs(env.APP_DB, owner, input)
	await keepPackageJobs(env.APP_DB, owner, input)
	expect(
		sqlite
			.prepare(
				"SELECT json_extract(payload_json,'$.action') AS action,json_extract(json_extract(payload_json,'$.detailsJson'),'$.jobs') AS jobs FROM org_audit_outbox ORDER BY rowid",
			)
			.all(),
	).toEqual(
		['warned', 'paused', 'resumed'].map((action) => ({
			action: 'unused_jobs.' + action,
			jobs: 1,
		})),
	)
	expect(await listIdleJobs(env, owner)).toEqual([])
})
test('preview, active builders, paid accounts and failed delivery never start grace', async () => {
	const { env, sqlite } = setup()
	await reviewUnusedJobs(env)
	vi.setSystemTime('2026-08-08T00:00:00Z')
	await reviewUnusedJobs({ ...env, SENTRY_ENVIRONMENT: 'preview' } as Env)
	sqlite.exec("UPDATE saved_packages SET updated_at='2026-08-07'")
	await reviewUnusedJobs(env)
	sqlite.exec("UPDATE orgs SET plan='pro'")
	vi.setSystemTime('2026-09-01T00:00:00Z')
	await reviewUnusedJobs(env)
	expect(send).not.toHaveBeenCalled()
	sqlite.exec("UPDATE orgs SET plan='free'")
	await reviewUnusedJobs(env)
	send.mockResolvedValue({ ok: false })
	vi.setSystemTime('2026-09-16T00:00:00Z')
	await reviewUnusedJobs(env)
	expect(send).toHaveBeenCalledTimes(1)
	expect(await listIdleJobs(env, owner)).toEqual([])
})
test('consumer activity cancels a warning even when triggers also carry user attribution', async () => {
	const { env } = setup()
	await recordOutputUse(env, 'pkg')
	expect(isConsumer(owner)).toBe(true)
	expect(
		isConsumer({
			...owner,
			credential: { ...owner.credential, kind: 'schedule' },
		}),
	).toBe(false)
	await reviewUnusedJobs(env)
	vi.setSystemTime('2026-08-08T00:00:00Z')
	await reviewUnusedJobs(env)
	expect(send).toHaveBeenCalledTimes(1)
	using log = vi.spyOn(console, 'warn').mockImplementation(() => {})
	using prepare = vi.spyOn(env.APP_DB, 'prepare').mockImplementationOnce(() => {
		throw new Error('transient')
	})
	await recordOutputUse(env, 'pkg')
	expect(log).toHaveBeenCalledOnce()
	expect(prepare).toHaveBeenCalledOnce()
	await recordOutputUse(env, 'pkg')
	expect(await listIdleJobs(env, owner)).toEqual([])
	vi.setSystemTime('2026-08-11T00:00:00Z')
	await reviewUnusedJobs(env)
	expect(send).toHaveBeenCalledTimes(1)
})

vi.mock('./jobs-data.ts', () => ({
	jobsData: () => ({ listScopedJobsForUser: async () => [{ id: 'cron' }] }),
}))

test('a mixed package counts only runnable jobs and an upgrade clears its pause', async () => {
	const { env, sqlite } = setup()
	for (const [kind, instance] of [
		['cron', 'cron'],
		['cron', 'disabled'],
		['webhook', 'webhook'],
	] as const) {
		sqlite
			.prepare(`INSERT INTO enablements
 (id,org_id,package_id,trigger_kind,trigger_name,instance_id,enabler_user_id,origin,enabled_at,updated_at)
 SELECT ?,org_id,package_id,?,?,?,enabler_user_id,origin,enabled_at,updated_at
 FROM enablements WHERE id='trigger'`)
			.run(instance, kind, instance, instance)
	}
	await reviewUnusedJobs(env)
	vi.setSystemTime('2026-08-08T00:00:00Z')
	await reviewUnusedJobs(env)
	vi.setSystemTime('2026-08-11T00:00:00Z')
	await reviewUnusedJobs(env)
	expect(
		sqlite
			.prepare(
				"SELECT idle_job_count FROM saved_packages WHERE id='pkg' AND deleted_at IS NULL",
			)
			.get()?.idle_job_count,
	).toBe(3)
	for (const kind of ['cron', 'webhook'] as const) {
		const gate = await planEnablementRuns({
			env,
			orgId: 'workspace',
			packageId: 'pkg',
			trigger: { kind, instanceId: kind },
		})
		expect(gate.skipped[0]?.reason).toBe('paused')
	}
	sqlite.exec("UPDATE orgs SET plan='pro'")
	expect(await listIdleJobs(env, owner)).toEqual([])
	expect(
		sqlite
			.prepare(
				"SELECT jobs_paused_at FROM saved_packages WHERE id='pkg' AND deleted_at IS NULL",
			)
			.get()?.jobs_paused_at,
	).toBeNull()
})
vi.unmock('#worker/audit-log.ts')

function pauseFixture() {
	const { env, sqlite } = setup()
	const userId = personIdFromStored('a'.repeat(64))
	const email = 'admin@example.com'
	sqlite
		.prepare(`INSERT INTO users (username,email,password_hash,stable_user_id,created_at,updated_at)
 VALUES ('admin',?,'hash',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`)
		.run(email, userId)
	sqlite.exec(`INSERT INTO handles (handle,org_id,created_at) VALUES ('workspace','workspace',CURRENT_TIMESTAMP);
 UPDATE saved_packages SET name='@workspace/example',jobs_observed_at='2026-07-01';
 INSERT INTO enablements (id,org_id,package_id,trigger_kind,trigger_name,instance_id,enabler_user_id,origin,enabled_at,updated_at)
 VALUES ('schedule','workspace','pkg','cron','stale','missing','person','enabled','2026-07-01','2026-07-01');`)
	const audit = new DatabaseSync(':memory:')
	audit.exec(
		readFileSync(
			new URL('../../audit-migrations/0001-audit-events.sql', import.meta.url),
			'utf8',
		),
	)
	env.AUDIT_DB = createD1FromSqlite(audit)
	const context = (roles = ['admin']) => ({
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: { userId, email, displayName: 'admin', roles },
		}),
	})
	return { env, sqlite, audit, context, userId }
}

const pause = adminPackageJobsPauseCapability.handler
const args = { packageId: 'pkg', reason: 'Unused automation', apply: true }

test('admin pause requires one package and a reason and defaults to a read-only preview', async () => {
	const { env, sqlite, context, audit } = pauseFixture()
	await expect(pause({ ...args, reason: '   ' }, context())).rejects.toThrow(
		/reason|input|character/i,
	)
	await expect(
		pause({ ...args, packageName: '@workspace/example' }, context()),
	).rejects.toThrow(/exactly one|input/i)
	expect(
		await pause(
			{ packageName: '@workspace/example', reason: args.reason },
			context(),
		),
	).toMatchObject({
		packageId: 'pkg',
		outcome: 'would_pause',
		enabledTriggers: 2,
	})
	expect(await listIdleJobs(env, owner)).toEqual([])
	expect(sqlite.prepare('SELECT * FROM org_audit_outbox').all()).toEqual([])
	expect(audit.prepare('SELECT * FROM audit_events').all()).toEqual([])
	await expect(pause(args, context(['user']))).rejects.toThrow(
		'lacks required role',
	)

	expect(send).not.toHaveBeenCalled()
})

test('admin pause is silent, audited once per transition and reversible after output use and idle review', async () => {
	const { env, sqlite, audit, context, userId } = pauseFixture()
	expect(await pause(args, context())).toMatchObject({ outcome: 'paused' })
	const [notice] = await listIdleJobs(env, owner)
	expect(notice).toMatchObject({
		canManage: true,
		pausedAt: expect.any(String),
		warnedAt: expect.any(String),
	})
	vi.setSystemTime('2026-08-20T00:00:00Z')
	expect(await pause(args, context())).toMatchObject({
		outcome: 'already_paused',
	})
	await reviewUnusedJobs(env)
	await recordOutputUse(env, 'pkg')
	expect(
		sqlite.prepare('SELECT output_used_at FROM saved_packages').get()
			?.output_used_at,
	).toBeTruthy()
	expect(await listIdleJobs(env, owner)).toEqual([notice])
	expect(send).not.toHaveBeenCalled()
	expect(
		sqlite
			.prepare(`SELECT json_extract(payload_json,'$.action') AS action,json_extract(payload_json,'$.actorUserId') AS actor,
 json_extract(payload_json,'$.resourceId') AS resource,json_extract(json_extract(payload_json,'$.detailsJson'),'$.reason') AS reason FROM org_audit_outbox`)
			.all(),
	).toEqual([
		{
			action: 'unused_jobs.paused',
			actor: userId,
			resource: 'pkg',
			reason: args.reason,
		},
	])
	expect(
		audit.prepare('SELECT action,reason FROM audit_events ORDER BY id').all(),
	).toEqual(
		['paused', 'already_paused'].map((outcome) => ({
			action: 'adminPackageJobsPause',
			reason: `actor=${userId} package_id=pkg owner_id=workspace outcome=${outcome} reason=${args.reason}`,
		})),
	)
	const plan = () =>
		planEnablementRuns({
			env,
			orgId: 'workspace',
			packageId: 'pkg',
			trigger: { kind: 'cron', instanceId: 'missing', triggerName: 'stale' },
		})
	expect((await plan()).skipped[0]?.reason).toBe('paused')
	await keepPackageJobs(env.APP_DB, owner, {
		packageId: 'pkg',
		warnedAt: notice!.warnedAt,
	})
	expect(await listIdleJobs(env, owner)).toEqual([])
	expect(
		sqlite.prepare('SELECT jobs_paused_at FROM saved_packages').get()
			?.jobs_paused_at,
	).toBeNull()
	expect(
		sqlite
			.prepare("SELECT count(*) AS n FROM enablements WHERE state='on'")
			.get()?.n,
	).toBe(2)
})

test('admin pause preserves an existing warning for owner resume', async () => {
	const { env, sqlite, context } = pauseFixture()
	sqlite.exec("UPDATE saved_packages SET jobs_warned_at='2026-07-31'")
	await pause(args, context())
	expect((await listIdleJobs(env, owner))[0]?.warnedAt).toBe('2026-07-31')
})

test('a pause during recipient lookup prevents an in-flight reviewer warning', async () => {
	const { env, sqlite, context } = pauseFixture()
	sqlite.exec("DELETE FROM enablements WHERE trigger_kind='cron'")
	loadRecipients.mockImplementationOnce(async () => {
		await pause(args, context())
		return [{ email: 'owner@example.com' }]
	})
	await reviewUnusedJobs(env)
	expect((await listIdleJobs(env, owner))[0]?.pausedAt).toBeTruthy()
	expect(send).not.toHaveBeenCalled()
})

test('admin pause requires the production run gate and owner controls', async () => {
	const { context } = pauseFixture()
	const admin = context()
	admin.env.SENTRY_ENVIRONMENT = 'preview'
	await expect(pause(args, admin)).rejects.toThrow('require production')
})
