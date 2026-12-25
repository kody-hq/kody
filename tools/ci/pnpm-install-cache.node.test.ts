import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'

const action = readFileSync(
	new URL('../../.github/actions/pnpm-install/action.yml', import.meta.url),
	'utf8',
)

type Step = {
	id?: string
	run?: string
	if?: string
	uses?: string
	with?: Record<string, string>
	env?: Record<string, string>
}
const {
	runs: { steps },
} = parse(action) as { runs: { steps: Array<Step> } }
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

test('production restores only its own pnpm store and always installs the frozen lockfile', () => {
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
	const setup = steps.find((step) =>
		step.uses?.startsWith('pnpm/action-setup@'),
	)
	expect(setup?.with?.cache).toBe(
		"${{ inputs.production != 'true' && steps.mode.outputs.cache == 'true' }}",
	)
	const store = steps.find((step) => step.id === 'store')
	const cache = steps.find((step) => step.uses?.startsWith('actions/cache@'))
	expect(store?.run).toContain('pnpm store path')
	expect(cache?.if).toBe(
		"inputs.production == 'true' && steps.mode.outputs.cache == 'true'",
	)
	expect(store?.if).toBe(cache?.if)
	expect(cache?.with?.path).toBe('${{ steps.store.outputs.path }}')
	expect(cache?.with?.key).toMatch(
		/^production-v1-pnpm-.*pnpm-lock\.yaml.*pnpm-workspace\.yaml/,
	)
	expect(cache?.with?.['restore-keys']).toBeUndefined()
	const install = steps.at(-1)!
	expect(install.if).toBeUndefined()
	expect(install.run).toContain('pnpm install --frozen-lockfile')
	expect(install.run).toContain('node tools/ci/pnpm-install-with-retry.ts')
})
