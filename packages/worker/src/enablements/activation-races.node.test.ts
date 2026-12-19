import { expect, test, vi } from 'vitest'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import {
	deriveRequestContext,
	parseRequestLineage,
	requestLineage,
} from '#worker/request-context/request-context.ts'
import {
	dailyTarget,
	mappingFixtureBaseUrl,
	orgDefaultTarget,
	setupPackageCredentialMappingFixture,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import * as mappingPause from './credential-mapping-pause.ts'
import { pauseEnablementOnDenial } from './pause-on-denial.ts'
import {
	buildPendingWebhookEnablementStatement,
	disableEnablement,
	getEnablementById,
	pauseEnablement,
	resumeEnablement,
} from './repo.ts'
import { planEnablementRuns } from './run-gate.ts'
import {
	EnablementChangedSincePlan,
	EnablementInsertAdopted,
	enableTriggerForCaller,
	planTriggerEnablementForCaller,
	runNewEnablementPlans,
} from './service.ts'

const mocks = vi.hoisted(() => ({ loadPackageManifestBySourceId: vi.fn() }))
vi.mock('#worker/package-registry/source.ts', async () => {
	const { createSubscriptionDiscoverySourceMocks } =
		await import('#worker/test-support/package-subscription-source-mocks.ts')
	return createSubscriptionDiscoverySourceMocks(
		mocks.loadPackageManifestBySourceId,
	)
})

const now = '2026-10-11T09:00:00.000Z'

async function setup(kind: 'cron' | 'subscription' = 'cron') {
	const t = await setupPackageCredentialMappingFixture(mocks)
	await t.db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
		 VALUES ('bea', 'bea@example.com', 'hash', ?)`,
		)
		.bind(t.people.bea.stableUserId)
		.run()
	const input = {
		env: t.env,
		request: t.requestAs('bea', 'owner'),
		baseUrl: mappingFixtureBaseUrl,
		savedPackage: t.savedPackage,
		kind,
		name: kind === 'cron' ? 'daily' : 'acme.thing.happened',
		now,
	}
	const prepare = async (createInstance = false) => {
		const plan = await planTriggerEnablementForCaller({
			...input,
			createInstance,
		})
		if (plan.enablement) throw new Error('Expected a new trigger plan')
		return plan
	}
	return { ...t, input, prepare }
}

test.each(['cron', 'subscription'] as const)(
	'two default %s plans adopt one winner and roll back the losing audit and mappings',
	async (kind) => {
		const t = await setup(kind)
		const first = await t.prepare()
		const delayed = await t.prepare()
		const { db } = t
		await runNewEnablementPlans({ db, plans: [first] })
		await db.prepare('CREATE TABLE side_effect (name TEXT)').run()
		const result = runNewEnablementPlans({
			db,
			plans: [delayed],
			before: [db.prepare("INSERT INTO side_effect VALUES ('mapping')")],
			after: [db.prepare("INSERT INTO side_effect VALUES ('audit')")],
		})
		const error = await result.catch((cause: unknown) => cause)
		expect(error).toBeInstanceOf(EnablementInsertAdopted)
		if (!(error instanceof EnablementInsertAdopted)) throw error
		expect(error.winners.get(delayed)?.id).toBe(first.enablementId)
		expect(await db.prepare('SELECT name FROM side_effect').first()).toBeNull()
		expect(await t.enablementCount()).toBe(1)
		expect((await planTriggerEnablementForCaller(t.input)).enablement?.id).toBe(
			first.enablementId,
		)

		// Extra instances are intentional. An explicit enable after turning
		// both off also creates a fresh activation.
		const extra = await t.prepare(true)
		await runNewEnablementPlans({ db, plans: [extra] })
		expect(await t.enablementCount()).toBe(2)
		for (const { enablementId } of [first, extra]) {
			await disableEnablement({ db, orgId: t.acmeId, id: enablementId, now })
		}
		await expect(
			runNewEnablementPlans({ db, plans: [delayed] }),
		).rejects.toThrow('turned off while it was being enabled')
		expect(await t.enablementCount()).toBe(2)
		const fresh = await t.prepare()
		await runNewEnablementPlans({ db, plans: [fresh] })
		expect(await t.enablementCount()).toBe(3)
	},
)

test('the ordinary enable command adopts the row inserted between planning and the batch', async () => {
	const t = await setup('subscription')
	const winner = await t.prepare()
	const { db } = t
	const batch = db.batch.bind(db)
	let committed = false
	vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
		if (
			!committed &&
			statements.some(
				(statement) =>
					'query' in statement &&
					String(statement.query).includes('INSERT INTO enablements'),
			)
		) {
			committed = true
			await runNewEnablementPlans({ db, plans: [winner] })
		}
		return batch(statements)
	})
	const enabled = await enableTriggerForCaller({
		...t.input,
		packageIdOrKodyId: t.savedPackage.id,
	})
	expect(committed).toBe(true)
	expect(enabled.id).toBe(winner.enablementId)
	expect(await t.enablementCount()).toBe(1)
})

test('two approvals of the same pending webhook cannot commit two sets of side effects', async () => {
	const t = await setup()
	const { db, acmeId: orgId } = t
	const packageId = t.savedPackage.id
	const endpointId = 'ep-incoming'
	const id = 'pending-incoming'
	await db
		.prepare(
			`INSERT INTO webhook_endpoints
		 (id, user_id, package_id, webhook_name, url_secret_hash, hmac_secret_encrypted, created_at, rotated_at)
		 VALUES (?, ?, ?, 'incoming', 'hash', 'signed', ?, ?)`,
		)
		.bind(endpointId, orgId, packageId, now, now)
		.run()
	await buildPendingWebhookEnablementStatement({
		db,
		id,
		orgId,
		packageId,
		endpointId,
		name: 'incoming',
		now,
		actorId: t.people.bea.personId,
	}).run()
	const prepare = async () => {
		const plan = await planTriggerEnablementForCaller({
			...t.input,
			kind: 'webhook',
			name: 'incoming',
			endpointId,
			pendingWebhookEnablementId: id,
		})
		if (plan.enablement) throw new Error('Expected a pending webhook')
		return plan
	}
	const first = await prepare()
	const delayed = await prepare()
	await db.prepare('CREATE TABLE side_effect (name TEXT)').run()
	const approve = (plan: typeof first, name: string) =>
		runNewEnablementPlans({
			db,
			plans: [plan],
			after: [db.prepare('INSERT INTO side_effect VALUES (?)').bind(name)],
		})
	await approve(first, 'first')
	await expect(approve(delayed, 'delayed')).rejects.toBeInstanceOf(
		EnablementChangedSincePlan,
	)
	expect(
		(await db.prepare('SELECT name FROM side_effect').all()).results,
	).toEqual([{ name: 'first' }])
	expect(await getEnablementById({ db, orgId, id })).toMatchObject({
		state: 'on',
		revision: 1,
	})
})

async function setupRun() {
	const t = await setup()
	const plan = await t.prepare()
	await runNewEnablementPlans({ db: t.db, plans: [plan] })
	const key = { db: t.db, orgId: t.acmeId, id: plan.enablementId, now }
	const gate = () =>
		planEnablementRuns({
			env: t.env,
			orgId: t.acmeId,
			packageId: t.savedPackage.id,
			trigger: { kind: 'cron', instanceId: plan.instanceId },
		})
	return { ...t, key, gate, read: () => getEnablementById(key) }
}

test.each(['disable', 'replace pause'] as const)(
	'a delayed resume cannot undo a concurrent %s at the same timestamp',
	async (change) => {
		const t = await setupRun()
		await pauseEnablement({ ...t.key, pause: { reason: 'org_access' } })
		vi.spyOn(
			mappingPause,
			'checkEnablementMappedCredentials',
		).mockImplementationOnce(async () => {
			if (change === 'disable') {
				await disableEnablement(t.key)
			} else {
				await pauseEnablement({
					...t.key,
					replace: true,
					pause: { reason: 'package_access' },
				})
			}
			return null
		})
		expect(await t.gate()).toMatchObject({
			runs: [],
			skipped: [{ reason: 'changed' }],
		})
		expect(await t.read()).toMatchObject(
			change === 'disable'
				? { state: 'off', revision: 2 }
				: { state: 'paused', revision: 2, pause: { reason: 'package_access' } },
		)
	},
)

test.each(['run', 'pause'] as const)(
	'a same-tick pause and resume supersedes an earlier %s decision',
	async (action) => {
		const t = await setupRun()
		vi.spyOn(
			mappingPause,
			'checkEnablementMappedCredentials',
		).mockImplementationOnce(async () => {
			await pauseEnablement({ ...t.key, pause: { reason: 'org_access' } })
			await resumeEnablement(t.key)
			return action === 'pause' ? { reason: 'credential_access' } : null
		})
		const plan = await t.gate()
		expect(plan.runs).toEqual([])
		expect(plan.skipped).toMatchObject([{ reason: 'changed' }])
		expect(await t.read()).toMatchObject({
			state: 'on',
			revision: 2,
			updatedAt: now,
		})
	},
)

test.each(['resumed', 'replaced', 'no longer eligible'] as const)(
	'a competing resume is checked again only for the same trigger (%s)',
	async (outcome) => {
		const t = await setupRun()
		await pauseEnablement({ ...t.key, pause: { reason: 'org_access' } })
		const check = vi.spyOn(mappingPause, 'checkEnablementMappedCredentials')
		check.mockClear()
		check.mockImplementationOnce(async () => {
			if (outcome === 'replaced') {
				await t.db
					.prepare(
						"UPDATE enablements SET state = 'on', trigger_name = 'replacement' WHERE id = ?",
					)
					.bind(t.key.id)
					.run()
			} else {
				await resumeEnablement(t.key)
			}
			return null
		})
		if (outcome !== 'replaced') {
			check.mockResolvedValueOnce(
				outcome === 'resumed' ? null : { reason: 'credential_access' },
			)
		}
		const plan = await t.gate()
		expect(check).toHaveBeenCalledTimes(outcome === 'replaced' ? 1 : 2)
		expect(plan.runs.map((run) => run.revision)).toEqual(
			outcome === 'resumed' ? [2] : [],
		)
	},
)

test('a resumed run carries the new revision through dispatch and a durable handoff', async () => {
	const t = await setupRun()
	await pauseEnablement({ ...t.key, pause: { reason: 'org_access' } })
	const plan = await t.gate()
	const run = plan.runs[0]!
	expect(run.revision).toBe(2)
	expect(await plan.isCurrent!(run)).toBe(true)
	const request = deriveRequestContext({
		user: run.enabler,
		source: { kind: 'schedule', jobId: 'daily', enablement: run },
		orgBinding: { org: t.input.request.org, role: run.role },
	})
	const lineage = parseRequestLineage(
		JSON.parse(JSON.stringify(requestLineage(request))),
	)
	expect(lineage?.credential.enablementRevision).toBe(2)
	await pauseEnablement({ ...t.key, pause: { reason: 'org_access' } })
	await resumeEnablement(t.key)
	expect(await plan.isCurrent!(run)).toBe(false)
	expect(
		await pauseEnablement({
			...t.key,
			expectedRevision: lineage!.credential.enablementRevision,
			pause: { reason: 'credential_access' },
		}),
	).toBe(false)
	expect(await t.read()).toMatchObject({ state: 'on', revision: 4 })
})

test('trigger picks invalidate delayed runs only when the effective override changes', async () => {
	const t = await setupRun()
	const primary = await t.storeKey('resend-primary', 'resend')
	const backup = await t.storeKey('resend-backup', 'resend')
	const pick = async (id: string | null) => {
		const changes = await t.apply('bea', 'owner', [
			{
				target: dailyTarget,
				needKey: 'mail',
				credentials: id ? [{ id }] : null,
			},
		])
		expect(changes[0]?.error).toBeNull()
	}
	const before = await t.gate()
	await pick(primary)
	expect(await before.isCurrent!(before.runs[0]!)).toBe(false)
	const first = await t.gate()
	await pick(primary)
	await t.apply('bea', 'owner', [
		{
			target: orgDefaultTarget,
			needKey: 'mail',
			credentials: [{ id: backup }],
		},
	])
	expect(await first.isCurrent!(first.runs[0]!)).toBe(true)
	await pick(backup)
	expect(await first.isCurrent!(first.runs[0]!)).toBe(false)
	const replaced = await t.gate()
	await pick(null)
	expect(await replaced.isCurrent!(replaced.runs[0]!)).toBe(false)

	await pauseEnablement({ ...t.key, pause: { reason: 'org_access' } })
	vi.spyOn(
		mappingPause,
		'checkEnablementMappedCredentials',
	).mockImplementationOnce(async () => {
		await pick(primary)
		return null
	})
	expect(await t.gate()).toMatchObject({
		runs: [],
		skipped: [{ reason: 'changed' }],
	})
	expect(await t.read()).toMatchObject({ state: 'paused' })
	expect((await t.gate()).runs).toHaveLength(1)
})

test('a denial from a pre-migration lease may only pause the original activation', async () => {
	const t = await setupRun()
	const deny = (expectedRevision?: number) =>
		pauseEnablementOnDenial({
			db: t.db,
			orgId: t.acmeId,
			enablementId: t.key.id,
			expectedRevision,
			error: new AuthorizationError({
				code: 'wrong_org',
				permission: 'package:execute',
				orgId: t.acmeId,
				resource: null,
				message: 'The enabler left the org.',
			}),
		})
	await deny()
	expect(await t.read()).toMatchObject({ state: 'paused', revision: 1 })
	await resumeEnablement(t.key)
	await deny()
	expect(await t.read()).toMatchObject({ state: 'on', revision: 2 })
	await deny(2)
	expect(await t.read()).toMatchObject({ state: 'paused', revision: 3 })
})
