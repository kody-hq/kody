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

test('npm commands without a workspace run at the repo root', () => {
	expect(
		npmWorkspaceInvocation(['dist-tag', 'add', 'x@1.0.0', 'latest']),
	).toEqual({ args: ['dist-tag', 'add', 'x@1.0.0', 'latest'], cwd: repoRoot })
})

test('an unknown workspace name fails before npm runs', () => {
	expect(() =>
		npmWorkspaceInvocation(['publish', '-w', '@kodycodes/missing']),
	).toThrow('No workspace package named @kodycodes/missing.')
})
