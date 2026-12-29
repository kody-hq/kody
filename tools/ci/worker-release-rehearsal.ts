import { execFileSync } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { defaultKnownMigrationDirectories } from '../check-migrations.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import { measureRelease } from './release-timing.ts'
import { seedCandidateProbe } from './candidate-package-fixture.ts'
import { runPackageProbes } from './deploy-package-probe.ts'
import { packageAppRehearsalPaths } from './pr-deploy-rehearsal-filter.ts'
import {
	prRehearsalStackNames,
	prRehearsalStackPattern,
} from './preview-resources.ts'
import { readLedgerTuple } from './production-worker-ledger.ts'
import {
	assertDurableObjectNamespaceHeadroom,
	parseJsonc,
} from './resource-utils.ts'
import {
	candidateAccount,
	candidateStack,
	IncompatibleRehearsalMigrationHistory,
	inspectCandidateTopology,
	prepareCandidateStack,
	rehearsalProbeStack,
	rehearsalStack,
	resolvePrRehearsalStacks,
	runCandidateCommand,
} from './worker-candidate-stack.ts'
import { releaseWorkers } from './worker-release-bundles.ts'
import {
	runWorkerPromotion,
	uploadWorkerVersions,
	type VersionTuple,
} from './worker-promotion.ts'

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

