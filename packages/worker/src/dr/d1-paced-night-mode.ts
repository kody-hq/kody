import {
	pacedD1ForceFullBaseRequestKey,
	pacedD1NightModeKey,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
} from './backup-s3.ts'

// The lease can expire while a PUT is on the wire. The first tick and the
// operator must choose the same mode before either publishes metadata. Keep
// the previous request key for days scheduled before this worker deployed.
export async function choosePacedD1NightMode(
	s3: DrBackupS3Client,
	day: string,
	requestedAt?: Date,
) {
	const legacy = pacedD1ForceFullBaseRequestKey(day)
	const key = pacedD1NightModeKey(day)
	const read = async () => {
		const decision = await s3.getText(key)
		if (!decision) return null
		const value: { day?: unknown; forceFullBase?: unknown } = JSON.parse(
			decision.text,
		)
		if (value?.day !== day || typeof value.forceFullBase !== 'boolean') {
			throw new Error(`Invalid paced backup mode for ${day}`)
		}
		return value.forceFullBase
	}
	const chosen = await read()
	if (chosen !== null) return chosen
	const forceFullBase = !!requestedAt || (await s3.head(legacy)).exists
	try {
		await s3.put(
			key,
			`${JSON.stringify({ day, forceFullBase, requestedAt: requestedAt?.toISOString() })}\n`,
			{
				contentType: 'application/json',
				ifNoneMatch: '*',
			},
		)
		return forceFullBase
	} catch (error) {
		if (!(error instanceof DrBackupPreconditionFailedError)) throw error
		const winner = await read()
		if (winner === null) throw error
		return winner
	}
}
