import {
	addPackage,
	fakeStep,
	gammaDependency,
	insertArtifact,
	seedCredential,
	startWorkflow,
	testEnv,
	transfer,
} from '#worker/test-support/credential-transfer.ts'
import { expect, test, vi } from 'vitest'
import { d1DbOverloadedResourceWindowMessage } from '#worker/d1-retry.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	createCredentialSourceUsagePass,
	scanCredentialSourceUsage,
} from '#worker/package-transfer/credentials.ts'
import {
	applyCredentialDigestPageSize,
	workflowCredentialUseBudget,
	workflowCredentialUsePageSize,
} from './credential-use.ts'
import { dst, pkgB, pkgC, src } from '#worker/test-support/org-transfer.ts'

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/package-registry/source.ts')
	>()),
	loadServingPackageManifestBySourceId: async () => ({
		manifest: { kody: {} },
	}),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: () => ({
		listServerIdsForTransfer: async () => [],
	}),
}))

test('commit fence aborts a credential transfer when a staying package changes serving_commit after the gate', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(planned.refusals).toEqual([])

	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
		applyGate: async () => {
			// Simulate a staying package advancing serving_commit after its digest page completed.
			sqlite
				.prepare(
					`UPDATE entity_sources SET serving_commit = 'commit-raced' WHERE id = 'src-alpha'`,
				)
				.run()
			return []
		},
	})
	expect(applied.applied).toBe(false)
	expect(applied.outcome).toBe('failed')
	expect(applied.failure?.failed_step).toBe('commit')
	const owner = await db
		.prepare(
			`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
		)
		.bind(credentialId)
		.first<{ user_id: string }>()
	expect(owner?.user_id).toBe(src)
})

test('apply workflow refuses when the final write-lease recheck page exceeds leadBudgetMs', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(planned.refusals).toEqual([])

	let recheckClock = 0
	let mutatedBeforeApply = false
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		instanceId: 'apply-final-page-deadline',
		nowMs: () => {
			if (!mutatedBeforeApply) return 0
			// First call starts recheck at 0; subsequent calls during/after the final page exceed leadBudgetMs.
			const current = recheckClock
			recheckClock += 15_000
			return current
		},
		step: fakeStep({
			before: async (name) => {
				if (name !== 'apply' || mutatedBeforeApply) return
				mutatedBeforeApply = true
				// Change alpha so applyGate runs a single-page recheck for it.
				sqlite
					.prepare(
						`UPDATE entity_sources SET updated_at = '2026-12-10T12:00:00.000Z' WHERE id = 'src-alpha'`,
					)
					.run()
			},
		}).step,
	})
	expect(result.applied).toBe(false)
	expect(result.outcome).toBe('refused')
	expect(result.refusals.map((finding) => finding.code)).toEqual([
		'credential_use_unscanned',
	])
	expect(result.refusals[0]?.message).toContain('hit its time budget')
	const owner = await db
		.prepare(
			`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
		)
		.bind(credentialId)
		.first<{ user_id: string }>()
	expect(owner?.user_id).toBe(src)
})

test('a recheck timeout names only the packages not yet reached', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(planned.refusals).toEqual([])
	const names = sqlite
		.prepare('SELECT name FROM saved_packages WHERE id IN (?, ?) ORDER BY id')
		.all(pkgB, pkgC) as Array<{ name: string }>
	let clock = 0
	const info = vi.spyOn(console, 'info').mockImplementation((message) => {
		if (
			typeof message === 'string' &&
			message.includes('"phase":"under-lease changed credential page complete"')
		)
			clock = 90_000
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		nowMs: () => clock,
		step: fakeStep({
			before: async (name) => {
				if (name !== 'apply') return
				sqlite
					.prepare(
						`UPDATE entity_sources SET updated_at = '2026-12-10T12:00:00.000Z'
					 WHERE id IN ('src-beta', 'src-gamma')`,
					)
					.run()
			},
		}).step,
	}).finally(() => info.mockRestore())
	expect(result.applied).toBe(false)
	expect(result.refusals).toEqual([
		expect.objectContaining({
			code: 'credential_use_unscanned',
			message: expect.stringContaining(
				`Unreached packages: ${names[1]!.name}.`,
			),
		}),
	])
	expect(result.refusals[0]?.message).not.toContain(names[0]!.name)
})

