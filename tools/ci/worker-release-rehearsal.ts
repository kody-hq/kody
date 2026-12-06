import { execFileSync } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { isExecutedDirectly } from '../node-runtime.ts'
import { seedCandidateProbe } from './candidate-package-fixture.ts'
import { runPackageProbes } from './deploy-package-probe.ts'
import { readLedgerTuple } from './production-worker-ledger.ts'
import {
	candidateStack,
	inspectCandidateTopology,
	prepareCandidateStack,
	rehearsalProbeStack,
	rehearsalStack,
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

function rehearsalRef(kind: 'freeze' | 'tuple', id: string) {
	if (!runIdPattern.test(id))
		throw new Error('Expected a numeric rehearsal run ID.')
	return `refs/heads/deploy-state/rehearsal-${kind}-${id}`
}

function assertTuple(actual: VersionTuple, expected: VersionTuple) {
	if (releaseWorkers.some((worker) => actual[worker] !== expected[worker]))
		throw new Error('Unexpected isolated rehearsal tuple.')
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
	const isNormalDeploy = mode === 'normal' || mode === 'pr'
	const gateTarget = await deployGate({
		stack: rehearsalProbeStack,
		root,
		tree,
		commit,
		migrateRehearsal: isNormalDeploy,
	})
	let gate = await seedCandidateProbe({ ...gateTarget, broken: mode === 'pr' })
	if (mode === 'broken-package') {
		await runPackageProbes(gate)
		gate = await seedCandidateProbe({ ...gateTarget, broken: true })
	} else if (isNormalDeploy) {
		await runPackageProbes(gate)
	}
	const target = await prepareCandidateStack({
		stack: rehearsalStack,
		root,
		tree,
		commit,
		requireExisting: !isNormalDeploy,
		migrateRehearsal: isNormalDeploy,
	})
	const starting = await target.readLive()
	const live = await seedCandidateProbe({ ...target, broken: false })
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
					await runPackageProbes(phase === 'before' ? gate : live)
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
			const stateCommit = git(
				'-c',
				'user.name=Kody Deploy',
				'-c',
				'user.email=41898282+github-actions[bot]@users.noreply.github.com',
				'commit-tree',
				tree,
				'-m',
				JSON.stringify({
					commit,
					runId: id,
					starting,
					candidate,
				}),
			)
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
	} else {
		if (!mode || !root)
			throw new Error(
				'Specify the candidate mode and verified release directory.',
			)
		await run(mode, root)
	}
}
