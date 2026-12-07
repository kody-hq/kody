import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
				await writeProductionState(initial, 'current')
				await writeProductionState(initial, 'stale', { sleep: async () => console.log('unexpected retry') })`,
			],
			{ cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
		)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain('[rejected]')
		expect(result.stderr.match(/\[rejected\]/g)).toHaveLength(1)
		expect(result.stdout).not.toContain('unexpected retry')
		expect(result.stderr).toContain(
			'Could not update production reconcile state (git push).',
		)
		expect(git('--git-dir', remote, 'show', `${ref}:state`)).toBe('current')
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
})

test('a push that stored the ref but reported a non-retryable error succeeds', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'reconcile-stored-'))
	try {
		const remote = join(cwd, 'remote.git')
		const ref = 'refs/heads/deploy-state/reconcile-origin'
		const git = (...args: Array<string>) =>
			execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
		git('init', '--quiet')
		git('init', '--bare', '--quiet', remote)
		git('remote', 'add', 'origin', remote)
		const result = spawnSync(
			process.execPath,
			[
				'--input-type=module',
				'--eval',
				`import { spawnSync } from 'node:child_process'
				import { readProductionState, writeProductionState } from ${JSON.stringify(new URL('./reconcile-inputs.ts', import.meta.url).href)}
				const commit = await writeProductionState(readProductionState('origin'), 'stored state', {
					sleep: async () => console.log('unexpected retry'),
					runPush(args) {
						spawnSync('git', args, { encoding: 'utf8' })
						return { status: 1, stdout: '', stderr: 'fatal: the remote end hung up unexpectedly\\n' }
					},
				})
				console.log('commit: ' + commit)`,
			],
			{ cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
		)
		expect({ status: result.status, stderr: result.stderr }).toMatchObject({
			status: 0,
		})
		expect(result.stdout).not.toContain('unexpected retry')
		expect(result.stdout).toContain(
			'origin already has the new reconcile state',
		)
		expect(git('--git-dir', remote, 'rev-parse', ref)).toBe(
			/^commit: (\w+)$/m.exec(result.stdout)?.[1],
		)
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
})

test.each(['not applied', 'applied', 'exhausted'] as const)(
	'transient reconcile push with first update %s preserves the exact commit and ref',
	async (outcome) => {
		const cwd = await mkdtemp(join(tmpdir(), 'reconcile-retry-'))
		try {
			const remote = join(cwd, 'remote.git')
			const ref = 'refs/heads/deploy-state/reconcile-origin'
			const git = (...args: Array<string>) =>
				execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
			git('init', '--quiet')
			git('init', '--bare', '--quiet', remote)
			git('remote', 'add', 'origin', remote)

			const result = spawnSync(
				process.execPath,
				[
					'--input-type=module',
					'--eval',
					`import { spawnSync } from 'node:child_process'
					import { readProductionState, writeProductionState } from ${JSON.stringify(new URL('./reconcile-inputs.ts', import.meta.url).href)}
					const outcome = ${JSON.stringify(outcome)}
					let attempts = 0
					await writeProductionState(readProductionState('origin'), 'new state', {
						sleep: async (ms) => console.log('sleep: ' + ms),
						runPush(args) {
							console.log('git:', args.join(' '))
							const attempt = ++attempts
							if (outcome === 'applied' || (outcome !== 'exhausted' && attempt > 1)) {
								const actual = spawnSync('git', args, { encoding: 'utf8' })
								if (actual.status !== 0 || attempt > 1) return actual
							}
							return {
								status: 1,
								stdout: 'push stdout ' + attempt + '\\n',
								stderr: 'remote: Internal Server Error\\nerror: failed to push some refs\\n',
							}
						},
					})`,
				],
				{ cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
			)
			const pushes = result.stdout.match(/^git:.*$/gm) ?? []
			expect(pushes).toHaveLength(outcome === 'exhausted' ? 3 : 2)
			expect(new Set(pushes).size).toBe(1)
			expect(pushes[0]).toMatch(
				/^git: push origin [a-f0-9]{40}:refs\/heads\/deploy-state\/reconcile-origin$/,
			)
			expect(result.stderr).toContain('remote: Internal Server Error')
			expect(result.stdout).toContain('push stdout 1')
			if (outcome === 'exhausted') {
				expect(result.status).toBe(1)
				expect(result.stdout.match(/^sleep:.*$/gm)).toEqual([
					'sleep: 1000',
					'sleep: 2000',
				])
				expect(result.stdout).toContain('push stdout 3')
				expect(
					result.stderr.match(/remote: Internal Server Error/g),
				).toHaveLength(3)
				expect(
					result.stderr.match(/error: failed to push some refs/g),
				).toHaveLength(3)
				expect(result.stderr).toContain(
					'Could not update production reconcile state (git push).',
				)
				expect(git('--git-dir', remote, 'for-each-ref', ref)).toBe('')
			} else {
				expect(result.status).toBe(0)
				expect(result.stdout.match(/^sleep:.*$/gm)).toEqual(['sleep: 1000'])
				expect(git('--git-dir', remote, 'show', `${ref}:state`)).toBe(
					'new state',
				)
				if (outcome === 'applied')
					expect(result.stderr).toContain('Everything up-to-date')
			}
		} finally {
			await rm(cwd, { recursive: true, force: true })
		}
	},
)

test.each([
	{
		ref: 'refs/heads/deploy-state/reconcile-origin',
		module: './reconcile-inputs.ts',
		entryPoint:
			'await api.writeProductionState(api.readProductionState("origin"), "state", { sleep: async () => console.log("unexpected retry") })',
	},
	{
		ref: 'refs/heads/deploy-state/merge-freeze',
		module: './production-merge-freeze.ts',
		entryPoint: 'api.freezeProductionMerges()',
	},
])(
	'state pushes to $ref report hook failures and respect CI Husky opt-out',
	async ({ ref, module, entryPoint }) => {
		const cwd = await mkdtemp(join(tmpdir(), 'deploy-state-hook-'))
		try {
			const remote = join(cwd, 'remote.git')
			const git = (...args: Array<string>) =>
				execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
			git('init', '--quiet')
			git('init', '--bare', '--quiet', remote)
			git('remote', 'add', 'origin', remote)
			git(
				'-c',
				'user.name=Test',
				'-c',
				'user.email=test@example.test',
				'commit',
				'--allow-empty',
				'--quiet',
				'-m',
				'initial',
			)

			const handlers = join(cwd, '.husky', '_')
			await mkdir(handlers, { recursive: true })
			await copyFile(
				new URL('./husky', import.meta.resolve('husky')),
				join(handlers, 'h'),
			)
			await writeFile(join(handlers, 'pre-push'), '. "$(dirname "$0")/h"\n')
			await writeFile(
				join(cwd, '.husky', 'pre-push'),
				'echo "hook stdout: intentional rejection"\necho "hook stderr: intentional rejection" >&2\nexit 1\n',
			)
			await writeFile(
				join(cwd, '.git', 'hooks', 'pre-push'),
				'#!/bin/sh\nexec sh .husky/_/pre-push "$@"\n',
				{ mode: 0o755 },
			)
			const invoke = (husky: string) =>
				spawnSync(
					process.execPath,
					[
						'--input-type=module',
						'--eval',
						`import * as api from ${JSON.stringify(new URL(module, import.meta.url).href)}
					${entryPoint}`,
					],
					{ cwd, encoding: 'utf8', env: { ...process.env, HUSKY: husky } },
				)

			const failure = invoke('1')
			expect(failure.status).toBe(1)
			expect(failure.stdout).toContain('hook stdout: intentional rejection')
			expect(failure.stderr).toContain('hook stderr: intentional rejection')
			expect(
				failure.stderr.match(/hook stderr: intentional rejection/g),
			).toHaveLength(1)
			expect(failure.stdout).not.toContain('unexpected retry')
			expect(failure.stderr).toContain('failed to push some refs')
			expect(git('--git-dir', remote, 'for-each-ref', ref)).toBe('')

			const success = invoke('0')
			expect(success.status).toBe(0)
			expect(success.stdout + success.stderr).not.toContain(
				'intentional rejection',
			)
			expect(git('--git-dir', remote, 'rev-parse', ref)).toMatch(
				/^[a-f0-9]{40}$/,
			)
		} finally {
			await rm(cwd, { recursive: true, force: true })
		}
	},
)
