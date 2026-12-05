import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const action = readFileSync(
	new URL('../../.github/actions/npm-ci/action.yml', import.meta.url),
	'utf8',
)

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
