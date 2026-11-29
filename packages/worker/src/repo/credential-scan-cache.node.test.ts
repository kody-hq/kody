import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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
		read: () => Effect.sync(() => structuredClone(entries)),
		write: (next: CredentialScanCacheEntries) =>
			Effect.sync(() => {
				entries = structuredClone(next)
				writes += 1
			}),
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
			modules: (requests: ReadonlyArray<CredentialTreeChunkRequest>) =>
				Effect.gen(function* () {
					const answers = []
					for (const request of requests) {
						walked.push(...request.visit.map((module) => module.path))
						answers.push(
							yield* scanCredentialTreeChunkModules({ ...files }, request),
						)
					}
					return answers
				}),
		},
	})
	const result = await runEdge(buildCredentialPatternCheck(files, { scanner }))
	await runEdge(scanner.save())
	return { result, walked }
}

test('a cached scan reports what an uncached scan reports and walks nothing twice', async () => {
	const files = packageTree()
	const store = memoryStore()

	const first = await check(files, store)
	expect(first.result).toEqual(
		await runEdge(buildCredentialPatternCheck(files)),
	)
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
			modules: () => Effect.fail(new Error('isolate died')),
		},
	})
	await expect(
		runEdge(buildCredentialPatternCheck(changed, { scanner })),
	).rejects.toThrow('isolate died')
	await runEdge(scanner.save())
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
	const plan = await runEdge(planCredentialTreeScan({ ...changed }, 1))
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
			plan: () => Effect.succeed(plan),
			modules: (requests: ReadonlyArray<CredentialTreeChunkRequest>) =>
				Effect.gen(function* () {
					calls += 1
					if (calls > 1) return yield* Effect.fail(new Error('isolate died'))
					return yield* Effect.forEach(
						requests,
						(request) =>
							scanCredentialTreeChunkModules({ ...changed }, request),
						{ concurrency: 'unbounded' },
					)
				}),
		},
	})
	await runEdge(scanner.chunks(changedBatches[0]!))
	await expect(runEdge(scanner.chunks(changedBatches[1]!))).rejects.toThrow(
		'isolate died',
	)
	await runEdge(scanner.save())

	// The retry walks only the batch that failed: not the unchanged module,
	// and not the module the failed check had already scanned.
	const retry = await check(changed, store)
	expect([...new Set(retry.walked)]).toEqual(
		changedBatches[1]![0]!.visit.map((module) => module.path),
	)
	expect(retry.result).toEqual(
		await runEdge(buildCredentialPatternCheck(changed)),
	)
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
	expect(result).toEqual(await runEdge(buildCredentialPatternCheck(changed)))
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
	expect(result).toEqual(await runEdge(buildCredentialPatternCheck(renamed)))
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
	expect(afterReach.result).toEqual(
		await runEdge(buildCredentialPatternCheck(reached)),
	)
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
 * The sources whose behavior a cached module result depends on. A change to
 * any of them can change what a walk finds, so it must come with a new
 * `credentialScanCacheVersion`: record the new fingerprint next to it here.
 */
function scannerSourceFingerprint() {
	const workerSource = join(import.meta.dirname, '..')
	const credentialsDirectory = join(workerSource, 'credentials')
	const paths = [
		...readdirSync(credentialsDirectory)
			.filter((name) => name.endsWith('.ts') && !name.includes('.test.'))
			.map((name) => join(credentialsDirectory, name)),
		join(
			workerSource,
			'package-codemods/codemods/0010-detect-legacy-credential-patterns.ts',
		),
		join(
			workerSource,
			'package-codemods/codemods/0013-infer-credential-names.ts',
		),
		join(workerSource, 'repo/credential-pattern-check.ts'),
		join(workerSource, 'module-source.ts'),
	].sort()
	const hash = createHash('sha256')
	for (const path of paths) hash.update(readFileSync(path))
	return hash.digest('hex').slice(0, 16)
}

test('the cache version is raised whenever the scanner sources change', () => {
	expect({
		version: credentialScanCacheVersion,
		fingerprint: scannerSourceFingerprint(),
	}).toEqual({ version: 6, fingerprint: 'fa6bf3a62c5f231d' })
})
