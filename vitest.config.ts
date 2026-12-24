import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { UnitTestShardSequencer } from './tools/unit-test-shard-sequencer.ts'
import { ignoreVitestTeardownRpcError } from './tools/vitest-teardown-rpc.ts'
import { markdownAsText } from './tools/vite-markdown-as-text.ts'
import { suppressThirdPartySourcemapWarnings } from './tools/vite-suppress-sourcemap-warnings.ts'

export default defineConfig({
	// The workers pool resolves modules through this root-level Vite server, so
	// the broken-third-party-sourcemap warning filter has to apply here too
	// (see tools/vite-suppress-sourcemap-warnings.ts).
	plugins: [suppressThirdPartySourcemapWarnings(), markdownAsText()],
	test: {
		...(process.env.KODY_UNIT_TEST_SHARD_SLOTS
			? { sequence: { sequencer: UnitTestShardSequencer } }
			: {}),
		onUnhandledError: ignoreVitestTeardownRpcError,
		// Absolute, so a run started from a package directory still finds them.
		projects: [
			'./vitest.node-forks.config.ts',
			'./vitest.node-threads.config.ts',
			'./vitest.workers.config.ts',
			'./vitest.workers-runtime.config.ts',
			'./vitest.mcp-e2e.config.ts',
		].map((path) => fileURLToPath(new URL(path, import.meta.url))),
	},
})
