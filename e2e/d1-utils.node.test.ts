import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { expect, test } from 'vitest'
import { executeE2eD1Command } from './d1-utils.ts'

test('the running D1 binding sees complete fixtures and no partial writes', async () => {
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
					d1Databases: ['APP_DB'],
				},
			],
		}),
	)
	try {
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
	} finally {
		await runtime.dispose()
		rmSync(root, { recursive: true, force: true })
	}
})
