const assert = require('node:assert/strict')
const { test } = require('node:test')
const { execFileSync, spawnSync } = require('node:child_process')
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { binariesUnchanged } = require('../scripts/binaries-plan.cjs')
const {
	compareShipInputs,
	importSpecifiers,
	isShipFile,
	planShip,
	resolveWorkspaceExport,
} = require('../scripts/release-inputs.cjs')

const repoRoot = join(__dirname, '../../..')
const quiet = { log: () => {} }

test('ship files leave out desktop and CLI tests, markdown, and release tooling', () => {
	for (const file of [
		'packages/desktop/main.cjs',
		'packages/desktop/electron-builder.release.cjs',
		'packages/desktop/build/entitlements.mac.plist',
		'packages/desktop/assets/icon.png',
		'packages/desktop/package.json',
		'packages/desktop/scripts/win-appinstaller.cjs',
		'packages/cli/src/cli.ts',
		'packages/cli/scripts/build.mjs',
		'packages/cli/skills/kody/SKILL.md',
		'packages/cli/package.json',
		'packages/cli/tsconfig.build.json',
		'packages/shared/package.json',
	])
		assert.equal(isShipFile(file), true, file)
	for (const file of [
		'packages/desktop/README.md',
		'packages/desktop/test/smoke.cjs',
		'packages/desktop/scripts/release-version.cjs',
		'packages/desktop/scripts/release-inputs.cjs',
		'packages/cli/README.md',
		'packages/cli/test/cli.test.ts',
		'packages/cli/src/run.test.ts',
		'packages/cli/scripts/bench.mjs',
		'packages/shared/src/public-urls.ts',
		'package.json',
		'.github/workflows/desktop-release.yml',
	])
		assert.equal(isShipFile(file), false, file)
})

test('import scanning reads real imports and skips type-only and doc examples', () => {
	const source = [
		"import { a } from './a.ts'",
		"import type { B } from './b.ts'",
		"export { c } from './c.ts'",
		"import './side-effect.ts'",
		'/**',
		" * import { example } from './docs-only.ts'",
		' */',
		"// import { old } from './commented.ts'",
		"const d = await import('./d.ts')",
		"const e = require('./e.cjs')",
		'const f = import(`./${name}.ts`)',
	].join('\n')
	assert.deepEqual(importSpecifiers(source).sort(), [
		'./a.ts',
		'./c.ts',
		'./d.ts',
		'./e.cjs',
		'./side-effect.ts',
	])
})

test('workspace exports resolve exact and wildcard subpaths', () => {
	const manifest = {
		exports: {
			'.': './src/index.ts',
			'./*': { import: './src/*', default: './src/*' },
		},
	}
	assert.equal(resolveWorkspaceExport(manifest, '.'), './src/index.ts')
	assert.equal(
		resolveWorkspaceExport(manifest, './public-urls.ts'),
		'./src/public-urls.ts',
	)
	assert.equal(
		resolveWorkspaceExport({ exports: { './x': './x.ts' } }, './y'),
		null,
	)
})

