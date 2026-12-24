import { readdirSync } from 'node:fs'
import {
	createProjectGraphAsync,
	hashArray,
	type FileData,
	type NxJsonConfiguration,
	type ProjectGraphProjectNode,
	readJsonFile,
} from 'nx/src/devkit-exports.js'
import { HashPlanInspector } from 'nx/src/hasher/hash-plan-inspector.js'
import {
	filterUsingGlobPatterns,
	getTargetInputs,
} from 'nx/src/hasher/task-hasher.js'
import { expect, test } from 'vitest'

let projectGraph: ReturnType<typeof createProjectGraphAsync> | undefined
function getProjectGraph() {
	return (projectGraph ??= createProjectGraphAsync())
}

async function getProjectNode(project: string) {
	return (await getProjectGraph()).nodes[project] as ProjectGraphProjectNode
}

test.each(['platform', 'runtime'])(
	'%s build tracks and restores its dry-run bundle',
	async (script) => {
		const name = `${script}-worker`
		const node = await getProjectNode(name)
		const dependencies = (await getProjectGraph()).dependencies[name]?.map(
			({ target }) => target,
		)
		expect(dependencies).toEqual(
			expect.arrayContaining(['worker', '@kody-internal/shared']),
		)
		const build = node.data.targets?.build
		expect(build?.inputs).toContain('^default')
		expect(build?.inputs).toContainEqual({ env: 'CLOUDFLARE_ENV' })
		expect(build?.outputs).toEqual([
			`{projectRoot}/.wrangler/${script}-dry-run`,
		])
	},
)

async function getTargetPatterns(
	project: string,
	target: string,
): Promise<Array<string>> {
	// Nx 23 merges `nx.json` targetDefaults onto project targets during graph
	// construction. `getTargetInputs` no longer re-reads targetDefaults itself,
	// so the contract must use the graph-merged target config.
	const [nxJson, projectNode] = await Promise.all([
		readJsonFile<NxJsonConfiguration>('nx.json'),
		getProjectNode(project),
	])
	return getTargetInputs(nxJson, projectNode, target).selfInputs.filter(
		(input): input is string => typeof input === 'string',
	)
}

async function getWorkerTargetPatterns(target: string): Promise<Array<string>> {
	return getTargetPatterns('worker', target)
}

function expandNamedInputs(
	inputs: ReadonlyArray<unknown>,
	namedInputs: NxJsonConfiguration['namedInputs'],
): Array<unknown> {
	return inputs.flatMap((input) => {
		const named = typeof input === 'string' ? namedInputs?.[input] : undefined
		return named ? expandNamedInputs(named, namedInputs) : [input]
	})
}

async function getDeclaredInputs(project: string, target: string) {
	const [nxJson, projectNode] = await Promise.all([
		readJsonFile<NxJsonConfiguration>('nx.json'),
		getProjectNode(project),
	])
	return expandNamedInputs(
		projectNode.data.targets?.[target]?.inputs ?? [],
		nxJson.namedInputs,
	)
}

async function getWorkerDeclaredInputs(target: string) {
	return getDeclaredInputs('worker', target)
}

function includesEnvInput(inputs: ReadonlyArray<unknown>, envName: string) {
	const marker = `{env:${envName}}`
	return inputs.some((input) => {
		if (input === marker) return true
		return (
			typeof input === 'object' &&
			input !== null &&
			'env' in input &&
			(input as { env?: unknown }).env === envName
		)
	})
}

function includesCiEnv(inputs: ReadonlyArray<unknown>) {
	return includesEnvInput(inputs, 'CI')
}

function hashMatchedInputs(
	patterns: ReadonlyArray<string>,
	files: ReadonlyArray<FileData>,
	projectRoot = 'packages/worker',
): string {
	const workspacePatterns = patterns.map((pattern) =>
		pattern.replace('{workspaceRoot}/', ''),
	)
	const matchedFiles = filterUsingGlobPatterns(
		projectRoot,
		[...files],
		workspacePatterns,
	)
	return hashArray(
		matchedFiles
			.sort((left, right) => left.file.localeCompare(right.file))
			.map(({ file, hash }) => `${file}:${hash}`),
	)
}

