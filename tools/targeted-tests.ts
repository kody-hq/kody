import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join, posix } from 'node:path'

// Inputs read by the build and test tools don't have ordinary import edges.
// Give them explicit checks instead of broadening a push to the whole suite.
const contracts: Array<[RegExp, Array<string>]> = [
	[
		/(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$|^patches\//,
		[
			'tools/check-installed-lockfile.node.test.ts',
			'tools/check-dependency-patches.node.test.ts',
			'tools/ci/pnpm-install-cache.node.test.ts',
		],
	],
	[
		/(?:^|\/)(?:audit-)?migrations\/|^tools\/migration-ledger\//,
		[
			'tools/check-migrations.node.test.ts',
			'tools/ci/migration-contract.node.test.ts',
			'packages/worker/src/index.workers.test.ts',
		],
	],
	[
		/(?:^|\/)(?:vitest[^/]*\.ts|vite\.config\.ts|tsconfig[^/]*\.json|nx\.json|project\.json)$|^tools\/vitest-global-setup/,
		[
			'tools/unit-test-projects.node.test.ts',
			'tools/ci/validation-suite.node.test.ts',
			'packages/worker/src/cli-client-metadata.workers.test.ts',
		],
	],
	[
		/(?:^|\/)wrangler[^/]*\.jsonc?$/,
		[
			'tools/origin-worker-config.node.test.ts',
			'packages/worker/src/index.workers.test.ts',
		],
	],
	[
		/^\.github\/(?:workflows|actions)\//,
		[
			'tools/check-workflow-refs.node.test.ts',
			'tools/ci/validate-shards.node.test.ts',
		],
	],
	[/^\.husky\//, ['tools/git-hook-checks.node.test.ts']],
]

export function relatedHookTestPaths(paths: ReadonlyArray<string>) {
	const inputs = new Set<string>()
	for (const path of paths) {
		let covered = false
		for (const [pattern, tests] of contracts) {
			if (!pattern.test(path)) continue
			for (const file of tests) inputs.add(file)
			covered = true
		}
		// Keep deleted paths too. A previous module map can still point at
		// their consumers. Vitest only runs tests present in this checkout.
		if (
			/\.(?:[cm]?[jt]sx?|css|svg|html|sql|json|jsonc|ya?ml)$/.test(path) &&
			(!covered || /\.[cm]?[jt]sx?$/.test(path))
		)
			inputs.add(path)
	}
	return [...inputs].sort()
}

type NativeWorkspace = 'cli' | 'desktop'

export function nativeTests(
	workspace: NativeWorkspace,
	changed: ReadonlyArray<string>,
	root = process.cwd(),
) {
	const dir = 'packages/' + workspace
	const suffix = workspace === 'cli' ? '.test.ts' : '.test.cjs'
	const tests = readdirSync(join(root, dir, 'test'))
		.filter((name) => name.endsWith(suffix))
		.map((name) => 'test/' + name)
	const files = changed.filter((path) => path.startsWith(dir + '/'))
	const selected = tests.filter((test) => {
		const stem = basename(test, suffix)
		if (files.includes(dir + '/' + test)) return true
		const source = readFileSync(join(root, dir, test), 'utf8')
		return files.some((path) => {
			const name = posix.basename(path, posix.extname(path))
			if (name === stem || stem.startsWith(name + '-')) return true
			const relative = posix.relative(dir + '/test', path)
			return (
				source.includes(relative) ||
				source.includes(relative.replace(/\.ts$/, '.js'))
			)
		})
	})
	// A shared entry point or packaging change still gets a smoke check.
	return selected.length
		? selected
		: [
				workspace === 'cli'
					? 'test/command-help.test.ts'
					: 'test/architecture.test.cjs',
			]
}

if (import.meta.main) {
	const [workspace, ...tests] = process.argv.slice(2)
	if (
		(workspace !== 'cli' && workspace !== 'desktop') ||
		!tests.length ||
		tests.some((file) => !/^test\/[^/\\]+\.test\.(ts|cjs)$/.test(file))
	)
		throw new Error('Expected selected CLI or desktop test files.')
	const cli = workspace === 'cli'
	const result = spawnSync(
		process.execPath,
		[
			...(cli
				? ['--import', 'tsx', '--import', './test/isolate-cli-env.ts']
				: []),
			'--test',
			'--test-timeout=300000',
			'--test-force-exit',
			...tests,
		],
		{
			cwd: join('packages', workspace),
			stdio: 'inherit',
			env: {
				...process.env,
				KODY_CLI_CREDENTIAL_STORE: 'file',
				KODY_DEV_STUB_RUNTIME: '1',
				KODY_SKIP_SKILL_REFRESH: '1',
				KODY_SKIP_GIT_HELPER_REFRESH: '1',
			},
		},
	)
	if (result.error) throw result.error
	process.exitCode = result.status ?? 1
}
