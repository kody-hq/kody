import {
	appDbStorageActBytes,
	appDbStorageDrRefusalBytes,
	appDbStorageWarnBytes,
	readD1TotalBytes,
} from '#worker/app-db-storage.ts'
import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'

/** Separate cooldowns so a growing database never suppresses the next warning. */
export const appDbStorageAlertCooldownMinutes = 7 * 24 * 60
const d1LimitBytes = 10_000_000_000
const levels = {
	APP_DB: [
		['4gb', appDbStorageActBytes],
		['2gb', appDbStorageWarnBytes],
	],
	AUDIT_DB: [
		['9gb', 9_000_000_000],
		['8gb', 8_000_000_000],
		['6gb', 6_000_000_000],
		['4gb', appDbStorageActBytes],
	],
} as const
type Database = keyof typeof levels

function formatGigabytes(bytes: number) {
	return `${(bytes / 1_000_000_000).toFixed(2)} GB`
}

function firstAction(database: Database) {
	return database === 'AUDIT_DB'
		? 'Verify the last paced backup and restore drill. Check audit growth and plan capacity before the D1 limit. Preserve organization audit history and redaction cursors (decision 0066).'
		: 'Check growth and recovery readiness. Run adminAppDbStorageReport off peak to identify the largest tables, then review their retention policies in decision 0002.'
}

/**
 * Never enumerate tables on a timer, even when firing. D1 may refuse dbstat,
 * in which case a full report counts rows in every table on a busy primary.
 */
export async function checkD1StorageAndAlert(input: {
	env: Parameters<typeof dispatchOpsAlert>[0]['env'] & Pick<Env, 'AUDIT_DB'>
	database: Database
	now: Date
}) {
	const { database, env, now } = input
	const totalBytes = await readD1TotalBytes(env[database])
	if (totalBytes === null) {
		return { status: 'skipped', reason: 'size_unavailable' }
	}
	const threshold = levels[database].find(([, bytes]) => totalBytes >= bytes)
	if (!threshold) return { status: 'below_threshold', totalBytes, level: null }
	const [level, thresholdBytes] = threshold
	const alert = database === 'APP_DB' ? 'app_db_storage' : 'audit_db_storage'
	const key = `${alert}:${level}`
	if ((await readOpsAlertCooldown(env, key)) !== null) {
		return { status: 'cooldown', totalBytes, level }
	}
	const current = formatGigabytes(totalBytes)
	const boundary = formatGigabytes(thresholdBytes)
	const remaining = Math.max(0, d1LimitBytes - totalBytes)
	const status = await dispatchOpsAlert({
		env,
		event: buildOpsAlertEvent({
			alert,
			incident: level,
			title: `${database} storage over ${boundary}: ${current}`,
			summary: `${database} is ${current}, at or above the ${boundary} storage alert.`,
			threshold: `${boundary} (${thresholdBytes} bytes)`,
			currentValue: `${current} (${totalBytes} bytes)`,
			extraLines: [
				`${formatGigabytes(remaining)} until the D1 database limit of ${formatGigabytes(d1LimitBytes)}.`,
				`Disaster recovery readiness ceiling: ${formatGigabytes(appDbStorageDrRefusalBytes)}. Check actual backup and restore evidence separately.`,
			],
			firstAction: firstAction(database),
			details: {
				total_bytes: totalBytes,
				threshold_bytes: thresholdBytes,
				dr_refusal_bytes: appDbStorageDrRefusalBytes,
				d1_remaining_bytes: remaining,
			},
			priority: level === '2gb' ? 2 : 1,
			now,
		}),
		cooldown: { key, seconds: appDbStorageAlertCooldownMinutes * 60 },
		source:
			database === 'APP_DB' ? 'app-db-storage-alert' : 'audit-db-storage-alert',
	})
	return { status, totalBytes, level }
}
