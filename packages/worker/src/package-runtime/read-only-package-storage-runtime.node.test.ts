import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, expect, test } from 'vitest'
import {
	buildPackageRuntimeModulePath,
	createPackageRuntimeModuleSource,
	createRuntimeModuleSource,
} from './runtime-source-modules.ts'
import { createPackageStorageHelperPrelude } from '#worker/storage-runner.ts'
import {
	readInlinedBindingNames,
	readPackageBoundBindings,
} from './rewrite-inlined-local-runtime.ts'

const storageSymbol = Symbol.for('kody.runtimeStorage')
const globalAny = globalThis as unknown as Record<symbol, unknown>
const storage = (globalAny[storageSymbol] ??=
	new AsyncLocalStorage()) as AsyncLocalStorage<Record<string, unknown>>
const roots: Array<string> = []

afterAll(async () => {
	await Promise.all(
		roots.map((root) => rm(root, { recursive: true, force: true })),
	)
})

async function loadFacade(packageId: string, runtime: Record<string, unknown>) {
	const root = await realpath(
		await mkdtemp(path.join(tmpdir(), 'kody-readonly-storage-')),
	)
	roots.push(root)
	const runtimePath = path.join(root, '.__kody_virtual__', 'runtime.js')
	const packagePath = path.join(root, buildPackageRuntimeModulePath(packageId))
	await mkdir(path.dirname(packagePath), { recursive: true })
	await writeFile(runtimePath, createRuntimeModuleSource())
	await writeFile(packagePath, createPackageRuntimeModuleSource(packageId))
	return await storage.run(runtime, async () => ({
		shared: (await import(pathToFileURL(runtimePath).href)) as {
			__kodyRunWithPackageBindings: <T>(
				bindings: Map<string, unknown>,
				callback: () => Promise<T>,
			) => Promise<T>
		},
		module: (await import(pathToFileURL(packagePath).href)) as Record<
			string,
			unknown
		>,
		run: <T>(callback: () => Promise<T>) => storage.run(runtime, callback),
	}))
}

type Handle = Record<string, unknown> & {
	sql: (query: string) => Promise<unknown>
	sqlBatch?: (statements: unknown) => Promise<unknown>
	get: (key: string) => Promise<unknown>
}

test('the bound readOnlyPackageStorage() handle has no writes and marks every call read-only', async () => {
	const { shared, module, run } = await loadFacade('pkg-readonly-app', {})
	const calls: Array<{ method: string; args: unknown }> = []
	const binding = {
		packageStorageCall: async (method: string, args: unknown) => {
			calls.push({ method, args })
			return { value: 'v' }
		},
	}
	const readOnlyPackageStorage = module.readOnlyPackageStorage as () => Handle
	const packageStorage = module.packageStorage as () => Handle
	await run(() =>
		shared.__kodyRunWithPackageBindings(
			new Map([['pkg-readonly-app', binding]]),
			async () => {
				const reader = readOnlyPackageStorage()
				expect(reader.readOnly).toBe(true)
				expect(reader.set).toBeUndefined()
				expect(reader.delete).toBeUndefined()
				expect(reader.clear).toBeUndefined()
				expect(reader.sqlBatch).toBeUndefined()
				await reader.get('k')
				await reader.sql('select 1')
				expect(typeof packageStorage().set).toBe('function')
				await packageStorage().sqlBatch!([{ query: 'select 1' }])
			},
		),
	)
	expect(calls).toEqual([
		{
			method: 'packageStorageGet',
			args: { packageId: 'pkg-readonly-app', key: 'k', readOnly: true },
		},
		{
			method: 'packageStorageSql',
			args: {
				packageId: 'pkg-readonly-app',
				query: 'select 1',
				params: [],
				writable: false,
				readOnly: true,
			},
		},
		{
			method: 'packageStorageSqlBatch',
			args: {
				packageId: 'pkg-readonly-app',
				statements: [{ query: 'select 1' }],
			},
		},
	])
})

test('without a binding the run factory gets the readOnly option', async () => {
	const seen: Array<unknown> = []
	const { module, run } = await loadFacade('pkg-readonly-run', {
		__kodyPackageStorage: (packageId: string, options?: unknown) => {
			seen.push({ packageId, options })
			return { id: 'x' }
		},
	})
	await run(async () => {
		;(module.readOnlyPackageStorage as () => unknown)()
		;(module.packageStorage as () => unknown)()
	})
	expect(seen).toEqual([
		{ packageId: 'pkg-readonly-run', options: { readOnly: true } },
		{ packageId: 'pkg-readonly-run', options: undefined },
	])
})

test('the execute prelude factory builds a read-only handle on request', () => {
	const prelude = createPackageStorageHelperPrelude()
	expect(prelude).toContain('options.readOnly === true')
	expect(prelude).toContain('readOnly: true')
	expect(prelude).toContain('writable: false')
})

test('inlined-runtime repair keeps every spelling of the read-only storage binding', () => {
	for (const options of [
		'{ readOnly: true }',
		'{ readOnly: !0 }',
		'{ readOnly: ! 0 }',
		'{ "readOnly": true }',
		"{ 'readOnly': !0 }",
		'{ readOnly: true, }',
		'{ /* keep */ readOnly: true }',
		'{\n\t// keep\n\treadOnly: !0,\n}',
	]) {
		const preamble = [
			'var packageStorage = __kodyCreatePackageBoundStorage("pkg-1");',
			`var readOnlyPackageStorage = __kodyCreatePackageBoundStorage("pkg-1", ${options});`,
		].join('\n')
		expect(readPackageBoundBindings(preamble), options).toEqual([
			expect.objectContaining({ name: 'packageStorage', packageId: 'pkg-1' }),
			expect.objectContaining({
				name: 'readOnlyPackageStorage',
				packageId: 'pkg-1',
				readOnly: true,
			}),
		])
		expect(readPackageBoundBindings(preamble)[0]).not.toHaveProperty('readOnly')
		expect(readInlinedBindingNames(preamble)).toMatchObject({
			packageStorage: 'packageStorage',
			readOnlyPackageStorage: 'readOnlyPackageStorage',
		})
	}
})

test('inlined-runtime repair keeps storage with unknown options writable', () => {
	const preamble =
		'var store = __kodyCreatePackageBoundStorage("pkg-1", { readOnly: false });'
	expect(readPackageBoundBindings(preamble)[0]).not.toHaveProperty('readOnly')
})
