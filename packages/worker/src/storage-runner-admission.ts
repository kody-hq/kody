const permitLifetimeMs = 30_000
const maintenanceError =
	'storage_maintenance: StorageRunner admission is unavailable; retry shortly.'

type GateRow = {
	generation: number
	state: 'open' | 'closed'
	closed_version: string | null
}

export const storageRunnerAdmissionProbe = 'storage-runner-admission-probe'

function primary(db: D1Database) {
	return db.withSession('first-primary')
}

export async function acquireStorageRunnerPermit(
	db: D1Database,
	objectId: string,
) {
	const row = await primary(db)
		.prepare(
			`INSERT INTO storage_runner_admission_objects (generation, object_id)
			SELECT generation, ? FROM storage_runner_admission WHERE id = 1 AND state = 'open'
			ON CONFLICT (generation, object_id) DO UPDATE SET drained = 0
			RETURNING generation`,
		)
		.bind(objectId)
		.first<{ generation: number }>()
	return row !== null
}

export async function readStorageRunnerAdmission(db: D1Database) {
	const row = await primary(db)
		.prepare(
			`SELECT gate.generation, gate.state, gate.closed_version,
				(SELECT count(*) FROM storage_runner_admission_objects
					WHERE generation = gate.generation AND drained = 0) AS pending,
				(SELECT count(*) FROM storage_runner_admission_objects
					WHERE generation = gate.generation AND drained = 1) AS drained
			FROM storage_runner_admission gate WHERE gate.id = 1`,
		)
		.first<GateRow & { pending: number; drained: number }>()
	if (!row) throw new Error(maintenanceError)
	const ready = row.state === 'closed' && row.pending === 0
	const phase = row.state === 'open' ? 'open' : ready ? 'closed' : 'closing'
	return {
		generation: row.generation,
		closedVersion: row.closed_version,
		phase,
		pending: row.pending,
		drained: row.drained,
		ready,
	}
}

export async function closeStorageRunnerAdmission(
	db: D1Database,
	generation: number,
	version: string,
) {
	return primary(db)
		.prepare(`UPDATE storage_runner_admission SET state = 'closed', closed_version = ?
			WHERE id = 1 AND generation = ? AND (state = 'open' OR closed_version = ?)
			RETURNING generation`)
		.bind(version, generation, version)
		.first<{ generation: number }>()
}

export async function reopenStorageRunnerAdmission(
	db: D1Database,
	generation: number,
) {
	return primary(db)
		.prepare(`UPDATE storage_runner_admission SET generation = generation + 1, state = 'open', closed_version = NULL
			WHERE id = 1 AND generation = ? AND state = 'closed'
				AND NOT EXISTS (SELECT 1 FROM storage_runner_admission_objects WHERE generation = ? AND drained = 0)
			RETURNING generation`)
		.bind(generation, generation)
		.first<{ generation: number }>()
}

export async function listStorageRunnerDrainBatch(
	db: D1Database,
	generation: number,
) {
	const result = await primary(db)
		.prepare(`SELECT object_id FROM storage_runner_admission_objects
			WHERE generation = ? AND drained = 0
				AND EXISTS (SELECT 1 FROM storage_runner_admission WHERE id = 1 AND generation = ? AND state = 'closed')
			ORDER BY object_id LIMIT 20`)
		.bind(generation, generation)
		.all<{ object_id: string }>()
	return result.results.map((row) => row.object_id)
}

export async function isStorageRunnerDrainPending(
	db: D1Database,
	generation: number,
	objectId: string,
	version: string,
) {
	return Boolean(
		await primary(db)
			.prepare(`SELECT 1 FROM storage_runner_admission_objects
			WHERE generation = ? AND object_id = ? AND drained = 0
				AND EXISTS (SELECT 1 FROM storage_runner_admission WHERE id = 1 AND generation = ? AND closed_version = ?)`)
			.bind(generation, objectId, generation, version)
			.first(),
	)
}

export async function acknowledgeStorageRunnerDrain(
	db: D1Database,
	generation: number,
	objectId: string,
	version: string,
) {
	const result = await primary(db)
		.prepare(`UPDATE storage_runner_admission_objects SET drained = 1
			WHERE generation = ? AND object_id = ?
				AND EXISTS (SELECT 1 FROM storage_runner_admission WHERE id = 1 AND generation = ? AND closed_version = ?)`)
		.bind(generation, objectId, generation, version)
		.run()
	return result.meta.changes === 1
}

export class StorageRunnerAdmission {
	#permitUntil = 0
	#fence = 0
	#active = new Set<Promise<unknown>>()
	readonly #acquire: () => Promise<boolean>

	constructor(acquire: () => Promise<boolean>) {
		this.#acquire = acquire
	}

	run<T>(work: () => Promise<T>): Promise<T> {
		if (Date.now() < this.#permitUntil) return this.#start(work)
		return this.#renew(work)
	}

	async #renew<T>(work: () => Promise<T>) {
		const fence = this.#fence
		const expires = Date.now() + permitLifetimeMs
		let admitted: boolean
		try {
			admitted = await this.#acquire()
		} catch (error) {
			throw new Error(maintenanceError, { cause: error })
		}
		if (!admitted || this.#fence !== fence || Date.now() >= expires) {
			throw new Error(maintenanceError)
		}
		this.#permitUntil = Math.max(this.#permitUntil, expires)
		return this.#start(work)
	}

	#start<T>(work: () => Promise<T>): Promise<T> {
		const running = work()
		this.#active.add(running)
		return running.finally(() => this.#active.delete(running))
	}

	async drain() {
		this.#fence++
		this.#permitUntil = 0
		await Promise.allSettled(this.#active)
	}
}
