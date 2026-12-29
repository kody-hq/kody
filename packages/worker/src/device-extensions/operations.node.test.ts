import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test } from 'vitest'
import { applyDoMigrations } from '#worker/durable-object-migrations.ts'
import { sessionDoMigrations } from '#worker/execution-contexts/session-do-migrations.ts'
import { doSqlFromSqlite } from '#worker/test-support/do-sql-from-sqlite.ts'
import {
	applyExtensionOperation,
	type ExtensionOperation,
} from './operations.ts'

const scope = {
	contextId: 'ec_mac',
	userId: 'operator',
	orgId: 'personal',
	extension: 'sample',
}
function session() {
	const db = new DatabaseSync(':memory:')
	onTestFinished(() => db.close())
	const sql = doSqlFromSqlite(db)
	applyDoMigrations(sql, sessionDoMigrations)
	return {
		db,
		sql,
		apply: (op: ExtensionOperation, now?: number) =>
			applyExtensionOperation(sql, scope, op, now),
	}
}

test('the operation proof is bound to the draft, person, workspace, device and extension', async () => {
	const { db, sql, apply } = session()
	const fingerprint = 'opaque-fingerprint'
	const result = await apply({ kind: 'sign', fingerprint })
	if (!('signature' in result)) throw Error('Missing signature')
	const verify = {
		kind: 'verify' as const,
		signature: result.signature,
		fingerprint,
	}
	expect(await apply(verify)).toEqual({ ok: true })
	expect(await apply({ ...verify, fingerprint: 'changed' })).toEqual({
		ok: false,
	})
	for (const key of Object.keys(scope)) {
		expect(
			await applyExtensionOperation(
				sql,
				{ ...scope, [key]: 'different' },
				verify,
			),
		).toEqual({ ok: false })
	}
	expect(await session().apply(verify)).toEqual({ ok: false })
	const stored = JSON.stringify(db.prepare('SELECT * FROM meta').all())
	expect(stored).not.toContain(fingerprint)
	expect(stored).not.toContain(result.signature)
	expect(db.prepare('SELECT * FROM extension_operations').all()).toEqual([])
})

test('a single claim wins, interrupted sends remain pending, and a final result cannot be overwritten', async () => {
	const { db, sql, apply } = session()
	const id = crypto.randomUUID()
	const claim = { kind: 'claim' as const, id }
	const now = Date.now()
	const attempts = await Promise.all(
		Array.from({ length: 12 }, () => apply(claim, now)),
	)
	expect(
		attempts.filter((r) => 'receipt' in r && r.receipt === null),
	).toHaveLength(1)
	expect(await apply({ kind: 'receipt', id })).toEqual({
		receipt: { state: 'pending', updatedAt: now },
	})
	expect(
		await apply({ kind: 'finish', id, state: 'uncertain' }, now + 1),
	).toEqual({ ok: true })
	expect(
		await apply({ kind: 'finish', id, state: 'recorded' }, now + 2),
	).toEqual({ ok: false })
	expect(await apply(claim)).toEqual({
		receipt: { state: 'uncertain', updatedAt: now + 1 },
	})
	expect(
		await applyExtensionOperation(
			sql,
			{ ...scope, extension: 'another' },
			{ kind: 'receipt', id },
		),
	).toEqual({ receipt: null })
	expect(db.prepare('SELECT * FROM extension_operations').all()).toEqual([
		{
			extension: 'sample',
			operation_id: id,
			state: 'uncertain',
			updated_at: now + 1,
		},
	])
	expect(await apply({ kind: 'receipt', id }, now + 7 * 86400000 + 2)).toEqual({
		receipt: null,
	})
	expect(db.prepare('SELECT * FROM extension_operations').all()).toEqual([])
})