// Changes to provisioning or teardown need to exercise both in the PR.
const temporaryFleetScripts = [
	'tools/ci/worker-release-rehearsal.ts',
	'tools/ci/worker-candidate-stack.ts',
	'tools/ci/preview-resources.ts',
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

export function planPrRehearsal(commit: string, runGit = git) {
	const base = `${commit}^1`
	const paths = runGit(
		'diff',
		'--name-only',
		'--no-renames',
		base,
		commit,
		'--',
		...packageAppRehearsalPaths,
		...temporaryFleetScripts,
		...migrationConfigs,
		...defaultKnownMigrationDirectories,
	).split('\n')
	const probeAppFront = paths.some((path) =>
		packageAppRehearsalPaths.includes(path),
	)
	const isolated =
		probeAppFront ||
		paths.some((path) => {
			if (path.endsWith('.sql') || temporaryFleetScripts.includes(path))
				return true
			if (!migrationConfigs.includes(path)) return false
			return !isDeepStrictEqual(
				migrationHistories(runGit('show', `${base}:${path}`)),
				migrationHistories(runGit('show', `${commit}:${path}`)),
			)
		})
	return { probeAppFront, isolated }
}

export async function runPrRehearsal(
	ref: string,
	isolated: boolean,
	rehearse: (
		stacks: ReturnType<typeof resolvePrRehearsalStacks>,
		isolated: boolean,
	) => Promise<void>,
	prepareIsolated: (
		stacks: ReturnType<typeof resolvePrRehearsalStacks>,
	) => Promise<void>,
) {
	if (!isolated) {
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
	candidateAccount()
	// Each cleanup invokes blocking Wrangler commands. Use one process per
	// fleet while keeping the dependency order inside each cleanup.
	const started = performance.now()
	const outcomes = await Promise.allSettled(
		names.map((workerName) =>
			runCandidateCommand([
				'tools/ci/preview-resources.ts',
				'cleanup',
				'--worker-name',
				workerName,
			]),
		),
	)
	for (const outcome of outcomes)
		if (outcome.status === 'rejected') console.error(outcome.reason)
	if (outcomes.some(({ status }) => status === 'rejected'))
		throw new Error('Could not clean up temporary PR rehearsal fleets.')
	console.log(
		`Cleaned both temporary PR fleets in ${Math.round((performance.now() - started) / 1000)}s.`,
	)
}

async function deployGate(input: Parameters<typeof prepareCandidateStack>[0]) {
	const stack = await measureRelease('stack', () =>
		prepareCandidateStack(input),
	)
	const versions = await measureRelease('upload', () =>
		uploadWorkerVersions(stack.upload),
	)
	for (const worker of releaseWorkers)
		await measureRelease(`promote-${worker}`, () =>
			stack.promote(worker, versions[worker]),
		)
	return stack
}

// Only fresh, disposable fleets can bootstrap together. Keep the shared
// target untouched until the gate has passed, including on rollback drills.
export async function prepareRehearsalFleets<Gate, Target>(
	stacks: ReturnType<typeof resolvePrRehearsalStacks>,
	prepareGate: () => Promise<Gate>,
	prepareTarget: () => Promise<Target>,
) {
	if (
		prRehearsalStackPattern.test(stacks.target) &&
		stacks.gate === `${stacks.target}-gate`
	) {
		const { remaining, required } =
			await assertDurableObjectNamespaceHeadroom(candidateAccount())
		if (remaining >= 2 * required) {
			// A failed lane must not race cleanup against the other lane.
			const [gate, target] = await Promise.allSettled([
				Promise.resolve().then(prepareGate),
				Promise.resolve().then(prepareTarget),
			])
			if (gate.status === 'rejected' && target.status === 'rejected')
				throw new AggregateError(
					[gate.reason, target.reason],
					'Both temporary rehearsal fleets failed.',
				)
			if (gate.status === 'rejected') throw gate.reason
			if (target.status === 'rejected') throw target.reason
			return { gate: gate.value, target: target.value }
		}
	}
	return { gate: await prepareGate(), target: await prepareTarget() }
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
				...(await deployGate({
					stack: candidateStack,
					root,
					tree,
					commit,
					approvedPlatformTag:
						process.env.APPROVED_CANDIDATE_PLATFORM_TAG || undefined,
				})),
				expectedCommit: commit,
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
			// This rollback restores a recorded version tuple from a different build.
			await seedCandidateProbe({
				...target,
				expectedCommit: null,
				broken: false,
			}),
		)
		console.log(
			`Approved rehearsal rollback restored the exact recorded tuple: ${JSON.stringify(expected)}`,
		)
		return
	}
	if (mode === 'pr') {
		if (event !== 'pull_request' || !ref)
			throw new Error('PR rehearsal requires a pull request merge ref.')
		const { probeAppFront, isolated } = planPrRehearsal(commit)
		await runPrRehearsal(
			ref,
			isolated,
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
	const release = { root, tree, commit, migrateRehearsal: isNormalDeploy }
	const { gate, target } = await prepareRehearsalFleets(
		stacks,
		async () => {
			const gateTarget = await deployGate({ ...release, stack: stacks.gate })
			const started = performance.now()
			const gate = { ...gateTarget, expectedCommit: commit }
			const probe = await seedCandidateProbe({ ...gate, broken: false })
			if (mode === 'broken-package') {
				await runPackageProbes(probe)
				return seedCandidateProbe({ ...gate, broken: true })
			}
			if (isNormalDeploy) {
				await runPackageProbes(probe)
				if (probeAppFront) await gateTarget.probePackageAppFront()
				console.log(
					`Seeded and probed ${stacks.gate} in ${Math.round((performance.now() - started) / 1000)}s.`,
				)
			}
			return probe
		},
		() =>
			prepareCandidateStack({
				...release,
				stack: stacks.target,
				requireExisting: !isNormalDeploy,
			}),
	)
	const starting = await target.readLive()
	let live: Awaited<ReturnType<typeof seedCandidateProbe>> | undefined
	let promoted = 0
	let failedBefore = false
	let failedAfter = 0
	const freeze = rehearsalRef('freeze', id)
	try {
		const candidate = await runWorkerPromotion({
			// Rehearsal Workers never serve production accounts.
			canRestoreOrigin: true,
			readLive: async () => starting,
			upload: target.upload,
			async probe(phase) {
				if (phase === 'after' && mode === 'rollback') {
					failedAfter++
					throw new Error('Injected rehearsal post-promotion failure.')
				}
				const started = performance.now()
				try {
					const probe =
						phase === 'before'
							? gate
							: (live ??= await seedCandidateProbe({
									...target,
									expectedCommit: commit,
									broken: false,
								}))
					await runPackageProbes(probe)
				} catch (error) {
					if (phase === 'before') failedBefore = true
					throw error
				} finally {
					console.log(
						`Rehearsal probes ${phase} promotion took ${Math.round((performance.now() - started) / 1000)}s.`,
					)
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
