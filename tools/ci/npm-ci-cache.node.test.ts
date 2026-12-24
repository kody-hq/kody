import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'

const action = readFileSync(
	new URL('../../.github/actions/npm-ci/action.yml', import.meta.url),
	'utf8',
)

type Step = {
	id?: string
	uses?: string
	with?: Record<string, string>
	env?: Record<string, string>
}
const {
	runs: { steps },
} = parse(action) as { runs: { steps: Array<Step> } }
const modules = steps.find((step) => step.id === 'restore')?.with
const downloads = steps.find((step) =>
	step.uses?.startsWith('actions/cache@'),
)?.with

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

test('installed native modules are scoped to the Linux release while npm downloads can be shared', () => {
	expect(action).toContain('platform="$RUNNER_OS-$ID-$VERSION_ID"')
	expect(action).toContain('echo "platform=$platform" >> "$GITHUB_OUTPUT"')
	expect(modules?.key).toContain(
		'node-modules-${{ steps.key.outputs.platform }}-${{ runner.arch }}-',
	)
	expect(downloads?.key).toContain(
		'node-cache-${{ runner.os }}-${{ steps.key.outputs.arch }}-npm-',
	)
})

test('an exact Linux cache restore must pass provenance and installed-tree checks before skipping npm ci', () => {
	const [restoreStep] = action
		.split('    - name: 📥 Verify restored node_modules')[1]!
		.split('    - name: 📥 npm ci')
	expect(restoreStep).toContain("if: steps.restore.outputs.cache-hit == 'true'")
	expect(restoreStep).toMatch(
		/if \[ "\$RUNNER_OS" = Linux \]; then[\s\S]*cmp -s node_modules\/\.kody-npm-ci-key[\s\S]*workspace-links\.mjs link &&[\s\S]*git diff --quiet -- package-lock\.json &&[\s\S]*node tools\/check-installed-lockfile\.ts &&[\s\S]*exit 0[\s\S]*elif [\s\S]*npm install --offline[\s\S]*\$NPM_CI/,
	)
	const [savePreparation] = action
		.split('    - name: 🔗 Prepare workspace links for cache')[1]!
		.split('    - name: 💾 Save node_modules')
	expect(savePreparation).toContain(
		'CACHE_KEY: ${{ steps.restore.outputs.cache-primary-key }}',
	)
	expect(savePreparation).toMatch(
		/node tools\/check-installed-lockfile\.ts\s+printf '%s\\n' "\$CACHE_KEY" > node_modules\/\.kody-npm-ci-key/,
	)
})

test.each([
	['preview', 'deploy'],
	['preview', 'cleanup'],
	['preview-sweep', 'sweep'],
	['preview-pr-cleanup', 'cleanup'],
	['preview-rehearsal', 'rehearsal'],
	['validate', 'e2e_report'],
])(
	'%s job %s restores the npm download cache only on an installed-tree miss',
	(file, job) => {
		const workflow = readFileSync(
			new URL(`../../.github/workflows/${file}.yml`, import.meta.url),
			'utf8',
		)
		const [steps] = workflow.split(`\n  ${job}:\n`)[1]!.split(/\n {2}\w+:\n/)

		expect(steps).toMatch(
			/- name: 🟢 Setup Node\n[^]*?package-manager-cache: false\n\n {6}- name: 📥 Install Dependencies\n {8}uses: \.\/\.github\/actions\/npm-ci\n {8}with:\n {10}cache-node-modules: 'true'\n {10}npm-cache: 'true'/,
		)
	},
)

test('production and validation never restore the same installed tree or npm download namespace', () => {
	const workflow = readFileSync(
		new URL('../../.github/workflows/deploy.yml', import.meta.url),
		'utf8',
	)
	expect(workflow).not.toContain('cache: npm')
	const { jobs } = parse(workflow) as {
		jobs: Record<string, { steps?: Array<Step> }>
	}
	const installs = Object.values(jobs)
		.flatMap((job) => job.steps ?? [])
		.filter((step) => step.uses === './.github/actions/npm-ci')
	expect(installs).toHaveLength(6)
	for (const step of installs)
		expect(step.with).toEqual({
			production: 'true',
			'cache-node-modules':
				"${{ vars.PRODUCTION_INSTALL_CACHE != 'off' && 'true' || 'false' }}",
			'npm-cache': 'true',
			retry: 'true',
		})
	expect(steps.find((step) => step.id === 'key')?.env?.INSTALL_SCOPE).toBe(
		"${{ inputs.production == 'true' && 'production-v1' || 'validate-v2' }}",
	)
	for (const key of [modules?.key, downloads?.key, downloads?.['restore-keys']])
		expect(key).toMatch(
			/^\$\{\{ steps\.key\.outputs\.scope \}\}-node-(?:cache|modules)-/,
		)
	expect(modules?.key).toContain("'tools/restore-stale-patches.ts'")
	expect(
		readFileSync('.github/workflows/merge-conflicts.yml', 'utf8'),
	).toContain('package-manager-cache: false')
})
