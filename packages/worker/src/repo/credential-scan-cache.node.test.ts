import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { expect, test } from 'vitest'
import {
	buildCredentialPatternCheck,
	type CredentialTreeChunkRequest,
	planCredentialTreeScan,
	scanCredentialTreeChunkModules,
} from './credential-pattern-check.ts'
import {
	cachedCredentialTreeScanner,
	type CredentialScanCacheEntries,
	credentialScanCacheVersion,
} from './credential-scan-cache.ts'

function packageTree(overrides: Record<string, string> = {}) {
	return {
		'package.json': JSON.stringify({
			name: '@example/cached',
			exports: { '.': './src/index.ts' },
			kody: {
				id: 'cached',
				description: 'Credential scan cache test.',
				credentials: {
					API_TOKEN: { description: 'API token.' },
					BILLING: { description: 'Billing API key.' },
				},
			},
		}),
		'src/names.ts': "export const tokenName = 'API_TOKEN'\n",
		'src/billing.ts':
			"import { credential } from 'kody:runtime'\nexport const billing = () => credential('BILLING')\n",
		'src/index.ts': [
			"import { tokenName } from './names.ts'",
			"export { billing } from './billing.ts'",
			'export default async function main() {',
			'\treturn await fetch(`https://api.example.com/items?key={{secret:${tokenName}}}`)',
			'}',
		].join('\n'),
		...overrides,
	}
}

function memoryStore() {
	let entries: CredentialScanCacheEntries = {}
	let writes = 0
	return {
		read: async () => structuredClone(entries),
		write: async (next: CredentialScanCacheEntries) => {
			entries = structuredClone(next)
			writes += 1
		},
		writes: () => writes,
		size: () => Object.keys(entries).length,
	}
}

async function check(
	files: Record<string, string>,
	store: ReturnType<typeof memoryStore>,
) {
	const walked: Array<string> = []
	const scanner = cachedCredentialTreeScanner({
		sourceFiles: files,
		store,
		scanner: {
			// Like the isolates, the plan and each walk read their own copy.
			plan: () => planCredentialTreeScan({ ...files }, 1),
			async modules(requests: ReadonlyArray<CredentialTreeChunkRequest>) {
				const answers = []
				for (const request of requests) {
					walked.push(...request.visit.map((module) => module.path))
					answers.push(
						await scanCredentialTreeChunkModules({ ...files }, request),
					)
				}
				return answers
			},
		},
	})
	const result = await buildCredentialPatternCheck(files, { scanner })
	await scanner.save()
	return { result, walked }
}

test('a cached scan reports what an uncached scan reports and walks nothing twice', async () => {
	const files = packageTree()
	const store = memoryStore()

	const first = await check(files, store)
	expect(first.result).toEqual(await buildCredentialPatternCheck(files))
	expect(first.result.stampKeys).toEqual(['API_TOKEN', 'BILLING'])
	expect(first.walked.sort()).toEqual([
		'src/billing.ts',
		'src/index.ts',
		'src/names.ts',
	])

	const second = await check(files, store)
	expect(second.walked).toEqual([])
	expect(second.result).toEqual(first.result)
	// Written again, so a package that keeps publishing never ages out.
	expect(store.writes()).toBe(2)
})

test('a check whose scan fails keeps the stored results for the retry', async () => {
	const files = packageTree()
	const store = memoryStore()
	await check(files, store)
	const stored = store.size()

	const changed = packageTree({
		'src/billing.ts':
			"import { credential } from 'kody:runtime'\nexport const billing = () => credential('API_TOKEN')\n",
	})
	const scanner = cachedCredentialTreeScanner({
		sourceFiles: changed,
		store,
		scanner: {
			plan: () => planCredentialTreeScan({ ...changed }, 1),
			modules: async () => {
				throw new Error('isolate died')
			},
		},
	})
	await expect(
		buildCredentialPatternCheck(changed, { scanner }),
	).rejects.toThrow('isolate died')
	await scanner.save()
	expect(store.size()).toBe(stored)

	// The retry walks only the module that changed.
	const retry = await check(changed, store)
	expect([...new Set(retry.walked)]).toEqual(['src/billing.ts'])
})

