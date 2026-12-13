import {
	opsChannels,
	type DeliveryResult,
	type OpsChannel,
	type OpsPage,
} from './ops-paging.ts'

const filterWindowMs = 24 * 60 * 60_000
const sentryDedupeMs = 60 * 60_000
const maxAttempts = 3
const leaseMs = 2 * 60_000

export class OpsOutbox {
	constructor(privateStorage: SqlStorage) {
		this.sql = privateStorage
	}

	private readonly sql: SqlStorage

	initialize() {
		this.sql.exec(`CREATE TABLE IF NOT EXISTS ops_pages (
			id TEXT NOT NULL, channel TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL,
			page TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
			state TEXT NOT NULL DEFAULT 'queued',
			PRIMARY KEY (id, channel)
		)`)
	}

	enqueue(
		page: OpsPage,
		now: number,
		emailLimit: number,
		channels = opsChannels as ReadonlyArray<OpsChannel>,
	) {
		const source = page.kind === 'sentry' ? 'sentry' : 'status'
		const id =
			source === 'sentry'
				? `${page.id}:${Math.floor(now / sentryDedupeMs)}`
				: page.id
		for (const channel of channels) {
			const closesOpening =
				page.kind === 'incident_resolved' &&
				page.openedPageId &&
				this.sql
					.exec(
						`UPDATE ops_pages
						SET state = CASE WHEN state = 'queued' THEN 'cancelled' ELSE 'closed' END
						WHERE id = ? AND channel = ? AND state IN ('queued', 'delivered', 'partial')
						RETURNING id`,
						page.openedPageId,
						channel,
					)
					.toArray().length > 0
			const cap =
				channel === 'email' ? emailLimit : source === 'sentry' ? 12 : 20
			const count =
				this.sql
					.exec<{ count: number }>(
						`SELECT COUNT(*) AS count FROM ops_pages
				WHERE source = ? AND channel = ? AND created_at > ? AND state != 'cancelled'`,
						source,
						channel,
						now - filterWindowMs,
					)
					.toArray()[0]?.count ?? 0
			if (!closesOpening && count >= cap) {
				console.warn('status-ops-page-capped', { source, channel })
				continue
			}
			this.sql.exec(
				`INSERT OR IGNORE INTO ops_pages (id, channel, source, created_at, page, next_at)
				VALUES (?, ?, ?, ?, ?, ?)`,
				id,
				channel,
				source,
				now,
				JSON.stringify(page),
				now,
			)
		}
	}

	async drain(
		now: number,
		deliver: (channel: OpsChannel, page: OpsPage) => Promise<DeliveryResult>,
	) {
		const jobs = this.sql
			.exec<{
				id: string
				channel: OpsChannel
				page: string
				attempts: number
			}>(
				`SELECT id, channel, page, attempts FROM ops_pages WHERE state = 'queued'
			AND next_at <= ? AND attempts < ? ORDER BY source DESC, created_at LIMIT 6`,
				now,
				maxAttempts,
			)
			.toArray()
		for (const { id, channel } of jobs) {
			this.sql.exec(
				`UPDATE ops_pages SET attempts = attempts + 1, next_at = ?
				WHERE id = ? AND channel = ?`,
				now + leaseMs,
				id,
				channel,
			)
		}
		await Promise.all(
			jobs.map(async ({ id, channel, page, attempts }) => {
				const result = await deliver(
					channel,
					JSON.parse(page) as OpsPage,
				).catch(() => 'retry')
				const retry = result === 'retry' && attempts + 1 < maxAttempts
				this.sql.exec(
					`UPDATE ops_pages SET state = ?, next_at = ?
					WHERE id = ? AND channel = ? AND state = 'queued'`,
					retry ? 'queued' : result,
					now + (attempts + 1) * 60_000,
					id,
					channel,
				)
				console.info('status-ops-page-result', {
					channel,
					result,
					attempt: attempts + 1,
				})
			}),
		)
	}

	lastIncidentEmailAt() {
		return (
			this.sql
				.exec<{ latest: number | null }>(
					`SELECT MAX(created_at) AS latest FROM ops_pages WHERE source = 'status' AND channel = 'email'`,
				)
				.toArray()[0]?.latest ?? null
		)
	}

	prune(now: number) {
		this.sql.exec(
			`DELETE FROM ops_pages WHERE created_at < ?
			AND NOT (state IN ('delivered', 'partial') AND json_extract(page, '$.kind') = 'incident_opened')`,
			now - 2 * filterWindowMs,
		)
	}
}
