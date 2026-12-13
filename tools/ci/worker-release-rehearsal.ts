import { execFileSync } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { defaultKnownMigrationDirectories } from '../check-migrations.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import { seedCandidateProbe } from './candidate-package-fixture.ts'
import { runPackageProbes } from './deploy-package-probe.ts'
import {
	cleanupPreviewResources,
	prRehearsalStackNames,
	prRehearsalStackPattern,
} from './preview-resources.ts'
import { readLedgerTuple } from './production-worker-ledger.ts'
import { parseJsonc } from './resource-utils.ts'
import {
	candidateAccount,
	candidateStack,
	IncompatibleRehearsalMigrationHistory,
	inspectCandidateTopology,
	prepareCandidateStack,
	rehearsalProbeStack,
	rehearsalStack,
	resolvePrRehearsalStacks,
} from './worker-candidate-stack.ts'
import { releaseWorkers } from './worker-release-bundles.ts'
import { runWorkerPromotion, type VersionTuple } from './worker-promotion.ts'

const shaPattern = /^[a-f0-9]{40}$/
const runIdPattern = /^\d+$/

function git(...args: Array<string>) {
	return execFileSync('git', args, {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit'],
	}).trim()
}

const migrationConfigs = [
	'packages/worker/wrangler.jsonc',
	'packages/platform-worker/wrangler.jsonc',
	'packages/runtime-worker/wrangler.jsonc',
	'packages/jobs-worker/wrangler.jsonc',
	'packages/push-queue-worker/wrangler.jsonc',
]

function migrationHistories(source: string) {
	type Config = { migrations?: unknown }
	const { migrations, env } = parseJsonc<
		Config & { env?: Record<string, Config> }
	>(source)
	return {
		migrations,
		environments: Object.fromEntries(
			Object.entries(env ?? {})
				.filter(([, config]) => config.migrations !== undefined)
				.map(([name, config]) => [name, config.migrations]),
		),
	}
}

export function hasPrRehearsalMigrationChanges(commit: string, runGit = git) {
	const base = `${commit}^1`
	const paths = runGit(
		'diff',
		'--name-only',
		'--no-renames',
		base,
		commit,
		'--',
		...migrationConfigs,
		...defaultKnownMigrationDirectories,
	).split('\n')
	return paths.some((path) => {
		if (path.endsWith('.sql')) return true
		if (!migrationConfigs.includes(path)) return false
		return !isDeepStrictEqual(
			migrationHistories(runGit('show', `${base}:${path}`)),
			migrationHistories(runGit('show', `${commit}:${path}`)),
		)
	})
}

export async function runPrRehearsal(
	ref: string,
	migrationChanges: boolean,
	rehearse: (
		stacks: ReturnType<typeof resolvePrRehearsalStacks>,
		isolated: boolean,
	) => Promise<void>,
	prepareIsolated: (
		stacks: ReturnType<typeof resolvePrRehearsalStacks>,
	) => Promise<void>,
) {
	if (!migrationChanges) {
		try {
			return await rehearse(resolvePrRehearsalStacks(ref, false), false)
		} catch (error) {
			if (!(error instanceof IncompatibleRehearsalMigrationHistory)) throw error
			console.log('Shared rehearsal migration history is incompatible.')
		}
	}
	const stacks = resolvePrRehearsalStacks(ref, true)
	await prepareIsolated(stacks)
	await rehearse(stacks, true)
}

function pushRehearsalRef(
	source: string,
	ref: string,
	options: { force?: boolean } = {},
) {
	execFileSync(
		'git',
		[
			'push',
			...(options.force ? ['--force'] : []),
			'origin',
			`${source}:${ref}`,
		],
		{
			stdio: 'inherit',
		},
	)
}

const prRehearsalStateRef = 'refs/heads/deploy-state/pr-rehearsal'

export function createPrRehearsalStateCommit(
	state: {
		commit: string
		runId: string
		starting: VersionTuple
		candidate: VersionTuple
	},
	runGit = git,
) {
	return runGit(
		'-c',
		'user.name=Kody Deploy',
		'-c',
		'user.email=41898282+github-actions[bot]@users.noreply.github.com',
		'commit-tree',
		runGit('mktree'),
		'-m',
		JSON.stringify(state),
	)
}

function rehearsalRef(kind: 'freeze' | 'tuple', id: string) {
	if (!runIdPattern.test(id))
		throw new Error('Expected a numeric rehearsal run ID.')
	return `refs/heads/deploy-state/rehearsal-${kind}-${id}`
}

function assertTuple(actual: VersionTuple, expected: VersionTuple) {
	if (releaseWorkers.some((worker) => actual[worker] !== expected[worker]))
		throw new Error('Unexpected isolated rehearsal tuple.')
}

