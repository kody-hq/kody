import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'

type Step = { uses?: string; with?: Record<string, string> }
type Job = { 'runs-on': string; steps: Array<Step> }

const read = (file: string) =>
	parse(readFileSync(new URL(`../../.github/${file}`, import.meta.url), 'utf8'))
const warm = read('workflows/warm-browser-caches.yml') as {
	on: { push: { branches: Array<string>; paths: Array<string> } }
	jobs: { warm: Job }
}

test.each(['e2e-d1-state', 'setup-validate'])(
	'main warms the browser caches whenever a file in the %s key changes',
	(action) => {
		const { steps } = (
			read(`actions/${action}/action.yml`) as { runs: { steps: Array<Step> } }
		).runs
		const keys = steps.map((step) => step.with?.key ?? '').join('\n')
		const hashed = [...keys.matchAll(/hashFiles\(([^)]*)\)/g)].flatMap(
			([, files]) =>
				[...files!.matchAll(/'([^']+)'/g)].map((match) => match[1]),
		)

		expect(hashed).toContain('pnpm-lock.yaml')
		expect(warm.on.push.branches).toEqual(['main'])
		expect(warm.on.push.paths).toEqual(
			expect.arrayContaining([...hashed, `.github/actions/${action}/**`]),
		)
	},
)

test('the warm job builds its caches the way the E2E job restores them', () => {
	const { e2e } = (read('workflows/validate.yml') as { jobs: { e2e: Job } })
		.jobs
	// The runner OS and the actions decide the keys. E2E passes `no_cache` for
	// manual runs only.
	const setup = (job: Job) =>
		job.steps
			.filter((step) => step.uses?.startsWith('./.github/actions/'))
			.map(({ uses, with: { no_cache: _, ...inputs } = {} }) => ({
				uses,
				inputs,
			}))

	expect(setup(warm.jobs.warm)).toHaveLength(2)
	expect(setup(warm.jobs.warm)).toEqual(setup(e2e))
	expect(warm.jobs.warm['runs-on']).toBe(e2e['runs-on'])
})
