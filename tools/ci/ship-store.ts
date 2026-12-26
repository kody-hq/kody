import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function database(root: string) {
	mkdirSync(root, { recursive: true, mode: 0o700 })
	const db = new DatabaseSync(join(root, 'coordination.sqlite'), {
		timeout: 3000,
	})
	db.exec(
		'CREATE TABLE IF NOT EXISTS reservation (branch TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL)',
	)
	db.exec(`CREATE TABLE IF NOT EXISTS observations (
		request TEXT NOT NULL,
		identity TEXT NOT NULL,
		pr INTEGER,
		observed INTEGER NOT NULL,
		data TEXT NOT NULL,
		PRIMARY KEY(request,identity)
	)`)
	return db
}

export type ShipEvent = {
	kind: string
	at: string
	observedAt?: string
	pr?: number
	commit?: string
	mergeCommit?: string
	tree?: string
	target?: 'product' | 'api' | 'workers'
	apiCommit?: string
	apiDeployment?: string
	apiTree?: string
	workerCheckpoint?: string
	workerVersions?: string
	run?: number
	attempt?: number
	runnerMs?: number
	activeMs?: number
	unoccupiedMs?: number
	reused?: boolean
	outcome?: string
	url?: string
	expected?: string
	evidence?: string
}

export const manualMilestones = [
	'local-started',
	'local-passed',
	'pushed',
	'review-requested',
	'approved',
	'repair-started',
	'repair-finished',
	'blocked',
	'failed',
	'notified',
]
const timed = new Set([...manualMilestones, 'ready', 'checking'])

// The common Git directory survives agent restarts and worktree removal.
export function timelineFolder() {
	return join(
		execFileSync(
			'git',
			['rev-parse', '--path-format=absolute', '--git-common-dir'],
			{ encoding: 'utf8' },
		).trim(),
		'kody',
		'ship',
	)
}

export function eventsFor(root: string, id: string) {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(id))
		throw new Error('Supply a request ID using letters, digits, - or _.')
	const events = () => {
		using db = database(root)
		return db
			.prepare(
				'SELECT data FROM observations WHERE request=? ORDER BY observed,rowid',
			)
			.all(id)
			.map((row) => JSON.parse(String(row.data)) as ShipEvent)
	}
	function record(event: ShipEvent) {
		const time = Date.parse(event.at)
		if (!Number.isFinite(time) || !/^[-a-z0-9]+$/.test(event.kind))
			throw new Error('Invalid release event.')
		const key =
			event.kind === 'request'
				? 'request'
				: JSON.stringify([
						event.kind,
						event.run,
						event.attempt,
						event.commit,
						event.tree,
						event.outcome,
						// Manual milestones and readiness checks can recur on one head.
						// GitHub runs already have a stable identity across repeated syncs.
						timed.has(event.kind) ? time : null,
						// Different pages, public checks and factory cards can verify
						// one release. Replaying the same evidence keeps its first time.
						...(event.kind === 'live'
							? [
									event.apiCommit,
									event.apiTree,
									event.url,
									event.expected,
									event.evidence,
									...(event.workerCheckpoint ? [event.workerCheckpoint] : []),
									...(event.workerVersions ? [event.workerVersions] : []),
									...(event.apiDeployment ? [event.apiDeployment] : []),
								]
							: []),
					])
		using db = database(root)
		// Serialize the PR binding and insert so concurrent wakeups cannot splice
		// observations from two PRs or leave a partially written event.
		db.exec('BEGIN IMMEDIATE')
		try {
			if (
				event.pr &&
				db
					.prepare(
						'SELECT 1 FROM observations WHERE request=? AND pr<>? LIMIT 1',
					)
					.get(id, event.pr)
			)
				throw new Error('This request belongs to another PR.')
			if (event.pr)
				db.prepare(
					"UPDATE observations SET pr=?,data=json_set(data,'$.pr',?) WHERE request=? AND identity='request' AND pr IS NULL",
				).run(event.pr, event.pr, id)
			db.prepare(
				'INSERT OR IGNORE INTO observations(request,identity,pr,observed,data) VALUES (?,?,?,?,?)',
			).run(id, key, event.pr ?? null, time, JSON.stringify(event))
			db.exec('COMMIT')
		} catch (error) {
			db.exec('ROLLBACK')
			throw error
		}
	}
	return { events, record }
}

export function requestIds(root: string) {
	if (!existsSync(join(root, 'coordination.sqlite'))) return []
	using db = database(root)
	return db
		.prepare(
			"SELECT request FROM observations WHERE identity='request' ORDER BY observed DESC LIMIT 100",
		)
		.all()
		.map((row) => String(row.request))
}

// A local courtesy between agents sharing the same Git checkout. Only
// GitHub can decide whether to merge. A crashed agent's claim expires.
export function reserveMain(root: string, owner: string, now = Date.now()) {
	using db = database(root)
	const expires = now + 45_000
	const { changes } = db
		.prepare(
			'INSERT INTO reservation VALUES (?,?,?) ON CONFLICT(branch) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE reservation.expires<=?',
		)
		.run('main', owner, expires, now)
	return changes === 1 ? expires : null
}
export function releaseMain(root: string, owner: string, expires: number) {
	using db = database(root)
	return (
		db
			.prepare(
				'DELETE FROM reservation WHERE branch=? AND owner=? AND expires=?',
			)
			.run('main', owner, expires).changes === 1
	)
}
