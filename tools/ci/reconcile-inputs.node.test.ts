import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import {
	openState,
	resourceInputHash,
	sealState,
	secretInputHash,
} from './reconcile-inputs.ts'

test('resource inputs are lane-specific and change with the desired environment', async () => {
	vi.stubEnv('DEPLOY_STATE_SECRET', 'ab'.repeat(32))
	try {
		const env = { APP_BASE_URL: 'https://example.test' }
		const hash = await resourceInputHash('origin', env)
		expect(
			await resourceInputHash('origin', {
				...env,
				CLOUDFLARE_API_TOKEN: 'ignored',
			}),
		).toBe(hash)
		expect(
			await resourceInputHash('origin', { APP_BASE_URL: 'https://other.test' }),
		).not.toBe(hash)
		expect(await resourceInputHash('jobs', env)).not.toBe(hash)
	} finally {
		vi.unstubAllEnvs()
	}
})

test('secret fingerprints detect rotation and state never stores raw payloads', () => {
	const key = Buffer.alloc(32, 1)
	const desired = 'synthetic-secret-value'
	const hash = secretInputHash(key, 'account', 'worker', desired)
	expect(secretInputHash(key, 'account', 'worker', desired)).toBe(hash)
	expect(secretInputHash(key, 'account', 'worker', 'rotated')).not.toBe(hash)
	expect(hash).not.toContain(desired)
	const sealed = sealState(key, 'worker', desired)
	expect(sealed).not.toContain(desired)
	expect(openState(key, 'worker', sealed)).toBe(desired)
	expect(() => openState(key, 'other-worker', sealed)).toThrow(/authenticate/i)
})

test('a rejected reconcile-state push reports Git stderr and preserves the remote ref', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'reconcile-state-'))
	try {
		const remote = join(cwd, 'remote.git')
		const ref = 'refs/heads/deploy-state/reconcile-origin'
		const git = (...args: Array<string>) =>
			execFileSync('git', args, { cwd, encoding: 'utf8' })
		git('init', '--quiet')
		git('init', '--bare', '--quiet', remote)
		git('remote', 'add', 'origin', remote)

		const result = spawnSync(
			process.execPath,
			[
				'--input-type=module',
				'--eval',
				`import { readProductionState, writeProductionState } from ${JSON.stringify(new URL('./reconcile-inputs.ts', import.meta.url).href)}
				const initial = readProductionState('origin')
				writeProductionState(initial, 'current')
				writeProductionState(initial, 'stale')`,
			],
			{ cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
		)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain('[rejected]')
		expect(result.stderr).toContain(
			'Could not update production reconcile state (git push).',
		)
		expect(git('--git-dir', remote, 'show', `${ref}:state`)).toBe('current')
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
})
