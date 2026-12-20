import { readFileSync } from 'node:fs'
import { runD1PacedRestoreDrillTick } from './d1-paced-restore-drill.ts'
import { readLatestD1PacedRestoreDrill } from './d1-paced-restore-drill-progress.ts'
import { DatabaseSync } from 'node:sqlite'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
	type DrBackupS3PutOptions,
} from '#worker/dr/backup-s3.ts'
import { runD1PacedBackupTick } from '#worker/dr/d1-paced-backup.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

export const day = '2026-10-24'
export const appId = '8c1014d1-6b41-4695-a0a2-159071f0f919'
export const jobsId = '5410331e-4d25-47e4-a1e5-a248f7cc764c'
export const auditId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

export const encode = (text: string) => new TextEncoder().encode(text)

export function etagFor(bytes: Uint8Array) {
	let hash = 0
	for (const value of bytes) hash = (hash * 31 + value) >>> 0
	return `"${hash.toString(16)}"`
}

export function createMemoryS3() {
	const objects = new Map<string, { bytes: Uint8Array; etag: string }>()
	const client: DrBackupS3Client = {
		async head(key) {
			const entry = objects.get(key)
			return entry
				? { exists: true, status: 200, etag: entry.etag }
				: { exists: false, status: 404, etag: null }
		},
		async getText(key) {
			const entry = objects.get(key)
			if (!entry) return null
			return {
				text: new TextDecoder().decode(entry.bytes),
				etag: entry.etag,
			}
		},
		async getBytes(key) {
			return objects.get(key)?.bytes ?? null
		},
		async put(key, body, options: DrBackupS3PutOptions = {}) {
			const existing = objects.get(key)
			if (options.ifNoneMatch === '*' && existing) {
				throw new DrBackupPreconditionFailedError(key)
			}
			if (options.ifMatch) {
				if (!existing || existing.etag !== options.ifMatch) {
					throw new DrBackupPreconditionFailedError(key)
				}
			}
			const bytes = typeof body === 'string' ? encode(body) : body
			const etag = etagFor(bytes)
			objects.set(key, { bytes, etag })
			return { etag }
		},
	}
	return { client, objects }
}

export function seedSqlite(rowCount = 3) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE items (
			id TEXT PRIMARY KEY NOT NULL,
			body TEXT NOT NULL
		);
		CREATE TABLE _rate_limits (
			key TEXT PRIMARY KEY NOT NULL,
			count INTEGER NOT NULL
		);
	`)
	for (let i = 1; i <= rowCount; i += 1) {
		sqlite
			.prepare(`INSERT INTO items (id, body) VALUES (?, ?)`)
			.run(`i${i}`, `body-${i}`)
	}
	sqlite
		.prepare(`INSERT INTO _rate_limits (key, count) VALUES (?, ?)`)
		.run('x', 1)
	return sqlite
}

/** APP_DB holds the scheduled lane leases the paced backup tick claims. */
export function createAppD1(sqlite: DatabaseSync) {
	sqlite.exec(`
		CREATE TABLE scheduled_lane_leases (
			lane TEXT PRIMARY KEY,
			holder TEXT NOT NULL,
			expires_at TEXT NOT NULL
		);
	`)
	return createD1FromSqlite(sqlite)
}

export function sourcesJson(
	entries: Array<{ binding: string; name: string; id: string }>,
) {
	return JSON.stringify(entries)
}

export function createEnv(overrides: Record<string, unknown> = {}) {
	return {
		DR_D1_PACED_RESTORE_DRILL_ENABLED: 'true',
		DR_BACKUP_ACCOUNT_ID: 'acct',
		DR_BACKUP_BUCKET_NAME: 'bucket',
		DR_BACKUP_ACCESS_KEY_ID: 'key',
		DR_BACKUP_SECRET_ACCESS_KEY: 'secret',
		DR_D1_PACED_SOURCES: sourcesJson([
			{ binding: 'APP_DB', name: 'kody', id: appId },
		]),
		APP_DB: createAppD1(seedSqlite()),
		AUDIT_DB: createD1FromSqlite(seedSqlite(1)),
		...overrides,
	} as unknown as Env
}

export const at = (time: string) => new Date(`${day}T${time}:00.000Z`)

export const fastWalker = {
	minPage: 50,
	maxPage: 200,
	minGapMs: 0,
	sleep: async () => {},
}

export async function runNightToSeal(input: {
	env: Env
	client: DrBackupS3Client
	day: string
}) {
	for (let minute = 10; minute < 20; minute += 1) {
		const result = await runD1PacedBackupTick({
			env: input.env,
			now: new Date(`${input.day}T01:${minute}:00.000Z`),
			s3: input.client,
			partMaxBytes: 8_000,
			walkerOpts: { ...fastWalker, minPage: 2, maxPage: 2 },
		})
		if (result.nightsSealed > 0 || result.reason === 'already-complete') return
	}
	throw new Error(`night ${input.day} did not seal`)
}

export function seedNarrowItems(rowCount: number) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		`CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL);`,
	)
	const insert = sqlite.prepare(`INSERT INTO items (id, body) VALUES (?, ?)`)
	sqlite.exec('BEGIN')
	for (let i = 1; i <= rowCount; i += 1) insert.run(`i${i}`, 'b')
	sqlite.exec('COMMIT')
	return sqlite
}

export function applyDrillProgressMigration(sqlite: DatabaseSync) {
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0237-dr-paced-restore-drill-progress.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0484-dr-paced-restore-drill-parts.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0485-dr-paced-restore-drill-sweep-index.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
}

export function gate() {
	let open!: () => void
	const opened = new Promise<void>((resolve) => (open = resolve))
	return { open, opened }
}

export async function drillItems(input: {
	env: Env
	client: DrBackupS3Client
	day: string
}) {
	await runD1PacedRestoreDrillTick({
		env: input.env,
		now: new Date('2026-11-01T07:05:00.000Z'),
		s3: input.client,
		day: input.day,
	}).catch(() => {})
	const run = await readLatestD1PacedRestoreDrill(input.env.APP_DB)
	return run?.sources[0]?.tables.find((table) => table.table === 'items')
}
