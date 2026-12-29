import { createHmac } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import {
	front,
	runtime,
	releasePrefix,
	servingWorkers,
	type ServingWorker,
	type Fleet,
} from '@kody-internal/shared/dr-release.ts'
import {
	environment,
	MemoryBucket,
} from './backup-control-plane-test-support.ts'
import { prepareRollback, executeRollback } from './worker-rollback.ts'
import { issueRestoreConfirmToken } from './restore-confirm-token.ts'

afterEach(() => {
	vi.unstubAllGlobals()
})
test('requires confirmation, stops at runtime failure and resumes without touching storage', async () => {
	const bucket = new MemoryBucket()
	const env = {
		...environment(bucket),
		DR_LEDGER_KEY: 'test-key',
		DR_WORKER_TOKEN: 'worker-token',
		PACKAGE_APP_ZONE_ID: 'zone',
	}
	const older = '11111111-1111-4111-8111-111111111111'
	const newer = '22222222-2222-4222-8222-222222222222'
	const fleet = (value: string) =>
		Object.fromEntries(servingWorkers.map((name) => [name, value])) as Fleet
	const live = fleet(newer)
	const objects: Array<{ key: string }> = []
	for (const version of [newer, older]) {
		for (const phase of ['record', 'begin']) {
			const key = releasePrefix + objects.length
			const release = {
				commit: version,
				versions: fleet(version),
				migrations: fleet('tag'),
				schema: 'safe',
				secrets: 'same',
				verifiedPreviousFront: older,
			}
			const payload = JSON.stringify({
				account: env.SOURCE_ACCOUNT_ID,
				commit: version,
				run: version,
				phase,
				release: phase === 'record' ? release : undefined,
			})
			const signature = createHmac('sha256', env.DR_LEDGER_KEY)
				.update(key + '\n' + payload)
				.digest('hex')
			await bucket.put(key, JSON.stringify({ payload, signature }))
			objects.push({ key })
		}
	}
	Object.assign(bucket, { list: async () => ({ objects }) })
	const writes: Array<string> = []
	let fail = true
	let visits = false
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		expect(new URL(url).host).toBe('api.cloudflare.com')
		const ok = (result: unknown) => Response.json({ success: true, result })
		if (url.endsWith('/routes'))
			return ok([{ pattern: '*.kody.run/*', script: front }])
		const name = servingWorkers.find((worker) =>
			url.includes('/' + worker),
		) as ServingWorker
		expect(name).toBeDefined()
		if (url.includes('/services/'))
			return ok({ default_environment: { script: { migration_tag: 'tag' } } })
		if (url.includes('/versions/'))
			return ok({
				id: older,
				resources: {
					bindings: visits
						? [{ name: 'APP_BROWSER_VISITS', type: 'plain_text', text: '1' }]
						: [],
				},
			})
		expect(url.endsWith('/deployments')).toBe(true)
		if (init.method === 'POST') {
			if (name === runtime && fail) return new Response(null, { status: 503 })
			writes.push(name)
			live[name] = JSON.parse(String(init.body)).versions[0].version_id
			return ok({})
		}
		return ok({
			deployments: [
				{ versions: [{ percentage: 100, version_id: live[name] }] },
			],
		})
	})
	async function confirm() {
		const plan = await prepareRollback(env)
		const { token, expiresAt } = await issueRestoreConfirmToken(
			env,
			'workers:' + JSON.stringify(plan),
		)
		return new URLSearchParams({ token, expiresAt, confirm: 'rollback' })
	}
	const [record] = objects.splice(0, 1)
	await expect(confirm()).rejects.toThrow('unfinished deploy')
	objects.unshift(record!)
	await expect(confirm()).rejects.toThrow('browser visits')
	visits = true
	const form = await confirm()
	await expect(
		executeRollback(env, new URLSearchParams({ confirm: 'rollback' })),
	).rejects.toThrow('expiry')
	expect(writes).toEqual([])
	await expect(executeRollback(env, form)).rejects.toThrow(
		'Reopen Review Worker rollback',
	)
	expect(writes).toEqual(['kody-production', front])
	expect(live[runtime]).toBe(newer)
	await expect(executeRollback(env, form)).rejects.toThrow('invalid')
	fail = false
	await executeRollback(env, await confirm())
	expect(writes.slice(2, 4)).toEqual([runtime, 'kody-platform'])
	expect(live).toEqual(fleet(older))
	expect(bucket.puts).toHaveLength(4)
})
