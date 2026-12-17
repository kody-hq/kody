import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const action = readFileSync(
	new URL('../../.github/actions/npm-ci/action.yml', import.meta.url),
	'utf8',
)

test('installed native modules are scoped to the Linux release while npm downloads can be shared', () => {
	expect(action).toContain('platform="$RUNNER_OS-$ID-$VERSION_ID"')
	expect(action).toContain('echo "platform=$platform" >> "$GITHUB_OUTPUT"')
	expect(action).toContain(
		'node-modules-${{ steps.key.outputs.platform }}-${{ runner.arch }}-',
	)
	expect(action).toContain(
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
