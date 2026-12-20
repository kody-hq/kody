import { deferWork } from '#worker/deferred-work.ts'

export const packageAppAdmissionSnapshotMaxAgeMs = 60_000
const snapshotFillDeadlineMs = 1_000
const snapshotRepurgeDelayMs = 5_000

/** A custom hostname pins its package, so its admission is keyed apart. */
export function packageAppAdmissionSnapshotKey(input: {
	handle: string
	slug: string
	boundPackageId?: string
}) {
	return `package-app-admission:v1:${JSON.stringify([
		input.handle,
		input.slug,
		...(input.boundPackageId ? [input.boundPackageId] : []),
	])}`
}

type Snapshot<Value> = { readStartedAt: number; value: Value }

export function isPackageAppAdmissionSnapshotFresh(readStartedAt: number) {
	const age = Date.now() - readStartedAt
	return age >= 0 && age < packageAppAdmissionSnapshotMaxAgeMs
}

export async function readPackageAppAdmissionSnapshot<Value>(input: {
	kv: KVNamespace
	key: string
	decode: (value: unknown) => Value | null
	load: () => Promise<Value | null>
	isCacheable: (value: Value) => boolean
	beforeStore?: (snapshot: Snapshot<Value>) => Promise<boolean>
}): Promise<Snapshot<Value | null> & { cached?: true }> {
	try {
		const entry = await input.kv.get<Partial<Snapshot<unknown>>>(input.key, {
			type: 'json',
			cacheTtl: 30,
		})
		if (
			typeof entry?.readStartedAt === 'number' &&
			isPackageAppAdmissionSnapshotFresh(entry.readStartedAt)
		) {
			const value = input.decode(entry.value)
			if (value !== null && input.isCacheable(value))
				return { readStartedAt: entry.readStartedAt, value, cached: true }
		}
	} catch (error) {
		console.warn('package-app-admission-snapshot-read-failed', error)
	}

	const readStartedAt = Date.now()
	const value = await input.load()
	const snapshot = { readStartedAt, value }
	if (value !== null && input.isCacheable(value)) {
		void deferWork('package-app-admission-snapshot-write-failed', async () => {
			if (
				input.beforeStore &&
				!(await input.beforeStore({ readStartedAt, value }))
			)
				return
			if (Date.now() - readStartedAt >= snapshotFillDeadlineMs) return
			await input.kv.put(input.key, JSON.stringify(snapshot), {
				expirationTtl: packageAppAdmissionSnapshotMaxAgeMs / 1_000,
			})
		})
	}
	return snapshot
}

export async function purgePackageAppAdmissionSnapshots(
	kv: KVNamespace,
	keys: Iterable<string>,
	afterRepurge?: (keys: Array<string>) => Promise<void>,
) {
	const targets = [...new Set(keys)]
	if (!targets.length) return
	const purge = async (phase: 'immediate' | 'delayed') => {
		try {
			await Promise.all(targets.map((key) => kv.delete(key)))
			return true
		} catch (error) {
			console.warn(
				'package-app-admission-snapshot-purge-failed',
				{
					phase,
					snapshotCount: targets.length,
					maxSnapshotAgeMs: packageAppAdmissionSnapshotMaxAgeMs,
					impact: 'Anonymous requests may see stale admission or redirects.',
				},
				error,
			)
			return false
		}
	}
	void deferWork('package-app-admission-snapshot-repurge-failed', async () => {
		await new Promise<void>((resolve) =>
			setTimeout(resolve, snapshotRepurgeDelayMs),
		)
		if (await purge('delayed')) await afterRepurge?.(targets)
	})
	await purge('immediate')
}
