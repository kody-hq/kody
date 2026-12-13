import {
	handleSecretMaintenanceRequest,
	MaintenanceClientError,
} from '#worker/maintenance-handler.ts'
import {
	closeStorageRunnerAdmission,
	listStorageRunnerDrainBatch,
	readStorageRunnerAdmission,
	reopenStorageRunnerAdmission,
	storageRunnerAdmissionProbe,
} from '#worker/storage-runner-admission.ts'

export async function handleStorageRunnerAdmissionRequest(
	request: Request,
	env: Env,
) {
	if (request.method === 'POST' && env.SENTRY_ENVIRONMENT !== 'production') {
		return new Response('Forbidden', { status: 403 })
	}
	return handleSecretMaintenanceRequest({
		request,
		secret: env.DR_RESTORE_SECRET,
		notConfiguredMessage: 'StorageRunner maintenance is not configured',
		run: async () => {
			const body = (await request.json().catch(() => {
				throw new MaintenanceClientError('Expected a JSON request body')
			})) as Record<string, unknown> | null
			const operation = body?.['operation']
			if (
				operation !== 'status' &&
				operation !== 'close' &&
				operation !== 'drain' &&
				operation !== 'reopen'
			) {
				throw new MaintenanceClientError(
					'operation must be status, close, drain, or reopen',
				)
			}
			const version = body?.['version']
			if (typeof version !== 'string' || !version.trim()) {
				throw new MaintenanceClientError(
					'Expected the live armed Worker version',
				)
			}
			const probe = env.STORAGE_RUNNER.getByName(storageRunnerAdmissionProbe)
			async function verifyArmed() {
				if ((await probe.admissionVersion()) !== version) {
					throw new MaintenanceClientError(
						'Live StorageRunner version does not match the expected armed version',
					)
				}
			}
			await verifyArmed()
			async function readVerifiedStatus() {
				const status = await readStorageRunnerAdmission(env.APP_DB)
				await verifyArmed()
				if (status.closedVersion !== null && status.closedVersion !== version) {
					throw new MaintenanceClientError(
						'StorageRunner generation was closed on a different Worker version',
					)
				}
				return { ...status, version }
			}
			if (operation === 'status') return readVerifiedStatus()
			const generation = body?.['generation']
			if (
				typeof generation !== 'number' ||
				!Number.isSafeInteger(generation) ||
				generation < 1
			) {
				throw new MaintenanceClientError(
					'generation must be a positive safe integer',
				)
			}
			if (operation === 'close') {
				if (
					!(await closeStorageRunnerAdmission(env.APP_DB, generation, version))
				) {
					throw new MaintenanceClientError(
						'StorageRunner maintenance generation changed',
					)
				}
			} else if (operation === 'reopen') {
				if (!(await reopenStorageRunnerAdmission(env.APP_DB, generation))) {
					throw new MaintenanceClientError(
						'StorageRunner maintenance generation is stale or not drained',
					)
				}
			} else {
				const status = await readVerifiedStatus()
				if (status.generation !== generation || status.phase === 'open') {
					throw new MaintenanceClientError(
						'StorageRunner maintenance generation is stale or open',
					)
				}
				const ids = await listStorageRunnerDrainBatch(env.APP_DB, generation)
				const results = await Promise.allSettled(
					ids.map(async (id) =>
						env.STORAGE_RUNNER.get(
							env.STORAGE_RUNNER.idFromString(id),
						).drainForMaintenance(generation, version),
					),
				)
				const unacknowledged = results.filter(
					(result) => result.status === 'rejected' || !result.value.drained,
				).length
				return {
					...(await readVerifiedStatus()),
					attempted: results.length,
					unacknowledged,
				}
			}
			return readVerifiedStatus()
		},
	})
}
