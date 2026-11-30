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

test('publish checks fail an automation pinned to a context whose handler is not a package export', async () => {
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

	expect(result.ok).toBe(false)
	expect(result.results).toHaveLength(1)
	const [manifest] = result.results
	expect(manifest?.kind).toBe('manifest')
	expect(manifest?.ok).toBe(false)
	expect(manifest?.message.split('\n')).toEqual([
		'kody.jobs.errands asks for an execution context, but its handler is not a package export, so a context cannot import it and every run would fail. Export the handler from the package, or remove its execution setting.',
		'kody.subscriptions["user.deleted"] asks for an execution context, but its handler is not a package export, so a context cannot import it and every run would fail. Export the handler from the package, or remove its execution setting.',
	])
})