// A minimal monorepo: desktop depends on the CLI, the CLI imports one shared
// module, and the lockfile has electron plus an unrelated worker dependency.
function fixtureRepo() {
	const dir = mkdtempSync(join(tmpdir(), 'desktop-release-inputs-'))
	const run = (...args) =>
		execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
	const write = (file, content) => {
		mkdirSync(dirname(join(dir, file)), { recursive: true })
		writeFileSync(
			join(dir, file),
			typeof content === 'string'
				? content
				: `${JSON.stringify(content, null, 2)}\n`,
		)
	}
	const lock = (electron = '45.2.0', worker = '1.0.0') => ({
		name: 'fixture',
		lockfileVersion: 3,
		packages: {
			'': { workspaces: ['packages/*'] },
			'packages/desktop': {
				name: '@kodycodes/desktop',
				dependencies: { '@kodycodes/cli': 'file:../cli' },
				devDependencies: { electron, 'electron-builder': '26.18.0' },
			},
			'packages/cli': {
				name: '@kodycodes/cli',
				dependencies: { ignore: '^7' },
			},
			'packages/shared': { name: '@kody-internal/shared' },
			'packages/worker': { name: 'worker', dependencies: { hono: worker } },
			'node_modules/@kodycodes/cli': { resolved: 'packages/cli', link: true },
			'node_modules/@kody-internal/shared': {
				resolved: 'packages/shared',
				link: true,
			},
			'node_modules/electron': {
				version: electron,
				integrity: `sha512-electron-${electron}`,
				dependencies: { 'electron-dep': '^1' },
			},
			'node_modules/electron-builder': {
				version: '26.18.0',
				integrity: 'sha512-electron-builder',
			},
			'node_modules/electron-dep': {
				version: '1.0.0',
				integrity: 'sha512-electron-dep',
			},
			'node_modules/ignore': { version: '7.0.5', integrity: 'sha512-ignore' },
			'node_modules/hono': {
				version: worker,
				integrity: `sha512-hono-${worker}`,
			},
		},
	})
	run('init', '--quiet')
	write('package.json', { name: 'fixture', scripts: { a: 'a' } })
	write('package-lock.json', lock())
	write('.github/workflows/desktop-release.yml', 'name: Desktop release\n')
	write('packages/desktop/package.json', { name: '@kodycodes/desktop' })
	write('packages/desktop/main.cjs', "require('electron')\n")
	write('packages/desktop/README.md', '# Desktop\n')
	write('packages/desktop/test/main.test.cjs', 'test()\n')
	write('packages/cli/package.json', {
		name: '@kodycodes/cli',
		dependencies: { ignore: '^7' },
	})
	write(
		'packages/cli/src/cli.ts',
		"import ignore from 'ignore'\nimport { url } from '@kody-internal/shared/public-urls.ts'\nimport { local } from './local.ts'\n",
	)
	write('packages/cli/src/local.ts', 'export const local = 1\n')
	write('packages/cli/README.md', '# CLI\n')
	write('packages/shared/package.json', {
		name: '@kody-internal/shared',
		exports: { './*': './src/*' },
	})
	write(
		'packages/shared/src/public-urls.ts',
		"import { base } from './base-url.ts'\nexport const url = base\n",
	)
	write(
		'packages/shared/src/base-url.ts',
		"export const base = 'https://kody.codes'\n",
	)
	write('packages/shared/src/backup.ts', 'export const backup = 1\n')
	write('packages/worker/src/index.ts', "import 'hono'\n")
	const commit = (message) => {
		run('add', '-A')
		run(
			'-c',
			'user.name=t',
			'-c',
			'user.email=t@t',
			'commit',
			'--quiet',
			'--allow-empty',
			'-m',
			message,
		)
		return run('rev-parse', 'HEAD')
	}
	return {
		dir,
		write,
		lock,
		commit,
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	}
}

function inRepo(dir, fn) {
	const previous = process.cwd()
	process.chdir(dir)
	try {
		return fn()
	} finally {
		process.chdir(previous)
	}
}

test('installer builds skip unrelated shared edits only with a matching release fingerprint', () => {
	const repo = fixtureRepo()
	try {
		const base = repo.commit('base')
		const unchanged = (...args) =>
			inRepo(repo.dir, () => binariesUnchanged(...args))
		repo.write('packages/shared/src/backup.ts', 'export const backup = 2\n')
		repo.commit('shared server module')
		assert.equal(unchanged('pull_request'), true)
		assert.equal(unchanged('push', base), true)
		assert.equal(unchanged('push', 'unknown'), false)
		assert.equal(unchanged('workflow_dispatch'), false)
		repo.write(
			'packages/shared/src/base-url.ts',
			"export const base = '/new'\n",
		)
		repo.commit('transitive CLI import')
		assert.equal(unchanged('pull_request'), false)
		for (const file of [
			'packages/desktop/test/smoke.cjs',
			'packages/cli/test/windows-paths.test.ts',
			'package.json',
			'.github/workflows/desktop-binaries.yml',
		]) {
			repo.write('packages/shared/src/backup.ts', `// ${file}\n`)
			repo.write(file, '{}\n')
			repo.commit(file)
			assert.equal(unchanged('pull_request'), false, file)
		}
		repo.write('packages/shared/src/public-urls.ts', "import './missing.ts'\n")
		repo.commit('unresolved input')
		assert.equal(unchanged('pull_request'), false)
	} finally {
		repo.cleanup()
	}
})

test('fixture changes that ship nothing keep the fingerprint', () => {
	const repo = fixtureRepo()
	try {
		const base = repo.commit('base')
		const edits = {
			'workflow only': () =>
				repo.write(
					'.github/workflows/desktop-release.yml',
					'name: Desktop release v2\n',
				),
			'desktop docs and tests': () => {
				repo.write('packages/desktop/README.md', '# Desktop v2\n')
				repo.write('packages/desktop/test/main.test.cjs', 'test(2)\n')
			},
			'CLI README': () => repo.write('packages/cli/README.md', '# CLI v2\n'),
			'root scripts': () =>
				repo.write('package.json', { name: 'fixture', scripts: { a: 'b' } }),
			'shared module the CLI does not import': () =>
				repo.write(
					'packages/shared/src/backup.ts',
					'export const backup = 2\n',
				),
			'worker-only lockfile bump': () =>
				repo.write('package-lock.json', repo.lock('45.2.0', '2.0.0')),
			'patch for a worker-only package': () =>
				repo.write('patches/hono+2.0.0.patch', 'diff\n'),
		}
		for (const [name, edit] of Object.entries(edits)) {
			edit()
			const head = repo.commit(name)
			const result = inRepo(repo.dir, () => compareShipInputs(base, head))
			assert.equal(result.changed, false, name)
			assert.deepEqual(
				inRepo(repo.dir, () => planShip(base, head, quiet)),
				{ release: false, reason: 'inputs-unchanged' },
				name,
			)
		}
	} finally {
		repo.cleanup()
	}
})