test('a check that fails on a later batch keeps both the stored results and the ones it scanned', async () => {
	const store = memoryStore()
	await check(packageTree(), store)

	// Two modules change; names.ts keeps its stored result.
	const changed = packageTree({
		'src/billing.ts':
			"import { credential } from 'kody:runtime'\nexport const billing = () => credential('API_TOKEN')\n",
		'src/index.ts': `${packageTree()['src/index.ts']}\nexport const extra = 1\n`,
	})
	const plan = await planCredentialTreeScan({ ...changed }, 1)
	if ('sizeLimitMessage' in plan) throw new Error(plan.sizeLimitMessage)
	const batches = plan.stamp.chunks.map((visit) => [
		{
			view: 'stamp' as const,
			modulePaths: plan.stamp.modulePaths,
			serverPaths: plan.stamp.serverPaths,
			visit,
			fetchBodies: true,
		},
	])
	const changedBatches = batches.filter(([request]) =>
		request!.visit.some((module) => module.path !== 'src/names.ts'),
	)
	expect(changedBatches.length).toBe(2)
	let calls = 0
	const scanner = cachedCredentialTreeScanner({
		sourceFiles: changed,
		store,
		scanner: {
			plan: async () => plan,
			async modules(requests: ReadonlyArray<CredentialTreeChunkRequest>) {
				calls += 1
				if (calls > 1) throw new Error('isolate died')
				return await Promise.all(
					requests.map((request) =>
						scanCredentialTreeChunkModules({ ...changed }, request),
					),
				)
			},
		},
	})
	await scanner.chunks(changedBatches[0]!)
	await expect(scanner.chunks(changedBatches[1]!)).rejects.toThrow(
		'isolate died',
	)
	await scanner.save()

	// The retry walks only the batch that failed: not the unchanged module,
	// and not the module the failed check had already scanned.
	const retry = await check(changed, store)
	expect([...new Set(retry.walked)]).toEqual(
		changedBatches[1]![0]!.visit.map((module) => module.path),
	)
	expect(retry.result).toEqual(await buildCredentialPatternCheck(changed))
})

test('a changed module is walked again and its old result is dropped', async () => {
	const store = memoryStore()
	await check(packageTree(), store)
	const kept = store.size()

	const changed = packageTree({
		'src/billing.ts':
			"import { credential } from 'kody:runtime'\nexport const billing = (key: string) => credential(key)\n",
	})
	const { result, walked } = await check(changed, store)

	expect(walked).toEqual(['src/billing.ts'])
	expect(result).toEqual(await buildCredentialPatternCheck(changed))
	expect(result.ok).toBe(false)
	expect(result.message).toContain('src/billing.ts')
	expect(store.size()).toBe(kept)
})

test('a constant that changes in one module rescans the module that reads it', async () => {
	const store = memoryStore()
	await check(packageTree(), store)

	const renamed = packageTree({
		'src/names.ts': "export const tokenName = 'BILLING'\n",
	})
	const { result, walked } = await check(renamed, store)

	expect(walked.sort()).toEqual(['src/index.ts', 'src/names.ts'])
	expect(result).toEqual(await buildCredentialPatternCheck(renamed))
})

test('a module that becomes server reachable, a new module, and a changed package.json each rescan', async () => {
	const store = memoryStore()
	const withLoose = packageTree({
		'src/loose.ts': 'export const run = (code: string) => eval(code)\n',
	})
	await check(withLoose, store)

	const reached = {
		...withLoose,
		'src/index.ts': `import './loose.ts'\n${withLoose['src/index.ts']}`,
	}
	const afterReach = await check(reached, store)
	expect(afterReach.walked).toContain('src/loose.ts')
	expect(afterReach.result).toEqual(await buildCredentialPatternCheck(reached))
	expect(afterReach.result.ok).toBe(false)

	const added = { ...reached, 'src/extra.ts': 'export const extra = 1\n' }
	expect((await check(added, store)).walked).toContain('src/billing.ts')

	const redeclared = {
		...added,
		'package.json': added['package.json'].replace(
			'Billing API key.',
			'Billing key.',
		),
	}
	expect((await check(redeclared, store)).walked).toContain('src/billing.ts')
})

