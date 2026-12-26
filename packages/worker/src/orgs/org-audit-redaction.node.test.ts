import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { deliverOrgAuditOutboxPayload } from './org-audit-outbox.ts'
import {
	orgAuditRedactionWindowRows as windowRows,
	redactOrgAuditActorIdsForDeletedUser,
} from './org-audit.ts'

const purged = 'user-to-purge'
const isRedaction = (query: string) => /^\s*UPDATE org_audit_events/.test(query)

type SeedRow = { rowid: number; actor: string | null }

function createAudit(seed: ReadonlyArray<SeedRow>) {
	const audit = new DatabaseSync(':memory:')
	applyAllMigrations(audit, new URL('../../audit-migrations/', import.meta.url))
	const insert = audit.prepare(
		`INSERT INTO org_audit_events (rowid, id, org_id, actor_user_id, action, result, created_at)
		 VALUES (?, ?, 'org-1', ?, 'mcp.call', 'success', '2026-01-01T00:00:00.000Z')`,
	)
	for (const row of seed) insert.run(row.rowid, `event-${row.rowid}`, row.actor)
	return audit
}

const allRows = (audit: DatabaseSync) =>
	audit
		.prepare(`SELECT rowid AS row_id, * FROM org_audit_events ORDER BY rowid`)
		.all()
const actorsOf = (audit: DatabaseSync) =>
	allRows(audit).map((row) => row['actor_user_id'])

/**
 * Two copies of the same table: `audit` is redacted by the code under test,
 * `main` by the single statement over the whole table that it replaced.
 */
function createFixture(seed: ReadonlyArray<SeedRow>) {
	const app = new DatabaseSync(':memory:')
	applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
	const audit = createAudit(seed)
	const main = createAudit(seed)
	const auditDb = createD1FromSqlite(audit)
	const mainDb = createD1FromSqlite(main)
	const statements: Array<{ query: string; params: Array<unknown> }> = []
	let delivered = 0
	return {
		audit,
		statements,
		/** Redacts, calling `around` in place of each redaction statement. */
		redact(
			around: (
				run: () => Promise<unknown>,
				index: number,
			) => Promise<unknown> = (run) => run(),
		) {
			let index = 0
			const spied = {
				prepare: (query: string) => ({
					...auditDb.prepare(query),
					bind: (...params: Array<unknown>) => {
						const bound = auditDb.prepare(query).bind(...params)
						return {
							run: () => {
								statements.push({ query, params })
								return isRedaction(query)
									? around(() => bound.run(), index++)
									: bound.run()
							},
						}
					},
				}),
			} as unknown as D1Database
			return redactOrgAuditActorIdsForDeletedUser({
				env: { APP_DB: createD1FromSqlite(app), AUDIT_DB: spied } as Env,
				userId: purged,
			})
		},
		/**
		 * A drain that read the outbox before it was redacted and delivers the
		 * old payload now. Both copies receive it.
		 */
		async deliverOldPayload() {
			delivered += 1
			for (const db of [auditDb, mainDb]) {
				await deliverOrgAuditOutboxPayload(db, {
					id: `late-${delivered}`,
					orgId: 'org-1',
					action: 'member.added',
					result: 'success',
					actorUserId: purged,
					actorUsername: null,
					credentialKind: null,
					credentialId: null,
					resourceType: null,
					resourceId: null,
					targetUserId: null,
					detailsJson: null,
					ipHash: null,
					createdAt: '2026-01-01T00:00:00.000Z',
				})
			}
		},
		/** Every column of every row matches what main's statement leaves. */
		expectSameRowsAsMain() {
			main
				.prepare(
					`UPDATE org_audit_events
					SET actor_user_id = 'deleted-user'
					WHERE actor_user_id = ?`,
				)
				.run(purged)
			const rows = allRows(audit)
			expect(rows).toEqual(allRows(main))
			return rows
		},
	}
}

/** Rows on both sides of every window edge, over three windows. */
const edgeRowIds = [
	1,
	windowRows - 1,
	windowRows,
	windowRows + 1,
	2 * windowRows - 1,
	2 * windowRows,
	2 * windowRows + 1,
	2 * windowRows + 7,
]
const edgeSeed = edgeRowIds.map((rowid) => ({ rowid, actor: purged }))