test('fixture changes that ship change the fingerprint', () => {
	const repo = fixtureRepo()
	try {
		const base = repo.commit('base')
		repo.write('packages/desktop/main.cjs', "require('electron')\nmain()\n")
		const desktop = repo.commit('desktop shell')
		repo.write('packages/cli/src/local.ts', 'export const local = 2\n')
		const cli = repo.commit('cli')
		repo.write('package-lock.json', repo.lock('45.3.0'))
		const electron = repo.commit('electron bump')
		repo.write('patches/ignore+7.0.5.patch', 'diff\n')
		const patched = repo.commit('patch a CLI dependency')
		repo.write('packages/shared/package.json', {
			name: '@kody-internal/shared',
			exports: { './*': './src/*' },
			sideEffects: false,
		})
		const shared = repo.commit('change shared package metadata')
		for (const [from, head] of [
			[base, desktop],
			[desktop, cli],
			[cli, electron],
			[electron, patched],
			[patched, shared],
		]) {
			const result = inRepo(repo.dir, () => compareShipInputs(from, head))
			assert.equal(result.changed, true)
			assert.equal(result.bundledOnly, head === cli)
		}
		assert.deepEqual(
			inRepo(repo.dir, () => planShip(base, electron, quiet)),
			{ release: true, reason: 'inputs-changed' },
		)
	} finally {
		repo.cleanup()
	}
})

test('a transitive shared import counts as bundled, and a new import joins the graph', () => {
	const repo = fixtureRepo()
	try {
		const base = repo.commit('base')
		repo.write(
			'packages/shared/src/base-url.ts',
			"export const base = 'https://x'\n",
		)
		const transitive = repo.commit('transitive shared edit')
		const result = inRepo(repo.dir, () => compareShipInputs(base, transitive))
		assert.equal(result.changed, true)
		assert.equal(result.bundledOnly, true)
		assert.deepEqual(
			inRepo(repo.dir, () =>
				planShip(base, transitive, { ...quiet, build: false }),
			),
			{ release: true, reason: 'bundled-only' },
		)
		repo.write(
			'packages/cli/src/local.ts',
			"export { backup as local } from '@kody-internal/shared/backup.ts'\n",
		)
		const imported = repo.commit('cli imports backup')
		repo.write('packages/shared/src/backup.ts', 'export const backup = 3\n')
		const later = repo.commit('backup edit')
		assert.equal(
			inRepo(repo.dir, () => compareShipInputs(imported, later)).bundledOnly,
			true,
		)
	} finally {
		repo.cleanup()
	}
})

test('CLI source-only edits skip when the built CLI is identical', () => {
	const repo = fixtureRepo()
	try {
		repo.write(
			'packages/cli/scripts/build.mjs',
			[
				"import { mkdirSync, writeFileSync } from 'node:fs'",
				"mkdirSync('dist', { recursive: true })",
				"writeFileSync('dist/bin.js', 'unchanged build')",
			].join('\n'),
		)
		const base = repo.commit('base')
		repo.write(
			'packages/cli/src/local.ts',
			'// remark\nexport const local = 1\n',
		)
		const head = repo.commit('comment')
		assert.deepEqual(
			inRepo(repo.dir, () => planShip(base, head, { ...quiet, build: false })),
			{ release: true, reason: 'bundled-only' },
		)
		assert.deepEqual(
			inRepo(repo.dir, () =>
				planShip(base, head, { ...quiet, root: repo.dir }),
			),
			{ release: false, reason: 'build-unchanged' },
		)
	} finally {
		repo.cleanup()
	}
})

test('anything unresolved releases instead of skipping', () => {
	const repo = fixtureRepo()
	try {
		const base = repo.commit('base')
		const logs = []
		const log = (line) => logs.push(line)
		assert.deepEqual(
			inRepo(repo.dir, () => planShip('', base, { log })),
			{
				release: true,
				reason: 'no-published-source',
			},
		)
		assert.deepEqual(
			inRepo(repo.dir, () => planShip('f'.repeat(40), base, { log })),
			{ release: true, reason: 'inputs-unresolved' },
		)
		repo.write('packages/cli/src/local.ts', "import './missing.ts'\n")
		const broken = repo.commit('broken import')
		assert.deepEqual(
			inRepo(repo.dir, () => planShip(base, broken, { log })),
			{
				release: true,
				reason: 'inputs-unresolved',
			},
		)
		repo.write('packages/cli/src/local.ts', "import 'not-in-lockfile'\n")
		const unlocked = repo.commit('unlocked dependency')
		assert.deepEqual(
			inRepo(repo.dir, () => planShip(base, unlocked, { log })),
			{ release: true, reason: 'inputs-unresolved' },
		)
		assert.ok(
			logs.every((line) => line.startsWith('Releasing:')),
			logs.join('\n'),
		)
	} finally {
		repo.cleanup()
	}
})

