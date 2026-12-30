import { spawn, spawnSync, type StdioOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
} from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { parse as parseYaml } from 'yaml'
import {
	envWithNodeHeapFloor,
	isExecutedDirectly,
	resolvePnpmCommand,
} from './node-runtime.ts'
import {
	createFileProvenanceStore,
	hasProvenanceCheck,
	hasUntrackedFiles,
	recordProvenanceCheck,
	treeShaForCommit,
	treeShaForWorktree,
	type GitHookProvenanceCheck,
	type ProvenanceStore,
} from './git-hook-provenance.ts'
import { validateConcurrency } from './validate-gate.ts'

/**
 * Docs-only commits/pushes skip expensive checks. Unreadable diffs fail closed.
 * Pre-commit keeps install and migration checks; pre-push runs CI's lint and
 * format checks, typechecks, runs Knip, and selects related unit tests unless
 * global inputs require the full suites. Paths whose pushed content matches
 * origin/main (merged-in main) are left to main's CI when picking unit tests.
 * Only full successful suites can record test:push provenance; a passing
 * related-tests run records its own provenance so a retried push of the same
 * tree (say, after the remote dropped the connection) does not rerun it.
 */

export type GitHookName = 'pre-commit' | 'pre-push'

type GitCommandResult = {
	status: number
	stdout: string
	stderr: string
}

export type GitRunner = (args: ReadonlyArray<string>) => GitCommandResult

export type GitHookCheckPlan = {
	runInstallCheck: boolean
	runLint: boolean
	runTypecheck: boolean
	runMigrationsCheck: boolean
	/**
	 * Pre-commit: false when no staged path touches migrations, so the open-PR
	 * prefix scan cannot block commits that add none.
	 */
	scanOpenPullRequestMigrations?: boolean
	runKnip: boolean
	runUnitTests: boolean
	runSkillsLockCheck: boolean
	/** Pre-push only: ADR numbers against other open pull requests (#4487). */
	runDecisionNumbersCheck: boolean
	/** Pre-push only: CI Static's soft-delete SQL scan, under a second (#4958). */
	runSoftDeleteReadFilterCheck: boolean
	summary: string
}

type PrePushUpdate = {
	localRef: string
	localSha: string
	remoteSha: string
}

const prePushLinePattern =
	/^(?<localRef>\S+) (?<localSha>[0-9a-f]{40}) (?<remoteRef>\S+) (?<remoteSha>[0-9a-f]{40})$/i

const markdownExtensionPattern = /\.(?:md|mdx|mdc)$/i

const licenseBasenamePattern =
	/^(?:license|licence|copying|notice)(?:\.(?:md|txt))?$/i

const newRefBaseCandidates = ['origin/HEAD', 'origin/main', 'main'] as const

const mainlineRefCandidates = ['origin/main', 'main'] as const

/** Heartbeat while a long hook script (test:push) inherits silence from vitest. */
export const gitHookProgressIntervalMs = 30_000

