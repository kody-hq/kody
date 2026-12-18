import {
	acquireScheduledLaneLease,
	releaseScheduledLaneLease,
	renewScheduledLaneLease,
} from '#worker/scheduled/scheduled-lane-lease.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
	type DrBackupS3PutOptions,
} from '#worker/dr/backup-s3.ts'

const lane = 'dr_d1_paced_backup'

/**
 * Every write extends the lease, so it only has to outlive the gap between
 * writes. A tick killed mid-run (45s budget, 180s on full-base nights) frees
 * the lane before the next 5 minute cron tick.
 */
const d1PacedBackupLeaseMs = 2 * 60_000

export class D1PacedBackupLeaseLostError extends Error {
	constructor() {
		super(
			'paced D1 backup tick lost its lease to a newer tick and stopped before writing',
		)
		this.name = 'D1PacedBackupLeaseLostError'
	}
}

export type D1PacedBackupLease = {
	/** Extends the lease, or throws once another tick owns the lane. */
	assertHeld: () => Promise<void>
	release: () => Promise<void>
}

/**
 * Single-flight for the paced backup lane. Two ticks that both load the same
 * staging progress interleave part writes and leave a table index with
 * repeated rowids, which the next delta night turns into delete lines for
 * live rows. Returns null while another tick holds the lane.
 */
export async function claimD1PacedBackupLease(
	db: D1Database,
): Promise<D1PacedBackupLease | null> {
	const holder = crypto.randomUUID()
	const acquired = await acquireScheduledLaneLease(db, {
		lane,
		holder,
		leaseMs: d1PacedBackupLeaseMs,
		now: new Date(),
	})
	if (!acquired) return null
	return {
		async assertHeld() {
			const renewed = await renewScheduledLaneLease(db, {
				lane,
				holder,
				leaseMs: d1PacedBackupLeaseMs,
				now: new Date(),
			})
			if (!renewed) throw new D1PacedBackupLeaseLostError()
		},
		release: () => releaseScheduledLaneLease(db, { lane, holder }),
	}
}

/**
 * An S3 request (including its retries) can outlive the lease. Fence mutable
 * writes with the version we read or wrote. New parts optimistically use
 * If-None-Match so the normal path needs no extra requests.
 */
export function guardDrBackupS3Writes(
	s3: DrBackupS3Client,
	lease: Pick<D1PacedBackupLease, 'assertHeld'>,
): DrBackupS3Client {
	const versions = new Map<string, string | null>()
	const condition = (etag?: string | null) =>
		etag ? { ifMatch: etag } : { ifNoneMatch: '*' }
	return {
		head: (key) => s3.head(key),
		async getText(key) {
			const result = await s3.getText(key)
			versions.set(key, result?.etag ?? null)
			return result
		},
		getBytes: (key) => s3.getBytes(key),
		async put(key, body, options) {
			const remember = ({ etag }: { etag: string | null }) => {
				// Track read/modify/write objects, not every part in a walk.
				if (versions.has(key)) versions.set(key, etag)
				return { etag }
			}
			const write = async (guard: DrBackupS3PutOptions) => {
				await lease.assertHeld()
				return remember(await s3.put(key, body, { ...options, ...guard }))
			}
			// Preserve caller preconditions for sealed objects and cursor checks.
			if (options?.ifMatch || options?.ifNoneMatch) return write(options)
			try {
				return await write(condition(versions.get(key)))
			} catch (error) {
				if (!(error instanceof DrBackupPreconditionFailedError)) throw error
				// A timed-out PUT can succeed before its retry gets a 412. A
				// replacement can also find part bytes from an interrupted walk.
				// Only the current holder may accept or replace either one.
				const current =
					typeof body === 'string' ? await s3.getText(key) : await s3.head(key)
				if (current && 'text' in current && current.text === body) {
					await lease.assertHeld()
					return remember(current)
				}
				if (current && ('text' in current || current.exists) && !current.etag) {
					throw error
				}
				return write(condition(current?.etag))
			}
		},
	}
}
