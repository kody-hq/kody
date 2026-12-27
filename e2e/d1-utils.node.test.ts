import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { expect, onTestFinished, test } from 'vitest'
import {
	computeLocalMigrationsFingerprint,
	hasCurrentE2eMigrations,
	writeE2eMigrationsFingerprint,
} from '../tools/apply-local-app-migrations.ts'
import { listMigrationNames } from '../tools/check-stale-local-migrations.ts'
import { executeE2eD1Command } from './d1-utils.ts'

const directories = {
	APP_DB: 'packages/worker/migrations',
	AUDIT_DB: 'packages/worker/audit-migrations',
	JOBS_DB: 'packages/jobs-worker/migrations',
}

function startD1() {
	const root = mkdtempSync(path.join(tmpdir(), 'kody-e2e-d1-'))
	const persist = path.join(root, '.wrangler/state/e2e-3851')
	const runtime = new Miniflare(
		convertV4MiniflareOptions({
			resourcePersistencePath: path.join(persist, 'v3'),
			workers: [
				{
					name: 'fixture',
					compatibilityDate: '2026-10-01',
					modules: true,
					script: 'export default {fetch(){return new Response()}}',
					d1Databases: Object.keys(directories),
				},
			],
		}),
	)
	onTestFinished(async () => {
		await runtime.dispose()
		rmSync(root, { recursive: true, force: true })
	})
	return { root, persist, runtime }
}

test('the running D1 binding sees complete fixtures and no partial writes', async () => {
	const { root, persist, runtime } = startD1()
	const app = await runtime.getD1Database('APP_DB')
	await app.prepare('CREATE TABLE users (id INTEGER PRIMARY KEY)').run()
	executeE2eD1Command(
		'INSERT INTO users VALUES (1); INSERT INTO users VALUES (2)',
		persist,
	)
	expect(() =>
		executeE2eD1Command(
			'INSERT INTO users VALUES (3); INSERT INTO users VALUES (2)',
			persist,
		),
	).toThrow(/UNIQUE/)
	expect(
		(await app.prepare('SELECT id FROM users ORDER BY id').all()).results,
	).toEqual([{ id: 1 }, { id: 2 }])
	expect(() =>
		executeE2eD1Command('DELETE FROM users', path.dirname(persist)),
	).toThrow(/non-E2E/)
	expect(() =>
		executeE2eD1Command(
			'DELETE FROM users',
			path.join(root, '.wrangler/state/e2e'),
		),
	).toThrow(/Missing E2E APP_DB/)
})

test('only a complete set of matching E2E migration ledgers can skip Wrangler', async () => {
	const { persist, runtime } = startD1()
	for (const [binding, dir] of Object.entries(directories)) {
		expect(hasCurrentE2eMigrations(persist)).toBe(false)
		const db = await runtime.getD1Database(binding)
		await db.prepare('CREATE TABLE d1_migrations (name TEXT)').run()
		const insert = db.prepare('INSERT INTO d1_migrations VALUES (?)')
		await db.batch(listMigrationNames(dir).map((name) => insert.bind(name)))
	}
	expect(hasCurrentE2eMigrations(persist)).toBe(false)
	writeE2eMigrationsFingerprint(persist, computeLocalMigrationsFingerprint())
	expect(hasCurrentE2eMigrations(persist)).toBe(true)
	for (const binding of Object.keys(directories)) {
		const db = await runtime.getD1Database(binding)
		await db.prepare("UPDATE d1_migrations SET name = name || '.renamed'").run()
		expect(hasCurrentE2eMigrations(persist)).toBe(false)
		await db
			.prepare("UPDATE d1_migrations SET name = replace(name, '.renamed', '')")
			.run()
		expect(hasCurrentE2eMigrations(persist)).toBe(true)
	}
	const jobs = await runtime.getD1Database('JOBS_DB')
	await jobs.prepare('DELETE FROM d1_migrations WHERE rowid = 1').run()
	expect(hasCurrentE2eMigrations(persist)).toBe(false)
})