/**
 * Collect the scanner source files reachable from `repo/credential-pattern-check.ts`
 * within the scanner modules (`credentials/`, `package-codemods/`, `module-source.ts`,
 * and `repo/credential-pattern-check.ts`). Deriving from the import graph keeps
 * unrelated files in `src/credentials/` from forcing a cache version bump while
 * still catching any new scanner helper imported by the walk.
 */
function scannerSourcePaths() {
	const workerSource = resolve(import.meta.dirname, '..')
	const seen = new Set<string>()
	const inScannerScope = (absPath: string) => {
		const rel = relative(workerSource, absPath).replaceAll('\\', '/')
		return (
			rel.startsWith('credentials/') ||
			rel.startsWith('package-codemods/') ||
			rel === 'repo/credential-pattern-check.ts' ||
			rel === 'package-runtime/import-specifiers.ts' ||
			rel === 'module-source.ts'
		)
	}
	const resolveSpec = (fromFile: string, specifier: string) => {
		let candidate: string | null = null
		if (specifier.startsWith('#worker/')) {
			candidate = join(workerSource, specifier.slice('#worker/'.length))
		} else if (specifier.startsWith('.')) {
			candidate = resolve(dirname(fromFile), specifier)
		}
		if (!candidate) return null
		for (const path of [candidate, `${candidate}.ts`]) {
			if (existsSync(path) && statSync(path).isFile() && inScannerScope(path)) {
				return path
			}
		}
		return null
	}
	const importSpecRe =
		/\b(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
	const walk = (filePath: string) => {
		if (seen.has(filePath)) return
		seen.add(filePath)
		const source = readFileSync(filePath, 'utf8')
		for (const match of source.matchAll(importSpecRe)) {
			const next = resolveSpec(filePath, match[1]!)
			if (next) walk(next)
		}
	}
	walk(join(workerSource, 'repo/credential-pattern-check.ts'))
	walk(join(workerSource, 'module-source.ts'))
	walk(join(workerSource, 'compact-javascript-module.ts'))
	walk(join(workerSource, 'module-source-parser-module.ts'))
	return [...seen].sort()
}

/**
 * The sources whose behavior a cached module result depends on. A change to
 * any of them can change what a walk finds, so it must come with a new
 * `credentialScanCacheVersion`: record the new fingerprint next to it here.
 */
function scannerSourceFingerprint() {
	const hash = createHash('sha256')
	for (const path of scannerSourcePaths()) hash.update(readFileSync(path))
	return hash.digest('hex').slice(0, 16)
}

test('the fingerprint covers scanner dependencies and excludes unrelated credential files', () => {
	const workerSource = resolve(import.meta.dirname, '..')
	const relPaths = scannerSourcePaths().map((path) =>
		relative(workerSource, path).replaceAll('\\', '/'),
	)
	expect(relPaths).toContain('credentials/module-placeholder-scan.ts')
	expect(relPaths).toContain('credentials/credential-stamp.ts')
	expect(relPaths).toContain('credentials/credential-inventory-scan.ts')
	expect(relPaths).toContain('repo/credential-pattern-check.ts')
	expect(relPaths).toContain('module-source.ts')
	expect(relPaths).toContain('compact-javascript-module.ts')
	expect(relPaths).toContain('module-source-parser-module.ts')
	expect(relPaths).toContain(
		'package-codemods/codemods/0010-detect-legacy-credential-patterns.ts',
	)
	expect(relPaths).toContain(
		'package-codemods/codemods/0013-infer-credential-names.ts',
	)
	expect(relPaths).not.toContain('credentials/allowed-packages-grant.ts')
})

test('the cache version is raised whenever the scanner sources change', () => {
	expect({
		version: credentialScanCacheVersion,
		fingerprint: scannerSourceFingerprint(),
	}).toEqual({ version: 21, fingerprint: '15e525ec7029ae6e' })
})
