import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { npmWorkspaceInvocation } from './publish-cli.ts'

const repoRoot = resolve(import.meta.dirname, '..')

test('npm release commands run in the named pnpm workspace package', () => {
	expect(
		npmWorkspaceInvocation([
			'publish',
			'-w',
			'@kodycodes/cli',
			'--tag',
			'next',
		]),
	).toEqual({
		args: ['publish', '--tag', 'next'],
		cwd: resolve(repoRoot, 'packages/cli'),
	})
	expect(
		npmWorkspaceInvocation(['run', 'build', '-w', '@kodycodes/dev-runtime']),
	).toEqual({
		args: ['run', 'build'],
		cwd: resolve(repoRoot, 'packages/dev-runtime'),
	})
})

test('registry-only npm commands run outside the repo root so devEngines pnpm does not reject them', () => {
	const invocation = npmWorkspaceInvocation([
		'dist-tag',
		'add',
		'x@1.0.0',
		'latest',
	])
	expect(invocation).toEqual({
		args: ['dist-tag', 'add', 'x@1.0.0', 'latest'],
		cwd: tmpdir(),
	})

	for (const cwd of [
		invocation.cwd,
		npmWorkspaceInvocation(['publish', '-w', '@kodycodes/cli']).cwd,
		npmWorkspaceInvocation(['publish', '-w', '@kodycodes/dev-runtime']).cwd,
	]) {
		const result = spawnSync('npm', ['prefix'], {
			cwd,
			encoding: 'utf8',
			shell: process.platform === 'win32',
		})
		expect(result.error).toBeUndefined()
		expect(result.status, result.stderr).toBe(0)
		expect(result.stderr).not.toContain('EBADDEVENGINES')
	}
})

test('an unknown workspace name fails before npm runs', () => {
	expect(() =>
		npmWorkspaceInvocation(['publish', '-w', '@kodycodes/missing']),
	).toThrow('No workspace package named @kodycodes/missing.')
})