function normalizeHookPath(filePath: string) {
	// Git path output uses `/` even on Windows. A literal backslash is part of
	// the filename, so do not treat it as a separator.
	return filePath.replace(/^\.\//, '')
}

export function isDocsOnlyHookPath(filePath: string) {
	const path = normalizeHookPath(filePath)
	if (path.length === 0 || path.split('/').includes('..')) {
		return false
	}
	if (path.startsWith('docs/')) return true
	if (markdownExtensionPattern.test(path)) return true
	const basename = path.slice(path.lastIndexOf('/') + 1)
	return licenseBasenamePattern.test(basename)
}

export function planGitHookChecks(input: {
	hook: GitHookName
	paths: ReadonlyArray<string> | null
}): GitHookCheckPlan {
	switch (input.hook) {
		case 'pre-commit':
			return planPreCommit(input.paths)
		case 'pre-push':
			return planPrePush(input.paths)
		default: {
			const exhaustive: never = input.hook
			throw new Error(`Unhandled git hook: ${exhaustive}`)
		}
	}
}

export function hookScripts(plan: GitHookCheckPlan) {
	const scripts: Array<string> = []
	if (plan.runInstallCheck) scripts.push('install:check')
	if (plan.runLint) scripts.push('lint', 'format:check')
	if (plan.runTypecheck) scripts.push('typecheck')
	if (plan.runMigrationsCheck) {
		scripts.push(
			plan.scanOpenPullRequestMigrations === false
				? 'node tools/check-migrations.ts --skip-open-pull-requests'
				: 'migrations:check',
		)
	}
	if (plan.runSkillsLockCheck) scripts.push('node tools/check-skills-lock.ts')
	if (plan.runDecisionNumbersCheck) {
		scripts.push('node tools/check-decision-record-numbers.ts')
	}
	if (plan.runSoftDeleteReadFilterCheck) {
		scripts.push('node tools/soft-delete-read-filter.ts')
	}
	if (plan.runKnip) scripts.push('knip')
	if (plan.runUnitTests) scripts.push('test:push')
	return scripts
}

/** `grouped` prints a script's output in one piece when it exits. */
export type HookScriptOutput = 'inherit' | 'grouped'

export type HookPathListing =
	| { paths: ReadonlyArray<string>; unlistedReason: null }
	| { paths: null; unlistedReason: string }

export function listHookPaths(input: {
	hook: GitHookName
	git: GitRunner
	stdin?: string | null
}): ReadonlyArray<string> | null {
	return listHookPathListing(input).paths
}

export function listHookPathListing(input: {
	hook: GitHookName
	git: GitRunner
	stdin?: string | null
}): HookPathListing {
	switch (input.hook) {
		case 'pre-commit':
			return listDiffPathListing(input.git, [
				'diff',
				'--cached',
				'--name-only',
				'--no-renames',
				'-z',
			])
		case 'pre-push':
			return listPushedPaths(input.git, input.stdin ?? null)
		default: {
			const exhaustive: never = input.hook
			throw new Error(`Unhandled git hook: ${exhaustive}`)
		}
	}
}

export function pushedCommitShas(stdin: string | null): ReadonlyArray<string> {
	const updates = parsePrePushUpdates(stdin)
	if (updates === null) return []
	return updates
		.filter((update) => !isZeroSha(update.localSha))
		.map((update) => update.localSha)
}

function uniquePushedTreeSha(input: {
	git: GitRunner
	stdin?: string | null
}): string | null {
	const shas = pushedCommitShas(input.stdin ?? null)
	if (shas.length === 0) return null
	const trees: Array<string> = []
	for (const sha of shas) {
		const treeSha = treeShaForCommit(input.git, sha)
		if (!treeSha) return null
		trees.push(treeSha)
	}
	const unique = [...new Set(trees)]
	return unique.length === 1 ? unique[0]! : null
}

export function shouldSkipProvenanceCheck(input: {
	git: GitRunner
	stdin?: string | null
	store: ProvenanceStore
	check: GitHookProvenanceCheck
}): { skip: boolean; treeSha: string | null; reason: string | null } {
	const treeSha = uniquePushedTreeSha(input)
	if (!treeSha) {
		return { skip: false, treeSha: null, reason: null }
	}
	if (!hasProvenanceCheck(input.store, input.check, treeSha)) {
		return { skip: false, treeSha, reason: null }
	}
	return {
		skip: true,
		treeSha,
		reason: `pre-push: skipping ${input.check} (tree ${treeSha.slice(0, 12)} already green)`,
	}
}

export function shouldSkipTestPushForProvenance(input: {
	git: GitRunner
	stdin?: string | null
	store: ProvenanceStore
}): { skip: boolean; treeSha: string | null; reason: string | null } {
	return shouldSkipProvenanceCheck({ ...input, check: 'test:push' })
}

function worktreeHasUnstagedOrUntracked(porcelainStdout: string) {
	const porcelainLine = /^(?:\?\?|[ MADRCU!][ MADRCU!]) /
	for (const raw of porcelainStdout.split('\n')) {
		const line = raw.trimEnd()
		if (!porcelainLine.test(line)) continue
		if (line.startsWith('?? ')) return true
		// Porcelain XY: second column is worktree; space means clean.
		if (line[1] !== ' ') return true
	}
	return false
}

/**
 * Typecheck the index (staged tree) in a detached worktree so the user's
 * worktree is never mutated (#3695). Unstaged / untracked files stay put.
 */
export async function withStagedTreeForTypecheck<T>(input: {
	git: GitRunner
	/** Optional cwd is the staged-tree worktree path when isolation is active. */
	run: (cwd?: string) => T | Promise<T>
	log?: (message: string) => void
	/** Repo root for the temporary worktree (tests inject a temp root). */
	repoRoot?: string
}): Promise<T> {
	const log = input.log ?? (() => {})
	const repoRoot = input.repoRoot ?? process.cwd()
	const status = input.git(['status', '--porcelain', '-uall'])
	if (status.status !== 0) {
		log('pre-commit: could not read worktree status; typechecking as-is')
		return input.run()
	}
	if (!worktreeHasUnstagedOrUntracked(status.stdout)) {
		return input.run()
	}

	const writeTree = input.git(['write-tree'])
	if (writeTree.status !== 0) {
		log(
			`pre-commit: git write-tree failed (${writeTree.stderr.trim() || 'unknown'}); refusing to typecheck a dirty worktree as-is`,
		)
		return 1 as T
	}
	const indexTree = writeTree.stdout.trim()
	if (!/^[0-9a-f]{40}$/i.test(indexTree)) {
		log(
			'pre-commit: git write-tree returned no tree SHA; refusing to typecheck a dirty worktree as-is',
		)
		return 1 as T
	}

	// Pin identity via -c so Cloud Agent / fresh clones without user.* still
	// get a staged tree; never fall back to typechecking the dirty worktree.
	const commitTree = input.git([
		'-c',
		'user.email=kody-pre-commit@localhost',
		'-c',
		'user.name=kody-pre-commit',
		'commit-tree',
		indexTree,
		'-m',
		'kody-pre-commit-typecheck',
	])
	if (commitTree.status !== 0) {
		log(
			`pre-commit: git commit-tree failed (${commitTree.stderr.trim() || 'unknown'}); refusing to typecheck a dirty worktree as-is`,
		)
		return 1 as T
	}
	const stagedCommit = commitTree.stdout.trim()
	if (!/^[0-9a-f]{40}$/i.test(stagedCommit)) {
		log(
			'pre-commit: git commit-tree returned no commit; refusing to typecheck a dirty worktree as-is',
		)
		return 1 as T
	}

	const tmpRoot = join(repoRoot, '.tmp')
	mkdirSync(tmpRoot, { recursive: true })
	const worktreePath = join(
		tmpRoot,
		`pre-commit-typecheck-${process.pid}-${stagedCommit.slice(0, 8)}`,
	)
	if (existsSync(worktreePath)) {
		rmSync(worktreePath, { recursive: true, force: true })
	}

	log(
		`pre-commit: typechecking staged tree in ${worktreePath} (index ${indexTree.slice(0, 12)})`,
	)
	// worktree add/remove must not inherit pre-commit GIT_INDEX_FILE — that
	// alternate index can be clobbered while the worktree is initialized, so
	// the hook would typecheck one tree and commit another.
	const add = gitWithoutIndexFile(input.git, [
		'worktree',
		'add',
		'--detach',
		worktreePath,
		stagedCommit,
	])
	if (add.status !== 0) {
		log(
			`pre-commit: git worktree add failed (${add.stderr.trim() || add.stdout.trim() || 'unknown'}); refusing to typecheck a dirty worktree as-is`,
		)
		return 1 as T
	}

	// pnpm gives each workspace package its own packages/<name>/node_modules,
	// so link every installed node_modules, not just the root.
	const nodeModulesDirs = listInstalledNodeModulesDirs(repoRoot)
	for (const relative of nodeModulesDirs) {
		const worktreeNodeModules = join(worktreePath, relative)
		if (existsSync(worktreeNodeModules)) continue
		try {
			mkdirSync(dirname(worktreeNodeModules), { recursive: true })
			symlinkSync(join(repoRoot, relative), worktreeNodeModules, 'junction')
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			log(
				`pre-commit: could not link ${relative} into staged worktree (${message})`,
			)
			removeStagedTypecheckWorktree(
				input.git,
				worktreePath,
				nodeModulesDirs,
				log,
			)
			return 1 as T
		}
	}

	try {
		return await input.run(worktreePath)
	} finally {
		removeStagedTypecheckWorktree(input.git, worktreePath, nodeModulesDirs, log)
	}
}

export function listInstalledNodeModulesDirs(repoRoot: string): Array<string> {
	const dirs: Array<string> = []
	if (existsSync(join(repoRoot, 'node_modules'))) dirs.push('node_modules')
	let workspaces: unknown = []
	try {
		const config = parseYaml(
			readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8'),
		) as { packages?: unknown } | null
		workspaces = config?.packages ?? []
	} catch {
		return dirs
	}
	if (!Array.isArray(workspaces)) return dirs
	for (const pattern of workspaces) {
		if (typeof pattern !== 'string') continue
		const workspaceDirs = pattern.endsWith('/*')
			? listChildDirs(repoRoot, pattern.slice(0, -2))
			: [pattern]
		for (const workspaceDir of workspaceDirs) {
			const relative = join(workspaceDir, 'node_modules')
			if (existsSync(join(repoRoot, relative))) dirs.push(relative)
		}
	}
	return dirs
}

function listChildDirs(repoRoot: string, parent: string): Array<string> {
	try {
		return readdirSync(join(repoRoot, parent), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => join(parent, entry.name))
	} catch {
		return []
	}
}

function removeStagedTypecheckWorktree(
	git: GitRunner,
	worktreePath: string,
	nodeModulesDirs: ReadonlyArray<string>,
	log: (message: string) => void,
) {
	// Drop the junctions/symlinks first so recursive deletes (and older Git
	// for Windows worktree remove) cannot traverse into the real
	// repo node_modules.
	for (const relative of nodeModulesDirs) {
		try {
			rmSync(join(worktreePath, relative), { force: true })
		} catch {
			// Missing link is fine.
		}
	}
	const remove = gitWithoutIndexFile(git, [
		'worktree',
		'remove',
		'--force',
		worktreePath,
	])
	if (remove.status !== 0) {
		log(
			`pre-commit: warning: git worktree remove failed (${remove.stderr.trim() || remove.stdout.trim() || 'unknown'}); removing ${worktreePath} from disk`,
		)
		try {
			rmSync(worktreePath, { recursive: true, force: true })
		} catch {
			// Best-effort.
		}
		gitWithoutIndexFile(git, ['worktree', 'prune'])
	}
}

/**
 * Run git with `GIT_INDEX_FILE` cleared. Pre-commit may set an alternate
 * index; `git worktree add/remove` must not rewrite it.
 */
function gitWithoutIndexFile(
	git: GitRunner,
	args: ReadonlyArray<string>,
): GitCommandResult {
	const previous = process.env.GIT_INDEX_FILE
	delete process.env.GIT_INDEX_FILE
	try {
		return git(args)
	} finally {
		if (previous === undefined) {
			delete process.env.GIT_INDEX_FILE
		} else {
			process.env.GIT_INDEX_FILE = previous
		}
	}
}

export function isGlobalHookTestPath(filePath: string) {
	const path = normalizeHookPath(filePath)
	const basename = path.slice(path.lastIndexOf('/') + 1)
	return (
		/^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest.*\.ts|vite\.config\.ts|tsconfig.*|wrangler.*\.jsonc|nx\.json|project\.json)$/.test(
			basename,
		) ||
		path.startsWith('tools/vitest-global-setup') ||
		path.startsWith('patches/') ||
		/(?:^|\/)migrations(?:\/|$)/.test(path)
	)
}