// Published desktop releases (previous source -> released source). Needs the
// full kody-hq/kody history; shallow CI checkouts skip these.
const history = [
	// Lockfile + worker only.
	[
		'v0.1.93',
		'ae944e0f4056291b7c6cdae30164f982a29b92ea',
		'9eabb92002ed4a8d3865974df72996cb13e25afb',
		'inputs-unchanged',
	],
	// Root package.json scripts only.
	[
		'v0.1.95',
		'c1d763407b92b4f2816978be4d9784846a80a094',
		'1a89bee48a526c6fa1dddb8e3166868393e63f17',
		'inputs-unchanged',
	],
	// Backup-staging shared + worker. The CLI bundles the worker's publish
	// builder, and these commits change dist/publish-builder.js, so it ships.
	[
		'v0.1.124',
		'f3c7a8a290bc28a260a2e11377a6820b42ed71bf',
		'dd9f383ed067c474dcccde477e5686c43b199e01',
		'build-changed',
	],
	// CLI README only.
	[
		'v0.1.152',
		'1980a3e84d5f298e0d7abe5fe198796c0f14fdc8',
		'6f79ddced55b2487eb64563469d1477756b0ecdb',
		'inputs-unchanged',
	],
	// desktop-release.yml, plus worker doc and description edits that the
	// publish builder bundles but tree-shakes out: identical CLI build.
	[
		'v0.1.159',
		'bdd4910117290505b64d8ba0bf721da3dbfb94f0',
		'3e975271e53dee79c0eb27348e2d0a74f5b49897',
		'build-unchanged',
	],
	// Desktop tests, plus worker edits the CLI build does not keep.
	[
		'v0.1.180',
		'ea80a525e81c8189b18eef024c7097b4f87e93c8',
		'0ad8186cb440ef045b757813c23f289e2ba2a00a',
		'build-unchanged',
	],
	// shared public-urls.ts. At this source the CLI did not import it yet
	// (#5277 added that import later); it reached the CLI only through the
	// publish builder, which tree-shook the new functions out. The built CLI is
	// identical, so this release shipped nothing new.
	[
		'v0.1.105',
		'375882bff4cba1dc5b30ffa999a6b216dfe1e3d5',
		'68c476ae335f469cda4508cdbeba178e5fe172a9',
		'build-unchanged',
	],
	// CLI execution-context / daemon / help.
	[
		'v0.1.107',
		'f4e0145cef957ca8f38a17a99ab88978f68c758a',
		'058c24a5c1ff34be4648ae91c3434cc63ca20a2d',
		'build-changed',
	],
	// shared storage-sql-statement.ts, which the CLI bundles.
	[
		'v0.1.118',
		'd0078ad0575af39c67e8d7ff21620e9ab9fd200a',
		'10e212f29433e44cc51af0d0abe2456f26dda8a8',
		'build-changed',
	],
	// Desktop main.cjs, preload.cjs, window-navigation.cjs.
	[
		'v0.1.127',
		'6b5485532694ecde1a296dc69f296593b51c8d0a',
		'80ddeb20aa4875237111eb0bc823395aa242a8bf',
		'inputs-changed',
	],
	// Desktop shell and package-app files.
	[
		'v0.1.166',
		'676d2ec74fc404f1c712048118b19c909477c5fe',
		'ae385a64b1d807ecedf317eb51f23c0761b4c67b',
		'inputs-changed',
	],
]
const hasHistory = history.every(([, base, head]) =>
	[base, head].every(
		(sha) =>
			spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: repoRoot })
				.status === 0,
	),
)
let canBuild = true
try {
	require.resolve('esbuild', { paths: [join(repoRoot, 'packages/cli')] })
} catch {
	canBuild = false
}

for (const [version, base, head, reason] of history) {
	const needsBuild = reason.startsWith('build-')
	test(
		`${version} ${reason.endsWith('unchanged') ? 'skips' : 'ships'} (${reason})`,
		{
			skip: !hasHistory
				? 'needs full kody-hq/kody history'
				: needsBuild && !canBuild
					? 'needs node_modules to build the CLI'
					: false,
			timeout: 300_000,
		},
		() => {
			const plan = inRepo(repoRoot, () =>
				planShip(base, head, { ...quiet, root: repoRoot }),
			)
			assert.equal(plan.reason, reason)
			assert.equal(plan.release, !reason.endsWith('unchanged'))
		},
	)
}
