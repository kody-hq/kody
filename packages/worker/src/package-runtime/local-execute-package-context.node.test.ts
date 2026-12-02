import { expect, test } from 'vitest'
import { createLocalExecuteRuntimeShimSource } from './local-execute-runtime-support.ts'
import { runtimeModulePath } from './module-graph-paths.ts'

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
