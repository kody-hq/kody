import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { agentEnvironment } from './prepare.ts'
import { projectedTree, recheckReason } from './ship-merge.ts'
import { mergeEvidence, repository } from './ship-readiness.ts'
import {
	buildStampContext,
	findTestedTreeStamp,
	stampContext,
	treeStampDescription,
} from './tested-tree.ts'

const url = 'https://github.com/' + repository + '/actions/runs/42'
const status = { context: stampContext, state: 'SUCCESS', targetUrl: url }
const gate = {
	name: '✅ Validate',
	workflowName: '✅ Validate',
	status: 'COMPLETED',
	conclusion: 'SUCCESS',
	detailsUrl: url + '/job/123',
}

function fixture(cwd: string, changes?: Record<string, string>) {
	const git = (...args: Array<string>) =>
		execFileSync(
			'git',
			[
				'-c',
				'user.name=Test',
				'-c',
				'user.email=test@localhost',
				'-c',
				'commit.gpgSign=false',
				'-c',
				'core.hooksPath=/dev/null',
				...args,
			],
			{ cwd, encoding: 'utf8', env: agentEnvironment(process.env) },
		).trim()
	function commit(files: Record<string, string>) {
		for (const [file, contents] of Object.entries(files)) {
			mkdirSync(dirname(join(cwd, file)), { recursive: true })
			writeFileSync(join(cwd, file), contents)
		}
		git('add', '.')
		git('commit', '-qm', 'fixture')
		return git('rev-parse', 'HEAD')
	}
	git('init', '-qb', 'main')
	const root = commit({
		'.github/workflows/validate.yml': 'test',
		'.nvmrc': '26.15.1\n',
		'package.json': '{"config":{"limit":10}}',
		'data.json': '{"value":0}',
		'packages/worker/src/input.ts': 'export const input = 1',
		'packages/worker/src/barrel.ts': 'export * from "./input.js"',
		'feature.ts': '// first\n\n\n\n\n\n\n// last\n',
	})
	git('checkout', '-qb', 'change')
	const head = commit(
		changes ?? {
			'feature.ts': '// edited\n\n\n\n\n\n\n// last\n',
			'client.ts': 'import "#worker/barrel.ts"',
			'packages/worker/migrations/0012-feature.sql': 'select 1',
		},
	)
	git('checkout', '-q', 'main')
	// The run's actual first parent is newer than the branch point.
	const base = commit({ 'preexisting.md': 'already included' })
	const tree = projectedTree(cwd, base, head)
	const description = treeStampDescription({
		tree,
		baseTree: git('rev-parse', base + '^{tree}'),
		githubTree: git('rev-parse', tree + ':.github'),
		ciRunner: 'ubuntu-24.04',
		nodeVersion: 'v26.15.1',
	})
	const pull = {
		number: 7,
		head: { sha: head, repo: { full_name: repository } },
		base: { ref: 'main', sha: base },
	}
	const run = {
		event: 'pull_request',
		path: '.github/workflows/validate.yml',
		head_sha: head,
		head_repository: pull.head.repo,
		pull_requests: [pull],
	}
	const stamp = {
		context: stampContext,
		state: 'success',
		description,
		target_url: url,
		creator: { login: 'github-actions[bot]' },
	}
	const job = { name: gate.name, conclusion: 'success' }
	const artifact = { name: 'worker-release-' + tree, expired: false }
	const route = '/repos/' + repository
	const runPath = route + '/actions/runs/42'
	const squash = 'f'.repeat(40)
	const responses: Record<string, unknown> = {
		[route + '/pulls/7']: pull,
		[route + '/commits/' + squash + '/pulls']: [
			{ ...pull, merged_at: '2026-12-20T00:00:00Z', merge_commit_sha: squash },
		],
		[route + '/commits/' + head + '/statuses?per_page=100']: [stamp],
		[runPath]: run,
		[runPath + '/jobs?filter=latest&per_page=100']: { jobs: [job] },
		[runPath + '/artifacts?name=' + artifact.name]: { artifacts: [artifact] },
	}
	const api = async <T>(path: string) => {
		if (!(path in responses))
			throw new Error('Unexpected GitHub request ' + path)
		return responses[path] as T
	}
	function advance(files: Record<string, string>) {
		git('checkout', '-q', '--detach', base)
		return commit(files)
	}
	return {
		git,
		advance,
		squash,
		head,
		base,
		tree,
		api,
		stamp,
		run,
		job,
		artifact,
		root,
	}
}