test('redaction covers every row once in bounded rowid windows', async () => {
	const fixture = createFixture([
		...edgeSeed,
		{ rowid: 2, actor: 'someone-else' },
		{ rowid: windowRows + 2, actor: null },
	])
	await fixture.redact()

	const rows = fixture.expectSameRowsAsMain()
	expect(rows.map((row) => row['actor_user_id'])).toEqual([
		'deleted-user',
		'someone-else',
		'deleted-user',
		'deleted-user',
		'deleted-user',
		null,
		'deleted-user',
		'deleted-user',
		'deleted-user',
		'deleted-user',
	])
	expect(fixture.statements.map(({ params }) => params)).toEqual([
		[0, windowRows, purged],
		[windowRows, 2 * windowRows, purged],
		[2 * windowRows, 2 * windowRows + 7, purged],
		// Only what arrived since the first window began.
		[2 * windowRows + 7, purged],
	])
	for (const { query, params } of fixture.statements) {
		const plan = fixture.audit
			.prepare(`EXPLAIN QUERY PLAN ${query}`)
			.all(...(params as Array<string>))
			.map((row) => row['detail'])
			.join('\n')
		expect(plan).toMatch(
			/^SEARCH org_audit_events USING INTEGER PRIMARY KEY \(rowid>\?/,
		)
	}
})

test('sparse tables of any shape end up as main leaves them, row for row', async () => {
	// Fixed pseudo-random numbers, so a failure reproduces.
	let state = 0x9e3779b9
	const random = (below: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 2 ** 32) * below)
	}
	// Ids that only an exact, case-sensitive comparison tells apart.
	const actors = [
		purged,
		purged,
		'someone-else',
		'USER-TO-PURGE',
		`${purged} `,
		`${purged}-2`,
		'deleted-user',
		'',
		null,
	]
	let redacted = 0
	for (let table = 0; table < 25; table += 1) {
		// Up to six windows, some left empty, some rows on window edges.
		const windows = 1 + random(6)
		const rowIds = new Set<number>()
		for (let row = random(120); row > 0; row -= 1) {
			const window = random(windows)
			const offset = random(4) === 0 ? random(3) : random(windowRows)
			rowIds.add(window * windowRows + offset + (random(2) === 0 ? 1 : -1))
		}
		rowIds.delete(0)
		rowIds.delete(-1)
		const seed = [...rowIds].map((rowid) => ({
			rowid,
			actor: actors[random(actors.length)]!,
		}))
		const fixture = createFixture(seed)
		await fixture.redact()
		const rows = fixture.expectSameRowsAsMain()
		expect(rows).toHaveLength(seed.length)
		expect(rows.map((row) => row['actor_user_id'])).not.toContain(purged)
		redacted += seed.filter((row) => row.actor === purged).length
	}
	// The tables did hold rows to redact.
	expect(redacted).toBeGreaterThan(100)
})

test('a person with no audit rows changes nothing', async () => {
	const fixture = createFixture(
		[1, windowRows, windowRows + 1, 3 * windowRows].map((rowid) => ({
			rowid,
			actor: 'someone-else',
		})),
	)
	const before = allRows(fixture.audit)
	await fixture.redact()
	expect(fixture.expectSameRowsAsMain()).toEqual(before)
	expect(fixture.statements).toHaveLength(4)
})

test('a pre-redaction payload delivered at any point during the pass is redacted', async () => {
	const fixture = createFixture(edgeSeed)
	await fixture.redact(async (run) => {
		// Landing just before each statement, the last one included.
		await fixture.deliverOldPayload()
		return await run()
	})
	const rows = fixture.expectSameRowsAsMain()
	expect(rows).toHaveLength(edgeRowIds.length + 4)
	expect(new Set(rows.map((row) => row['actor_user_id']))).toEqual(
		new Set(['deleted-user']),
	)
})

test('a lost connection retries its window; a purge stopped between windows finishes on a rerun', async () => {
	const fixture = createFixture(edgeSeed)
	await expect(
		fixture.redact(async (run, index) => {
			const result = await run()
			// The first window committed but its answer was lost.
			if (index === 0) throw new Error('D1_ERROR: Network connection lost.')
			if (index === 2) throw new Error('D1_ERROR: not retryable')
			return result
		}),
	).rejects.toThrow('not retryable')
	expect(fixture.statements.map(({ params }) => params[0])).toEqual([
		0,
		0,
		windowRows,
	])
	// The first two windows are done, the third is not.
	expect(actorsOf(fixture.audit)).toEqual([
		...edgeRowIds.slice(0, 6).map(() => 'deleted-user'),
		...edgeRowIds.slice(6).map(() => purged),
	])
	// A payload that lands while the purge waits to be retried.
	await fixture.deliverOldPayload()

	await fixture.redact()
	const rows = fixture.expectSameRowsAsMain()
	expect(rows.map((row) => row['actor_user_id'])).not.toContain(purged)
})