async function cleanupPrRehearsalStacks(
	stacks: ReturnType<typeof resolvePrRehearsalStacks>,
) {
	const names = Object.values(stacks)
	if (names.some((name) => !prRehearsalStackPattern.test(name)))
		throw new Error('Expected temporary PR rehearsal fleets.')
	const account = candidateAccount()
	const outcomes = await Promise.allSettled(
		names.map((workerName) =>
			cleanupPreviewResources({ ...account, workerName, dryRun: false }),
		),
	)
	for (const outcome of outcomes)
		if (outcome.status === 'rejected') console.error(outcome.reason)
	if (outcomes.some(({ status }) => status === 'rejected'))
		throw new Error('Could not clean up temporary PR rehearsal fleets.')
}

async function deployGate(input: Parameters<typeof prepareCandidateStack>[0]) {
	const stack = await prepareCandidateStack(input)
	for (const worker of releaseWorkers)
		await stack.promote(worker, await stack.upload(worker))
	return stack
}

async function run(mode: string, root: string) {
	const {
		GITHUB_REF: ref,
		GITHUB_EVENT_NAME: event,
		GITHUB_RUN_ID: id = '',
		RELEASE_TREE: tree,
		DEPLOY_COMMIT_SHA: commit,
		GITHUB_OUTPUT: output,
	} = process.env
	if (
		!tree ||
		!shaPattern.test(tree) ||
		tree !== git('rev-parse', 'HEAD^{tree}') ||
		!commit ||
		commit !== git('rev-parse', 'HEAD') ||
		!output
	)
		throw new Error(
			'Candidate release must match the checked-out tree and commit.',
		)
	if (mode === 'gate') {
		if (ref !== 'refs/heads/main')
			throw new Error('Production gate requires main.')
		await runPackageProbes(
			await seedCandidateProbe({
				...(await deployGate({ stack: candidateStack, root, tree, commit })),
				broken: false,
			}),
		)
		await appendFile(output, `tree=${tree}\n`)
		return
	}
	if (
		!(
			(event === 'workflow_dispatch' &&
				ref?.startsWith('refs/heads/') &&
				ref !== 'refs/heads/main') ||
			(event === 'pull_request' && /^refs\/pull\/\d+\/merge$/.test(ref ?? ''))
		) ||
		!['normal', 'pr', 'broken-package', 'rollback', 'human-rollback'].includes(
			mode,
		)
	)
		throw new Error(
			'Rehearsals require a non-main branch or same-repository PR.',
		)
	if (
		mode === 'human-rollback' &&
		process.env.REHEARSAL_CONFIRMATION !== 'rollback-candidate'
	)
		throw new Error(
			'Type rollback-candidate to approve the rehearsal rollback.',
		)
	if (mode === 'human-rollback') {
		const target = await prepareCandidateStack({
			stack: rehearsalStack,
			root,
			tree,
			commit,
			requireExisting: true,
		})
		const starting = await target.readLive()
		const tupleRef = rehearsalRef(
			'tuple',
			process.env.REHEARSAL_RESTORE_RUN_ID ?? '',
		)
		git('fetch', '--no-tags', 'origin', tupleRef)
		const expected = readLedgerTuple(
			JSON.parse(git('show', '-s', '--format=%B', 'FETCH_HEAD')).starting,
		)
		const changed = releaseWorkers.filter(
			(worker) => starting[worker] !== expected[worker],
		)
		if (!changed.length)
			throw new Error('The requested rehearsal tuple is already live.')
		for (const [index, worker] of changed.entries()) {
			if (index) await wait(2_000)
			await target.promote(worker, expected[worker])
		}
		assertTuple(await target.readLive(), expected)
		await runPackageProbes(
			await seedCandidateProbe({ ...target, broken: false }),
		)
		console.log(
			`Approved rehearsal rollback restored the exact recorded tuple: ${JSON.stringify(expected)}`,
		)
		return
	}
	if (mode === 'pr') {
		if (event !== 'pull_request' || !ref)
			throw new Error('PR rehearsal requires a pull request merge ref.')
		const probeAppFront = Boolean(
			git(
				'diff',
				'--name-only',
				`${commit}^1`,
				commit,
				'--',
				'tools/ci/package-app-release.ts',
				'tools/build-app-front.ts',
				'packages/worker/src/package-app-front.ts',
				'packages/worker/src/package-app-http.ts',
				'packages/worker/src/app-compute-worker.ts',
				'packages/worker/src/app-compute-binding.ts',
			),
		)
		await runPrRehearsal(
			ref,
			probeAppFront || hasPrRehearsalMigrationChanges(commit),
			async (stacks) => {
				await rehearse({ stacks, mode, root, tree, commit, id, probeAppFront })
			},
			async (stacks) => {
				await appendFile(output, 'isolated=true\n')
				console.log('Using temporary PR rehearsal fleets.')
				await cleanupPrRehearsalStacks(stacks)
			},
		)
		return
	}
	await rehearse({
		stacks: { gate: rehearsalProbeStack, target: rehearsalStack },
		mode,
		root,
		tree,
		commit,
		id,
	})
}