test('build-only receipts cover the exact release and expire when tests resume', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-build-only-'))
	const { head, base, tree, stamp, api, squash, advance } = fixture(dir.path)
	const tested = stamp.description
	const built = tested.replace(/^v1 /, 'build-v1 ')
	const mode = { KODY_CI_MODE: 'build-only' }
	const proof = (variables: Record<string, string>, current = base) =>
		mergeEvidence(
			dir.path,
			7,
			{ base: current, head },
			[{ ...status, context: buildStampContext }, gate],
			variables,
			api,
		)
	const lookup = (description: string) =>
		findTestedTreeStamp({
			repository,
			serverUrl: 'https://github.com',
			sha: squash,
			parents: [base],
			before: base,
			tree,
			description,
			api,
		})
	stamp.context = buildStampContext
	stamp.description = built
	expect(await proof(mode)).toMatchObject({
		ok: true,
		tree,
		context: buildStampContext,
	})
	expect(await lookup(built)).toMatchObject({ skip: true })
	expect(await lookup(tested)).toMatchObject({ skip: false })
	expect(await proof({})).toMatchObject({ ok: false })
	expect(await proof({ ...mode, VALIDATE_NO_CACHE: 'true' })).toMatchObject({
		ok: false,
	})
	const moved = advance({ 'elsewhere.md': 'another PR' })
	expect(await proof(mode, moved)).toMatchObject({
		ok: true,
		mainValidation: 'fresh',
	})
	stamp.context = stampContext
	expect(await proof(mode)).toMatchObject({ ok: false })
	expect(await lookup(built)).toMatchObject({ skip: false })
})

test('an unrelated advance keeps the checked head eligible but requires fresh main validation', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-evidence-'))
	const { git, advance, head, base, tree, api, squash } = fixture(dir.path)
	const proof = (current: string, variables = {}) =>
		mergeEvidence(
			dir.path,
			7,
			{ base: current, head },
			[status, gate],
			variables,
			api,
		)
	expect(await proof(base)).toMatchObject({
		ok: true,
		tree,
		mainValidation: 'reuse-if-matched',
	})
	expect(await proof(base, { VALIDATE_NO_CACHE: 'true' })).toMatchObject({
		ok: true,
		mainValidation: 'fresh',
	})
	const current = advance({ 'elsewhere.ts': 'export const other = 2' })
	git('update-ref', 'refs/remotes/origin/main', current)
	git('checkout', '-q', 'change')
	const combined = projectedTree(dir.path, current, head)
	expect(combined).not.toBe(tree)
	expect(await proof(current)).toMatchObject({
		ok: true,
		tree: combined,
		testedTree: tree,
		testedBase: base,
		run: url,
		mainValidation: 'fresh',
	})
	expect(git('rev-parse', 'HEAD')).toBe(head)
	expect(git('status', '--porcelain')).toBe('')
	// Replay the main workflow's real lookup against the same green PR.
	const release = await findTestedTreeStamp({
		repository,
		serverUrl: 'https://github.com',
		sha: squash,
		parents: [current],
		before: current,
		tree: combined,
		description: treeStampDescription({
			tree: combined,
			baseTree: git('rev-parse', current + '^{tree}'),
			githubTree: git('rev-parse', combined + ':.github'),
			ciRunner: 'ubuntu-24.04',
			nodeVersion: 'v26.15.1',
		}),
		api,
	})
	expect(release.skip).toBe(false)
	expect(await proof(current, { SHIP_BUILDER_KEYS: 'changed' })).toMatchObject({
		ok: false,
	})
})

test('the run can report the branch point even though Validate tested a later main', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-stamped-base-'))
	const f = fixture(dir.path)
	const base = f.advance({ 'unrelated.md': 'new' })
	f.run.pull_requests[0]!.base.sha = f.root
	const proof = () =>
		mergeEvidence(
			dir.path,
			7,
			{ base, head: f.head },
			[status, gate],
			{},
			f.api,
		)
	expect(await proof()).toMatchObject({
		ok: true,
		testedBase: f.base,
		testedTree: f.tree,
		mainValidation: 'fresh',
	})
	// A different base tree in the status cannot authorize this projection.
	f.stamp.description = f.stamp.description.replace(
		f.git('rev-parse', f.base + '^{tree}'),
		f.git('rev-parse', f.root + '^{tree}'),
	)
	expect(await proof()).toMatchObject({ ok: false })
})

