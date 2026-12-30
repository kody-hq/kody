import { execFileSync, spawnSync } from 'node:child_process'
import {
	copyFileSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { checkPlan, checkReport } from './ship-check.ts'
import { checkedUnitTests, startCheck } from './ship-unit-results.ts'
import {
	checkedBuilderTree,
	hasShipEvidence,
	scopeLine,
	stagedScope,
	trackedTests,
	supported,
} from './ship-evidence.ts'

const base = 'a'.repeat(40)
const tree = 'b'.repeat(40)
const preview =
	'Tested-by: preview; where=local; checked=saved a note; result=pass'
const review = 'Reviewed-by: clean-room; result=clean'
const command =
	'pnpm run ship:check --base ' + base + ' --test e2e/notes.spec.ts'
const ci = 'Tested-by: local-ci; commands=' + command + '; result=pass'
const block = [
	'Ship-Risk: medium',
	ci,
	preview,
	review,
	scopeLine(base, tree),
].join('\n')

test('only a complete, unambiguous Ship report qualifies', () => {
	const accepts = (message: string) =>
		hasShipEvidence(message, base, tree, false)
	expect(accepts('Update notes\n\n' + block)).toBe(true)
	expect(accepts(block.replace('result=clean', 'result=fixed 2'))).toBe(true)
	for (const bad of [
		block.replace('result=clean', 'result=open 1'),
		block.replace('result=pass', 'result=fail'),
		block.replace('saved a note', '<fill in>'),
		block.replace('medium', 'low'),
		block.replace('medium', 'high'),
		block.replace(command, 'echo pass'),
		block.replace(command, command + ' --plan'),
		block.replace('e2e/notes.spec.ts', 'e2e/../notes.spec.ts'),
		block.replace('e2e/notes.spec.ts', 'docs/guides/notes.md'),
		block + '\n' + ci,
		block + '\n\nJust text',
		block + '\n\n' + block,
		...block.split('\n').map((line) => block.replace(line, '')),
	])
		expect(accepts(bad)).toBe(false)
	expect(hasShipEvidence(block, tree, base, false)).toBe(false)
	const docs = ['Ship-Risk: low', ci, scopeLine(base, tree)].join('\n')
	expect(hasShipEvidence(docs, base, tree, true)).toBe(true)
	expect(
		hasShipEvidence(
			docs + '\n' + review.replace('result=clean', 'result=open 2'),
			base,
			tree,
			true,
		),
	).toBe(false)
	expect(
		hasShipEvidence(
			docs + '\n' + preview.replace('pass', 'fail'),
			base,
			tree,
			true,
		),
	).toBe(false)
})

test('unsupported or mixed changes keep the standard suite', () => {
	const file = 'packages/worker/start/charts/radar-chart.tsx'
	expect(
		supported([
			file,
			'packages/worker/client/notes.ts',
			'docs/guides/notes.md',
			'e2e/notes.spec.ts',
		]),
	).toBe(true)
	expect(supported([])).toBe(false)
	for (const path of [
		'.github/workflows/validate.yml',
		'tools/ci/ship-evidence.ts',
		'pnpm-lock.yaml',
		'packages/worker/start/billing.tsx',
		'packages/worker/client/permissions.ts',
		'packages/worker/client/notes.config.ts',
		'packages/worker/src/notes.ts',
		'packages/worker/migrations/001.sql',
		'e2e/oauth.spec.ts',
		'docs/guides/a\nb.md',
	]) {
		expect(supported([file, path])).toBe(false)
	}
})

function repo(cwd: string) {
	const env = {
		PATH: process.env.PATH,
		HOME: cwd,
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_CONFIG_GLOBAL: '/dev/null',
		GIT_AUTHOR_NAME: 'Test Builder',
		GIT_AUTHOR_EMAIL: 'builder@example.com',
		GIT_COMMITTER_NAME: 'Test Builder',
		GIT_COMMITTER_EMAIL: 'builder@example.com',
	}
	const git = (...args: Array<string>) =>
		execFileSync('git', args, {
			cwd,
			env,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		}).trim()
	git('init', '--quiet', '--initial-branch=main')
	const put = (path: string, content: string) => {
		mkdirSync(dirname(join(cwd, path)), { recursive: true })
		writeFileSync(join(cwd, path), content)
	}
	put('README.md', 'base')
	put('e2e/notes.spec.ts', '// example')
	mkdirSync(join(cwd, 'tools/ci'), { recursive: true })
	copyFileSync(
		new URL('./ship-evidence.ts', import.meta.url),
		join(cwd, 'tools/ci/ship-evidence.ts'),
	)
	git('add', '.')
	git('commit', '-qm', 'base')
	return { git, put, env, base: git('rev-parse', 'HEAD') }
}

test('local scope covers only the staged tree and both sides of a move', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-stage-'))
	const { git, put, base } = repo(dir.path)
	const scope = () => stagedScope(dir.path, base)
	expect(scope().eligible).toBe(false)
	expect(trackedTests(dir.path, scope().tree, ['e2e/notes.spec.ts'])).toBe(true)
	expect(trackedTests(dir.path, scope().tree, ['e2e/other.spec.ts'])).toBe(
		false,
	)
	put('docs/guides/note.md', 'text')
	expect(scope).toThrow(/Stage/)
	git('add', '.')
	expect(scope()).toMatchObject({
		docsOnly: true,
		eligible: true,
		changedFiles: ['docs/guides/note.md'],
	})
	expect(checkPlan(scope(), [])).toMatchObject({
		needsTest: false,
		commands: [
			['exec', 'oxfmt', '--check', '--', 'docs/guides/note.md'],
			['run', 'docs:check'],
		],
	})
	put('docs/guides/note.md', 'edited')
	expect(scope).toThrow(/Stage/)
	git('mv', 'README.md', 'docs/guides/readme.md')
	git('add', '.')
	expect(scope().eligible).toBe(false)
	expect(() => checkPlan(scope(), [])).toThrow(/standard/)
})

