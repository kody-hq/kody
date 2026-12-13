import {
	handleSecretMaintenanceRequest,
	MaintenanceClientError,
} from '#worker/maintenance-handler.ts'
import {
	closeStorageRunnerAdmission,
	listStorageRunnerDrainBatch,
	readStorageRunnerAdmission,
	reopenStorageRunnerAdmission,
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
			if (operation === 'status') return readStorageRunnerAdmission(env.APP_DB)
			if (
				operation !== 'close' &&
				operation !== 'drain' &&
				operation !== 'reopen'
			) {
				throw new MaintenanceClientError(
					'operation must be status, close, drain, or reopen',
				)
			}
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
				if (!(await closeStorageRunnerAdmission(env.APP_DB, generation))) {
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
				const status = await readStorageRunnerAdmission(env.APP_DB)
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
						).drainForMaintenance(generation),
					),
				)
				const unacknowledged = results.filter(
					(result) => result.status === 'rejected' || !result.value.drained,
				).length
				return {
					...(await readStorageRunnerAdmission(env.APP_DB)),
					attempted: results.length,
					unacknowledged,
				}
			}
			return readStorageRunnerAdmission(env.APP_DB)
		},
	})
}
