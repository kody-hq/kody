import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * Every node unit test. `vitest.config.ts` lists the two projects itself, so
 * this file only serves `vitest run --config vitest.node.config.ts <file>`:
 * the caller need not know which pool the file runs in.
 */
export default defineConfig({
	test: {
		projects: [
			'./vitest.node-forks.config.ts',
			'./vitest.node-threads.config.ts',
		].map((path) => fileURLToPath(new URL(path, import.meta.url))),
	},
})
