import { resolve } from 'node:path'
import {
	fetchModule,
	type DevEnvironment,
	type FetchResult,
	type Plugin,
	type ViteDevServer,
} from 'vite'
import { workerMainRelativePath } from './test-module-map-worker-main.ts'

/**
 * Every workers-unit file loads the real Worker entry into a fresh isolate. The
 * module runner fetches its ~2,500 modules one round trip at a time, which was
 * most of the pool's ~10s cold load. This sends the transformed modules in one
 * response; `workers-entry-modules.ts` in `test-support` answers the runner's
 * fetches from it. Modules still evaluate one by one, only when imported, so
 * identity, mocks and the test module map are unchanged.
 *
 * The response is built from current source once per run and never stored.
 */

const scriptModule = /\.(?:[cm]?[jt]sx?|json)$/
const sourceMapMarker = '//# sourceMappingSource=vite-generated'

/** The runner reads this inline map for stack traces. Dependencies go without. */
function withSourceMap(
	environment: DevEnvironment,
	result: Extract<FetchResult, { code: string }>,
) {
	const map = environment.moduleGraph.getModuleById(result.id)?.transformResult
		?.map
	if (
		!map ||
		!('version' in map) ||
		result.id.includes('/node_modules/') ||
		result.code.includes(sourceMapMarker)
	) {
		return result
	}
	const encoded = Buffer.from(JSON.stringify(map)).toString('base64')
	return {
		...result,
		code: `${result.code.trimEnd()}\n${sourceMapMarker}\n//# ${'sourceMappingURL'}=data:application/json;base64,${encoded}\n`,
	}
}

/** Transformed modules the entry statically reaches, keyed by request URL. */
async function collectEntryModules(environment: DevEnvironment) {
	const modules: Record<string, FetchResult> = {}
	const seen = new Set<string>()
	async function visit(url: string, importer?: string): Promise<void> {
		// The pool resolves built-ins and Wrangler module rules (text, Wasm) itself.
		if (seen.has(url) || !url.startsWith('/') || !scriptModule.test(url)) return
		seen.add(url)
		const result = await fetchModule(environment, url, importer, {
			inlineSourceMap: false,
		}).catch(() => null)
		// Left out, so the runner requests it itself and reports the real error.
		if (!result || !('code' in result)) return
		modules[url] = withSourceMap(environment, result)
		const deps =
			environment.moduleGraph.getModuleById(result.id)?.transformResult?.deps ??
			[]
		await Promise.all(deps.map((dep) => visit(dep, result.id)))
	}
	await visit(`/${workerMainRelativePath}`)
	return modules
}

export function workersEntryModules(rootDir: string) {
	let server: ViteDevServer | undefined
	let body: Promise<string> | undefined
	return {
		plugin: {
			name: 'kody-workers-entry-modules',
			configureServer(viteServer) {
				server = viteServer
			},
		} satisfies Plugin,
		serviceBindings: {
			TEST_ENTRY_MODULES: async () => {
				// Watch mode edits modules after this would have been built.
				if (!server || server.config.server.watch !== null) {
					return new Response('{}')
				}
				body ??= collectEntryModules(server.environments.ssr).then((modules) =>
					JSON.stringify(modules),
				)
				return new Response(await body)
			},
		},
		setupFile: resolve(
			rootDir,
			'packages/worker/src/test-support/workers-entry-modules.ts',
		),
	}
}
