import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	packageAppAdmissionSnapshotMaxAgeMs,
	purgePackageAppAdmissionSnapshots,
} from './package-app-admission-snapshot.ts'

export function packageAppAdmissionRecordKey(
	handle: string,
	slug: string,
	boundPackageId?: string,
) {
	return `package-app-admission-d1:v1:${JSON.stringify([
		handle,
		slug,
		...(boundPackageId ? [boundPackageId] : []),
	])}`
}

export async function registerPackageAppAdmissionSnapshot(input: {
	db: D1Database
	key: string
	handle: string
	slug: string
	hostOrgId: string
	packageOrgId: string
	packageId: string
	sourceId: string
	readStartedAt: number
	revision: number
	admissionJson?: string
}) {
	const expiresAt = input.readStartedAt + packageAppAdmissionSnapshotMaxAgeMs
	const storeRecord = input.admissionJson !== undefined
	const registered = await runOnD1Primary(() =>
		input.db
			.prepare(
				`INSERT INTO package_app_admission_cache_keys (
					cache_key, host_handle, host_slug, host_org_id, package_org_id,
					package_id, source_id, expires_at_ms${storeRecord ? ', admission_json' : ''}
				)
				SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8${storeRecord ? ', ?11' : ''}
				FROM package_app_admission_cache_revision
				WHERE id = 1 AND revision = ?9
				ON CONFLICT (cache_key) DO UPDATE SET
					host_handle = excluded.host_handle,
					host_slug = excluded.host_slug,
					host_org_id = excluded.host_org_id,
					package_org_id = excluded.package_org_id,
					package_id = excluded.package_id,
					source_id = excluded.source_id,
					expires_at_ms = MAX(package_app_admission_cache_keys.expires_at_ms, excluded.expires_at_ms),
					invalidated = 0${storeRecord ? ', admission_json = excluded.admission_json' : ''}
				WHERE invalidated = 0 OR package_app_admission_cache_keys.expires_at_ms <= ?10
				RETURNING cache_key`,
			)
			.bind(
				input.key,
				input.handle,
				input.slug,
				input.hostOrgId,
				input.packageOrgId,
				input.packageId,
				input.sourceId,
				expiresAt,
				input.revision,
				Date.now(),
				...(storeRecord ? [input.admissionJson] : []),
			)
			.first<{ cache_key: string }>(),
	)
	return registered !== null
}

const purgeBatchSize = 50

export async function flushPackageAppAdmissionInvalidations(input: {
	db: D1Database
	kv: KVNamespace
}) {
	const now = Date.now()
	let cursor = ''
	for (;;) {
		const pending = await runOnD1Primary(() =>
			input.db
				.prepare(
					`SELECT cache_key, expires_at_ms
					FROM package_app_admission_cache_keys
					WHERE invalidated = 1 AND expires_at_ms > ? AND cache_key > ?
						AND cache_key NOT GLOB 'package-app-admission-d1:*'
					ORDER BY cache_key LIMIT ?`,
				)
				.bind(now, cursor, purgeBatchSize)
				.all<{ cache_key: string; expires_at_ms: number }>(),
		).catch((error: unknown) => {
			// Before the migration, admission falls back to D1 and creates no keys.
			if (
				/no such table: package_app_admission_cache_keys\b/.test(String(error))
			)
				return null
			throw error
		})
		if (!pending) return
		const entries = pending.results ?? []
		await purgePackageAppAdmissionSnapshots(
			input.kv,
			entries.map((row) => row.cache_key),
			async () => {
				await input.db.batch(
					entries.map((row) =>
						input.db
							.prepare(
								`DELETE FROM package_app_admission_cache_keys
								WHERE cache_key = ? AND invalidated = 1 AND expires_at_ms = ?`,
							)
							.bind(row.cache_key, row.expires_at_ms),
					),
				)
			},
		)
		const lastEntry = entries.at(-1)
		if (entries.length < purgeBatchSize || !lastEntry) break
		cursor = lastEntry.cache_key
	}
}

export async function prunePackageAppAdmissionCacheKeys(db: D1Database) {
	await db
		.prepare(
			`DELETE FROM package_app_admission_cache_keys WHERE expires_at_ms <= ?`,
		)
		.bind(Date.now())
		.run()
}
