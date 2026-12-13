import {
	applyD1Migrations,
	env,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { expect, test } from 'vitest'
import { handleStorageRunnerAdmissionRequest } from './storage-runner-admission-maintenance.ts'
import type { StorageRunner } from './storage-runner-object.ts'

test('operator drain fences existing and new StorageRunner callers before producing proof', async () => {
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, TEST_MIGRATIONS)
	const secret = 'local-maintenance-test'
	const maintenanceEnv = {
		...env,
		SENTRY_ENVIRONMENT: 'production',
		DR_RESTORE_SECRET: secret,
	}
	const unchanged = env.SENTRY_ENVIRONMENT
	const storage = env.STORAGE_RUNNER.getByName('maintenance-admitted')
	const unadmitted = env.STORAGE_RUNNER.getByName('maintenance-unadmitted')
	async function setEnvironment(value: typeof unchanged) {
		for (const stub of [storage, unadmitted]) {
			await runInDurableObject(stub, (object) => {
				;(object as unknown as { env: Env }).env.SENTRY_ENVIRONMENT = value
			})
		}
	}
	async function expectDenied(
		stub: typeof storage,
		invoke: (object: StorageRunner) => Promise<unknown>,
	) {
		const error = await runInDurableObject(
			stub,
			async (object: StorageRunner) => {
				try {
					await invoke(object)
					return null
				} catch (error) {
					if (!(error instanceof Error)) throw error
					return error.message
				}
			},
		)
		expect(error).toContain('storage_maintenance')
	}
	function request(operation: string, generation?: number, bearer = secret) {
		return handleStorageRunnerAdmissionRequest(
			new Request(
				'https://example.test/__maintenance/storage-runner-admission',
				{
					method: 'POST',
					headers: { Authorization: `Bearer ${bearer}` },
					body: JSON.stringify({ operation, generation }),
				},
			),
			maintenanceEnv,
		)
	}
	await setEnvironment('production')
	try {
		expect((await request('close', 1, 'wrong')).status).toBe(401)
		expect(await (await request('status')).json()).toMatchObject({
			phase: 'open',
			ready: false,
			pending: 0,
		})
		await storage.setValue({ key: 'kept', value: 'data' })
		expect(await (await request('close', 1)).json()).toMatchObject({
			phase: 'closing',
			ready: false,
			pending: 1,
		})
		await expectDenied(unadmitted, (object) => object.getValue({ key: 'new' }))
		expect((await request('reopen', 1)).status).toBe(400)
		expect((await request('drain', 2)).status).toBe(400)
		expect(await (await request('drain', 1)).json()).toMatchObject({
			generation: 1,
			phase: 'closed',
			ready: true,
			pending: 0,
			drained: 1,
			unacknowledged: 0,
		})
		await expectDenied(storage, (object) => object.getValue({ key: 'kept' }))
		await expectDenied(storage, (object) =>
			object.getRecoveryBookmark({ timestampMs: 1 }),
		)
		await expectDenied(storage, (object) => object.exportStorage({}))
		await expectDenied(storage, (object) =>
			object.importStorageValues({ replacePage: 'first', entries: [] }),
		)
		await expectDenied(storage, (object) => object.clearStorage())
		await expectDenied(storage, (object) => object.purgePreviewStorage())
		expect(await (await request('reopen', 1)).json()).toMatchObject({
			generation: 2,
			phase: 'open',
			ready: false,
		})
		expect((await request('drain', 1)).status).toBe(400)
		expect(await storage.getValue({ key: 'kept' })).toMatchObject({
			value: 'data',
		})
	} finally {
		await setEnvironment(unchanged)
	}
})