/**
 * Drops pushed paths whose content at every pushed tip equals the mainline
 * ref (`origin/main`, else `main`). Those changes came from merging main, and
 * main's own CI already ran their tests. Without a mainline ref the paths are
 * returned unchanged.
 */
export function withoutMainlinePaths(input: {
	git: GitRunner
	stdin: string | null
	paths: ReadonlyArray<string>
	log?: (message: string) => void
}): ReadonlyArray<string> {
	const updates = parsePrePushUpdates(input.stdin)
	if (updates === null) return input.paths
	const mainline = mainlineRefCandidates.find(
		(candidate) =>
			input.git(['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`])
				.status === 0,
	)
	if (!mainline) return input.paths
	const differing = new Set<string>()
	for (const update of updates) {
		if (isZeroSha(update.localSha)) continue
		const diff = listDiffPaths(input.git, [
			'diff',
			'--name-only',
			'--no-renames',
			'-z',
			mainline,
			update.localSha,
		])
		if (diff === null) return input.paths
		for (const path of diff) differing.add(path)
	}
	const kept = input.paths.filter((path) => differing.has(path))
	const dropped = input.paths.length - kept.length
	if (dropped > 0) {
		input.log?.(
			`pre-push: leaving ${dropped} path${dropped === 1 ? '' : 's'} identical to ${mainline} to main's CI for unit tests`,
		)
	}
	return kept
}

export function relatedHookTestPaths(paths: ReadonlyArray<string>) {
	return paths.filter((path) => /\.[cm]?[jt]sx?$/.test(path))
}

function nativeTestWorkspace(filePath: string) {
	const path = normalizeHookPath(filePath)
	if (path.startsWith('packages/cli/')) return 'packages/cli'
	if (path.startsWith('packages/desktop/')) return 'packages/desktop'
	return null
}

export function nativeHookTestScripts(
	paths: ReadonlyArray<string> | null,
	platform = process.platform,
) {
	const workspaces = paths
		? new Set(
				paths
					.filter((path) => !skipsPrePushUnitTests(path))
					.map(nativeTestWorkspace),
			)
		: new Set(['packages/cli', 'packages/desktop'])
	return [...workspaces].flatMap((workspace) => {
		if (!workspace) return []
		const script =
			workspace === 'packages/cli' && platform === 'win32'
				? 'test:windows'
				: 'test'
		const command = `--dir ${workspace} ${script}`
		return workspace === 'packages/cli' && script === 'test'
			? ['test:e2e:ensure', command]
			: [command]
	})
}

/**
 * Groups scripts that may run together. Static checks only read the tree, and
 * the two related-test projects run three workers each. Full suites and the
 * CLI and desktop tests keep the machine to themselves. Machines that
 * `validate` treats as small run everything one at a time.
 */
export function hookScriptBatches(
	scripts: ReadonlyArray<string>,
	parallel: boolean,
): Array<Array<string>> {
	const batches: Array<Array<string>> = []
	let previous: string | null = null
	for (const script of scripts) {
		const kind = isRelatedTestScript(script)
			? 'related'
			: /^(?:test|--dir )/.test(script)
				? null
				: 'static'
		if (parallel && kind !== null && kind === previous) {
			batches.at(-1)!.push(script)
		} else {
			batches.push([script])
		}
		previous = kind
	}
	return batches
}

function hookMachineRunsParallel() {
	return (
		validateConcurrency({
			availableParallelism: availableParallelism(),
			totalMemoryBytes: totalmem(),
		}).suite !== 1
	)
}

export async function runGitHookChecks(input: {
	hook: GitHookName
	stdin?: string | null
	git?: GitRunner
	runScript?: (
		script: string,
		cwd?: string,
		paths?: ReadonlyArray<string>,
		output?: HookScriptOutput,
	) => number | Promise<number>
	parallel?: boolean
	log?: (message: string) => void
	provenance?: ProvenanceStore
	now?: () => number
	progressIntervalMs?: number
}) {
	const git = input.git ?? defaultGit
	const runScript = input.runScript ?? defaultRunNpmScript
	const log = input.log ?? console.log
	const provenance = input.provenance ?? createFileProvenanceStore()
	const now = input.now ?? Date.now
	const progressIntervalMs =
		input.progressIntervalMs ?? gitHookProgressIntervalMs
	const listing = listHookPathListing({
		hook: input.hook,
		git,
		stdin: input.stdin,
	})
	const paths = listing.paths
	const plan = planGitHookChecks({ hook: input.hook, paths })
	log(plan.summary)
	if (listing.unlistedReason !== null) {
		log(`${input.hook}: could not list paths: ${listing.unlistedReason}`)
	}

	let scripts = hookScripts(plan)
	let relatedPaths: ReadonlyArray<string> | null = null
	if (input.hook === 'pre-push') {
		const testPaths =
			plan.runUnitTests && paths !== null
				? withoutMainlinePaths({ git, stdin: input.stdin ?? null, paths, log })
				: paths
		if (plan.runUnitTests) scripts.push(...nativeHookTestScripts(testPaths))
		if (scripts.includes('knip')) {
			const skipKnip = shouldSkipProvenanceCheck({
				git,
				stdin: input.stdin,
				store: provenance,
				check: 'knip',
			})
			if (skipKnip.skip && skipKnip.reason) {
				log(skipKnip.reason)
				scripts = scripts.filter((script) => script !== 'knip')
			}
		}
		if (scripts.includes('test:push')) {
			const skipTests = shouldSkipProvenanceCheck({
				git,
				stdin: input.stdin,
				store: provenance,
				check: 'test:push',
			})
			if (skipTests.skip && skipTests.reason) {
				log(skipTests.reason)
				scripts = scripts.filter((script) => script !== 'test:push')
			}
		}
		const globalTestPaths =
			scripts.includes('test:push') && testPaths
				? testPaths.filter(isGlobalHookTestPath)
				: []
		if (globalTestPaths.length > 0) {
			log(
				`pre-push: full test:push because global test inputs changed (${formatPathList(globalTestPaths)})`,
			)
		}
		if (
			scripts.includes('test:push') &&
			testPaths &&
			globalTestPaths.length === 0
		) {
			const listed = listPushedPaths(git, input.stdin ?? null, true)
			const nonDeleted =
				listed.paths === null
					? null
					: listed.paths.filter((path) => testPaths.includes(path))
			if (nonDeleted !== null) {
				relatedPaths = relatedHookTestPaths(nonDeleted)
				if (
					relatedPaths.length > 0 ||
					nonDeleted.every(skipsPrePushUnitTests)
				) {
					scripts = scripts.flatMap((script) =>
						script === 'test:push'
							? relatedPaths!.length > 0
								? [
										'vitest related --project node-unit',
										'vitest related --project workers-unit',
									]
								: []
							: [script],
					)
					log(
						relatedPaths.length > 0
							? `pre-push: related tests for ${relatedPaths.length} source path${relatedPaths.length === 1 ? '' : 's'} changed since ${pushBaseSummary(git, input.stdin ?? null)} (${formatPathList(relatedPaths)}); a pass skips them on the next push of this tree, not test:push`
							: 'pre-push: skipping unit tests (no pushed source paths differ from main)',
					)
				}
			}
			scripts = scripts.filter((script) => {
				if (!isRelatedTestScript(script)) return true
				const skipRelated = shouldSkipProvenanceCheck({
					git,
					stdin: input.stdin,
					store: provenance,
					check: relatedTestProvenanceCheck(script, relatedPaths ?? []),
				})
				if (skipRelated.skip && skipRelated.reason) log(skipRelated.reason)
				return !skipRelated.skip
			})
			if (scripts.includes('test:push')) {
				log(
					listed.unlistedReason !== null
						? `pre-push: full test:push because pushed paths could not be listed (${listed.unlistedReason})`
						: 'pre-push: full test:push because no pushed path is JS/TS source with related tests',
				)
			}
		}
	}

	const runOne = async (script: string, output: HookScriptOutput) => {
		const started = now()
		const label = hookCommandLabel(script)
		log(`hook: starting ${label}`)
		const heartbeat = setInterval(() => {
			const elapsedSec = Math.max(1, Math.round((now() - started) / 1000))
			log(`hook: still running ${label} (${elapsedSec}s)`)
		}, progressIntervalMs)
		// Unref so a stuck interval cannot keep the process alive after exit.
		heartbeat.unref?.()
		let status: number
		// Provenance must bind to the tree that was actually tested, not
		// whatever commit tips appear on stdin (#3745 review). Skip the
		// fingerprint when stdin has no pushable SHAs (blank / delete-only).
		const recordsProvenance =
			script === 'test:push' || script === 'knip' || isRelatedTestScript(script)
		const pushShas = recordsProvenance
			? pushedCommitShas(input.stdin ?? null)
			: []
		const testedTreeBefore =
			pushShas.length > 0 ? treeShaForWorktree(git) : null
		try {
			if (input.hook === 'pre-commit' && script === 'typecheck') {
				status = await withStagedTreeForTypecheck({
					git,
					log,
					run: (cwd) => runScript(script, cwd),
				})
			} else {
				status = await runScript(
					script,
					undefined,
					isRelatedTestScript(script) ? (relatedPaths ?? []) : undefined,
					output,
				)
			}
		} finally {
			clearInterval(heartbeat)
		}
		const elapsedSec = Math.max(0, Math.round((now() - started) / 1000))
		log(`hook: finished ${label} in ${elapsedSec}s (exit ${status})`)
		if (status !== 0) {
			if (script === 'knip') {
				log(
					'pre-push: knip failed. Run `pnpm run knip` and fix unused files, exports, or types before pushing.',
				)
			}
			return status
		}
		if (recordsProvenance && pushShas.length > 0) {
			if (hasUntrackedFiles(git)) {
				log(
					`pre-push: not recording ${script} provenance (untracked files present; stash create cannot fingerprint them)`,
				)
				return 0
			}
			const testedTreeAfter = treeShaForWorktree(git)
			if (
				!testedTreeBefore ||
				!testedTreeAfter ||
				testedTreeBefore !== testedTreeAfter
			) {
				log(
					`pre-push: not recording ${script} provenance (worktree changed during the run or could not be fingerprinted)`,
				)
				return 0
			}
			for (const sha of pushShas) {
				const commitTree = treeShaForCommit(git, sha)
				if (!commitTree || commitTree !== testedTreeAfter) continue
				recordProvenanceCheck(provenance, {
					check: isRelatedTestScript(script)
						? relatedTestProvenanceCheck(script, relatedPaths ?? [])
						: script === 'knip'
							? 'knip'
							: 'test:push',
					treeSha: commitTree,
					source: 'pre-push',
				})
			}
		}
		return 0
	}

	const parallel = input.parallel ?? hookMachineRunsParallel()
	for (const batch of hookScriptBatches(
		scripts,
		input.hook === 'pre-push' && parallel,
	)) {
		const output = batch.length > 1 ? 'grouped' : 'inherit'
		// Let the whole batch finish so one push reports every failure in it.
		const statuses = await Promise.all(
			batch.map((script) =>
				// A check that throws must not end the hook while others still run.
				runOne(script, output).catch((error: unknown) => {
					log(`hook: ${hookCommandLabel(script)} threw: ${String(error)}`)
					return 1
				}),
			),
		)
		const failed = batch.filter((_, index) => statuses[index] !== 0)
		if (failed.length > 0) {
			log(`hook: failed ${failed.map(hookCommandLabel).join(', ')}`)
			return statuses.find((status) => status !== 0)!
		}
	}
	return 0
}

function isRelatedTestScript(
	script: string,
): script is `vitest related --project ${string}` {
	return script.startsWith('vitest related --project ')
}

/** A related run only vouches for the same tree and the same selected paths. */
function relatedTestProvenanceCheck(
	script: `vitest related --project ${string}`,
	paths: ReadonlyArray<string>,
): GitHookProvenanceCheck {
	const selection = createHash('sha256')
		.update(JSON.stringify([...new Set(paths)].sort()))
		.digest('hex')
	return `${script} paths:${selection}`
}

function planPreCommit(paths: ReadonlyArray<string> | null): GitHookCheckPlan {
	if (paths === null) {
		return {
			runInstallCheck: true,
			runLint: false,
			runTypecheck: false,
			runMigrationsCheck: true,
			runKnip: false,
			runUnitTests: false,
			runSkillsLockCheck: false,
			runDecisionNumbersCheck: false,
			runSoftDeleteReadFilterCheck: false,
			summary:
				'pre-commit: running install:check and migrations:check (could not list staged paths)',
		}
	}
	if (paths.every(isDocsOnlyHookPath)) {
		return {
			runInstallCheck: false,
			runLint: false,
			runTypecheck: false,
			runMigrationsCheck: false,
			runKnip: false,
			runUnitTests: false,
			runSkillsLockCheck: false,
			runDecisionNumbersCheck: false,
			runSoftDeleteReadFilterCheck: false,
			summary: `pre-commit: skipping install:check and migrations:check (${docsOnlySummary(paths)})`,
		}
	}
	return {
		runInstallCheck: true,
		runLint: false,
		runTypecheck: false,
		runMigrationsCheck: true,
		scanOpenPullRequestMigrations: paths.some(isMigrationHookPath),
		runKnip: false,
		runUnitTests: false,
		runSkillsLockCheck: false,
		runDecisionNumbersCheck: false,
		runSoftDeleteReadFilterCheck: false,
		summary: `pre-commit: running install:check and migrations:check (${codePathSummary(paths)})`,
	}
}

function planPrePush(paths: ReadonlyArray<string> | null): GitHookCheckPlan {
	const plan = planPrePushWithoutDecisions(paths)
	const runDecisionNumbersCheck =
		paths === null || paths.some(isDecisionRecordHookPath)
	return {
		...plan,
		runDecisionNumbersCheck,
		runSoftDeleteReadFilterCheck:
			paths === null || paths.some(isSoftDeleteReadFilterHookPath),
		summary: runDecisionNumbersCheck
			? `${plan.summary}; checking decision numbers against open pull requests`
			: plan.summary,
	}
}

/** Inputs of `tools/soft-delete-read-filter.ts` (its scan roots and itself). */
export function isSoftDeleteReadFilterHookPath(filePath: string) {
	const path = normalizeHookPath(filePath)
	return (
		path === 'tools/soft-delete-read-filter.ts' ||
		(/^packages\/(?:worker|jobs-worker)\/src\//.test(path) &&
			/\.[cm]?[jt]sx?$/.test(path))
	)
}

/** Migration files, their ledger, and the checker's own sources. */
export function isMigrationHookPath(filePath: string) {
	const path = normalizeHookPath(filePath)
	return (
		/(?:^|\/)migrations\//.test(path) ||
		path.startsWith('tools/migration-ledger/') ||
		path === 'tools/migration-repairs.json' ||
		path === 'tools/check-migrations.ts' ||
		path === 'tools/open-pull-request-migration-prefixes.ts'
	)
}

export function isDecisionRecordHookPath(filePath: string) {
	return /^docs\/contributing\/decisions\/\d{4}-[^/]+\.md$/.test(
		normalizeHookPath(filePath),
	)
}

function planPrePushWithoutDecisions(
	paths: ReadonlyArray<string> | null,
): Omit<
	GitHookCheckPlan,
	'runDecisionNumbersCheck' | 'runSoftDeleteReadFilterCheck'
> {
	if (paths === null) {
		return {
			runInstallCheck: false,
			runLint: true,
			runTypecheck: true,
			runMigrationsCheck: false,
			runKnip: true,
			runUnitTests: true,
			runSkillsLockCheck: true,
			summary:
				'pre-push: running lint, format, typecheck, knip, test:push, and skills-lock (could not list pushed paths)',
		}
	}
	const skillsLock = paths.some(isSkillsLockHookPath)
	// skills-lock.json is not markdown. Markdown under .agents/skills/ is
	// already docs-only. Executable skill scripts (.mjs, tests) are not, so
	// they still run knip and test:push.
	if (paths.every(skipsPrePushUnitTests)) {
		if (skillsLock) {
			return {
				runInstallCheck: false,
				runLint: false,
				runTypecheck: false,
				runMigrationsCheck: false,
				runKnip: false,
				runUnitTests: false,
				runSkillsLockCheck: true,
				summary: `pre-push: running skills-lock (${skillsLockPathSummary(paths)})`,
			}
		}
		return {
			runInstallCheck: false,
			runLint: false,
			runTypecheck: false,
			runMigrationsCheck: false,
			runKnip: false,
			runUnitTests: false,
			runSkillsLockCheck: false,
			summary: `pre-push: skipping typecheck, knip and test:push (${docsOnlySummary(paths)})`,
		}
	}
	return {
		runInstallCheck: false,
		runLint: true,
		runTypecheck: true,
		runMigrationsCheck: false,
		runKnip: true,
		runUnitTests: true,
		runSkillsLockCheck: skillsLock,
		summary: skillsLock
			? `pre-push: running skills-lock, lint, format, typecheck, knip, and tests (${codePathSummary(paths)})`
			: `pre-push: running lint, format, typecheck, knip and tests (${codePathSummary(paths)})`,
	}
}

export function isSkillsLockHookPath(filePath: string) {
	const normalized = normalizeHookPath(filePath)
	return (
		normalized === 'skills-lock.json' ||
		normalized.startsWith('.agents/skills/')
	)
}

function skipsPrePushUnitTests(filePath: string) {
	return (
		isDocsOnlyHookPath(filePath) ||
		normalizeHookPath(filePath) === 'skills-lock.json'
	)
}

function skillsLockPathSummary(paths: ReadonlyArray<string>) {
	const skillPaths = paths.filter(isSkillsLockHookPath).sort()
	return skillPaths[0] ?? 'skills-lock.json'
}

function docsOnlySummary(paths: ReadonlyArray<string>) {
	if (paths.length === 0) return 'no file changes'
	const count = String(paths.length)
	return `${count} docs-only path${paths.length === 1 ? '' : 's'}`
}

function formatPathList(paths: ReadonlyArray<string>) {
	const shown = paths.slice(0, 3).join(', ')
	return paths.length > 3 ? `${shown}, +${paths.length - 3} more` : shown
}

function codePathSummary(paths: ReadonlyArray<string>) {
	const codePaths = paths.filter((path) => !isDocsOnlyHookPath(path)).sort()
	return codePaths[0] ?? 'a non-docs path'
}

/** Where the pushed diff starts: the remote tip, or a new branch's base. */
function pushBaseSummary(git: GitRunner, stdin: string | null) {
	const bases = new Set<string>()
	for (const update of parsePrePushUpdates(stdin) ?? []) {
		if (isZeroSha(update.localSha)) continue
		if (!isZeroSha(update.remoteSha)) {
			bases.add(`the pushed ${update.remoteSha.slice(0, 12)}`)
			continue
		}
		const base = resolveNewRefBase(git, update.localRef, update.localSha)
		bases.add(
			base === null
				? 'an unknown base'
				: /^[0-9a-f]{40}$/i.test(base)
					? `the merge base ${base.slice(0, 12)}`
					: `the tip of ${base} (no merge base in this shallow clone)`,
		)
	}
	return [...bases].join(', ') || 'the remote'
}

function listPushedPaths(
	git: GitRunner,
	stdin: string | null,
	nonDeleted = false,
): HookPathListing {
	const updates = parsePrePushUpdates(stdin)
	if (updates === null) {
		return {
			paths: null,
			unlistedReason:
				stdin === null
					? 'git sent no pre-push stdin'
					: 'pre-push stdin has a line that is not `<local ref> <sha> <remote ref> <sha>`',
		}
	}

	const paths = new Set<string>()
	for (const update of updates) {
		if (isZeroSha(update.localSha)) continue
		const from = isZeroSha(update.remoteSha)
			? resolveNewRefBase(git, update.localRef, update.localSha)
			: update.remoteSha
		if (from === null) {
			return {
				paths: null,
				unlistedReason: `new branch ${update.localRef} has no ${newRefBaseCandidates.join(', ')} ref to diff against`,
			}
		}
		const diff = listDiffPathListing(git, [
			'diff',
			'--name-only',
			'--no-renames',
			'-z',
			...(nonDeleted ? ['--diff-filter=d'] : []),
			from,
			update.localSha,
		])
		if (diff.paths === null) return diff
		for (const path of diff.paths) paths.add(path)
	}
	return { paths: [...paths].sort(), unlistedReason: null }
}

export function parsePrePushUpdates(
	stdin: string | null,
): ReadonlyArray<PrePushUpdate> | null {
	if (stdin === null) return null
	const updates: Array<PrePushUpdate> = []
	for (const rawLine of stdin.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (line.length === 0) continue
		const match = prePushLinePattern.exec(line)
		const localRef = match?.groups?.localRef
		const localSha = match?.groups?.localSha
		const remoteSha = match?.groups?.remoteSha
		if (!localRef || !localSha || !remoteSha) return null
		updates.push({ localRef, localSha, remoteSha })
	}
	// Git sends no lines when every ref is already up to date: nothing to push.
	return updates
}

/**
 * A new branch diffs from its merge-base with mainline. A shallow clone
 * (Cloud Agent VMs) that later fetched main shares no commit with it, so
 * `git merge-base` finds nothing; diff against the mainline tip then (#4775).
 * That can over-list main drift, which only widens the related tests.
 */
function resolveNewRefBase(
	git: GitRunner,
	localRef: string,
	localSha: string,
): string | null {
	const localBranch = localRef.startsWith('refs/heads/')
		? localRef.slice('refs/heads/'.length)
		: null
	for (const candidate of newRefBaseCandidates) {
		if (candidate === localBranch) continue
		const resolved = git([
			'rev-parse',
			'--verify',
			'--quiet',
			`${candidate}^{commit}`,
		])
		if (resolved.status !== 0) continue
		const base = git(['merge-base', candidate, localSha])
		const sha = base.status === 0 ? base.stdout.trim() : ''
		return /^[0-9a-f]{40}$/i.test(sha) ? sha : candidate
	}
	return null
}

function listDiffPaths(
	git: GitRunner,
	args: ReadonlyArray<string>,
): ReadonlyArray<string> | null {
	return listDiffPathListing(git, args).paths
}

function listDiffPathListing(
	git: GitRunner,
	args: ReadonlyArray<string>,
): HookPathListing {
	const result = git(args)
	if (result.status !== 0) {
		const detail =
			result.stderr.trim().split('\n')[0] || `exit ${result.status}`
		return {
			paths: null,
			unlistedReason: `git ${args.join(' ')} failed (${detail})`,
		}
	}
	const paths = result.stdout
		.split('\0')
		.map((path) => normalizeHookPath(path))
		.filter((path) => path.length > 0)
	return { paths: [...new Set(paths)].sort(), unlistedReason: null }
}

function isZeroSha(sha: string) {
	return /^0{40}$/i.test(sha)
}

function defaultGit(args: ReadonlyArray<string>): GitCommandResult {
	const env =
		args[0] === 'worktree'
			? (() => {
					const next = { ...process.env }
					delete next.GIT_INDEX_FILE
					return next
				})()
			: undefined
	const result = spawnSync('git', args, {
		encoding: 'utf8',
		...(env ? { env } : {}),
	})
	return {
		status: result.status ?? 1,
		stdout: result.stdout ?? '',
		stderr: result.stderr ?? '',
	}
}

export function gitHookScriptEnv(source: NodeJS.ProcessEnv = process.env) {
	const result = defaultGit(['rev-parse', '--local-env-vars'])
	if (result.status !== 0) {
		throw new Error(
			'Could not isolate Git hook checks from repository environment',
		)
	}
	const env = { ...source }
	// Tests create foreign repositories. Inherited worktree variables would
	// redirect their Git commands back into the repository being pushed.
	for (const name of result.stdout.trim().split(/\s+/)) delete env[name]
	return envWithNodeHeapFloor(env)
}

/** Label for progress logs (`pnpm run X` or a bare `node …` command). */
export function hookCommandLabel(script: string) {
	return script.startsWith('node ') || script.startsWith('vitest related ')
		? script
		: `pnpm run ${script}`
}

const vitestWorkerCrashPattern =
	/Worker exited unexpectedly|Timeout waiting for worker to respond/
const vitestFailedSummaryPattern = /^\s*(?:Test Files|Tests)\s+.*\b\d+ failed\b/
const vitestUnhandledHeadingPattern = /Unhandled (?:Error|Rejection)(?!s)/
const vitestSectionRulePattern = /^\s*\u23af{3,}/

/**
 * Streams Vitest output line by line so a long report cannot evict the failed
 * summary. Each `Unhandled Error` section must be the worker crash itself;
 * any other unhandled error blocks the retry.
 */
export function createVitestCrashScanner() {
	let carry = ''
	let sawCrash = false
	let sawFailure = false
	let section: { hasCrash: boolean } | null = null
	const closeSection = () => {
		if (section && !section.hasCrash) sawFailure = true
		section = null
	}
	const scanLine = (line: string) => {
		const plain = stripVTControlCharacters(line)
		if (vitestFailedSummaryPattern.test(plain)) sawFailure = true
		const isCrash = vitestWorkerCrashPattern.test(plain)
		if (isCrash) sawCrash = true
		if (vitestUnhandledHeadingPattern.test(plain)) {
			closeSection()
			section = { hasCrash: false }
		} else if (section && vitestSectionRulePattern.test(plain)) {
			closeSection()
		}
		if (section && isCrash) section.hasCrash = true
	}
	return {
		write(chunk: string) {
			const lines = (carry + chunk).split('\n')
			carry = lines.pop() ?? ''
			for (const line of lines) scanLine(line)
		},
		finish() {
			if (carry) {
				scanLine(carry)
				carry = ''
			}
			closeSection()
			return { sawCrash, sawFailure }
		},
	}
}

/**
 * A Vitest pool worker that times out while terminating crashes the run with
 * no failed test (#4809). Real test failures still print a failed summary.
 */
export function isVitestWorkerCrashWithoutFailures(output: string) {
	const scanner = createVitestCrashScanner()
	scanner.write(output)
	const { sawCrash, sawFailure } = scanner.finish()
	return sawCrash && !sawFailure
}

export async function runVitestWithWorkerCrashRetry(input: {
	label: string
	runOnce: () => Promise<{ code: number; workerCrashWithoutFailures: boolean }>
	log?: (message: string) => void
}) {
	const log = input.log ?? console.log
	const first = await input.runOnce()
	if (first.code === 0 || !first.workerCrashWithoutFailures) {
		return first.code
	}
	log(
		`hook: ${input.label} crashed on a Vitest worker exit with no failed test; retrying once`,
	)
	return (await input.runOnce()).code
}

function runVitestRelatedOnce(
	project: string,
	paths: ReadonlyArray<string>,
	cwd: string | undefined,
	output: HookScriptOutput,
): Promise<{ code: number; workerCrashWithoutFailures: boolean }> {
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[
				fileURLToPath(new URL('./vitest-related-observed.ts', import.meta.url)),
				'--project',
				project,
				...paths.map((path) => resolvePath(path)),
			],
			{
				stdio: ['inherit', 'pipe', 'pipe'],
				env: {
					...gitHookScriptEnv(),
					CI: '1',
					...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}),
				},
				cwd,
			},
		)
		const scanners = [createVitestCrashScanner(), createVitestCrashScanner()]
		const chunks: Array<Buffer> = []
		const tee =
			(target: NodeJS.WriteStream, scanner: (typeof scanners)[number]) =>
			(chunk: Buffer) => {
				if (output === 'grouped') chunks.push(chunk)
				else target.write(chunk)
				scanner.write(chunk.toString('utf8'))
			}
		const result = (code: number) => {
			process.stdout.write(Buffer.concat(chunks.splice(0)))
			const states = scanners.map((scanner) => scanner.finish())
			return {
				code,
				workerCrashWithoutFailures:
					states.some((state) => state.sawCrash) &&
					!states.some((state) => state.sawFailure),
			}
		}
		child.stdout?.on('data', tee(process.stdout, scanners[0]!))
		child.stderr?.on('data', tee(process.stderr, scanners[1]!))
		child.once('error', (error) => {
			console.error(error.message)
			resolve(result(1))
		})
		child.once('close', (code) => {
			resolve(result(code ?? 1))
		})
	})
}

