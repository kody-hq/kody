import {
	applyD1Migrations,
	env,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { expect, test } from 'vitest'
import { handleStorageRunnerAdmissionRequest } from './storage-runner-admission-maintenance.ts'
import { storageRunnerAdmissionProbe } from './storage-runner-admission.ts'
import type { StorageRunner } from './storage-runner-object.ts'

test('operator drain fences existing and new StorageRunner callers before producing proof', async () => {
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	const secret = 'local-maintenance-test'
	const version = 'armed-runtime-version'
	const maintenanceEnv = {
		...env,
		SENTRY_ENVIRONMENT: 'production',
		DR_RESTORE_SECRET: secret,
	}
	const storage = env.STORAGE_RUNNER.getByName('maintenance-admitted')
	const unadmitted = env.STORAGE_RUNNER.getByName('maintenance-unadmitted')
	const probe = env.STORAGE_RUNNER.getByName(storageRunnerAdmissionProbe)
	type AdmissionEnv = Pick<
		Env,
		'STORAGE_RUNNER_ADMISSION_ARMED' | 'CF_VERSION_METADATA'
	>
	async function setEnvironment(stub: typeof storage, bindings: AdmissionEnv) {
		return runInDurableObject(stub, (object) => {
			const objectEnv = (object as unknown as { env: Env }).env
			const previous = {
				STORAGE_RUNNER_ADMISSION_ARMED:
					objectEnv.STORAGE_RUNNER_ADMISSION_ARMED,
				CF_VERSION_METADATA: objectEnv.CF_VERSION_METADATA,
			}
			Object.assign(objectEnv, bindings)
			return previous
		})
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
	function request(
		operation: string,
		generation?: number,
		bearer = secret,
		expectedVersion = version,
	) {
		return handleStorageRunnerAdmissionRequest(
			new Request(
				'https://example.test/__maintenance/storage-runner-admission',
				{
					method: 'POST',
					headers: { Authorization: `Bearer ${bearer}` },
					body: JSON.stringify({
						operation,
						generation,
						version: expectedVersion,
					}),
				},
			),
			maintenanceEnv,
		)
	}
	await storage.setValue({ key: 'kept', value: 'data' })
	expect(await storage.getValue({ key: 'kept' })).toMatchObject({
		value: 'data',
	})
	expect((await request('drain', 1)).status).toBe(400)
	await applyD1Migrations(env.APP_DB, TEST_MIGRATIONS)
	const bindings = {
		STORAGE_RUNNER_ADMISSION_ARMED: 'true',
		CF_VERSION_METADATA: { id: version, tag: '', timestamp: '' },
	}
	const stubs = [storage, unadmitted, probe]
	const previous = await Promise.all(
		stubs.map((stub) => setEnvironment(stub, bindings)),
	)
	try {
		expect((await request('close', 1, 'wrong')).status).toBe(401)
		expect((await request('close', 1, secret, 'wrong')).status).toBe(400)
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
		expect((await request('drain', 1, secret, 'wrong')).status).toBe(400)
		expect(await storage.drainForMaintenance(1, 'wrong')).toEqual({
			drained: false,
		})
		expect(await (await request('drain', 1)).json()).toMatchObject({
			generation: 1,
			closedVersion: version,
			version,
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
		const transferId = 'staged-transfer'
		await expectDenied(storage, (object) =>
			object.readOrgTransferPage({
				transferId,
				request: { kind: 'kv', cursor: null },
			}),
		)
		await expectDenied(storage, (object) =>
			object.writeOrgTransferPage({
				transferId,
				page: 0,
				next: null,
				payload: { kind: 'kv', entries: [] },
			}),
		)
		await expectDenied(storage, (object) =>
			object.finishOrgTransferHold({ transferId }),
		)
		const nextVersion = 'armed-destination-version'
		for (const stub of stubs) {
			await setEnvironment(stub, {
				...bindings,
				CF_VERSION_METADATA: {
					...bindings.CF_VERSION_METADATA,
					id: nextVersion,
				},
			})
		}
		expect((await request('drain', 1, secret, nextVersion)).status).toBe(400)
		expect(
			await (await request('reopen', 1, secret, nextVersion)).json(),
		).toMatchObject({
			generation: 2,
			phase: 'open',
			ready: false,
		})
		expect((await request('drain', 1, secret, nextVersion)).status).toBe(400)
		expect(await storage.getValue({ key: 'kept' })).toMatchObject({
			value: 'data',
		})
	} finally {
		for (const [index, stub] of stubs.entries()) {
			await setEnvironment(stub, previous[index]!)
		}
	}
})
