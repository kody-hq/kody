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

function createFixture() {
	const app = new DatabaseSync(':memory:')
	applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
	const audit = new DatabaseSync(':memory:')
	applyAllMigrations(audit, new URL('../../audit-migrations/', import.meta.url))
	const auditDb = createD1FromSqlite(audit)
	const insert = audit.prepare(
		`INSERT INTO org_audit_events (rowid, id, org_id, actor_user_id, action, result, created_at)
		 VALUES (?, ?, 'org-1', ?, 'mcp.call', 'success', '2026-01-01T00:00:00.000Z')`,
	)
	const statements: Array<{ query: string; params: Array<unknown> }> = []
	return {
		audit,
		auditDb,
		statements,
		add(rowid: number, actor: string) {
			insert.run(rowid, `event-${rowid}`, actor)
		},
		actors: () =>
			audit
				.prepare(
					`SELECT actor_user_id AS actor FROM org_audit_events ORDER BY rowid`,
				)
				.all()
				.map((row) => row['actor']),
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
	}
}

/** Rows on both sides of every window edge, over three windows. */
const edgeRowIds = [
	1,
	windowRows,
	windowRows + 1,
	2 * windowRows,
	2 * windowRows + 1,
	2 * windowRows + 7,
]

test('redaction covers every row once in bounded rowid windows', async () => {
	const fixture = createFixture()
	for (const rowid of edgeRowIds) fixture.add(rowid, purged)
	fixture.add(2, 'someone-else')
	await fixture.redact()

	expect(fixture.actors()).toEqual([
		'deleted-user',
		'someone-else',
		...edgeRowIds.slice(1).map(() => 'deleted-user'),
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

test('a pre-redaction payload delivered at any point during the pass is redacted', async () => {
	const fixture = createFixture()
	for (const rowid of edgeRowIds) fixture.add(rowid, purged)
	await fixture.redact(async (run, index) => {
		// A drain that read the outbox before it was redacted, landing just
		// before each statement, the last one included.
		await deliverOrgAuditOutboxPayload(fixture.auditDb, {
			id: `late-${index}`,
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
		return await run()
	})
	const actors = fixture.actors()
	expect(actors).toHaveLength(edgeRowIds.length + 4)
	expect(new Set(actors)).toEqual(new Set(['deleted-user']))
})

test('a lost connection retries its window; a failed window throws and a rerun finishes', async () => {
	const fixture = createFixture()
	for (const rowid of edgeRowIds) fixture.add(rowid, purged)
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
	expect(fixture.actors()).toContain(purged)

	await fixture.redact()
	expect(new Set(fixture.actors())).toEqual(new Set(['deleted-user']))
})

test('redaction of an empty audit table still reads its live end', async () => {
	const fixture = createFixture()
	await fixture.redact()
	expect(fixture.statements.map(({ params }) => params)).toEqual([[0, purged]])
})
