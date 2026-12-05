import { runOnD1Primary } from '#worker/d1-replica-reads.ts'

export const clientVersionHeaderNames = [
	'x-kody-client',
	'x-kody-client-version',
	'x-kody-client-built-at',
	'x-kody-client-platform',
	'x-kody-client-install-id',
] as const

const semver =
	/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const installIdPattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const platforms =
	'(?:aix|android|darwin|freebsd|haiku|linux|netbsd|openbsd|sunos|win32|cygwin)'
const architectures =
	'(?:arm|arm64|ia32|loong64|mips|mipsel|ppc|ppc64|riscv64|s390|s390x|x64)'
const cliPlatform = new RegExp(
	`^${platforms}/${architectures}/node[1-9][0-9]{0,2}$`,
)
const desktopPlatform = new RegExp(`^${platforms}/${architectures}$`)
const utcIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

type ClientVersion = {
	client: 'cli' | 'desktop'
	version: string
	builtAt: string | null
	platform: string | null
	installId: string | null
}

function validVersion(value: string | null) {
	return (
		value !== null &&
		value.length <= 96 &&
		semver.test(value) &&
		!value
			.split('+')[0]
			?.split('-')
			.slice(1)
			.join('-')
			.split('.')
			.some((id) => /^0\d+$/.test(id))
	)
}

export function parseClientVersion(
	headers: Headers,
	surface: 'api' | 'website',
	now: Date,
): ClientVersion | null {
	const client = headers.get('x-kody-client')
	if (
		surface === 'api' &&
		!clientVersionHeaderNames.some((name) => headers.has(name))
	) {
		const ua = headers.get('user-agent')
		const prefix = '@kodycodes/cli/'
		if (!ua || !ua.startsWith(prefix)) return null
		const version = ua.slice(prefix.length)
		if (!validVersion(version)) return null
		return {
			client: 'cli',
			version,
			builtAt: null,
			platform: null,
			installId: null,
		}
	}
	if (client !== 'cli' && client !== 'desktop') return null
	if (surface === 'website' && client !== 'desktop') return null
	const version = headers.get('x-kody-client-version')
	if (version === null || !validVersion(version)) return null
	const builtAt = headers.get('x-kody-client-built-at')
	const platform = headers.get('x-kody-client-platform')
	const installId = headers.get('x-kody-client-install-id')
	const builtAtMs = builtAt && utcIso.test(builtAt) ? Date.parse(builtAt) : NaN
	return {
		client,
		version,
		builtAt:
			builtAtMs <= now.getTime() &&
			new Date(builtAtMs).toISOString() === builtAt
				? builtAt
				: null,
		platform:
			platform &&
			(client === 'cli' ? cliPlatform : desktopPlatform).test(platform)
				? platform
				: null,
		installId: installId && installIdPattern.test(installId) ? installId : null,
	}
}

type RecorderEnv = Pick<Env, 'APP_DB'> &
	Partial<Pick<Env, 'CLIENT_VERSION_EVENTS'>>
const deduplicationLimit = 10_000

function upsertSql(installed: boolean) {
	const conflict = installed
		? '(client, install_id) WHERE install_id IS NOT NULL'
		: '(client, user_id, version) WHERE install_id IS NULL'
	return `INSERT INTO client_installs
		(client, install_id, version, built_at, platform, user_id, first_seen_at, last_seen_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT ${conflict} DO UPDATE SET
			version = excluded.version,
			built_at = CASE WHEN client_installs.version = excluded.version
				THEN coalesce(excluded.built_at, client_installs.built_at) ELSE excluded.built_at END,
			platform = coalesce(excluded.platform, client_installs.platform),
			user_id = coalesce(excluded.user_id, client_installs.user_id),
			last_seen_at = excluded.last_seen_at
		WHERE client_installs.last_seen_at < ?`
}

const installedUpsert = upsertSql(true)
const userOnlyUpsert = upsertSql(false)

export function createClientVersionRecorder() {
	const seen = new WeakMap<D1Database, { day: string; keys: Set<string> }>()
	return async function recordClientVersion(input: {
		env: RecorderEnv
		headers: Headers
		surface: 'api' | 'website'
		userId: () => string | null | Promise<string | null>
		now?: Date
	}): Promise<void> {
		try {
			const now = input.now ?? new Date()
			const metadata = parseClientVersion(input.headers, input.surface, now)
			if (!metadata) return
			const { client, installId, version, builtAt, platform } = metadata
			const timestamp = now.toISOString()
			const day = timestamp.slice(0, 10)
			const db = input.env.APP_DB
			let cache = seen.get(db)
			if (!cache || cache.day !== day) {
				cache = { day, keys: new Set() }
				seen.set(db, cache)
			}
			const userId = await input.userId()
			if (!installId && !userId) return
			const key = installId
				? `${client}:install:${installId}:${userId ?? ''}:${version}`
				: `${client}:user:${userId}:${version}`
			if (cache.keys.has(key)) return
			if (cache.keys.size >= deduplicationLimit) cache.keys.clear()
			cache.keys.add(key)
			try {
				const dayStart = `${day}T00:00:00.000Z`
				const result = await runOnD1Primary(() =>
					db
						.prepare(installId ? installedUpsert : userOnlyUpsert)
						.bind(
							client,
							installId,
							version,
							builtAt,
							platform,
							userId,
							timestamp,
							timestamp,
							dayStart,
						)
						.run(),
				)
				if (!result.meta.changes && installId && userId) {
					await runOnD1Primary(() =>
						db
							.prepare(`UPDATE client_installs SET user_id = ?1, version = ?2,
								built_at = CASE WHEN version = ?2 THEN coalesce(?3, built_at) ELSE ?3 END,
								platform = coalesce(?4, platform)
								WHERE client = ?5 AND install_id = ?6
								AND last_seen_at >= ?7 AND last_seen_at <= ?8
								AND (user_id IS NOT ?1 OR version <> ?2)`)
							.bind(
								userId,
								version,
								builtAt,
								platform,
								client,
								installId,
								dayStart,
								timestamp,
							)
							.run(),
					)
				}
				// The SQL guard also deduplicates across isolates. AE contains no
				// IPs, hostnames, query text, credentials, emails or identifiers.
				if (result.meta.changes) {
					try {
						input.env.CLIENT_VERSION_EVENTS?.writeDataPoint({
							indexes: [client],
							blobs: [client, version, platform ?? '', builtAt ?? ''],
							doubles: [1],
						})
					} catch (error) {
						console.warn(
							'client-version-analytics-write-failed',
							error instanceof Error ? error.name : 'Unknown',
						)
					}
				}
			} catch (error) {
				cache.keys.delete(key)
				throw error
			}
		} catch (error) {
			console.warn(
				'client-version-record-failed',
				error instanceof Error ? error.name : 'Unknown',
			)
		}
	}
}

export const recordClientVersion = createClientVersionRecorder()
