import { expect, test, vi } from 'vitest'
import { createLocalExecuteRuntimeShimSource } from './local-execute-runtime-support.ts'
import { runtimeModulePath } from './module-graph-paths.ts'

test('local bound package storage proxies a batch once with its signed binding', async () => {
	const shim = createLocalExecuteRuntimeShimSource(runtimeModulePath, {
		packageBindings: { 'pkg-1': 'kpb1.test-binding' },
	})
	const bindingsStart = shim.indexOf('const __kodyPackageBindings')
	const bindingsEnd = shim.indexOf('// Pure placeholder builders')
	const storageStart = shim.indexOf(
		'export function __kodyCreatePackageBoundStorage',
	)
	const storageEnd = shim.indexOf(
		'// Package-bound events.dispatch',
		storageStart,
	)
	const result = [{ rows: [{ n: 1 }] }, { rows: [{ n: 2 }] }]
	const proxy = vi.fn().mockResolvedValue(result)
	const createStorage = new Function(
		'kody',
		`
		${shim.slice(bindingsStart, bindingsEnd)}
		${shim.slice(storageStart, storageEnd).replace(/^export /m, '')}
		return __kodyCreatePackageBoundStorage;
	`,
	)({ packageStorageSqlBatch: proxy }) as (
		packageId: string,
		options?: { readOnly: boolean },
	) => () => { sqlBatch(statements: unknown): Promise<unknown> }
	const statements = [
		{ query: 'select ? as n', params: [1] },
		{ query: 'select ? as n', params: [2] },
	]
	expect(createStorage('pkg-1', { readOnly: true })().sqlBatch).toBeUndefined()
	await expect(createStorage('pkg-1')().sqlBatch(statements)).resolves.toEqual(
		result,
	)
	expect(proxy).toHaveBeenCalledExactlyOnceWith({
		packageId: 'kpb1.test-binding',
		statements,
	})
})

test("local bound packageContext reads its own package's app location", () => {
	const shim = createLocalExecuteRuntimeShimSource(runtimeModulePath, {
		packageApps: {
			'pkg-app': {
				hostedUrl: 'https://doom--kody.kody.run/',
				appBasePath: '',
			},
			'pkg-plain': { hostedUrl: null, appBasePath: null },
		},
	})
	const bindingsStart = shim.indexOf('const __kodyPackageBindings')
	const bindingsEnd = shim.indexOf('// Pure placeholder builders')
	const contextStart = shim.indexOf(
		'export function __kodyCreatePackageBoundPackageContext',
	)
	const contextEnd = shim.indexOf(
		'export function __kodyCreatePackageBoundSecrets',
		contextStart,
	)
	expect(bindingsStart).toBeGreaterThan(-1)
	expect(contextStart).toBeGreaterThan(-1)
	const createBound = (runContext: unknown) =>
		new Function(
			'packageContext',
			`${shim.slice(bindingsStart, bindingsEnd)}
${shim.slice(contextStart, contextEnd).replace(/^export /m, '')}
return __kodyCreatePackageBoundPackageContext;`,
		)(runContext) as (packageId: string) => Record<string, unknown>

	expect({ ...createBound({})('pkg-app') }).toEqual({
		packageId: 'pkg-app',
		hostedUrl: 'https://doom--kody.kody.run/',
		appBasePath: '',
	})
	expect({ ...createBound({})('pkg-plain') }).toEqual({
		packageId: 'pkg-plain',
		hostedUrl: null,
		appBasePath: null,
	})
	expect({ ...createBound({})('pkg-other') }).toEqual({
		packageId: 'pkg-other',
	})
	const run = { packageId: 'pkg-app', kodyId: 'doom' }
	expect({ ...createBound(run)('pkg-app') }).toEqual(run)
})
