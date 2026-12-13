import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const checkpointScript = fileURLToPath(
	new URL('./deploy-worker-checkpoint.ts', import.meta.url),
)
const remoteRef = 'refs/heads/deploy-state/successful-workers'
const trackingRef = 'refs/remotes/origin/deploy-state/successful-workers'

function fixture() {
	const cwd = mkdtempSync(join(tmpdir(), 'deploy-checkpoint-'))
	const env: NodeJS.ProcessEnv = { ...process.env, HUSKY: '0' }
	for (const key of execFileSync('git', ['rev-parse', '--local-env-vars'], {
		encoding: 'utf8',
	})
		.trim()
		.split('\n'))
		delete env[key]
	const git = (...args: Array<string>) =>
		execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
	git('init', '-q', '-b', 'main')
	git('config', 'user.name', 'Fixture')
	git('config', 'user.email', 'fixture@example.test')
	git('init', '-q', '--bare', 'upstream')
	git('remote', 'add', 'origin', join(cwd, 'upstream'))
	function commit(file: string, contents: string) {
		writeFileSync(join(cwd, file), contents)
		git('add', file)
		git('commit', '-qm', contents)
		return git('rev-parse', 'HEAD')
	}
	function writeCheckpoint(message: string) {
		writeFileSync(join(cwd, 'deploy-sha'), message)
		git('add', 'deploy-sha')
		try {
			const tip = git('commit-tree', git('write-tree'), '-m', 'fixture')
			git('update-ref', trackingRef, tip)
			return tip
		} finally {
			git('reset', '-q', 'HEAD', '--', 'deploy-sha')
			rmSync(join(cwd, 'deploy-sha'))
		}
	}
	function run(operation: string, sha: string, option = '') {
		return execFileSync(
			process.execPath,
			[checkpointScript, operation, sha, option],
			{ cwd, encoding: 'utf8', env },
		)
	}
	return {
		cwd,
		git,
		commit,
		writeCheckpoint,
		run,
		plan(sha: string, event = 'workflow_run') {
			return JSON.parse(run('paths', sha, event)) as {
				mode: string
				paths: Array<string>
				tip: string
			}
		},
		close: () => rmSync(cwd, { recursive: true, force: true }),
	}
}

test('uses the whole checkpoint range, including reverts and merge-only changes', () => {
	const repo = fixture()
	try {
		const base = repo.commit('status.ts', 'original')
		const tip = repo.writeCheckpoint(base)
		repo.commit('status.ts', 'changed')
		repo.commit('status.ts', 'original')
		for (let i = 0; i < 16; i++) repo.commit('unrelated.md', String(i))
		repo.git('switch', '-qc', 'topic')
		repo.commit('topic.md', 'topic')
		repo.git('switch', '-q', 'main')
		repo.git('merge', '--no-ff', '--no-commit', 'topic')
		const target = repo.commit('merge-only.md', 'merge resolution')
		expect(repo.plan(target)).toEqual({
			mode: 'paths',
			tip,
			paths: ['merge-only.md', 'status.ts', 'topic.md', 'unrelated.md'],
		})
		expect(repo.plan(target, 'workflow_dispatch').mode).toBe('all')
		expect(repo.plan(base)).toEqual({ mode: 'paths', tip, paths: [] })
		repo.writeCheckpoint(target)
		expect(repo.plan(base).mode).toBe('stale')
	} finally {
		repo.close()
	}
})

test('selects all lanes when the checkpoint is absent, malformed, or unrelated', () => {
	const repo = fixture()
	try {
		const base = repo.commit('origin.ts', 'base')
		const target = repo.commit('origin.ts', 'target')
		expect(repo.plan(target).mode).toBe('all')
		repo.writeCheckpoint('not a commit SHA')
		expect(repo.plan(target).mode).toBe('all')
		repo.writeCheckpoint('0'.repeat(40))
		expect(repo.plan(target).mode).toBe('all')
		repo.git('switch', '-qc', 'other', base)
		repo.writeCheckpoint(repo.commit('other.ts', 'unrelated'))
		expect(repo.plan(target).mode).toBe('all')
	} finally {
		repo.close()
	}
})

test('an unrecorded optional deploy is selected again on the next successful run', () => {
	const repo = fixture()
	try {
		const base = repo.commit('origin.ts', 'base')
		repo.run('record', base)
		repo.git('fetch', '-q', 'origin')
		const target = repo.commit('status.ts', 'optional change')
		const failedDeploy = repo.plan(target)
		expect(failedDeploy.paths).toEqual(['status.ts'])
		const next = repo.commit('other.md', 'next tip')
		expect(repo.plan(next).paths).toEqual(['other.md', 'status.ts'])
		expect(() => repo.run('record', next)).toThrow(
			'The successful Worker deploy checkpoint has moved.',
		)
		repo.run('record', next, failedDeploy.tip)
		repo.run('record', next, failedDeploy.tip)
		repo.git('fetch', '-q', '--unshallow', 'origin')
		expect(repo.plan(next).paths).toEqual([])
		expect(repo.git('log', '--format=%s', trackingRef)).toBe(`${next}\n${base}`)
		expect(repo.git('ls-remote', 'origin', remoteRef)).toContain(remoteRef)
	} finally {
		repo.close()
	}
})

test('the workflow only records after the main job and selected optional lanes succeed', () => {
	const workflow = readFileSync(
		new URL('../../.github/workflows/deploy.yml', import.meta.url),
		'utf8',
	)
	const [, checkpoint] = workflow.split('\n  record-worker-deploy-checkpoint:')
	expect(workflow).toContain(
		'for lane in main platform runtime jobs highlight push_queue api_worker; do',
	)
	expect(checkpoint).toContain("needs.deploy.result == 'success'")
	expect(checkpoint).toContain("needs.deploy.outputs.should_deploy == 'true'")
	for (const lane of [
		'status-worker',
		'api-worker',
		'api-docs-worker',
		'backup-control-plane',
		'nx-cache-worker',
	]) {
		expect(checkpoint).toContain(`- deploy-${lane}\n`)
		expect(checkpoint).toContain(
			`(needs.deploy.outputs.deploy_${lane.replaceAll('-', '_')} == 'false' ||\n        needs.deploy-${lane}.result == 'success')`,
		)
	}
})
