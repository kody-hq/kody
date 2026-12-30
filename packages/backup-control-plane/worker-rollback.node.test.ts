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
	accessClaims,
	accessSigner,
	MemoryBucket,
} from './backup-control-plane-test-support.ts'
import { prepareRollback, executeRollback } from './worker-rollback.ts'
import { handleControlPlaneFetch } from './control-plane-fetch.ts'
import { issueRestoreConfirmToken } from './restore-confirm-token.ts'

afterEach(() => {
	vi.unstubAllGlobals()
})
async function ledger(newestKey = 'test-key', previousKey = 'test-key') {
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
			const signature = createHmac(
				'sha256',
				version === newer ? newestKey : previousKey,
			)
				.update(key + '\n' + payload)
				.digest('hex')
			await bucket.put(key, JSON.stringify({ payload, signature }))
			objects.push({ key })
		}
	}
	Object.assign(bucket, { list: async () => ({ objects }) })
	return { env, bucket, older, newer, live, objects, fleet }
}

test('reports each signature through Access and can isolate the replacement key', async () => {
	const { env, bucket, objects } = await ledger('next-test-key')
	const { fetcher, sign } = accessSigner()
	const headers = { 'cf-access-jwt-assertion': sign(accessClaims(env)) }
	async function status(next: string, query = '') {
		const response = await handleControlPlaneFetch(
			new Request('https://backup.example/ledger-status' + query, { headers }),
			{ ...env, DR_LEDGER_KEY_NEXT: next },
			fetcher,
		)
		expect(response.status).toBe(200)
		expect(response.headers.get('cache-control')).toBe('no-store')
		return response.json()
	}
	expect(await status('next-test-key')).toEqual({
		configured: { old: true, new: true },
		counts: { old: 2, new: 2, both: 0, neither: 0 },
		records: objects.map(({ key }, index) => ({
			key,
			match: index < 2 ? 'new' : 'old',
		})),
	})
	expect(await status('next-test-key', '?only=new')).toMatchObject({
		configured: { old: false, new: true },
		counts: { old: 0, new: 2, both: 0, neither: 2 },
	})
	expect(await status('test-key')).toMatchObject({
		counts: { old: 0, new: 0, both: 2, neither: 2 },
	})
	expect(bucket.puts).toHaveLength(4)
})

test('rejects a signature outside both configured keys', async () => {
	const { env } = await ledger('unknown')
	await expect(
		prepareRollback({ ...env, DR_LEDGER_KEY_NEXT: 'next-test-key' }),
	).rejects.toThrow('Invalid DR release signature.')
})

test.each([
	['legacy', 'test-key', 'test-key', 'test-key', ''],
	['overlap', 'test-key', 'test-key', 'test-key', 'next-test-key'],
	['mixed', 'next-test-key', 'test-key', 'test-key', 'next-test-key'],
	['retired', 'next-test-key', 'next-test-key', '', 'next-test-key'],
])(
	'%s keys: requires confirmation, stops at runtime failure and resumes without touching storage',
	async (_, newest, previous, oldKey, nextKey) => {
		const { env, bucket, older, newer, live, objects, fleet } = await ledger(
			newest,
			previous,
		)
		Object.assign(env, { DR_LEDGER_KEY: oldKey, DR_LEDGER_KEY_NEXT: nextKey })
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
	},
)