test('wide and one-package digest pages agree even when an unrelated artifact shares a dependency fallback key', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	for (let i = 0; i < 5; i++)
		addPackage(sqlite, `fixture-${i}`, 'export default () => 1')
	insertArtifact(sqlite, {
		kodyId: 'beta',
		dependencies: [{ ...gammaDependency, publishedCommit: 'retained-pin' }],
	})
	insertArtifact(sqlite, {
		kodyId: 'alpha',
		dependencies: [
			{
				sourceId: 'src-fixture-0',
				publishedCommit: 'commit-1',
				packageName: '@source/fixture-0',
			},
		],
	})
	sqlite
		.prepare(
			`UPDATE published_bundle_artifacts SET kv_key = 'kv-gamma'
		 WHERE source_id = 'src-gamma' OR source_id = 'src-fixture-0'`,
		)
		.run()
	const input = {
		env: testEnv(db),
		from: { id: src, slug: 'source' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set<string>(),
	}
	const wide = await scanCredentialSourceUsage({
		...input,
		cursor: null,
		budget: workflowCredentialUseBudget,
		maxPackages: workflowCredentialUsePageSize,
		callerScopePaging: { mode: 'request' },
	})
	expect(wide).toMatchObject({
		scanned: 8,
		next_cursor: null,
		unknown: [],
		blockers: [],
	})
	const digestPages = async (maxPackages: number) => {
		const pass = createCredentialSourceUsagePass(input.env, src)
		const digests = new Map<string, string>()
		let cursor: string | null = null
		do {
			const page = await scanCredentialSourceUsage({
				...input,
				cursor,
				maxPackages,
				digestsOnly: true,
				pass,
				callerScopePaging: { mode: 'reuse' },
			})
			expect(page.scanned).toBeGreaterThan(0)
			expect(page.scanned).toBeLessThanOrEqual(maxPackages)
			for (const [id, digest] of page.digests) digests.set(id, digest)
			cursor = page.next_cursor
		} while (cursor !== null)
		return digests
	}
	expect(await digestPages(1)).toEqual(new Map(wide.digests))
	expect(await digestPages(applyCredentialDigestPageSize)).toEqual(
		new Map(wide.digests),
	)
	sqlite
		.prepare(
			`UPDATE published_bundle_artifacts SET bundle_sha256 = 'fixture-new-hash'
		 WHERE source_id = 'src-gamma'`,
		)
		.run()
	const changed = await digestPages(applyCredentialDigestPageSize)
	expect(
		new Set(
			wide.digests
				.filter(([id, digest]) => changed.get(id) !== digest)
				.map(([id]) => id),
		),
	).toEqual(new Set([pkgB, pkgC]))
})

