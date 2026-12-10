import { expect, test, vi } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { packageTransferCredentialUseBudget } from '#worker/package-transfer/credential-use.ts'
import { credentialSourceUsageDryRunRefusals } from '#worker/package-transfer/credentials.ts'
import {
	cacheValues,
	fakeStep,
	insertArtifact,
	scanUsage,
	seedCredential,
	startWorkflow,
	testEnv,
	transfer,
} from '#worker/test-support/credential-transfer.ts'
import { dst, now, pkgB, pkgC, src } from '#worker/test-support/org-transfer.ts'

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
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

/** A need no credential resolves, so the scan has to read caller scopes. */
function declareUnmatchedNeed(sqlite: DatabaseSync, kodyId: string) {
	insertArtifact(sqlite, {
		kodyId,
		needs: [
			{
				key: 'unmatched',
				provider: 'unmatched-provider',
				description: 'API.',
				multiple: false,
			},
		],
	})
}

function callerScopeCacheKeys() {
	return [...cacheValues.keys()].filter((key) =>
		key.startsWith('credential-caller-scopes:'),
	)
}

/** Fails D1 reads of api tokens while `failing()`; the caller scopes read them. */
function flakyScopeEnv(db: D1Database, failing: () => boolean) {
	const flaky = new Proxy(db, {
		get(target, property) {
			const value = Reflect.get(target, property)
			if (property !== 'prepare') {
				return typeof value === 'function' ? value.bind(target) : value
			}
			return (sql: string) => {
				if (failing() && sql.includes('FROM api_tokens'))
					throw new Error('D1 unavailable')
				return target.prepare(sql)
			}
		},
	})
	return testEnv(flaky)
}

test('a caller scope timeout defers the package to the next page instead of recording it unknown', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const timedOut = await scanUsage({
		db,
		credentialIds: [credentialId],
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(timedOut.unknown).toEqual([])
	expect(timedOut.next_cursor).toBe(pkgB)
	expect(timedOut.stopped_at?.reason).toContain(
		'credential caller scopes not enumerated',
	)
	expect(callerScopeCacheKeys()).toEqual([])
	// Stalled at the same cursor, a dry run says to retry, not to report it.
	const stalled = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgB,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(stalled.next_cursor).toBe(pkgB)
	expect(
		credentialSourceUsageDryRunRefusals(stalled, 'bradhave', pkgB).find(
			(finding) => finding.code === 'credential_use_unscanned',
		)?.message,
	).toContain('This is transient')
	const retried = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: timedOut.next_cursor,
	})
	expect(retried.unknown).toEqual([])
	expect(retried.next_cursor).toBeNull()
	expect(retried.digests.map(([id]) => id)).toEqual([pkgB, pkgC])
})

test('pages of one scan compute caller scopes once and share them', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	const first = await scanUsage({
		db,
		credentialIds: [credentialId],
		budget: { ...packageTransferCredentialUseBudget },
	})
	expect(first.unknown).toEqual([])
	expect(callerScopeCacheKeys()).toHaveLength(1)
	// A later page reuses them: it would defer if it had to compute them.
	const later = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgC,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(later.unknown).toEqual([])
	expect(later.next_cursor).toBeNull()
	expect(later.digests).toEqual(first.digests.filter(([id]) => id === pkgC))
	expect(callerScopeCacheKeys()).toHaveLength(1)
	// A change to who can run packages computes them again.
	sqlite
		.prepare(`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`)
		.run(src)
	const changed = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgC,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(changed.next_cursor).toBe(pkgC)
	expect(changed.unknown).toEqual([])
})

test('the apply workflow retries a scan page whose caller scopes failed, then moves', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	let failing = false
	const { names, step } = fakeStep({
		before: (name, attempt) => {
			failing =
				name === 'scan page 1' || (name === 'scan page 2' && attempt === 1)
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
		env: flakyScopeEnv(db, () => failing),
	})
	expect(result.refusals).toEqual([])
	expect(result.applied).toBe(true)
	// Page 1 moved the cursor to the deferred package; page 2 retried it.
	expect(names.filter((name) => name === 'scan page 2')).toHaveLength(2)
})

test('the apply workflow refuses as transient when caller scopes fail on every retry', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	let scanning = false
	const { names, step } = fakeStep({
		before: (name) => {
			scanning = name.startsWith('scan page ')
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
		env: flakyScopeEnv(db, () => scanning),
	})
	expect(result.applied).toBe(false)
	expect(result.refusals).toEqual([
		expect.objectContaining({
			code: 'credential_use_unscanned',
			message: expect.stringContaining('This is transient: apply again.'),
		}),
	])
	expect(names.filter((name) => name === 'scan page 2')).toHaveLength(4)
	expect(names).not.toContain('apply')
})

test('cached caller scopes miss once a grant they depend on expires', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	const startedAt = Date.parse('2026-06-01T00:00:00.000Z')
	vi.useFakeTimers({ toFake: ['Date'], now: startedAt })
	try {
		sqlite
			.prepare(
				`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at, expires_at)
				 VALUES ('grant-expiring', ?, 'package', ?, 'user', 'person-ann', 'use', 'person-brad', ?, ?, ?)`,
			)
			.run(src, pkgC, now, now, new Date(startedAt + 60 * 60_000).toISOString())
		await scanUsage({ db, credentialIds: [credentialId] })
		expect(callerScopeCacheKeys()).toHaveLength(1)
		const cachedScan = () =>
			scanUsage({
				db,
				credentialIds: [credentialId],
				cursor: pkgC,
				budget: {
					...packageTransferCredentialUseBudget,
					callerScopesBudgetMs: 0,
				},
			})
		expect((await cachedScan()).next_cursor).toBeNull()
		vi.setSystemTime(startedAt + 2 * 60 * 60_000)
		// Recomputing is needed, and a zero budget defers instead.
		expect((await cachedScan()).next_cursor).toBe(pkgC)
	} finally {
		vi.useRealTimers()
	}
})

test('cached caller scopes miss once a profile they depend on expires', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	const startedAt = Date.parse('2026-06-01T00:00:00.000Z')
	vi.useFakeTimers({ toFake: ['Date'], now: startedAt })
	try {
		sqlite
			.prepare(
				`INSERT INTO profiles (id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at, expires_at)
				 VALUES ('profile-expiring', ?, 'person-ann', 'expiring', 1, 'person-ann', ?, ?, ?)`,
			)
			.run(src, now, now, new Date(startedAt + 60 * 60_000).toISOString())
		await scanUsage({ db, credentialIds: [credentialId] })
		expect(callerScopeCacheKeys()).toHaveLength(1)
		const cachedScan = () =>
			scanUsage({
				db,
				credentialIds: [credentialId],
				cursor: pkgC,
				budget: {
					...packageTransferCredentialUseBudget,
					callerScopesBudgetMs: 0,
				},
			})
		expect((await cachedScan()).next_cursor).toBeNull()
		vi.setSystemTime(startedAt + 2 * 60 * 60_000)
		// Recomputing is needed, and a zero budget defers instead.
		expect((await cachedScan()).next_cursor).toBe(pkgC)
	} finally {
		vi.useRealTimers()
	}
})
