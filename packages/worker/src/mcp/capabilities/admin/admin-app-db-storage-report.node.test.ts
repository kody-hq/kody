import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { readAppDbStorageReport } from '#worker/app-db-storage.ts'
import { auditEventSummaries } from '#worker/test-support/audit-log-spy.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { adminAppDbStorageReportCapability } from './admin-app-db-storage-report.ts'

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE big_events (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE small_config (key TEXT PRIMARY KEY, value TEXT);
		CREATE TABLE empty_table (id TEXT PRIMARY KEY);
	`)
	const insert = sqlite.prepare('INSERT INTO big_events (body) VALUES (?)')
	for (let index = 0; index < 50; index += 1) insert.run('x'.repeat(100))
	sqlite.prepare("INSERT INTO small_config VALUES ('k', 'v')").run()
	return sqlite
}

// Local D1 facades report no size; production D1 returns meta.size_after on
// every result, and may refuse dbstat.
function d1Like(sqlite: DatabaseSync, options: { refuseDbstat: boolean }) {
	const base = createD1FromSqlite(sqlite)
	return {
		...base,
		prepare(query: string) {
			const statement = base.prepare(query)
			return {
				...statement,
				async all<T>() {
					if (options.refuseDbstat && /\bdbstat\b/u.test(query)) {
						throw new Error('D1_ERROR: no such table: dbstat: SQLITE_ERROR')
					}
					const result = await statement.all<T>()
					return {
						...result,
						meta: { ...result.meta, size_after: 3_000_000_000 },
					}
				},
			}
		},
	} as unknown as D1Database
}

test('storage report estimates table bytes from sampled rows when dbstat is refused', async () => {
	const report = await readAppDbStorageReport({
		db: d1Like(createDb(), { refuseDbstat: true }),
		now: new Date('2026-11-30T00:00:00.000Z'),
	})
	expect(report).toMatchObject({
		measuredAt: '2026-11-30T00:00:00.000Z',
		totalBytes: 3_000_000_000,
		totalSource: 'd1_meta_size_after',
		tableSizeSource: 'estimated',
		dbstatError: 'D1_ERROR: no such table: dbstat: SQLITE_ERROR',
		tableCount: 3,
		percentOf: { warn: 150, act: 75, drRefusal: 66.7 },
	})
	expect(report.tables.map((table) => table.name)).toEqual([
		'big_events',
		'small_config',
		'empty_table',
	])
	expect(report.tables[0]).toEqual({
		name: 'big_events',
		rows: 50,
		// 100-byte bodies plus ids 1..50 (91 digits total).
		bytes: 50 * 100 + 91,
	})
	expect(report.tables[2]).toEqual({ name: 'empty_table', rows: 0, bytes: 0 })
})

test('storage report uses dbstat page sizes when available and honors the limit', async () => {
	const sqlite = createDb()
	let dbstatAvailable = true
	try {
		sqlite.prepare('SELECT 1 FROM dbstat LIMIT 1').all()
	} catch {
		dbstatAvailable = false
	}
	const report = await readAppDbStorageReport({
		db: d1Like(sqlite, { refuseDbstat: false }),
		limit: 1,
	})
	expect(report.tables).toHaveLength(1)
	if (!dbstatAvailable) {
		expect(report.tableSizeSource).toBe('estimated')
		return
	}
	expect(report.tableSizeSource).toBe('dbstat')
	expect(report.tables[0]).toMatchObject({ name: 'big_events', rows: null })
	expect(report.tables[0]!.bytes).toBeGreaterThan(0)
})

test('storage report says the total is unavailable without D1 size metadata', async () => {
	const report = await readAppDbStorageReport({
		db: createD1FromSqlite(createDb()),
	})
	expect(report).toMatchObject({
		totalBytes: null,
		totalSource: 'unavailable',
		percentOf: { warn: null, act: null, drRefusal: null },
	})
})

function createContext(roles: Array<string>, db: D1Database) {
	return {
		env: { APP_DB: db } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(
					testStableUserIdFromEmail('admin@example.com'),
				),
				email: 'admin@example.com',
				displayName: 'admin',
				roles,
			},
		}),
	}
}

test('adminAppDbStorageReport is admin-only and audited', async () => {
	const db = d1Like(createDb(), { refuseDbstat: true })
	await expect(
		adminAppDbStorageReportCapability.handler({}, createContext([], db)),
	).rejects.toThrow('lacks required role "admin"')
	const result = await adminAppDbStorageReportCapability.handler(
		{ limit: 2 },
		createContext(['admin'], db),
	)
	expect(result.tables).toHaveLength(2)
	expect(auditEventSummaries()).toContain('adminAppDbStorageReport:success')
})
