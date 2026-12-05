import { cachified } from '@epic-web/cachified'
import { createKvCachifiedCache } from '#worker/kv-cachified.ts'

const dayMs = 86_400_000
const chartsMaxDays = 180
const activeDays = 30
const clients = ['cli', 'desktop'] as const
const modes = ['installs', 'users'] as const

type Bin = {
	client: (typeof clients)[number]
	mode: (typeof modes)[number]
	older_through_day: number | null
	count: number
}

export async function queryClientVersionBins(db: D1Database, now: Date) {
	// One age per install; one age per identified user/client, using their
	// oldest known active version. MIN ignores undated observations.
	const { results } = await db
		.prepare(`
		WITH active AS (
			SELECT client, install_id, user_id, built_at
			FROM client_installs WHERE last_seen_at >= ?1
		), current_versions AS (
			SELECT client, 'installs' AS mode, built_at
			FROM active WHERE install_id IS NOT NULL
			UNION ALL
			SELECT client, 'users' AS mode, MIN(built_at) AS built_at
			FROM active WHERE user_id IS NOT NULL GROUP BY client, user_id
		), ages AS (
			SELECT client, mode,
				?2 - (CAST(strftime('%s', built_at) AS INTEGER) * 1000 +
					CAST(substr(built_at, 21, 3) AS INTEGER)) AS age_ms
			FROM current_versions
		)
		SELECT client, mode, CASE WHEN age_ms <= 0 THEN -1
			ELSE CAST((age_ms - 1) / 86400000 AS INTEGER) END AS older_through_day,
			COUNT(*) AS count
		FROM ages GROUP BY client, mode, older_through_day
	`)
		.bind(
			new Date(now.getTime() - activeDays * dayMs).toISOString(),
			now.getTime(),
		)
		.all<Bin>()
	return { asOf: now.toISOString(), bins: results }
}

type BinData = Awaited<ReturnType<typeof queryClientVersionBins>>

async function loadClientVersionBins(env: Env) {
	if (!env.BUNDLE_ARTIFACTS_KV)
		return queryClientVersionBins(env.APP_DB, new Date())
	return cachified<BinData>({
		key: 'admin-client-versions:v1',
		cache: createKvCachifiedCache(env.BUNDLE_ARTIFACTS_KV),
		ttl: 5 * 60_000,
		getFreshValue: () => queryClientVersionBins(env.APP_DB, new Date()),
	})
}

function summarize(bins: Array<Bin>, thresholds: Array<number>) {
	return modes.map((mode) => ({
		mode,
		clients: clients.map((client) => {
			const selected = bins.filter(
				(bin) => bin.client === client && bin.mode === mode,
			)
			const active = selected.reduce((sum, bin) => sum + bin.count, 0)
			const known = selected.reduce(
				(sum, bin) => sum + (bin.older_through_day === null ? 0 : bin.count),
				0,
			)
			return {
				client,
				active,
				known,
				points: thresholds.map((days) => {
					const older = selected.reduce(
						(sum, bin) =>
							sum +
							(bin.older_through_day !== null && bin.older_through_day >= days
								? bin.count
								: 0),
						0,
					)
					return { days, older, percent: known ? (100 * older) / known : null }
				}),
			}
		}),
	}))
}

export function buildClientVersionReport(data: BinData, days?: number) {
	const thresholds =
		days === undefined
			? Array.from({ length: chartsMaxDays + 1 }, (_, index) => index)
			: [days]
	return {
		asOf: data.asOf,
		activeDays,
		series: summarize(data.bins, thresholds),
	}
}

export async function loadClientVersionReport(env: Env, days?: number) {
	return buildClientVersionReport(await loadClientVersionBins(env), days)
}

export type ClientVersionReport = ReturnType<typeof buildClientVersionReport>
