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
	expect(setup?.run).toContain(
		'echo "PNPM_HOME=$(node -p \'require("node:path").join(require("node:os").homedir(), "setup-pnpm", "node_modules", ".bin")\')" >> "$GITHUB_ENV"',
	)
	expect(
		steps.some((step) => step.uses?.startsWith('pnpm/action-setup@')),
	).toBe(false)
})

test('CI gates only the store cache and always installs the frozen lockfile', () => {
	const mode = steps.find((step) => step.id === 'mode')
	const store = steps.find((step) => step.id === 'store')
	const cache = steps.find((step) =>
		step.uses?.startsWith('actions/cache/restore@'),
	)
	const install = steps.find((step) =>
		step.run?.includes('pnpm install --frozen-lockfile'),
	)
	const save = steps.at(-1)
	expect(mode?.run).toContain('[ "${VALIDATE_NO_CACHE:-false}" != true ]')
	expect(store?.run).toContain('pnpm store path --silent')
	expect(store?.run).toContain("arch=$(node -p 'process.arch')")
	expect(store?.if).toBe("steps.mode.outputs.cache == 'true'")
	expect(cache?.if).toBe(store?.if)
	expect(cache?.id).toBe('restore')
	expect(cache?.with?.path).toBe('${{ steps.store.outputs.path }}')
	expect(cache?.with?.key).toContain("hashFiles('pnpm-lock.yaml')")
	const prefix = 'pnpm-cache-${{ runner.os }}-${{ steps.store.outputs.arch }}-'
	expect(cache?.with?.key).toBe(prefix + "${{ hashFiles('pnpm-lock.yaml') }}")
	expect(cache?.with?.['restore-keys']?.trim()).toBe(prefix)
	expect(install?.if).toBeUndefined()
	expect(install?.run).toContain('pnpm install --frozen-lockfile')
	expect(install?.run).toContain('node tools/ci/pnpm-install-with-retry.ts')
	expect(steps.findIndex((step) => step === install)).toBeGreaterThan(
		steps.findIndex((step) => step === cache),
	)
	expect(save?.uses).toMatch(/^actions\/cache\/save@/)
	expect(save?.if).toBe(
		"steps.mode.outputs.cache == 'true' && steps.restore.outputs.cache-hit != 'true'",
	)
	expect(save?.with?.path).toBe(cache?.with?.path)
	expect(save?.with?.key).toBe('${{ steps.restore.outputs.cache-primary-key }}')
})
