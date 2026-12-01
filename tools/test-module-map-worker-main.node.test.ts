import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import {
	createImportGraphCache,
	parseWorkerMainExports,
	pruneUnusedWorkerMainModules,
	transformWorkerMainForTracking,
	workerMainRelativePath,
} from './test-module-map-worker-main.ts'

const tempDirs: Array<string> = []

function makeTempRepo(files: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), 'kody-worker-main-map-'))
	tempDirs.push(dir)
	for (const [rel, content] of Object.entries(files)) {
		const abs = join(dir, rel)
		mkdirSync(join(abs, '..'), { recursive: true })
		writeFileSync(abs, content)
	}
	return dir
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true })
	}
})

test('parseWorkerMainExports maps real worker index.ts exports to their source files', () => {
	const exports = parseWorkerMainExports(process.cwd())
	expect(exports.get('StorageRunner')).toBe(
		'packages/worker/src/storage-runner.ts',
	)
	expect(exports.get('StripePlanRefresh')).toBe(
		'packages/worker/src/billing/stripe-plan-refresh-do.ts',
	)
	expect(exports.get('KodyApi')).toBe(
		'packages/worker/src/open-api/kody-api.ts',
	)
	expect(exports.get('default')).toBe('packages/worker/src/origin-handler.ts')
	expect(exports.size).toBeGreaterThanOrEqual(20)
})

test('transformWorkerMainForTracking wraps named class exports and default handler', () => {
	const transformed = transformWorkerMainForTracking(
		[
			"import { Alpha } from './alpha.ts'",
			"import { Beta } from './beta.ts'",
			"import { handler } from './handler.ts'",
			'export { Alpha, Beta }',
			'export default handler',
		].join('\n'),
	)
	expect(transformed).toContain('__kodyTrackMainExport("Alpha", Alpha)')
	expect(transformed).toContain('__kodyTrackMainExport("Beta", Beta)')
	expect(transformed).toContain("__kodyTrackMainExport('default', handler)")
	expect(transformed).toContain('export { __kodyTracked_Alpha as Alpha')
})

test('pruneUnusedWorkerMainModules drops modules only reachable from unused DO exports', () => {
	const root = makeTempRepo({
		[workerMainRelativePath]: [
			"import { UsedDo } from './used-do.ts'",
			"import { UnusedDo } from './unused-do.ts'",
			"import { originHandler } from './origin.ts'",
			'export { UsedDo, UnusedDo }',
			'export default originHandler',
		].join('\n'),
		'packages/worker/src/used-do.ts':
			"import { shared } from './shared.ts'\nexport class UsedDo { s = shared }\n",
		'packages/worker/src/unused-do.ts':
			"import { shared } from './shared.ts'\nimport { unusedLeaf } from './unused-leaf.ts'\nexport class UnusedDo { s = shared; u = unusedLeaf }\n",
		'packages/worker/src/origin.ts':
			"import { originOnly } from './origin-only.ts'\nexport const originHandler = { fetch: () => originOnly }\n",
		'packages/worker/src/shared.ts': 'export const shared = 1\n',
		'packages/worker/src/unused-leaf.ts': 'export const unusedLeaf = 2\n',
		'packages/worker/src/origin-only.ts': 'export const originOnly = 3\n',
		'packages/worker/src/dynamic-only.ts': 'export const dyn = 4\n',
		'packages/worker/src/used.workers.test.ts':
			"import { shared } from './shared.ts'\nexport const t = shared\n",
	})
	const mainExports = parseWorkerMainExports(root)
	const loaded = [
		'packages/worker/src/used.workers.test.ts',
		workerMainRelativePath,
		'packages/worker/src/used-do.ts',
		'packages/worker/src/unused-do.ts',
		'packages/worker/src/unused-leaf.ts',
		'packages/worker/src/origin.ts',
		'packages/worker/src/origin-only.ts',
		'packages/worker/src/shared.ts',
		'packages/worker/src/dynamic-only.ts',
	]
	const pruned = pruneUnusedWorkerMainModules({
		root,
		testFile: 'packages/worker/src/used.workers.test.ts',
		loaded,
		usedMainExports: ['UsedDo'],
		mainExports,
		cache: createImportGraphCache(),
	})
	expect(pruned).toContain('packages/worker/src/used.workers.test.ts')
	expect(pruned).toContain(workerMainRelativePath)
	expect(pruned).toContain('packages/worker/src/used-do.ts')
	expect(pruned).toContain('packages/worker/src/shared.ts')
	expect(pruned).toContain('packages/worker/src/dynamic-only.ts')
	expect(pruned).not.toContain('packages/worker/src/unused-do.ts')
	expect(pruned).not.toContain('packages/worker/src/unused-leaf.ts')
	expect(pruned).not.toContain('packages/worker/src/origin.ts')
	expect(pruned).not.toContain('packages/worker/src/origin-only.ts')
})

