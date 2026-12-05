import { afterEach, expect, test, vi } from 'vitest'
import { buildPublishTargets } from '#worker/publish-offload/builder-entry.ts'
import { createPublishBuildPlan } from '#worker/publish-offload/build-plan.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'

afterEach(() => {
	vi.restoreAllMocks()
})

function packageFiles(
	dependencies: Record<string, string>,
	importName: string,
) {
	const manifest = JSON.stringify({
		name: '@kody/npm-install-probe',
		version: '0.0.0',
		type: 'module',
		exports: { '.': './src/index.ts' },
		dependencies,
		kody: { id: 'npm-install-probe', description: 'npm install probe' },
	})
	const source = `import { encode } from '${importName}'
export default function run(): number {
	const data = new Uint8Array(4 * 4 * 3)
	return new Uint8Array(encode({ width: 4, height: 4, data, channels: 3 })).length
}`
	return { manifest, source }
}

async function build(dependencies: Record<string, string>, importName: string) {
	silenceIncidentalRuntimeWarnings()
	const { manifest, source } = packageFiles(dependencies, importName)
	const plan = await createPublishBuildPlan({
		manifestPath: 'package.json',
		bytes: new TextEncoder().encode(manifest),
	})
	return await buildPublishTargets({
		files: [
			{ path: 'package.json', base64: btoa(manifest) },
			{ path: 'src/index.ts', base64: btoa(source) },
		],
		plan,
		rootPackageId: '00000000-0000-4000-8000-000000000000',
		userId: 'user-npm-install-probe',
		baseUrl: 'https://kody.codes',
	})
}

function isRegistryRequest(input: RequestInfo | URL) {
	const url = input instanceof Request ? input.url : String(input)
	return url.startsWith('https://registry.npmjs.org/')
}

test(
	'publish build bundles fast-png and its transitive npm dependencies',
	{ timeout: 120_000 },
	async () => {
		const built = await build({ 'fast-png': '8.0.0' }, 'fast-png')
		expect(built.targets.length).toBeGreaterThan(0)
	},
)

test(
	'publish build retries a transient npm registry failure',
	{ timeout: 120_000 },
	async () => {
		const realFetch = globalThis.fetch
		let failed = false
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			if (!failed && isRegistryRequest(input)) {
				failed = true
				throw new Error('connection reset')
			}
			return await realFetch(input, init)
		})
		const built = await build({ 'fast-png': '8.0.0' }, 'fast-png')
		expect(failed).toBe(true)
		expect(built.targets.length).toBeGreaterThan(0)
	},
)

test(
	'publish build names the npm registry failure instead of unresolved imports',
	{ timeout: 120_000 },
	async () => {
		const realFetch = globalThis.fetch
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			if (isRegistryRequest(input)) throw new Error('connection reset')
			return await realFetch(input, init)
		})
		const error = await build({ 'fast-png': '8.0.0' }, 'fast-png').catch(
			(e: unknown) => e,
		)
		expect(error).toBeInstanceOf(Error)
		expect(isUserCodeError(error)).toBe(false)
		expect((error as Error).message).toContain(
			'could not install its npm dependencies from the npm registry',
		)
		expect((error as Error).message).toContain(
			'Failed to install fast-png: connection reset',
		)
		expect((error as Error).message).not.toContain(
			'unresolved bare package imports',
		)
	},
)

test(
	'publish build reports an unknown npm version as a caller error',
	{ timeout: 120_000 },
	async () => {
		const error = await build({ 'fast-png': '999.0.0' }, 'fast-png').catch(
			(e: unknown) => e,
		)
		expect(isUserCodeError(error)).toBe(true)
		expect((error as Error).message).toContain(
			'Could not resolve version for fast-png@999.0.0',
		)
		expect((error as Error).message).toContain('package.json#dependencies')
	},
)
