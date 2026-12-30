import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	grantPath,
	issueCacheGrants,
	type CacheGrantRequest,
} from '../../packages/nx-cache/grants.ts'
import {
	nxRemoteCacheServerEnv,
	nxRemoteCacheTokenEnv,
} from '../nx-remote-cache-probe.ts'
import { startAgentCache } from './agent-cache.ts'
import {
	agentEnvironment,
	assertCurrent,
	checkoutMerge,
	currentInputs,
	preparationTask,
	trustedOrigin,
} from './prepare.ts'
import { readTaskEvidence } from './task-evidence.ts'
import { readTests } from './test-evidence.ts'

test('projection uses the current base as first parent and leaves the checkout alone', () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'prepare-fixture-'))
	const repo = tmp.path
	const git = (...args: Array<string>) =>
		execFileSync(
			'git',
			[
				'-c',
				'user.name=Test',
				'-c',
				'user.email=test@localhost',
				'-c',
				'commit.gpgsign=false',
				'-c',
				'core.hooksPath=/dev/null',
				...args,
			],
			{ cwd: repo, encoding: 'utf8', env: agentEnvironment(process.env) },
		).trim()
	function commit(name: string) {
		writeFileSync(join(repo, name), name)
		git('add', name)
		git('commit', '-qm', name)
	}
	git('init', '-qb', 'main')
	commit('root')
	git('branch', 'change')
	commit('base')
	git('update-ref', 'refs/remotes/origin/main', 'HEAD')
	git('checkout', '-q', 'change')
	commit('feature')
	const inputs = currentInputs(repo)
	using folder = mkdtempDisposableSync(join(tmpdir(), 'projected-'))
	const cwd = join(folder.path, 'test')
	const projection = checkoutMerge(repo, cwd, inputs)
	expect(git('-C', cwd, 'rev-parse', 'HEAD^1')).toBe(inputs.base)
	expect(git('-C', cwd, 'rev-parse', 'HEAD^2')).toBe(inputs.head)
	expect(git('-C', cwd, 'ls-files').split('\n')).toEqual([
		'base',
		'feature',
		'root',
	])
	expect(git('-C', cwd, 'rev-parse', 'HEAD^{tree}')).toBe(projection.tree)
	expect(currentInputs(repo)).toEqual(inputs)
	git('update-ref', 'refs/remotes/origin/main', 'HEAD')
	expect(() => assertCurrent(repo, inputs)).toThrow('moved')
	writeFileSync(join(repo, 'feature'), 'dirty')
	expect(() => currentInputs(repo)).toThrow('clean')
})

test('only fixed pnpm tasks can run, without the writer or an inherited server', () => {
	const env = agentEnvironment({
		[nxRemoteCacheServerEnv]: 'https://other.invalid',
		[nxRemoteCacheTokenEnv]: 'private',
		NODE_OPTIONS: '--require=bad',
		GITHUB_TOKEN: 'token',
		KODY_API_TOKEN: 'agent',
		PLAYWRIGHT_BASE_URL: 'https://example.org',
		PATH: '/bin',
	})
	expect(Object.values(env)).not.toContain('private')
	expect(env.NODE_OPTIONS).toBeUndefined()
	expect(env.GITHUB_TOKEN).toBeUndefined()
	expect(env.KODY_API_TOKEN).toBeUndefined()
	expect(env[nxRemoteCacheServerEnv]).toBeUndefined()
	expect(env.PLAYWRIGHT_BASE_URL).toBeUndefined()
	expect(preparationTask('node', '2/2', env).env.NODE_TEST_SHARD).toBe('2/2')
	expect(() => preparationTask('deploy', '1/2', env)).toThrow(
		'Choose typecheck',
	)
	expect(() => preparationTask('workers', undefined, env)).toThrow(
		'Choose typecheck',
	)
	const proxy = 'https://git-manager.devin.ai/proxy/github.com/kody-hq/kody'
	expect(trustedOrigin(proxy)).toBe(true)
	expect(trustedOrigin(proxy + '.git')).toBe(true)
	expect(trustedOrigin(proxy.replace('kody-hq', 'fork'))).toBe(false)
	expect(trustedOrigin(proxy.replace('.ai/', '.ai.example.org/'))).toBe(false)
	expect(trustedOrigin(proxy + '/other')).toBe(false)
	expect(trustedOrigin('https://github.com/kody-hq/kody.git')).toBe(true)
	expect(trustedOrigin('git@github.com:kody-hq/kody.git')).toBe(true)
	expect(trustedOrigin('https://github.com/fork/kody')).toBe(false)
	expect(trustedOrigin('https://github.com.evil.test/kody-hq/kody.git')).toBe(
		false,
	)
})

const pass = {
	taskId: 'worker:test-node',
	hash: '1234',
	cacheStatus: 'cache-miss' as const,
	startTime: new Date(1000).toISOString(),
	endTime: new Date(1500).toISOString(),
	status: 0,
}