// Every file a suite can read at run time must move its cache hash. node-unit
// collects `**/*.node.test.ts` repo-wide and tools tests read docs/ and
// .agents/; the worker bundles docs/guides, jobs-worker and highlight-worker
// into the suites; vite.config.ts and wrangler-env.ts shape the e2e/MCP
// servers. A pattern list that misses any of these replays a stale result.
const cloudflareMock = 'packages/mock-servers/cloudflare/src/index.ts'
const suiteDependencyFiles: Record<string, ReadonlyArray<string>> = {
	test: [
		cloudflareMock,
		'docs/guides/secrets.md',
		'packages/status/x.node.test.ts',
	],
	'test-node': [
		cloudflareMock,
		'docs/guides/secrets.md',
		'docs/contributing/index.md',
		'.agents/skills/ship-pr/SKILL.md',
		'packages/status/x.node.test.ts',
		'packages/backup-control-plane/x.node.test.ts',
		'e2e/x.node.test.ts',
		'.github/workflows/validate.yml',
		'.cursor/rules/x.mdc',
		'.husky/pre-commit',
	],
	'test-workers': [
		cloudflareMock,
		'docs/guides/secrets.md',
		'packages/jobs-worker/src/index.ts',
		'packages/highlight-worker/src/index.ts',
		'packages/shared/src/x.ts',
		'wrangler-env.ts',
	],
	'test-e2e': [
		cloudflareMock,
		'docs/guides/secrets.md',
		'packages/jobs-worker/src/index.ts',
		'packages/highlight-worker/src/index.ts',
		'vite.config.ts',
		'tools/e2e-web-server.ts',
		'tools/ci-shard.ts',
		'tools/e2e-shard-reporter.ts',
		'e2e/x.spec.ts',
		'playwright.config.ts',
	],
	'test-mcp': [
		cloudflareMock,
		'docs/guides/secrets.md',
		'packages/jobs-worker/src/index.ts',
		'vite.config.ts',
		'wrangler-env.ts',
		'tools/mcp-test-support.ts',
	],
	typecheck: [cloudflareMock],
}

test('every suite cache hash includes the files the suite reads at run time', async () => {
	const ignored: Array<string> = []
	for (const [target, files] of Object.entries(suiteDependencyFiles)) {
		const patterns = await getWorkerTargetPatterns(target)
		for (const dependencyFile of files) {
			const before = hashMatchedInputs(patterns, [
				{ file: dependencyFile, hash: 'before' },
			])
			const after = hashMatchedInputs(patterns, [
				{ file: dependencyFile, hash: 'after' },
			])
			if (after === before) ignored.push(`${target} ${dependencyFile}`)
		}
	}
	expect(ignored).toEqual([])
})

// `tools:typecheck` covers tsconfig-tools-typecheck.json: root TS files,
// tools/, e2e/, .agents/, and whatever they import from packages/. Docs,
// workflows, and editor policy never reach tsc, so they must not invalidate
// the cached result (every docs PR would otherwise re-run it).
const toolsTypecheckInputs = [
	'tools/x.ts',
	'e2e/x.ts',
	'.agents/skills/x/scripts/x.ts',
	'packages/shared/src/x.ts',
	'packages/worker/src/x.ts',
	'vitest.node.config.ts',
	'tsconfig-tools.json',
	'package.json',
]
const toolsTypecheckNonInputs = [
	'docs/contributing/index.md',
	'.github/workflows/validate.yml',
	'.cursor/rules/x.mdc',
]

function hashToolsTypecheckFile(
	patterns: ReadonlyArray<string>,
	file: string,
	hash: string,
) {
	return hashMatchedInputs(patterns, [{ file, hash }], '.')
}

test('tools:typecheck cache hash tracks tsc inputs and ignores docs, workflows, and CI', async () => {
	const patterns = await getTargetPatterns('tools', 'typecheck')
	const changes = (file: string) =>
		hashToolsTypecheckFile(patterns, file, 'after') !==
		hashToolsTypecheckFile(patterns, file, 'before')
	expect(toolsTypecheckInputs.filter((file) => !changes(file))).toEqual([])
	expect(toolsTypecheckNonInputs.filter(changes)).toEqual([])
	expect(includesCiEnv(await getDeclaredInputs('tools', 'typecheck'))).toBe(
		false,
	)
})

test('only suite targets key on CI so typecheck artifacts are shared', async () => {
	const keysOnCi: Record<string, boolean> = {}
	for (const target of [
		'test',
		'test-node',
		'test-workers',
		'test-mcp',
		'test-e2e',
		'typecheck',
		'typecheck-src',
		'typecheck-worker-test',
		'typecheck-client-test',
	]) {
		keysOnCi[target] = includesCiEnv(await getWorkerDeclaredInputs(target))
	}
	expect(keysOnCi).toEqual({
		test: true,
		'test-node': true,
		'test-workers': true,
		'test-mcp': true,
		'test-e2e': true,
		typecheck: false,
		'typecheck-src': false,
		'typecheck-worker-test': false,
		'typecheck-client-test': false,
	})
})

