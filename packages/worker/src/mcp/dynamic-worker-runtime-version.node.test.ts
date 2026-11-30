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
const securityRelevantRuntimeFiles: ReadonlyArray<{
	path: string
	sha256: string
}> = [
	{
		path: 'packages/worker/src/package-runtime/runtime-source-modules.ts',
		sha256: 'cb22a5d06f5f9304164f77c63de1b8da59809d6febb1148ed4a55d81e0b02ee8',
	},
	{
		path: 'packages/worker/src/mcp/sandbox-rpc-outcome.ts',
		sha256: '036f5e2ea29a53ec61ea3e5687e42311108993669633d9c298cf803fda312f6a',
	},
	{
		path: 'packages/worker/src/package-runtime/package-app-binding-token.ts',
		sha256: 'bfb668c4eebb5b0e3a090a2c8d1e9d48ad371e52f13eb2afaab06f1dba52f9ef',
	},
]

const repoRoot = resolve(import.meta.dirname, '../../../..')

test('security-relevant in-worker runtime files match the recorded version guard digests', () => {
	expect(dynamicWorkerRuntimeVersion).toBeGreaterThanOrEqual(1)
	expect(packageAppRuntimeVersion).toBeGreaterThanOrEqual(1)
	for (const entry of securityRelevantRuntimeFiles) {
		const bytes = readFileSync(resolve(repoRoot, entry.path))
		const actual = createHash('sha256').update(bytes).digest('hex')
		expect(
			actual,
			`${entry.path} changed. If this is a security fix that must evict warm Dynamic Worker isolates, bump dynamicWorkerRuntimeVersion / packageAppRuntimeVersion in packages/worker/src/mcp/dynamic-worker-id.ts and update the sha256 in dynamic-worker-runtime-version.node.test.ts.`,
		).toBe(entry.sha256)
	}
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

	const afterSecurityBump = await createPackageAppWorkerId({
		...baseInput,
		runtimeVersion: packageAppRuntimeVersion + 1,
	})
	expect(afterSecurityBump).not.toBe(beforeDeploy)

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