test('pre-push can reuse only checked unit files on the same clean tree and base', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-unit-'))
	const { git, put, base } = repo(dir.path)
	git('update-ref', 'refs/remotes/origin/main', base)
	const file = 'packages/worker/client/notes.node.test.ts'
	put(file, '// test')
	git('add', '.')
	const plan = checkPlan(stagedScope(dir.path, base), ['e2e/notes.spec.ts'])
	const read = (env: NodeJS.ProcessEnv = {}) => [
		...checkedUnitTests(dir.path, plan.tree, env),
	]
	const finish = startCheck(dir.path)
	expect(read()).toEqual([])
	finish(plan)
	expect(read()).toEqual([])
	git('commit', '-qm', 'notes')
	expect(read()).toEqual([file])
	expect(read({ GITHUB_ACTIONS: 'true' })).toEqual([])
	expect(read({ VALIDATE_NO_CACHE: 'true' })).toEqual([])
	expect(checkedUnitTests(dir.path, base, {}).size).toBe(0)
	put(file, 'unstaged edit')
	expect(read()).toEqual([])
	put(file, '// test')
	git('update-ref', 'refs/remotes/origin/main', 'HEAD')
	expect(read()).toEqual([])
	git('update-ref', 'refs/remotes/origin/main', base)
	expect(read()).toEqual([file])
	startCheck(dir.path)
	expect(read()).toEqual([])
})

test('the local plan selects changed tests once and requires coverage for UI changes', () => {
	const changedFiles = ['packages/worker/client/notes.ts']
	const scope = { base, tree, changedFiles, docsOnly: false, eligible: true }
	expect(checkPlan(scope, []).needsTest).toBe(true)
	const node = 'packages/worker/client/notes.node.test.ts'
	const browser = 'e2e/notes.spec.ts'
	changedFiles.push(node, browser)
	const plan = checkPlan(scope, [browser, node])
	expect(plan.tests).toEqual([node])
	expect(plan.browser).toEqual([browser])
	expect(plan.needsTest).toBe(false)
	expect(plan.commands).toContainEqual([
		'exec',
		'nx',
		'run',
		'worker:typecheck-client-test',
	])
	expect(() => checkPlan(scope, ['--passWithNoTests'])).toThrow(/test files/)
	expect(() => checkReport([node, browser], [node])).toThrow(/partial/)
	expect(() => checkReport([node], [node])).not.toThrow()
})

