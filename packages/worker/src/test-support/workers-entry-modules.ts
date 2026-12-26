import { env } from 'cloudflare:workers'

/**
 * Answers the module runner's fetches for the Worker entry from the single
 * response built by `tools/workers-entry-modules.ts`. It only replaces the
 * transport: nothing is evaluated here, and Vitest applies `vi.mock` before it
 * asks for a module.
 */
type FetchModule = (id: string, ...rest: Array<unknown>) => Promise<unknown>

const { TEST_ENTRY_MODULES } = env as Env & { TEST_ENTRY_MODULES: Fetcher }
const response = await TEST_ENTRY_MODULES.fetch('http://entry-modules/')
const modules = new Map(
	Object.entries((await response.json()) as Record<string, object>),
)

const state = (
	globalThis as unknown as {
		__vitest_worker__: { rpc: { fetch: FetchModule } }
	}
).__vitest_worker__
const { rpc } = state

const fetchModule: FetchModule = async (id, ...rest) => {
	const module = modules.get(id)
	// The runner keeps and writes to each result, so never hand out the same one.
	return module ? { ...module } : rpc.fetch(id, ...rest)
}

state.rpc = new Proxy(rpc, {
	get: (target, key) =>
		key === 'fetch' ? fetchModule : Reflect.get(target, key),
})
