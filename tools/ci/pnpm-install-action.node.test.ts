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
	inputs,
	runs: { steps },
} = parse(
	readFileSync(
		new URL('../../.github/actions/pnpm-install/action.yml', import.meta.url),
		'utf8',
	),
) as {
	inputs: Record<string, { default: string }>
	runs: { steps: Array<Step> }
}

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
	const restores = steps.filter((step) =>
		step.uses?.startsWith('actions/cache/restore@'),
	)
	const saves = steps.filter((step) =>
		step.uses?.startsWith('actions/cache/save@'),
	)
	const install = steps.find((step) =>
		step.run?.includes('pnpm install --frozen-lockfile'),
	)!
	expect(mode?.run).toContain('[ "$CACHE" = true ]')
	expect(mode?.run).toContain('[ "${VALIDATE_NO_CACHE:-false}" != true ]')
	expect(mode?.run).toContain('[ "$RUNNER_OS" != macOS ]')
	expect(store?.run).toContain('pnpm store path --silent')
	expect(store?.run).toContain("arch=$(node -p 'process.arch')")
	expect(store?.if).toBe("steps.mode.outputs.cache == 'true'")
	expect(install.if).toBeUndefined()
	expect(install.run).toContain('pnpm install --frozen-lockfile')
	expect(install.run).toContain('node tools/ci/pnpm-install-with-retry.ts')
	expect(restores).toHaveLength(2)
	expect(saves).toHaveLength(2)
	for (const restore of restores) {
		const outputs = `steps.${restore.id}.outputs`
		const save = saves.find(
			(step) => step.with?.key === `\${{ ${outputs}.cache-primary-key }}`,
		)!
		expect(restore.with?.path).toBe('${{ steps.store.outputs.path }}')
		expect(save.with?.path).toBe(restore.with?.path)
		expect(save.if).toBe(
			`${outputs}.cache-primary-key != '' && ${outputs}.cache-hit != 'true'`,
		)
		expect(steps.indexOf(restore)).toBeLessThan(steps.indexOf(install))
		expect(steps.indexOf(save)).toBeGreaterThan(steps.indexOf(install))
	}
})

test('only validation can fall back to an older pnpm store', () => {
	expect(inputs.production?.default).toBe('false')
	const cache = steps.find((step) => step.id === 'restore')
	expect(cache?.if).toBe(
		"steps.mode.outputs.cache == 'true' && inputs.production != 'true'",
	)
	const prefix = 'pnpm-cache-${{ runner.os }}-${{ steps.store.outputs.arch }}-'
	expect(cache?.with?.key).toBe(prefix + "${{ hashFiles('pnpm-lock.yaml') }}")
	expect(cache?.with?.['restore-keys']?.trim()).toBe(prefix)
	const production = steps.find((step) => step.id === 'restore-production')
	expect(production?.if).toBe(
		"steps.mode.outputs.cache == 'true' && inputs.production == 'true'",
	)
	expect(production?.with?.key).toBe(
		'production-v1-pnpm-${{ runner.os }}-${{ runner.arch }}-' +
			"${{ hashFiles('.nvmrc', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patches/**') }}",
	)
	expect(production?.with?.['restore-keys']).toBeUndefined()
})