test('a PR that changes a shared check must validate against new main content', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-pr-input-'))
	const f = fixture(dir.path, { 'package.json': '{"config":{"limit":5}}' })
	// Each side passes its own limit. Together the new value exceeds it.
	const proof = (base: string) =>
		mergeEvidence(
			dir.path,
			7,
			{ base, head: f.head },
			[status, gate],
			{},
			f.api,
		)
	expect(await proof(f.base)).toMatchObject({ ok: true })
	f.git('commit', '--allow-empty', '-qm', 'same files')
	const empty = f.git('rev-parse', 'HEAD')
	expect(
		await recheckReason(dir.path, f, { base: empty, tree: f.tree }),
	).toBeNull()
	expect(await proof(empty)).toMatchObject({ ok: true })
	const changed = f.advance({ 'data.json': '{"value":8}' })
	expect(await proof(changed)).toMatchObject({
		ok: false,
		reason: expect.stringContaining(
			'The PR changed a shared input, package.json.',
		),
	})
})

test('a stale success cannot stand in for the checked run, head, gate or archive', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-stamp-'))
	const { advance, head, api, stamp, run, artifact, job } = fixture(dir.path)
	const base = advance({ 'elsewhere.md': 'more' })
	const proof = (
		checks: Parameters<typeof mergeEvidence>[3] = [status, gate],
	) => mergeEvidence(dir.path, 7, { base, head }, checks, {}, api)
	for (const checks of [
		[gate],
		[status],
		[status, { ...gate, conclusion: 'SKIPPED' }],
		[status, { ...gate, detailsUrl: url + '0/job/123' }],
		[{ ...status, targetUrl: url + '?other' }, gate],
	])
		expect(await proof(checks)).toMatchObject({ ok: false })
	run.pull_requests[0]!.number = 8
	expect(await proof()).toMatchObject({ ok: false })
	run.pull_requests[0]!.number = 7
	run.pull_requests[0]!.head.sha = base
	expect(await proof()).toMatchObject({
		ok: false,
		reason: expect.stringContaining('head changed'),
	})
	run.pull_requests[0]!.head.sha = head
	run.head_sha = base
	expect(await proof()).toMatchObject({ ok: false })
	run.head_sha = head
	stamp.creator.login = 'untrusted'
	expect(await proof()).toMatchObject({ ok: false })
	stamp.creator.login = 'github-actions[bot]'
	artifact.expired = true
	expect(await proof()).toMatchObject({ ok: false })
	artifact.expired = false
	job.conclusion = 'failure'
	expect(await proof()).toMatchObject({ ok: false })
})

test('recheck clean overlaps, changed dependencies in either direction and shared inputs', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-overlap-'))
	const f = fixture(dir.path)
	const check = (base: string) =>
		recheckReason(dir.path, f, {
			base,
			tree: projectedTree(dir.path, base, f.head),
		})
	expect(await check(f.root)).toMatch(/history/)
	const overlap = f.advance({
		'feature.ts': '// first\n\n\n\n\n\n\n// changed\n',
	})
	expect(
		await mergeEvidence(
			dir.path,
			7,
			{ base: overlap, head: f.head },
			[status, gate],
			{},
			f.api,
		),
	).toMatchObject({ ok: false, reason: expect.stringContaining('overlap') })
	expect(
		await check(
			f.advance({ 'packages/worker/src/input.ts': 'export const input = 2' }),
		),
	).toMatch(/depend/)
	expect(await check(f.advance({ 'new.ts': 'import "./client.js"' }))).toMatch(
		/depend/,
	)
	expect(
		await check(
			f.advance({ 'packages/worker/migrations/0013-other.sql': 'select 2' }),
		),
	).toMatch(/migrations/)
	for (const file of [
		'pnpm-lock.yaml',
		'packages/worker/package.json',
		'packages/shared/src/a.ts',
		'vitest.config.ts',
		'.github/workflows/validate.yml',
	])
		expect(await check(f.advance({ [file]: 'changed' }))).toMatch(
			/shared input/,
		)
	const conflict = f.advance({ 'feature.ts': '// conflict\n' })
	expect(() => projectedTree(dir.path, conflict, f.head)).toThrow(/merge-tree/)
})