test('rows deleted from the end during a pass fail it, and a rerun finishes', async () => {
	const fixture = createFixture(edgeSeed)
	const insertOldPayload = (id: string) =>
		fixture.audit
			.prepare(
				`INSERT INTO org_audit_events (id, org_id, actor_user_id, action, result, created_at)
				 VALUES (?, 'org-1', ?, 'mcp.call', 'success', '2026-01-01T00:00:00.000Z')`,
			)
			.run(id, purged)
	await expect(
		fixture.redact(async (run, index) => {
			const result = await run()
			if (index === 2) {
				// The two newest rows go. The next insert reuses a rowid inside
				// the window that has just been redacted.
				fixture.audit
					.prepare(`DELETE FROM org_audit_events WHERE rowid > ?`)
					.run(2 * windowRows)
				insertOldPayload('reused')
			}
			return result
		}),
	).rejects.toThrow('org_audit_redaction_rows_deleted_during_pass')
	expect(actorsOf(fixture.audit)).toContain(purged)

	await fixture.redact()
	expect(actorsOf(fixture.audit)).toEqual(
		[...edgeRowIds.slice(0, 6), 'reused'].map(() => 'deleted-user'),
	)
})

test('redaction of an empty audit table still reads its live end', async () => {
	const fixture = createFixture([])
	await fixture.redact()
	expect(fixture.statements.map(({ params }) => params)).toEqual([[0, purged]])
	expect(fixture.expectSameRowsAsMain()).toEqual([])
})

// Windowed redaction is complete only while the table grows at its end: new
// rows take the highest rowid plus one, and no row is moved or removed.
test('the audit table only grows at its end', () => {
	const audit = createAudit([])
	const table = audit
		.prepare(
			`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'org_audit_events'`,
		)
		.get()
	const tableSql = String(table?.['sql'])
	expect(tableSql).toMatch(/^CREATE TABLE org_audit_events/)
	expect(tableSql).not.toMatch(/WITHOUT\s+ROWID/i)
	// An integer primary key would be the rowid, and a caller could set it.
	expect(tableSql).not.toMatch(/INTEGER\s+PRIMARY\s+KEY/i)
	expect(
		audit
			.prepare(
				`SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'org_audit_events'`,
			)
			.all(),
	).toEqual([])

	const root = resolve(import.meta.dirname, '../../../..')
	const writes: Array<string> = []
	function scan(directory: string) {
		for (const entry of readdirSync(resolve(root, directory), {
			withFileTypes: true,
		})) {
			const path = `${directory}/${entry.name}`
			if (entry.isDirectory()) {
				if (!/^(node_modules|dist|\..+)$/.test(entry.name)) scan(path)
				continue
			}
			if (!/\.(sql|[cm]?[jt]sx?)$/.test(path)) continue
			if (/\.test\.|test-fixture|test-support/.test(path)) continue
			const text = readFileSync(resolve(root, path), 'utf8')
			if (!text.includes('org_audit_events')) continue
			for (const match of text.matchAll(
				/\b(INSERT\b[^;`]*?\bINTO|REPLACE\s+INTO|DELETE\s+FROM|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|ALTER\s+TABLE)\s+["'`]?org_audit_events\b["'`]?\s*(\([^)]*\))?/gi,
			)) {
				writes.push(`${path}: ${match[0].replace(/\s+/g, ' ').trim()}`)
			}
			if (/\bVACUUM\b/i.test(text)) writes.push(`${path}: VACUUM`)
		}
	}
	scan('packages')
	scan('tools')
	// Two inserts, neither naming a rowid. No delete, replace, rebuild or vacuum.
	const columns =
		'( id, org_id, actor_user_id, actor_username, credential_kind, credential_id, action, resource_type, resource_id, target_user_id, result, details_json, ip_hash, created_at )'
	expect(writes.toSorted()).toEqual([
		`packages/worker/src/orgs/org-audit-outbox.ts: INSERT OR IGNORE INTO org_audit_events ${columns}`,
		`packages/worker/src/orgs/org-audit.ts: INSERT INTO org_audit_events ${columns}`,
	])
})
