import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

test('queue freeze lookup fails closed and uses the ref written by CI freeze', () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-merge-freeze-'))
	const remote = join(root, 'remote.git')
	const entry = fileURLToPath(
		new URL('./production-merge-freeze.ts', import.meta.url),
	)
	const git = (...args: Array<string>) =>
		execFileSync('git', args, { cwd: root, stdio: 'pipe' })
	const operation = (name: string) =>
		spawnSync(process.execPath, [entry, name], {
			cwd: root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_ACTIONS: 'true',
				GITHUB_REF: 'refs/heads/main',
			},
		})
	try {
		git('init', '-q')
		git('init', '--bare', '-q', remote)
		git('remote', 'add', 'origin', remote)
		git(
			'-c',
			'user.name=CI',
			'-c',
			'user.email=ci@example.test',
			'commit',
			'--allow-empty',
			'-m',
			'test freeze',
		)
		expect(operation('check').status).toBe(0)
		expect(operation('set')).toMatchObject({
			status: 0,
			stdout: 'Set the repository merge freeze flag.\n',
		})
		expect(
			git(
				'ls-remote',
				'origin',
				'refs/heads/deploy-state/merge-freeze',
			).toString(),
		).toContain('deploy-state/merge-freeze')
		expect(operation('check')).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('Production merges are frozen'),
		})
		git('push', 'origin', ':refs/heads/deploy-state/merge-freeze')
		expect(operation('check').status).toBe(0)
		const transferRef = 'refs/heads/deploy-state/storage-runner-transfer'
		expect(operation('check-storage-runner-transfer').status).toBe(0)
		git('push', 'origin', `HEAD:${transferRef}`)
		expect(operation('check-storage-runner-transfer')).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('locked for a StorageRunner transfer'),
		})
		expect(operation('check').status).toBe(0)
		git('push', 'origin', `:${transferRef}`)
		expect(operation('check-storage-runner-transfer').status).toBe(0)
		git('remote', 'set-url', 'origin', join(root, 'missing.git'))
		expect(operation('check')).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('Could not read production state ref'),
		})
		expect(operation('check-storage-runner-transfer')).toMatchObject({
			status: 1,
			stderr: expect.stringContaining(transferRef),
		})
	} finally {
		rmSync(root, { force: true, recursive: true })
	}
})
