import {
	pacedD1ForceFullBaseRequestKey,
	pacedD1NightModeKey,
	pacedD1StagingManifestKey,
	pacedD1StagingNightMetaKey,
	pacedD1StagingProgressKey,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
} from './backup-s3.ts'
import type { PacedD1SourceConfig } from './d1-paced-backup-sources.ts'

// An older operator PUT can land after its lease expires. The marker alone
// cannot tell us whether a walker already started the night in normal mode.
async function startedNightMode(
	s3: DrBackupS3Client,
	day: string,
	sources: Array<PacedD1SourceConfig>,
) {
	let started: boolean | undefined
	// Even a temporarily unbound source may have started on an earlier tick.
	for (const source of sources) {
		const meta = await s3.getText(pacedD1StagingNightMetaKey(day, source.name))
		const value: { forceFullBase?: unknown } | null =
			meta && JSON.parse(meta.text)
		const forced = value?.forceFullBase === true
		if (!forced) {
			// A delayed metadata-only PUT can land after an older operator
			// already accepted the request. A normal walk is committed once
			// it has a reservation, a checkpoint or a staged manifest.
			const startedWalk =
				(await s3.head(pacedD1StagingProgressKey(day, source.name))).exists ||
				(await s3.head(pacedD1StagingManifestKey(day, source.name))).exists
			if (!startedWalk) continue
			if (!meta)
				throw new Error(
					`Missing paced backup metadata for ${day}/${source.name}`,
				)
		}
		if (started !== undefined && started !== forced) {
			throw new Error(`Conflicting paced backup modes for ${day}`)
		}
		started = forced
	}
	return started
}

// The lease can expire while a PUT is on the wire. The first tick and the
// operator must choose the same mode before either publishes metadata. Keep
// the previous request key for days scheduled before this worker deployed.
export async function choosePacedD1NightMode(
	s3: DrBackupS3Client,
	day: string,
	sources: Array<PacedD1SourceConfig>,
	requestedAt?: Date,
) {
	const legacy = pacedD1ForceFullBaseRequestKey(day)
	const key = pacedD1NightModeKey(day)
	const read = async () => {
		const decision = await s3.getText(key)
		if (!decision) return null
		const value: {
			day?: unknown
			forceFullBase?: unknown
			normalStarted?: unknown
		} = JSON.parse(decision.text)
		if (value?.day !== day || typeof value.forceFullBase !== 'boolean') {
			throw new Error(`Invalid paced backup mode for ${day}`)
		}
		return {
			forceFullBase: value.forceFullBase,
			final: value.forceFullBase || value.normalStarted === true,
			etag: decision.etag,
		}
	}
	let chosen = await read()
	for (let attempt = 0; ; attempt++) {
		if (chosen?.final) return chosen.forceFullBase
		// A new request cannot override a normal decision. An older worker
		// can already have accepted one during rollback, before any walk.
		const legacyRequested = (await s3.head(legacy)).exists
		if (chosen && !legacyRequested) return false
		// If an expired holder already sent a conditional upgrade, change
		// the normal decision's ETag before resuming the walk. Whichever
		// write wins is final for every source.
		const normalStarted =
			legacyRequested && (await startedNightMode(s3, day, sources)) === false
		const forceFullBase = !normalStarted && (legacyRequested || !!requestedAt)
		if (chosen && !chosen.etag)
			throw new Error(`Missing paced backup mode ETag for ${day}`)
		try {
			await s3.put(
				key,
				`${JSON.stringify({
					day,
					forceFullBase,
					normalStarted: normalStarted || undefined,
					requestedAt: forceFullBase ? requestedAt?.toISOString() : undefined,
				})}\n`,
				{
					contentType: 'application/json',
					...(chosen?.etag ? { ifMatch: chosen.etag } : { ifNoneMatch: '*' }),
				},
			)
			return forceFullBase
		} catch (error) {
			if (!(error instanceof DrBackupPreconditionFailedError)) throw error
			// Permanent: a delayed create can outlive its holder. Recheck
			// the winner and started sources before one conditional update.
			chosen = await read()
			if (!chosen || (attempt > 0 && !chosen.final)) throw error
		}
	}
}
