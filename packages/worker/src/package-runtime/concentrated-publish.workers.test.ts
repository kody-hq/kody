import { env } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { setupServedPackageApp } from '#worker/test-support/served-package-app.ts'
import { invokePackageExport } from '#worker/package-invocations/service.ts'
import { buildKodyModuleBundle } from './module-graph.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	loadPublishedBundleArtifactByIdentity,
	persistPublishedPackageArtifactTargets,
} from './published-bundle-artifacts.ts'

const baseUrl = 'https://kody.test'
const send = `import {packageStorage} from 'kody:runtime'
export default async function send({key}){
 const db=packageStorage()
 await db.sql("CREATE TABLE IF NOT EXISTS deliveries (name TEXT)")
 await db.sql("INSERT INTO deliveries (name) VALUES (?)",[key])
 return key
}`
const count = `import {packageStorage} from 'kody:runtime'
export default async function count(){
 return (await packageStorage().sql("SELECT name,count(*) AS calls FROM deliveries GROUP BY name")).rows
}`
async function fixture(kodyId: string) {
	const t = await setupServedPackageApp({
		kodyId,
		teamOrg: true,
		appSource: 'export default {fetch(){return new Response("ready")}}',
		moduleExports: {
			send,
			count,
			one: 'export default () => 1',
			two: 'export default () => 2',
		},
	})
	const userId = t.appOwnerId
	const savedPackage = await getSavedPackageById(env.APP_DB, {
		userId,
		packageId: t.packageId,
	})
	if (!savedPackage) throw new Error('Missing synthetic package')
	const stored = () =>
		loadPublishedBundleArtifactByIdentity({
			env,
			userId,
			sourceId: t.source.id,
			kind: 'module',
			artifactName: './send',
			entryPoint: 'src/send.ts',
		})
	const unexpected = async () => {
		throw new Error('Expected a module target')
	}
	const publish = (names: Array<string>, broken = false) =>
		persistPublishedPackageArtifactTargets({
			env,
			userId,
			source: t.source,
			savedPackage,
			targets: names.map((name) => ({
				kind: 'module',
				bundleKind: 'module',
				artifactName: './' + name,
				entryPoint: 'src/' + name + '.ts',
			})),
			buildAppBundle: unexpected,
			buildAppClientBundle: unexpected,
			buildImportableModuleBundle: unexpected,
			buildModuleBundle: ({ entryPoint }) =>
				buildKodyModuleBundle({
					env,
					userId,
					baseUrl,
					entryPoint,
					sourceFiles: broken
						? {
								...t.sourceFiles,
								'src/send.ts':
									"import missing from './missing.ts';export default missing",
							}
						: t.sourceFiles,
					rootPackageId: t.packageId,
				}),
		})
	const call = async (key: string, name = 'send') => {
		const response = await invokePackageExport({
			env,
			baseUrl,
			token: {
				userId,
				tokenId: 'fixture',
				packageId: t.packageId,
				exportNames: ['./send', './count'],
				request: { kind: 'api-token', tokenId: 'fixture' },
			},
			request: {
				packageIdOrKodyId: t.packageId,
				exportName: './' + name,
				idempotencyKey: key,
				params: { key },
			},
		})
		if (response.status !== 200)
			throw new Error('Synthetic invocation failed: ' + String(response.status))
		return response.body
	}
	return { publish, call, stored }
}

function summarize(samples: Array<number>) {
	const ordered = [...samples].sort((a, b) => a - b)
	const percentile = (p: number) =>
		ordered[Math.ceil(p * samples.length) - 1] ?? null
	return {
		completed: samples.length,
		p50: percentile(0.5),
		p95: percentile(0.95),
		p99: percentile(0.99),
	}
}

// Opt in explicitly. Regular CI does not time shared runners.
const enabled =
	'VITE_KODY_ORG_LOAD' in import.meta.env &&
	import.meta.env.VITE_KODY_ORG_LOAD === '1'