// The worker build bakes CLOUDFLARE_ENV, KODY_WRANGLER_CONFIG and the deploy
// commit SHA into its output, and prepare-e2e-env writes the developer's
// packages/worker/.env. Neither may replay or upload a cached artifact.
test('worker build and prepare-e2e-env never use the Nx cache', async () => {
	const project = await getProjectNode('worker')
	const targets = project.data.targets ?? {}
	expect(targets.build?.cache).toBe(false)
	expect(targets['prepare-e2e-env']?.cache).toBe(false)
	expect(targets['prepare-e2e-env']?.outputs ?? []).not.toContain(
		'{workspaceRoot}/packages/worker/.env',
	)
})

test.each([
	['test-node', 'MIGRATION_VALIDATION_BASE'],
	['test-node', 'KODY_UNIT_TEST_SHARD_SLOTS'],
	['test-workers', 'KODY_UNIT_TEST_SHARD_SLOTS'],
	['test-workers', 'KODY_WORKERS_TEST_GROUP'],
	['test-e2e', 'PLAYWRIGHT_BASE_URL'],
	['test-node', 'NODE_TEST_SHARD'],
	['test-workers', 'WORKERS_TEST_SHARD'],
	['test-e2e', 'E2E_SHARD'],
	['test-e2e', 'VITE_KODY_PERF_PROBE'],
])('%s includes %s in its cache key', async (target, env) => {
	expect(includesEnvInput(await getWorkerDeclaredInputs(target), env)).toBe(
		true,
	)
})

// Nx hashes project files and workspace files separately. A workspace
// exclusion can pass a glob-only test while the project still hashes the file.
test('the native task plan tracks installed code and isolates Node-only tests', async () => {
	const graph = await getProjectGraph()
	const inspector = new HashPlanInspector(graph)
	await inspector.init()
	const installFiles = [
		'.npmrc',
		'package-lock.json',
		'packages/worker/package.json',
		'tools/restore-stale-patches.ts',
		...readdirSync('patches')
			.filter((file) => file.endsWith('.patch'))
			.map((file) => `patches/${file}`),
	]
	function filesFor(project: string, target: string) {
		const name = `${project}:${target}`
		const plans = inspector.inspectTaskInputs({ project, target })
		const files = new Set(plans[name]!.files)
		expect(
			installFiles
				.filter((file) => !files.has(file))
				.map((file) => `${name} ${file}`),
		).toEqual([])
		return files
	}
	const nodeFiles = Array.from(filesFor('worker', 'test-node')).filter(
		(file) =>
			file.startsWith('packages/worker/') && /\.node\.test\.tsx?$/.test(file),
	)
	expect(nodeFiles.length).toBeGreaterThan(0)
	for (const target of ['test-workers', 'test-mcp', 'test-e2e']) {
		const files = filesFor('worker', target)
		expect(nodeFiles.filter((file) => files.has(file))).toEqual([])
	}
	for (const [name, project] of Object.entries(graph.nodes)) {
		for (const target of Object.keys(project.data.targets ?? {}))
			if (/^typecheck(?:-|$)/.test(target)) filesFor(name, target)
	}
})

test.each(['test-e2e', 'test-mcp', 'test-workers'])(
	'%s excludes unrelated Node tests but keeps shared code and user docs',
	async (target) => {
		const patterns = await getWorkerTargetPatterns(target)
		const changes = (file: string) =>
			hashMatchedInputs(patterns, [{ file, hash: 'before' }]) !==
			hashMatchedInputs(patterns, [{ file, hash: 'after' }])
		for (const path of [
			'docs/contributing/decisions/example.md',
			'tools/example.node.test.ts',
			'packages/worker/src/example.node.test.ts',
		])
			expect(changes(path)).toBe(false)
		for (const path of [
			'packages/worker/src/example.ts',
			'tools/ci/test-runtime.ts',
			'docs/guides/secrets.md',
			'package-lock.json',
		])
			expect(changes(path)).toBe(true)
	},
)

test('public styles affect browser checks and leave typechecking alone', async () => {
	const css = 'packages/worker/public/theme/app.css'
	for (const target of ['typecheck', 'typecheck-start', 'test-e2e']) {
		const patterns = await getWorkerTargetPatterns(target)
		const hash = (hash: string) =>
			hashMatchedInputs(patterns, [{ file: css, hash }])
		expect(hash('before') !== hash('after')).toBe(target === 'test-e2e')
	}
})
