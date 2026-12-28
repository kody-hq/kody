import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'

type Step = {
	uses?: string
	with?: Record<string, string>
}

test('the tested tree and its deployment use the Node patch selected by the agent', () => {
	expect(readFileSync('.nvmrc', 'utf8').trim()).toMatch(/^26\.\d+\.\d+$/)
	for (const file of [
		'workflows/deploy.yml',
		'workflows/validate.yml',
		'actions/setup-validate/action.yml',
	]) {
		const workflow = parse(readFileSync('.github/' + file, 'utf8'))
		const steps: Array<Step> =
			workflow.runs?.steps ??
			Object.values<{ steps?: Array<Step> }>(workflow.jobs).flatMap(
				(job) => job.steps ?? [],
			)
		const setup = steps.filter((step) =>
			step.uses?.startsWith('actions/setup-node@'),
		)
		expect(setup.length).toBeGreaterThan(0)
		for (const step of setup) {
			expect(step.with?.['node-version-file']).toBe('.nvmrc')
			expect(step.with?.['node-version']).toBeUndefined()
		}
	}
})

test('every Deploy install selects the production store and respects its off switch', () => {
	const { jobs } = parse(
		readFileSync('.github/workflows/deploy.yml', 'utf8'),
	) as {
		jobs: Record<string, { steps?: Array<Step> }>
	}
	const installs = Object.values(jobs)
		.flatMap((job) => job.steps ?? [])
		.filter((step) => step.uses === './.github/actions/pnpm-install')
	expect(installs).toHaveLength(6)
	for (const step of installs)
		expect(step.with).toEqual({
			production: 'true',
			cache:
				"${{ vars.PRODUCTION_INSTALL_CACHE != 'off' && 'true' || 'false' }}",
			retry: 'true',
		})
})
