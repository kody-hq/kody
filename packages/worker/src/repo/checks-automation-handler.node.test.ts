import { expect, test } from 'vitest'
import { runRepoChecks } from './checks.ts'

function workspace(files: Record<string, string>) {
	return {
		async readFile(path: string) {
			return files[path] ?? null
		},
		async glob() {
			return Object.keys(files).map((path) => ({ path, type: 'file' }))
		},
	}
}

function packageJson(kody: Record<string, unknown>) {
	return JSON.stringify({
		name: '@kody/context-jobs',
		exports: { '.': './src/index.ts', './exported': './src/exported.ts' },
		kody: { id: 'context-jobs', description: 'Context jobs', ...kody },
	})
}

const everyHour = { type: 'interval', every: '1h' }

test('publish checks allow an automation pinned to a context whose handler is not a package export', async () => {
	const result = await runRepoChecks({
		workspace: workspace({
			'package.json': packageJson({
				jobs: {
					errands: {
						entry: './src/errands.ts',
						schedule: everyHour,
						execution: { context: 'laptop' },
					},
					exported: {
						entry: './src/exported.ts',
						schedule: everyHour,
						execution: { context: 'laptop' },
					},
					cloud: {
						entry: './src/cloud.ts',
						schedule: everyHour,
						execution: { context: 'cloud' },
					},
				},
				subscriptions: {
					'user.deleted': {
						handler: './src/on-user-deleted.ts',
						execution: { chain: ['laptop', 'cloud'] },
					},
				},
			}),
		}),
		manifestPath: 'package.json',
		sourceRoot: '/',
	})

	const manifest = result.results.find((entry) => entry.kind === 'manifest')
	expect(manifest?.ok).toBe(true)
})
