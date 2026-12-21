import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import {
	createPackageAppBillingId,
	dynamicWorkerRuntimeVersion,
	packageAppRuntimeVersion,
} from './dynamic-worker-id.ts'
import { createPackageAppWorkerId } from '#worker/package-runtime/package-app.ts'
import { runtimeModulePath } from '#worker/package-runtime/module-graph-paths.ts'

type RuntimeFileDigest = {
	path: string
	sha256: string
}

type RuntimeFileDigestMismatch = {
	path: string
	expected: string
	actual: string
}

/**
 * Security-relevant in-worker runtime files.
 *
 * Ordinary Kody deploys reuse warm Dynamic Worker isolates without busting
 * their LOADER ids. Security logic should stay on the host side of bindings
 * wherever possible so deploys take effect immediately on every request.
 *
 * When a change inside one of these files IS a security fix that must evict
 * already-loaded isolates, bump `dynamicWorkerRuntimeVersion` and/or
 * `packageAppRuntimeVersion` in `dynamic-worker-id.ts` and update the digest
 * below. For non-security refactors inside these files, update the digest
 * after verifying warm isolates stay safe until natural recycle.
 */
const securityRelevantRuntimeFiles: ReadonlyArray<RuntimeFileDigest> = [
	{
		path: 'packages/worker/src/package-runtime/runtime-source-modules.ts',
		sha256: '4502984bb551db90cb3c6b4964ae4b28d24c62bcf8589976a5d833be78b6f0c5',
	},
	{
		path: 'packages/worker/src/mcp/sandbox-rpc-outcome.ts',
		sha256: '483e54adbb289bd77a39a1eeb5102af4b0f81bca68ff5e1769054293c7334ccc',
	},
	{
		path: 'packages/worker/src/package-runtime/package-app-binding-token.ts',
		sha256: 'bfb668c4eebb5b0e3a090a2c8d1e9d48ad371e52f13eb2afaab06f1dba52f9ef',
	},
]

const repoRoot = resolve(import.meta.dirname, '../../../..')

function hashRuntimeFile(rootDir: string, relativePath: string): string {
	try {
		const bytes = readFileSync(resolve(rootDir, relativePath))
		return createHash('sha256').update(bytes).digest('hex')
	} catch (error) {
		const code =
			error && typeof error === 'object' && 'code' in error
				? String(error.code)
				: 'ERROR'
		return `<unreadable: ${code}>`
	}
}

function collectRuntimeFileDigestMismatches(
	entries: ReadonlyArray<RuntimeFileDigest>,
	computeDigest: (relativePath: string) => string,
): {
	actualEntries: Array<RuntimeFileDigest>
	mismatches: Array<RuntimeFileDigestMismatch>
} {
	const actualEntries: Array<RuntimeFileDigest> = []
	const mismatches: Array<RuntimeFileDigestMismatch> = []
	for (const entry of entries) {
		const actual = computeDigest(entry.path)
		actualEntries.push({ path: entry.path, sha256: actual })
		if (actual !== entry.sha256) {
			mismatches.push({
				path: entry.path,
				expected: entry.sha256,
				actual,
			})
		}
	}
	return { actualEntries, mismatches }
}

function formatRuntimeFileDigestsArray(
	entries: ReadonlyArray<RuntimeFileDigest>,
): string {
	const items = entries.map(
		(entry) =>
			`\t{\n\t\tpath: '${entry.path}',\n\t\tsha256: '${entry.sha256}',\n\t},`,
	)
	return [
		'const securityRelevantRuntimeFiles: ReadonlyArray<RuntimeFileDigest> = [',
		...items,
		']',
	].join('\n')
}

function formatDigestMismatchMessage(
	actualEntries: ReadonlyArray<RuntimeFileDigest>,
	mismatches: ReadonlyArray<RuntimeFileDigestMismatch>,
): string {
	const mismatchLines = mismatches.map(
		(mismatch) =>
			`- ${mismatch.path}: ${mismatch.expected} -> ${mismatch.actual}`,
	)
	return [
		`${mismatches.length} security-relevant in-worker runtime file digest(s) changed:`,
		...mismatchLines,
		'',
		'Bump dynamicWorkerRuntimeVersion / packageAppRuntimeVersion in packages/worker/src/mcp/dynamic-worker-id.ts only for security fixes that must evict warm Dynamic Worker isolates. For pure refactors or import-path moves where warm isolates stay safe until natural recycle, just update the digest(s) in packages/worker/src/mcp/dynamic-worker-runtime-version.node.test.ts.',
		'',
		'Updated array (or run with UPDATE_RUNTIME_DIGESTS=1):',
		formatRuntimeFileDigestsArray(actualEntries),
	].join('\n')
}

test('security-relevant in-worker runtime files match the recorded version guard digests', () => {
	expect(dynamicWorkerRuntimeVersion).toBeGreaterThanOrEqual(1)
	expect(packageAppRuntimeVersion).toBeGreaterThanOrEqual(1)
	const { actualEntries, mismatches } = collectRuntimeFileDigestMismatches(
		securityRelevantRuntimeFiles,
		(relativePath) => hashRuntimeFile(repoRoot, relativePath),
	)
	if (process.env.UPDATE_RUNTIME_DIGESTS === '1') {
		process.stdout.write(`${formatRuntimeFileDigestsArray(actualEntries)}\n`)
	}
	if (mismatches.length > 0) {
		expect.fail(formatDigestMismatchMessage(actualEntries, mismatches))
	}
})