test.each([
	'packages/worker/client/notes.ts',
	'packages/worker/start/components/tabs.node.test.tsx',
])('typechecks Start consumers and tests for %s', (path) => {
	const scope = {
		base,
		tree,
		changedFiles: [path],
		docsOnly: false,
		eligible: true,
	}
	const { commands } = checkPlan(scope, [])
	for (const target of [
		'worker:typecheck-start',
		'worker:typecheck-start-tests',
	])
		expect(commands).toContainEqual(['exec', 'nx', 'run', target])
})

test('a signed PR tip can cover only the checked tree and the event base', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-signed-'))
	const cwd = dir.path
	const { git, env, put, base } = repo(cwd)
	function key(name: string) {
		execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', name], {
			cwd,
			env,
		})
		return readFileSync(join(cwd, name + '.pub'), 'utf8')
			.split(' ')
			.slice(0, 2)
			.join(' ')
	}
	put('packages/worker/start/note.tsx', 'export const text = "ok"')
	git('add', '.')
	const { tree } = stagedScope(cwd, base)
	const trusted = key('builder')
	const other = key('other')
	const message = block
		.replaceAll('a'.repeat(40), base)
		.replaceAll('b'.repeat(40), tree)
	const head = git(
		'-c',
		'gpg.format=ssh',
		'-c',
		'user.signingkey=' + join(cwd, 'builder'),
		'commit-tree',
		tree,
		'-p',
		base,
		'-S',
		'-m',
		message,
	)
	const merge = (tip: string, contents = tree) =>
		git(
			'update-ref',
			'HEAD',
			git('commit-tree', contents, '-p', base, '-p', tip, '-m', 'merge'),
		)
	merge(head)
	const input = {
		...env,
		GITHUB_EVENT_NAME: 'pull_request',
		GITHUB_REPOSITORY: 'kody-hq/kody',
		PR_REPO: 'kody-hq/kody',
		PR_TARGET: 'main',
		PR_FORK: 'false',
		PR_HEAD: head,
		PR_BASE: base,
		VALIDATE_NO_CACHE: 'false',
		SHIP_BUILDER_KEYS: other + '\n' + trusted,
	}
	expect(checkedBuilderTree(cwd, input)).toBe(tree)
	for (const override of [
		{ PR_HEAD: base },
		{ PR_BASE: head },
		{ PR_REPO: 'different/owner' },
		{ GITHUB_REPOSITORY: 'different/owner' },
		{ PR_FORK: 'true' },
		{ PR_TARGET: 'other' },
		{ GITHUB_EVENT_NAME: 'push' },
		{ VALIDATE_NO_CACHE: 'true' },
		{ SHIP_BUILDER_KEYS: '' },
		{ SHIP_BUILDER_KEYS: trusted + '\nbad key' },
	])
		expect(checkedBuilderTree(cwd, { ...input, ...override })).toBeUndefined()

	// Run the standalone verifier as Actions does. Missing tools or an
	// untrusted signer must leave GITHUB_OUTPUT empty and use targeted CI checks.
	const script = join(cwd, 'lookup.mts')
	writeFileSync(script, git('show', 'HEAD^1:tools/ci/ship-evidence.ts'))
	const output = join(cwd, 'output')
	function run(keys: string) {
		writeFileSync(output, '')
		const result = spawnSync(process.execPath, [script, 'lookup'], {
			cwd,
			encoding: 'utf8',
			env: { ...input, SHIP_BUILDER_KEYS: keys, GITHUB_OUTPUT: output },
		})
		expect(result.status).toBe(0)
		return readFileSync(output, 'utf8')
	}
	expect(run(trusted)).toBe('tree=' + tree + '\n')
	expect(run(other)).toBe('')
	merge(head, git('rev-parse', base + '^{tree}'))
	expect(checkedBuilderTree(cwd, input)).toBeUndefined()
	const unsigned = git('commit-tree', tree, '-p', base, '-m', message)
	merge(unsigned)
	expect(
		checkedBuilderTree(cwd, { ...input, PR_HEAD: unsigned }),
	).toBeUndefined()
})
