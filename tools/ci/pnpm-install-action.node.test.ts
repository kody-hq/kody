import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'

type Step = {
	id?: string
	if?: string
	uses?: string
	shell?: string
	run?: string
	'working-directory'?: string
	with?: Record<string, string>
}

const {
	runs: { steps },
} = parse(
	readFileSync(
		new URL('../../.github/actions/pnpm-install/action.yml', import.meta.url),
		'utf8',
	),
) as { runs: { steps: Array<Step> } }

test('CI provisions Corepack outside the workspace and resolves pnpm from the workspace', () => {
	const setup = steps.find((step) => step.run?.includes('corepack@'))
	expect(setup).toMatchObject({
		shell: 'bash',
		'working-directory': '${{ runner.temp }}',
	})
	expect(setup?.if).toBeUndefined()
	expect(setup?.run).toContain(
		'cd "$GITHUB_WORKSPACE" && "$bin_dir/pnpm" --version',
	)
	expect(setup?.run).toContain('>> "$GITHUB_PATH"')
	expect(
		steps.some((step) => step.uses?.startsWith('pnpm/action-setup@')),
	).toBe(false)
})

test('CI gates only the store cache and always installs the frozen lockfile', () => {
	const mode = steps.find((step) => step.id === 'mode')
	const store = steps.find((step) => step.id === 'store')
	const cache = steps.find((step) => step.uses?.startsWith('actions/cache@'))
	const install = steps.at(-1)
	expect(mode?.run).toContain('[ "${VALIDATE_NO_CACHE:-false}" != true ]')
	expect(store?.run).toContain('pnpm store path --silent')
	expect(store?.if).toBe("steps.mode.outputs.cache == 'true'")
	expect(cache?.if).toBe(store?.if)
	expect(cache?.with?.path).toBe('${{ steps.store.outputs.path }}')
	expect(cache?.with?.key).toContain("hashFiles('pnpm-lock.yaml')")
	expect(install?.if).toBeUndefined()
	expect(install?.run).toContain('pnpm install --frozen-lockfile')
	expect(install?.run).toContain('node tools/ci/pnpm-install-with-retry.ts')
})