test('digest mismatch reporting collects all changed files in one failure', () => {
	const entries: ReadonlyArray<RuntimeFileDigest> = [
		{ path: 'packages/worker/src/a.ts', sha256: 'expected-a' },
		{ path: 'packages/worker/src/b.ts', sha256: 'expected-b' },
		{ path: 'packages/worker/src/c.ts', sha256: 'expected-c' },
	]
	const actualByPath: Record<string, string> = {
		'packages/worker/src/a.ts': 'actual-a',
		'packages/worker/src/b.ts': 'expected-b',
		'packages/worker/src/c.ts': 'actual-c',
	}
	const { actualEntries, mismatches } = collectRuntimeFileDigestMismatches(
		entries,
		(relativePath) => actualByPath[relativePath] ?? '<missing>',
	)
	expect(mismatches).toEqual([
		{
			path: 'packages/worker/src/a.ts',
			expected: 'expected-a',
			actual: 'actual-a',
		},
		{
			path: 'packages/worker/src/c.ts',
			expected: 'expected-c',
			actual: 'actual-c',
		},
	])
	const message = formatDigestMismatchMessage(actualEntries, mismatches)
	expect(message).toContain('packages/worker/src/a.ts: expected-a -> actual-a')
	expect(message).toContain('packages/worker/src/c.ts: expected-c -> actual-c')
	expect(message).toContain(
		'const securityRelevantRuntimeFiles: ReadonlyArray<RuntimeFileDigest> = [',
	)
	expect(message).toContain("sha256: 'actual-a'")
	expect(message).toContain("sha256: 'expected-b'")
	expect(message).toContain("sha256: 'actual-c'")
	expect(message).toContain(
		'Bump dynamicWorkerRuntimeVersion / packageAppRuntimeVersion',
	)
	expect(message).toContain('pure refactors or import-path moves')
})

test('createPackageAppBillingId depends only on owner, storageContext, package, commit, and user modules', async () => {
	const base = {
		userId: 'user-1',
		storageContext: {
			sessionId: null,
			appId: 'pkg-1',
			packageId: 'pkg-1',
			storageId: null,
		},
		packageId: 'pkg-1',
		publishedCommit: 'commit-aaa',
		userModules: {
			'app.js': 'export default { fetch() { return new Response("ok") } }',
		},
	}
	const idA = await createPackageAppBillingId(base)
	const idB = await createPackageAppBillingId({ ...base })
	expect(idA).toBe('package-app-1aiI5_s5dnzLnl1hLWuRB951t0Hx_cyfwhgc2EBj16c')
	expect(idA).toBe(idB)

	const idNewCommit = await createPackageAppBillingId({
		...base,
		publishedCommit: 'commit-bbb',
	})
	expect(idNewCommit).not.toBe(idA)

	const idNewModule = await createPackageAppBillingId({
		...base,
		userModules: {
			'app.js': 'export default { fetch() { return new Response("v2") } }',
		},
	})
	expect(idNewModule).not.toBe(idA)

	const idNewOwner = await createPackageAppBillingId({
		...base,
		userId: 'user-2',
	})
	expect(idNewOwner).not.toBe(idA)
})

test('createPackageAppWorkerId ignores Kody runtime and harness wrapper changes until packageAppRuntimeVersion bumps', async () => {
	const baseInput = {
		cacheKey:
			'["user-1","org","pkg-1","kody-1","src-1","commit-1","https://kody.codes","/","https://app.kody.codes"]',
		packageBindingToken: 'tok-same-day',
		workerOptions: {
			compatibilityDate: '2026-03-01',
			compatibilityFlags: ['nodejs_compat'],
			mainModule: 'package-app-entry.js',
			modules: {
				'package-app-entry.js': '// harness v1',
				[runtimeModulePath]: '// runtime v1',
				'app.js': 'export default { fetch() { return new Response("ok") } }',
			},
		},
	}
	const beforeDeploy = await createPackageAppWorkerId(baseInput)
	const afterHarnessAndRuntimeDeploy = await createPackageAppWorkerId({
		...baseInput,
		workerOptions: {
			...baseInput.workerOptions,
			modules: {
				'package-app-entry.js': '// harness v2 (changed on Kody deploy)',
				[runtimeModulePath]: '// runtime v2 (changed on Kody deploy)',
				'app.js': 'export default { fetch() { return new Response("ok") } }',
			},
		},
	})
	expect(afterHarnessAndRuntimeDeploy).toBe(beforeDeploy)
	expect(packageAppRuntimeVersion).toBeGreaterThanOrEqual(1)

	const afterUserCodeChange = await createPackageAppWorkerId({
		...baseInput,
		workerOptions: {
			...baseInput.workerOptions,
			modules: {
				...baseInput.workerOptions.modules,
				'app.js': 'export default { fetch() { return new Response("v2") } }',
			},
		},
	})
	expect(afterUserCodeChange).not.toBe(beforeDeploy)
})