test('pruneUnusedWorkerMainModules fails closed when usedMainExports is missing or test imports index.ts directly', () => {
	const root = makeTempRepo({
		[workerMainRelativePath]:
			"import { UnusedDo } from './unused-do.ts'\nexport { UnusedDo }\n",
		'packages/worker/src/unused-do.ts': 'export class UnusedDo {}\n',
		'packages/worker/src/direct.workers.test.ts':
			"import { UnusedDo } from './index.ts'\nexport const x = UnusedDo\n",
	})
	const mainExports = parseWorkerMainExports(root)
	const loaded = [
		'packages/worker/src/direct.workers.test.ts',
		workerMainRelativePath,
		'packages/worker/src/unused-do.ts',
	]
	expect(
		pruneUnusedWorkerMainModules({
			root,
			testFile: 'packages/worker/src/direct.workers.test.ts',
			loaded,
			usedMainExports: undefined,
			mainExports,
			cache: createImportGraphCache(),
		}),
	).toEqual(loaded)
	expect(
		pruneUnusedWorkerMainModules({
			root,
			testFile: 'packages/worker/src/direct.workers.test.ts',
			loaded,
			usedMainExports: [],
			mainExports,
			cache: createImportGraphCache(),
		}),
	).toEqual(loaded)
})

test('transformWorkerMainForTracking records only invoked exports at runtime', async () => {
	const root = makeTempRepo({
		'alpha.mjs': 'export class Alpha { ping() { return "ok" } }\n',
		'beta.mjs': 'export class Beta {}\n',
		'handler.mjs': 'export const handler = { fetch() { return "hi" } }\n',
	})
	const transformed = transformWorkerMainForTracking(
		[
			"import { Alpha } from './alpha.mjs'",
			"import { Beta } from './beta.mjs'",
			"import { handler } from './handler.mjs'",
			'export { Alpha, Beta }',
			'export default handler',
		].join('\n'),
	)
	const entryPath = join(root, 'index.mjs')
	writeFileSync(entryPath, transformed)
	const g = globalThis as typeof globalThis & {
		__kodyUsedMainExports?: Set<string>
	}
	delete g.__kodyUsedMainExports
	try {
		const mod = (await import(pathToFileURL(entryPath).href)) as {
			Alpha: new () => { ping: () => string }
			Beta: new () => unknown
			default: { fetch: () => string }
		}
		const instance = new mod.Alpha()
		expect(instance.ping()).toBe('ok')
		expect([...(g.__kodyUsedMainExports ?? [])]).toEqual(['Alpha'])
	} finally {
		delete g.__kodyUsedMainExports
	}
})

test('pruneUnusedWorkerMainModules keeps dynamic imports from testFile and resolves #app and #universal aliases', () => {
	const root = makeTempRepo({
		[workerMainRelativePath]: [
			"import { UsedDo } from './used-do.ts'",
			"import { UnusedDo } from './unused-do.ts'",
			'export { UsedDo, UnusedDo }',
		].join('\n'),
		'packages/worker/src/used-do.ts':
			"import { appSession } from '#app/session.ts'\nexport class UsedDo { s = appSession }\n",
		'packages/worker/src/app/session.ts':
			"import { oauth } from '#worker/oauth.ts'\nexport const appSession = oauth\n",
		'packages/worker/src/oauth.ts': 'export const oauth = 1\n',
		'packages/worker/src/unused-do.ts':
			"import { scheduled } from '#worker/scheduled.ts'\nimport { uni } from '#universal/util.ts'\nexport class UnusedDo { s = scheduled; u = uni }\n",
		'packages/worker/src/scheduled.ts': 'export const scheduled = 2\n',
		'packages/worker/universal/util.ts': 'export const uni = 3\n',
		'packages/worker/src/suite.workers.test.ts':
			"export async function run() { return await import('#worker/scheduled.ts') }\n",
	})
	const mainExports = parseWorkerMainExports(root)
	const loaded = [
		'packages/worker/src/suite.workers.test.ts',
		workerMainRelativePath,
		'packages/worker/src/used-do.ts',
		'packages/worker/src/app/session.ts',
		'packages/worker/src/oauth.ts',
		'packages/worker/src/unused-do.ts',
		'packages/worker/src/scheduled.ts',
		'packages/worker/universal/util.ts',
	]
	const pruned = pruneUnusedWorkerMainModules({
		root,
		testFile: 'packages/worker/src/suite.workers.test.ts',
		loaded,
		usedMainExports: ['UsedDo'],
		mainExports,
		cache: createImportGraphCache(),
	})
	expect(pruned).toContain('packages/worker/src/scheduled.ts')
	expect(pruned).toContain('packages/worker/src/app/session.ts')
	expect(pruned).toContain('packages/worker/src/oauth.ts')
	expect(pruned).not.toContain('packages/worker/src/unused-do.ts')
	expect(pruned).not.toContain('packages/worker/universal/util.ts')
})
