import { expect, test } from 'vitest'
import { shouldOmitLocalExecutePreparedModule } from './local-execute-package-graph.ts'
import type {
	buildUnsignedLocalExecutePackageGraph,
	LocalExecutePackageGraph,
} from './local-execute-package-graph.ts'
import { moduleGraphMockModule as mockModule } from '#worker/test-support/module-graph.ts'
import { createLocalExecuteRuntimeShimSource } from './local-execute-runtime-support.ts'
import { runtimeModulePath } from './module-graph-paths.ts'

test('local execute picks prepared modules by role and serves a module that has none', () => {
	const artifactModule =
		'.__kody_packages__/pkg/.__published_bundle__/advance/dist/advance.js'
	expect(
		shouldOmitLocalExecutePreparedModule(artifactModule, 'published-artifact'),
	).toBe(false)
	expect(
		shouldOmitLocalExecutePreparedModule(
			'some/new/layout/advance.js',
			'published-artifact',
		),
	).toBe(false)
	expect(
		shouldOmitLocalExecutePreparedModule(
			'some/new/layout/advance.js',
			undefined,
		),
	).toBe(false)
	for (const role of [
		'root-config',
		'root-dependency',
		'root-source',
		'import-proxy',
		'package-source',
		'public-runtime',
	] as const) {
		expect(shouldOmitLocalExecutePreparedModule('some/module.js', role)).toBe(
			true,
		)
	}
})

test('local secretHeaders.basic parses opaque {{secret:…}} refs like cloud', () => {
	const shim = createLocalExecuteRuntimeShimSource(runtimeModulePath)
	const start = shim.indexOf('const __kodyParseSecretNameOrPlaceholder')
	const end = shim.indexOf('// Client-credentials grants need host-side')
	expect(start).toBeGreaterThan(-1)
	expect(end).toBeGreaterThan(start)
	const helpersSource = shim
		.slice(start, end)
		.replace('export const secretHeaders', 'const secretHeaders')
	const secretHeaders = new Function(
		`${helpersSource}; return secretHeaders;`,
	)()
	expect(
		secretHeaders.basic({
			usernameSecret: '{{secret:paypalClientId|scope=user}}',
			passwordSecret: '{{secret:paypalClientSecret|scope=user}}',
		}),
	).toBe(
		'{{secret-basic:username=paypalClientId,password=paypalClientSecret|scope=user}}',
	)
	expect(
		secretHeaders.basic({
			usernameSecret: 'paypalClientId',
			passwordSecret: 'paypalClientSecret',
			scope: 'user',
		}),
	).toBe(
		'{{secret-basic:username=paypalClientId,password=paypalClientSecret|scope=user}}',
	)
})

test('local shim binding table ignores inherited and non-string keys', () => {
	const shim = createLocalExecuteRuntimeShimSource(runtimeModulePath, {
		packageBindings: { 'pkg-a': 'kpb1.a.sig', __proto__: 'kpb1.bad' } as Record<
			string,
			string
		>,
	})
	const start = shim.indexOf('const __kodyPackageBindings')
	const end = shim.indexOf('// Pure placeholder builders')
	const lookup = new Function(
		`${shim.slice(start, end)}
return __kodyPackageBinding;`,
	)() as (packageId: unknown) => string | null
	expect(lookup('pkg-a')).toBe('kpb1.a.sig')
	expect(lookup('toString')).toBeNull()
	expect(lookup('__proto__')).toBeNull()
	expect(lookup({ toString: () => 'pkg-a' })).toBeNull()
})

type BuildInput = Parameters<
	typeof buildUnsignedLocalExecutePackageGraph
>[0] & {
	actorUserId: string | null
}

export function registerGatewayFetchShimTest(
	buildLocalExecutePackageGraph: (
		input: BuildInput,
	) => Promise<LocalExecutePackageGraph>,
	graphInput: Omit<BuildInput, 'code'>,
) {
	test('buildLocalExecutePackageGraph always embeds the gateway-fetch shim without kody:@ imports', async () => {
		const graph = await buildLocalExecutePackageGraph({
			...graphInput,
			code: `export default async function main() {
  return fetch('https://api.example.com/v1', {
    headers: { authorization: 'Bearer {{secret:cloudflarePagesApiToken}}' },
  })
}`,
		})
		expect(graph.imports).toEqual([])
		expect(graph.warnings).toEqual([])
		expect(mockModule.getSavedPackageByName).not.toHaveBeenCalled()
		expect(graph.modules).toHaveLength(1)
		const runtimeShim = graph.modules[0]
		expect(runtimeShim?.name).toBe(runtimeModulePath)
		expect(runtimeShim?.esModule).toContain('__kodyGatewayFetch')
		expect(runtimeShim?.esModule).toContain('kody.gatewayFetch')
		expect(runtimeShim?.esModule).toContain('kody.localExecuteFetchPatched')
		expect(runtimeShim?.esModule).toMatch(/globalThis\.fetch\s*=/)
	})
}