async function rehearse({
	stacks,
	mode,
	root,
	tree,
	commit,
	id,
	probeAppFront = false,
}: {
	stacks: ReturnType<typeof resolvePrRehearsalStacks>
	mode: string
	root: string
	tree: string
	commit: string
	id: string
	probeAppFront?: boolean
}) {
	const isNormalDeploy = mode === 'normal' || mode === 'pr'
	const gateTarget = await deployGate({
		stack: stacks.gate,
		root,
		tree,
		commit,
		migrateRehearsal: isNormalDeploy,
	})
	let gate = await seedCandidateProbe({ ...gateTarget, broken: false })
	if (mode === 'broken-package') {
		await runPackageProbes(gate)
		gate = await seedCandidateProbe({ ...gateTarget, broken: true })
	} else if (isNormalDeploy) {
		await runPackageProbes(gate)
		if (probeAppFront) await gateTarget.probePackageAppFront()
	}
	const target = await prepareCandidateStack({
		stack: stacks.target,
		root,
		tree,
		commit,
		requireExisting: !isNormalDeploy,
		migrateRehearsal: isNormalDeploy,
	})
	const starting = await target.readLive()
	let live: Awaited<ReturnType<typeof seedCandidateProbe>> | undefined
	let promoted = 0
	let failedBefore = false
	let failedAfter = 0
	const freeze = rehearsalRef('freeze', id)
	try {
		const candidate = await runWorkerPromotion({
			readLive: async () => starting,
			upload: target.upload,
			async probe(phase) {
				if (phase === 'after' && mode === 'rollback') {
					failedAfter++
					throw new Error('Injected rehearsal post-promotion failure.')
				}
				try {
					const probe =
						phase === 'before'
							? gate
							: (live ??= await seedCandidateProbe({
									...target,
									broken: false,
								}))
					await runPackageProbes(probe)
				} catch (error) {
					if (phase === 'before') failedBefore = true
					throw error
				}
			},
			async promote(worker, version) {
				await target.promote(worker, version)
				promoted++
			},
			async freeze() {
				pushRehearsalRef('HEAD', freeze)
			},
		})
		if (!isNormalDeploy || !promoted)
			throw new Error('Expected a different rehearsal result.')
		assertTuple(await target.readLive(), candidate)
		console.log(
			`Both probe lanes passed before and after ${promoted} isolated Worker promotions: ${JSON.stringify({ starting, candidate })}`,
		)
		if (mode === 'pr') {
			const stateCommit = createPrRehearsalStateCommit({
				commit,
				runId: id,
				starting,
				candidate,
			})
			pushRehearsalRef(stateCommit, prRehearsalStateRef, { force: true })
			console.log(`Recorded PR rehearsal state: ${prRehearsalStateRef}`)
		} else {
			const seedCommit = git(
				'-c',
				'user.name=Kody Deploy',
				'-c',
				'user.email=41898282+github-actions[bot]@users.noreply.github.com',
				'commit-tree',
				tree,
				'-p',
				commit,
				'-m',
				JSON.stringify({
					starting,
					validateRunId: process.env.REHEARSAL_VALIDATE_RUN_ID,
				}),
			)
			const tupleRef = rehearsalRef('tuple', id)
			pushRehearsalRef(seedCommit, tupleRef)
			console.log(`Recorded rehearsal tuple: ${tupleRef}`)
		}
	} catch (error) {
		if (mode === 'broken-package' && failedBefore && !promoted) {
			assertTuple(await target.readLive(), starting)
			console.log(
				'Broken package failed the pre-promotion probe with zero target promotions.',
			)
			return
		}
		if (mode === 'rollback' && failedAfter === 2 && promoted > 0) {
			assertTuple(await target.readLive(), starting)
			if (!git('ls-remote', '--exit-code', 'origin', freeze))
				throw new Error('Rollback did not set the rehearsal freeze ref.')
			console.log(
				`Two injected failures restored the exact starting tuple ${JSON.stringify(starting)} and set ${freeze}.`,
			)
			return
		}
		throw error
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const [mode, root] = process.argv.slice(2)
	if (mode === 'inspect') {
		console.log(await inspectCandidateTopology(rehearsalProbeStack))
	} else if (mode === 'cleanup-pr') {
		await cleanupPrRehearsalStacks(prRehearsalStackNames(root ?? ''))
	} else {
		if (!mode || !root)
			throw new Error(
				'Specify the candidate mode and verified release directory.',
			)
		await run(mode, root)
	}
}