function defaultRunNpmScript(
	script: string,
	cwd?: string,
	paths: ReadonlyArray<string> = [],
	output: HookScriptOutput = 'inherit',
): Promise<number> {
	if (script.startsWith('vitest related --project ')) {
		const project = script.slice('vitest related --project '.length)
		return runVitestWithWorkerCrashRetry({
			label: script,
			runOnce: () => runVitestRelatedOnce(project, paths, cwd, output),
		})
	}
	const stdio: StdioOptions =
		output === 'grouped' ? ['ignore', 'pipe', 'pipe'] : 'inherit'
	return new Promise((resolve) => {
		const chunks: Array<Buffer> = []
		const child = script.startsWith('node ')
			? spawn(process.execPath, script.slice('node '.length).split(' '), {
					stdio,
					env: gitHookScriptEnv(),
					cwd,
				})
			: spawn(resolvePnpmCommand(), ['run', ...script.split(' ')], {
					stdio,
					env: gitHookScriptEnv(),
					cwd,
					// Node refuses to spawn a `pnpm.cmd` shim without a shell on Windows; the
					// args are fixed script names and workspace paths.
					shell: process.platform === 'win32',
				})
		child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
		child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk))
		child.once('error', (error) => {
			console.error(error.message)
			resolve(1)
		})
		child.once('close', (code) => {
			process.stdout.write(Buffer.concat(chunks))
			resolve(code ?? 1)
		})
	})
}

async function readHookStdin() {
	if (process.stdin.isTTY) return null
	const chunks: Array<Buffer> = []
	for await (const chunk of process.stdin) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
	}
	return Buffer.concat(chunks).toString('utf8')
}

async function main() {
	const hook = process.argv[2]
	if (hook !== 'pre-commit' && hook !== 'pre-push') {
		console.error('git-hook-checks: expected pre-commit or pre-push')
		process.exitCode = 1
		return
	}
	process.exitCode = await runGitHookChecks({
		hook,
		stdin: hook === 'pre-push' ? await readHookStdin() : undefined,
	})
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