test.runIf(enabled)(
	'concentrated calls alongside artifact builds',
	{ timeout: 180000 },
	async () => {
		const bindings = env as Env & {
			TEST_MIGRATIONS: Array<D1Migration>
			TEST_AUDIT_MIGRATIONS: Array<D1Migration>
		}
		await applyD1Migrations(env.APP_DB, bindings.TEST_MIGRATIONS)
		await applyD1Migrations(env.AUDIT_DB, bindings.TEST_AUDIT_MIGRATIONS)
		for (const concurrency of [2, 6]) {
			const busy = await fixture('busy-' + concurrency)
			const quiet = await fixture('quiet-' + concurrency)
			for (const org of [busy, quiet]) {
				const ready = await org.publish(['send', 'count'])
				expect(ready.map((result) => result.ok && !!result.kvKey)).toEqual([
					true,
					true,
				])
				expect(await org.call('hot')).toMatchObject({ result: 'hot' })
			}
			const samples = { busy: [] as Array<number>, quiet: [] as Array<number> }
			const errors: Array<unknown> = []
			const attempts = 24
			const shape = concurrency === 2 ? 'steady' : 'burst'
			let replays = 0,
				busyBeforeQuiet = -1,
				overlap = 0,
				publishing = true
			let quietFirstMs: number | null = null
			const start = Date.now()
			const build = async () => {
				const batch = await busy.publish(['send', 'count', 'one', 'two'])
				expect(batch.map((result) => result.ok && !!result.kvKey)).toEqual([
					true,
					true,
					true,
					true,
				])
				publishing = false
				return Date.now() - start
			}
			const execute = async (i: number) => {
				const lane = i % 6 === 1 ? 'quiet' : 'busy'
				const key = i % 3 === 0 ? 'hot' : 'key-' + i
				const begin = Date.now()
				if (publishing) overlap++
				try {
					const body = await (lane === 'busy' ? busy : quiet).call(key)
					expect(body).toMatchObject({
						result: key,
						idempotency: { replayed: key === 'hot' },
					})
					if (key === 'hot') replays++
					samples[lane].push(Date.now() - begin)
					if (lane === 'quiet' && quietFirstMs === null) {
						busyBeforeQuiet = samples.busy.length
						quietFirstMs = Date.now() - start
					}
				} catch (error) {
					errors.push(error)
				}
			}
			const run = async () => {
				for (let i = 0; i < attempts; i += concurrency) {
					await Promise.all(
						Array.from({ length: concurrency }, (_, j) => execute(i + j)),
					)
					if (concurrency === 2 && i + concurrency < attempts)
						await new Promise((resolve) => setTimeout(resolve, 25))
				}
			}
			const [publishMs] = await Promise.all([build(), run()])
			const elapsedMs = Date.now() - start
			// Count the actual effects in each owner's StorageRunner, outside the timing window.
			const results = await Promise.all([
				busy.call('totals', 'count'),
				quiet.call('totals', 'count'),
			])
			const counts = results.map(
				(r) => r['result'] as Array<{ name: string; calls: number }>,
			)
			const rows = counts.flat()
			const duplicates = rows.reduce((n, r) => n + r.calls - 1, 0)
			console.log(
				JSON.stringify({
					shape,
					concurrency,
					attempts,
					completed: samples.busy.length + samples.quiet.length,
					startedDuringPublish: overlap,
					callerRetries: 0,
					errors: errors.length,
					replays,
					duplicates,
					elapsedMs,
					publishMs,
					busyBeforeQuiet,
					quietFirstMs,
					busy: summarize(samples.busy),
					quiet: summarize(samples.quiet),
				}),
			)
			expect(errors).toEqual([])
			expect(samples.quiet).toHaveLength(4)
			expect(samples.busy).toHaveLength(20)
			expect(busyBeforeQuiet).toBeLessThan(20)
			expect(overlap).toBeGreaterThanOrEqual(2)
			expect(replays).toBe(8)
			expect(rows).toHaveLength(18)
			expect(duplicates).toBe(0)
			// One warm delivery per team plus 12 and 4 fresh keys, respectively.
			expect(counts.map((group) => group.length)).toEqual([13, 5])
			for (const group of counts)
				expect(group).toContainEqual({ name: 'hot', calls: 1 })
			// A warm invocation may reuse its cache. Read the indexed KV payload too.
			const before = await busy.stored()
			expect(before?.artifact).toBeTruthy()
			const [failed] = await busy.publish(['send'], true)
			expect(failed?.ok).toBe(false)
			if (failed && !failed.ok)
				expect(String(failed.error)).toContain('missing')
			expect(await busy.stored()).toEqual(before)
			expect(await busy.call('after-failure')).toMatchObject({
				result: 'after-failure',
			})
		}
	},
)
