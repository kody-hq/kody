import { expect, test, vi } from 'vitest'
import { packageRunRealtimeToolName } from '@kody-internal/shared/package-realtime-runtime-source.ts'
import {
	createLocalExecutePackageRuntimeModuleSource,
	createLocalExecuteRuntimeShimSource,
} from './local-execute-runtime-support.ts'
import { runtimeModulePath } from './module-graph-paths.ts'

test('a local dependency workflow forwards its own package as the export target', async () => {
	const shim = createLocalExecuteRuntimeShimSource(runtimeModulePath)
	const creator = shim.match(
		/^export (function __kodyCreatePackageBoundWorkflows\(packageId\) \{[\s\S]*?^\})/m,
	)?.[1]
	expect(creator).toBeDefined()
	const create = vi.fn().mockResolvedValue({ id: 'workflow-1' })
	const bindWorkflows = new Function(
		'workflows',
		`${creator}\nreturn __kodyCreatePackageBoundWorkflows;`,
	)({ create }) as (id: string) => { create(input: unknown): Promise<unknown> }
	await expect(
		bindWorkflows('pkg-dependency').create({ exportName: './wakes/tick' }),
	).resolves.toEqual({ id: 'workflow-1' })
	expect(create).toHaveBeenCalledExactlyOnceWith({
		exportName: './wakes/tick',
		packageId: 'pkg-dependency',
	})
})

test('the local package realtime facade forwards its own signed binding', async () => {
	for (const packageId of ['pkg-entry', 'pkg-dependency']) {
		expect(createLocalExecutePackageRuntimeModuleSource(packageId)).toContain(
			`realtime: __kodyCreatePackageBoundRealtime("${packageId}")(),`,
		)
	}
	const shim = createLocalExecuteRuntimeShimSource(runtimeModulePath, {
		packageBindings: {
			'pkg-entry': 'kpb1.entry',
			'pkg-dependency': 'kpb1.dependency',
		},
	})
	const proxy = vi.fn().mockResolvedValue({ deliveredCount: 1 })
	const { createRealtime, unbound } = new Function(
		'kody',
		`${shim.slice(shim.indexOf('const __kodyPackageBindings'), shim.indexOf('// Pure placeholder builders'))}
${shim.slice(shim.indexOf('const __kodyUnavailableRealtime'), shim.indexOf('const __kodyLocalRuntimeDefault')).replace(/^export /m, '')}
return { createRealtime: __kodyCreatePackageBoundRealtime, unbound: __kodyUnavailableRealtime };`,
	)({ [packageRunRealtimeToolName]: proxy }) as {
		createRealtime: (
			packageId: string,
		) => () => { broadcast(input: { data: unknown }): Promise<unknown> }
		unbound: { broadcast(input: { data: unknown }): Promise<unknown> }
	}
	const data = { type: 'changed' }
	await expect(
		createRealtime('pkg-entry')().broadcast({ data }),
	).resolves.toEqual({
		deliveredCount: 1,
	})
	await createRealtime('pkg-dependency')().broadcast({ data })
	expect(proxy.mock.calls).toEqual([
		[
			{ operation: 'broadcast', data, topic: undefined, facet: undefined },
			'kpb1.entry',
		],
		[
			{ operation: 'broadcast', data, topic: undefined, facet: undefined },
			'kpb1.dependency',
		],
	])
	await expect(unbound.broadcast({ data })).rejects.toThrow(
		/verified package app context/,
	)
	expect(proxy).toHaveBeenCalledTimes(2)
})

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
