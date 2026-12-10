import {
	fakeStep,
	gammaDependency,
	insertArtifact,
	seedCredential,
	startWorkflow,
	testEnv,
	transfer,
} from '#worker/test-support/credential-transfer.ts'
import { expect, test, vi } from 'vitest'
import { scanCredentialSourceUsage } from '#worker/package-transfer/credentials.ts'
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
	const owner = await db
		.prepare(
			`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
		)
		.bind(credentialId)
		.first<{ user_id: string }>()
	expect(owner?.user_id).toBe(src)
})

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
