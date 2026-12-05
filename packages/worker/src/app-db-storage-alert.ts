import {
	type AppDbStorageReport,
	appDbStorageActBytes,
	appDbStorageDrRefusalBytes,
	appDbStorageWarnBytes,
	readAppDbStorageReport,
	readAppDbTotalBytes,
} from '#worker/app-db-storage.ts'
import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'

export const appDbStorageAlertName = 'app_db_storage'
export const appDbStorageAlertTopTables = 10
/** A stable size above a threshold re-sends at most once a week. */
export const appDbStorageAlertCooldownMinutes = 7 * 24 * 60

export type AppDbStorageAlertLevel = '2gb' | '4gb'

const levelBytes: Record<AppDbStorageAlertLevel, number> = {
	'2gb': appDbStorageWarnBytes,
	'4gb': appDbStorageActBytes,
}

/** The highest threshold the size has crossed, or null below 2 GB. */
export function appDbStorageAlertLevel(
	totalBytes: number,
): AppDbStorageAlertLevel | null {
	if (totalBytes >= appDbStorageActBytes) return '4gb'
	if (totalBytes >= appDbStorageWarnBytes) return '2gb'
	return null
}

function formatGigabytes(bytes: number) {
	return `${(bytes / 1_000_000_000).toFixed(2)} GB`
}

function firstAction(level: AppDbStorageAlertLevel) {
	return level === '4gb'
		? 'Act now: disaster recovery refuses APP_DB backups at 4.5 GB. Run adminAppDbStorageReport, then prune or move the largest log-like table per decision 0002 (docs/contributing/decisions/0002-data-placement.md) before adding features that write APP_DB.'
		: 'Plan the next storage move: run adminAppDbStorageReport and pick the largest log-like table without a retention policy in decision 0002 (docs/contributing/decisions/0002-data-placement.md).'
}

export function buildAppDbStorageAlertEvent(input: {
	report: AppDbStorageReport & { totalBytes: number }
	level: AppDbStorageAlertLevel
	now: Date
}) {
	const { report, level } = input
	const threshold = formatGigabytes(levelBytes[level])
	const current = formatGigabytes(report.totalBytes)
	const headroom = appDbStorageDrRefusalBytes - report.totalBytes
	const tables = report.tables.slice(0, appDbStorageAlertTopTables)
	return buildOpsAlertEvent({
		alert: appDbStorageAlertName,
		incident: level,
		title: `APP_DB storage over ${threshold}: ${current}`,
		summary: `APP_DB is ${current}, over the ${threshold} storage alert.`,
		threshold: `${threshold} (${levelBytes[level]} bytes)`,
		currentValue: `${current} (${report.totalBytes} bytes)`,
		extraLines: [
			`Disaster recovery refuses backups at ${formatGigabytes(appDbStorageDrRefusalBytes)}: ${headroom > 0 ? `${formatGigabytes(headroom)} of headroom left` : 'already over the limit'} (${report.percentOf.drRefusal}% used).`,
			'',
			`Largest tables (${report.tableSizeSource === 'dbstat' ? 'dbstat page bytes, indexes included' : 'estimated from sampled row lengths, indexes excluded'}):`,
			...(tables.length > 0
				? tables.map(
						(table) =>
							`- ${table.name}: ${formatGigabytes(table.bytes)}${table.rows === null ? '' : ` (${table.rows} rows)`}`,
					)
				: ['- none reported']),
		],
		firstAction: firstAction(level),
		details: {
			total_bytes: report.totalBytes,
			threshold_bytes: levelBytes[level],
			dr_refusal_bytes: appDbStorageDrRefusalBytes,
			table_size_source: report.tableSizeSource,
			tables,
		},
		priority: level === '4gb' ? 1 : 2,
		now: input.now,
	})
}

export type AppDbStorageAlertResult =
	| { status: 'skipped'; reason: 'size_unavailable' }
	| {
			status: 'below_threshold' | 'cooldown' | 'notified' | 'notify_failed'
			totalBytes: number
			level: AppDbStorageAlertLevel | null
	  }

/**
 * Hourly: read the APP_DB file size (read-only) and fan an `ops.alert` card at
 * 2 GB and 4 GB. One card per threshold; a stable size re-sends at most once
 * per cooldown and the factory dedupes by card key. Only a card reads the
 * largest tables: without `dbstat` that estimate scans every table (about a
 * million rows), enough to overload D1 for live requests if it ran hourly.
 */
export async function checkAppDbStorageAndAlert(input: {
	env: Parameters<typeof dispatchOpsAlert>[0]['env']
	now?: Date
}): Promise<AppDbStorageAlertResult> {
	const now = input.now ?? new Date()
	const totalBytes = await readAppDbTotalBytes(input.env.APP_DB)
	if (totalBytes === null) {
		return { status: 'skipped', reason: 'size_unavailable' }
	}
	const level = appDbStorageAlertLevel(totalBytes)
	if (level === null) return { status: 'below_threshold', totalBytes, level }
	const cooldownKey = `${appDbStorageAlertName}:${level}`
	if ((await readOpsAlertCooldown(input.env, cooldownKey)) !== null) {
		return { status: 'cooldown', totalBytes, level }
	}
	const report = await readAppDbStorageReport({
		db: input.env.APP_DB,
		limit: appDbStorageAlertTopTables,
		now,
	})
	const status = await dispatchOpsAlert({
		env: input.env,
		event: buildAppDbStorageAlertEvent({
			report: { ...report, totalBytes },
			level,
			now,
		}),
		cooldown: {
			key: cooldownKey,
			seconds: appDbStorageAlertCooldownMinutes * 60,
		},
		source: 'app-db-storage-alert',
	})
	return { status, totalBytes, level }
}