test.each([false, true])(
	'under-lease digest page retries D1 overload (persistent: %s)',
	async (persistent) => {
		const { sqlite, db, credentialId } = await seedCredential()
		for (let i = 0; i < applyCredentialDigestPageSize; i++)
			addPackage(sqlite, `fixture-${i}`, 'export default () => 1')
		const planned = await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [credentialId],
			mode: 'dry-run',
		})
		expect(planned.refusals).toEqual([])
		let page = 0
		let reads = 0
		const overloaded = `D1_ERROR: ${d1DbOverloadedResourceWindowMessage}.`
		const observedDb = new Proxy(db, {
			get(target, key) {
				if (key === 'prepare')
					return (sql: string) => {
						const statement = target.prepare(sql)
						if (
							page !== 2 ||
							!sql.includes('source_id AS sourceId FROM saved_packages')
						)
							return statement
						return {
							bind: (...values: Array<unknown>) => ({
								all: async () => {
									reads++
									if (persistent || reads === 1) throw new Error(overloaded)
									return statement.bind(...values).all()
								},
							}),
						}
					}
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const info = vi.spyOn(console, 'info').mockImplementation((message) => {
			if (typeof message !== 'string') return
			if (
				message.includes('"phase":"under-lease credential digest page start"')
			)
				page++
			if (
				message.includes(
					'"phase":"under-lease credential digest scan complete"',
				)
			)
				page = 0
		})
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		try {
			const result = await startWorkflow({
				db,
				env: testEnv(observedDb),
				credentialId,
				expectedFingerprint: planned.fingerprint,
				step: fakeStep().step,
			})
			if (persistent) {
				expect(reads).toBe(6)
				expect(result).toMatchObject({
					applied: false,
					outcome: 'refused',
					backup_key: null,
					refusals: [
						expect.objectContaining({ code: 'credential_use_unscanned' }),
					],
				})
				expect(warn).toHaveBeenCalledWith(
					JSON.stringify({
						message: 'org transfer credential scan D1 retry exhausted',
						phase: 'under-lease credential digest page',
						page: 2,
						error: overloaded,
						kind: 'overloaded',
					}),
				)
			} else {
				expect(reads).toBe(2)
				expect(result).toMatchObject({ applied: true })
			}
			const owner = sqlite
				.prepare(
					`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
				)
				.get(credentialId)
			expect(owner).toEqual({ user_id: persistent ? src : dst })
		} finally {
			info.mockRestore()
			warn.mockRestore()
		}
	},
	30_000,
)

test.each([false, true])(
	'before-commit D1 overload does not retry past its deadline (in-flight at expiry: %s)',
	async (inFlightAtExpiry) => {
		const { sqlite, db, credentialId } = await seedCredential()
		const planned = await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [credentialId],
			mode: 'dry-run',
		})
		expect(planned.refusals).toEqual([])
		const started = Promise.withResolvers<void>()
		const finishRead = Promise.withResolvers<void>()
		let beforeCommit = false
		let reads = 0
		const observedDb = new Proxy(db, {
			get(target, key) {
				if (key === 'prepare')
					return (sql: string) => {
						if (
							sql.includes(
								'staying package source changed during credential transfer',
							)
						)
							beforeCommit = true
						if (!beforeCommit || !sql.includes('b.binding_key AS package_id'))
							return target.prepare(sql)
						return {
							bind: () => ({
								all: async () => {
									if (++reads === 1) {
										started.resolve()
										await finishRead.promise
									}
									throw new Error(
										`D1_ERROR: ${d1DbOverloadedResourceWindowMessage}.`,
									)
								},
							}),
						}
					}
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
		try {
			const pending = startWorkflow({
				db: observedDb,
				credentialId,
				expectedFingerprint: planned.fingerprint,
				step: fakeStep().step,
			})
			await Promise.race([started.promise, pending])
			expect(reads).toBe(1)
			await vi.advanceTimersByTimeAsync(outboundTimeoutMs.d1 - 100)
			if (!inFlightAtExpiry) finishRead.resolve()
			await vi.advanceTimersByTimeAsync(100)
			expect(await pending).toMatchObject({
				applied: false,
				outcome: 'refused',
				backup_key: expect.any(String),
				refusals: [
					expect.objectContaining({ code: 'credential_use_unscanned' }),
				],
			})
			finishRead.resolve()
			await vi.advanceTimersByTimeAsync(1_000)
			expect(reads).toBe(1)
			expect(
				sqlite.prepare('SELECT COUNT(*) AS count FROM package_transfers').get(),
			).toEqual({ count: 0 })
		} finally {
			finishRead.resolve()
			vi.useRealTimers()
		}
	},
)

test('later package dependency metadata budget exhaustion still lets the lead package advance the cursor', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	// alpha (lead) has no dependencies; beta (second) depends on gamma.
	insertArtifact(sqlite, { kodyId: 'alpha', code: `export default () => 1` })
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	insertArtifact(sqlite, { kodyId: 'gamma', code: `export default () => 2` })

	// Advance past budgetMs (10ms) while reading later packages' dependency metadata,
	// but stay well under leadBudgetMs (10_000ms) so alpha still completes.
	let ticks = 0
	const scan = await scanCredentialSourceUsage({
		env: testEnv(db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgC]),
		cursor: null,
		budget: {
			concurrency: 1,
			maxReads: 64,
			budgetMs: 10,
			leadBudgetMs: 10_000,
			callerScopesBudgetMs: 10_000,
		},
		nowMs: () => {
			ticks += 1
			// Core metadata reads happen in the first ~7 checks; by check 8 we enter later-package deps.
			return ticks <= 7 ? 0 : 20
		},
	})
	expect(scan.scanned).toBe(1)
	expect(scan.next_cursor).toBe(pkgB)
	expect(scan.unknown).toEqual([])
	expect(scan.stopped_at).toMatchObject({
		package_id: pkgB,
		reason: 'credential metadata not read (scan budget)',
	})
})