test('earlier, duplicate, malformed or unrelated Nx summaries cannot authorize an upload', () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'cache-evidence-'))
	function record(tasks: Array<unknown>) {
		writeFileSync(
			join(tmp.path, 'run.json'),
			JSON.stringify({ run: { startTime: pass.startTime }, tasks }),
		)
	}
	const task = { ...pass, target: 'test-node' }
	record([task])
	expect(readTaskEvidence(tmp.path, 1000, 'test-node')).toEqual([pass])
	expect(readTaskEvidence(tmp.path, 1001, 'test-node')).toEqual([])
	expect(readTaskEvidence(tmp.path, 1000, 'test-workers')).toEqual([])
	for (const tasks of [
		[task, task],
		[{ ...task, hash: '../1234' }],
		[{ ...task, taskId: 'bad' }],
		[{ ...task, status: '0' }],
	]) {
		record(tasks)
		expect(readTaskEvidence(tmp.path, 1000, 'test-node')).toEqual([])
	}
})

test('a browser restart survives the second reporter and a failed-only rerun supplies no shard evidence', async () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'browser-retry-'))
	// Exercise the real crash wrapper and reporter in isolated processes.
	const script = `
		import Reporter from './tools/e2e-shard-reporter.ts'
		process.chdir(process.env.RESULT_DIR)
		const subset = process.argv.includes('--last-failed')
		if (!subset && !process.env.KODY_BROWSER_SUITE_RETRY) {
			console.error('E2eWebServerDeadError')
			process.exit(1)
		}
		if (!subset && process.env.NX_SKIP_NX_CACHE !== 'true') process.exit(2)
		const reporter = new Reporter()
		const tests = ['one','two'].map(id => ({id, title: id, location: {file: 'test.ts'}}))
		await reporter.preprocess({
			config: { rootDir: '.', shard: {current: 1, total: 1} },
			suite: { allTests: () => tests }, testRun: { skipSharding() {} },
		})
		for (const test of subset ? tests.slice(0,1) : tests)
			reporter.onTestEnd(test, { status: 'passed', retry: 0, duration: 1 })
		if ((await reporter.onEnd({status: 'passed'}))?.status === 'failed') process.exit(3)
	`
	const args = ['--input-type=module', '-e', script, '--']
	const env = { ...agentEnvironment(process.env), RESULT_DIR: tmp.path }
	execFileSync(process.execPath, [...args, '--last-failed'], { env })
	expect(readTests(tmp.path, 'test-e2e')).toBeUndefined()
	execFileSync(
		'bash',
		['tools/ci/run-browser-tests.sh', process.execPath, ...args],
		{ env },
	)
	const report = readTests(tmp.path, 'test-e2e')
	expect(report).toMatchObject({ count: 2, failures: 0, retries: 1 })
	const cache = await startAgentCache()
	try {
		expect((await cache.publish([pass], report))[pass.hash]?.result).toBe(
			'retried',
		)
	} finally {
		await cache.close()
	}
})

test('Nx can stage outputs, only successful selected keys reach Kody, even on a duplicate', async () => {
	const uploads: Array<string> = []
	const exchanges: Array<ReadonlyArray<CacheGrantRequest>> = []
	const cache = await startAgentCache(
		async (specs) => {
			exchanges.push(specs)
			return (
				await issueCacheGrants(
					new Request('https://nx-cache.kody.codes' + grantPath, {
						method: 'POST',
						body: JSON.stringify(specs),
					}),
					'private',
				)
			).json()
		},
		async (url, options) => {
			expect(options?.redirect).toBe('error')
			const path = new URL(String(url))
			expect(path.origin).toBe('https://nx-cache.kody.codes')
			expect(new Headers(options?.headers).get('Authorization')).toMatch(
				/^Bearer nx1\.\d+\.PUT\.1234\./,
			)
			if (options?.method === 'PUT') {
				uploads.push(path.pathname)
				return new Response(null, { status: uploads.length > 1 ? 409 : 200 })
			}
			return new Response(null, { status: 404 })
		},
	)
	try {
		expect(cache.env[nxRemoteCacheTokenEnv]).not.toBe('private')
		for (const hash of ['1234', '5678']) {
			const response = await fetch(
				cache.env[nxRemoteCacheServerEnv] + '/v1/cache/' + hash,
				{
					method: 'PUT',
					headers: {
						Authorization: 'Bearer ' + cache.env[nxRemoteCacheTokenEnv],
					},
					body: 'test',
				},
			)
			expect(response.status).toBe(200)
		}
		await expect(cache.publish([{ ...pass, status: 1 }])).rejects.toThrow(
			'failed run',
		)
		await expect(
			cache.publish([pass], { failures: 1, retries: 0 }),
		).rejects.toThrow('failed run')
		const retried = await cache.publish([pass], { failures: 0, retries: 1 })
		expect(retried['1234']?.result).toBe('retried')
		expect((await cache.publish([{ ...pass, hash: '88' }]))['88']?.result).toBe(
			'missing',
		)
		expect(
			await cache.publish([{ ...pass, cacheStatus: 'remote-cache-hit' }]),
		).toEqual({})
		expect(uploads).toEqual([])
		expect(exchanges).toEqual([])
		expect((await cache.publish([pass]))['1234']?.result).toBe('uploaded')
		expect(exchanges).toEqual([
			[{ method: 'PUT', hash: '1234', sha256: await sha256Hex('test') }],
		])
		expect((await cache.publish([pass]))['1234']?.result).toBe('exists')
		expect(uploads).toEqual(['/v1/cache/1234', '/v1/cache/1234'])
	} finally {
		await cache.close()
	}
})
