import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { defaultKnownMigrationDirectories } from '../check-migrations.ts'
import { isExecutedDirectly, resolveLocalBinary } from '../node-runtime.ts'
import { assertLegacyProductionStorageRunnerTopology } from './origin-production-deploy-state.ts'
import {
	promoteWorkerVersion,
	readLiveWorkerVersion,
} from './split-worker-deploy.ts'
import { releaseWorkerNames, releaseWorkers } from './worker-release-bundles.ts'
import type { VersionTuple } from './worker-promotion.ts'

const ledgerRef = 'refs/heads/deploy-state/production'
const gitOid = /^[0-9a-f]{40}$/
const versionId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

type ReleaseRecord = {
	commit: string
	versions: VersionTuple
	migrationHead: Record<string, string>
}

function git(args: Array<string>, input?: string) {
	const result = spawnSync('git', args, {
		input,
		encoding: 'utf8',
		stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Kody Deploy',
			GIT_COMMITTER_NAME: 'Kody Deploy',
			GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
			GIT_COMMITTER_EMAIL:
				'41898282+github-actions[bot]@users.noreply.github.com',
		},
	})
	if (result.status !== 0) {
		if (result.stdout) process.stdout.write(result.stdout)
		throw new Error(
			`Could not access the production version ledger (git ${args[0]}).`,
			result.error ? { cause: result.error } : undefined,
		)
	}
	return result.stdout.trim()
}

function stateTip(ref: string) {
	const remote = spawnSync('git', ['ls-remote', '--exit-code', 'origin', ref], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	if (remote.status === 2) return null
	if (remote.status !== 0) {
		if (remote.stdout) process.stdout.write(remote.stdout)
		throw new Error('Could not read the production version ledger.')
	}
	git(['fetch', '--no-tags', 'origin', ref])
	return git(['rev-parse', 'FETCH_HEAD'])
}

export function readLedgerTuple(source: unknown): VersionTuple {
	if (!source || typeof source !== 'object')
		throw new Error('Missing Worker tuple.')
	const tuple = source as Partial<VersionTuple>
	if (
		!releaseWorkers.every(
			(worker) =>
				typeof tuple[worker] === 'string' &&
				versionId.test(tuple[worker] ?? ''),
		)
	)
		throw new Error('Invalid Worker version in production ledger.')
	return tuple as VersionTuple
}

export function selectRollbackTuple(
	records: Array<VersionTuple>,
	live: VersionTuple,
) {
	return records.find((tuple) =>
		releaseWorkers.some((worker) => tuple[worker] !== live[worker]),
	)
}

function record() {
	const commit = process.env.DEPLOY_COMMIT_SHA ?? ''
	if (!gitOid.test(commit) || commit !== git(['rev-parse', 'HEAD']))
		throw new Error('Ledger commit must match the checked-out release.')
	const versions = readLedgerTuple(
		JSON.parse(process.env.RELEASE_VERSIONS ?? 'null'),
	)
	const migrationHead = Object.fromEntries(
		defaultKnownMigrationDirectories.map((directory) => {
			const file = readdirSync(directory)
				.filter((file) => file.endsWith('.sql'))
				.sort()
				.at(-1)
			if (!file) throw new Error(`No migration head found for ${directory}.`)
			return [
				directory,
				git(['rev-parse', `HEAD:${path.posix.join(directory, file)}`]) +
					':' +
					file,
			]
		}),
	)
	const entry: ReleaseRecord = { commit, versions, migrationHead }
	const parent = stateTip(ledgerRef)
	const blob = git(
		['hash-object', '-w', '--stdin'],
		JSON.stringify(entry, null, '\t') + '\n',
	)
	const tree = git(['mktree'], `100644 blob ${blob}\trelease.json\n`)
	const next = git([
		'commit-tree',
		tree,
		...(parent ? ['-p', parent] : []),
		'-m',
		`Production release ${commit}`,
	])
	git(['push', 'origin', `${next}:${ledgerRef}`])
	console.log('Recorded the successful production Worker tuple.')
}

function productionWorkerInputs(tag: string) {
	return Object.fromEntries(
		releaseWorkers.map((worker) => [
			worker,
			{
				command: resolveLocalBinary('wrangler'),
				args: [
					'deploy',
					'--config',
					`packages/${worker === 'origin' ? 'worker' : worker + '-worker'}/wrangler.jsonc`,
					'--name',
					releaseWorkerNames[worker],
				],
				tag,
			},
		]),
	)
}

export function assertLivePackageAppLimiter(
	workerName: string,
	binding: Awaited<
		ReturnType<typeof readLiveWorkerVersion>
	>['packageAppLimiter'],
	useAppStateLimiter: boolean,
) {
	const expected = useAppStateLimiter
		? { className: 'PackageAppRateLimitBucketV2', scriptName: 'kody-app-state' }
		: {
				className: 'PackageAppRateLimitBucket',
				scriptName: releaseWorkerNames.platform,
			}
	if (
		binding?.className !== expected.className ||
		(binding.scriptName ?? workerName) !== expected.scriptName
	)
		throw new Error(
			`Live package-app limiter binding on ${workerName} does not match KODY_USE_APP_STATE_LIMITER. Use a coordinated production Deploy to change limiter targets.`,
		)
}

async function checkLivePackageAppLimiter() {
	if (
		!['migrate-runtime', 'migrate-platform'].includes(
			process.env.PRODUCTION_WORKER_OPERATION ?? '',
		) ||
		!process.env.CLOUDFLARE_API_TOKEN
	)
		throw new Error(
			'Limiter preflight must run in the approved production migration job.',
		)
	const inputs = productionWorkerInputs('approved-migration')
	for (const worker of releaseWorkers) {
		const { packageAppLimiter } = await readLiveWorkerVersion(inputs[worker]!)
		assertLivePackageAppLimiter(
			releaseWorkerNames[worker],
			packageAppLimiter,
			process.env.KODY_USE_APP_STATE_LIMITER === 'true',
		)
	}
}

async function rollback() {
	if (
		process.env.PRODUCTION_WORKER_OPERATION !== 'rollback' ||
		!process.env.CLOUDFLARE_API_TOKEN ||
		!process.env.CLOUDFLARE_ACCOUNT_ID
	)
		throw new Error(
			'Rollback must run in the approved production Worker operations job.',
		)
	await assertLegacyProductionStorageRunnerTopology(
		{
			accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
			apiToken: process.env.CLOUDFLARE_API_TOKEN,
		},
		{ requireRuntimeOwner: true },
	)
	const tip = stateTip(ledgerRef)
	if (!tip) throw new Error('No successful production tuple has been recorded.')
	const inputs = productionWorkerInputs('approved-rollback')
	const live = readLedgerTuple(
		Object.fromEntries(
			await Promise.all(
				releaseWorkers.map(async (worker) => [
					worker,
					(await readLiveWorkerVersion(inputs[worker]!)).versionId,
				]),
			),
		),
	)
	const records = git(['rev-list', '--first-parent', tip]).split('\n')
	let target: VersionTuple | undefined
	for (const oid of records) {
		const entry = JSON.parse(
			git(['show', `${oid}:release.json`]),
		) as ReleaseRecord
		target = selectRollbackTuple([readLedgerTuple(entry.versions)], live)
		if (target) break
	}
	if (!target)
		throw new Error(
			'No previously verified tuple differs from the live versions.',
		)
	for (const [index, worker] of releaseWorkers.entries()) {
		if (index > 0) await setTimeout(2_000)
		const result = await promoteWorkerVersion({
			...inputs[worker]!,
			versionId: target[worker],
			deployTriggers: false,
		})
		if (result.status !== 0)
			throw new Error(`Could not restore the known-good ${worker} version.`)
	}
	console.log(
		'Re-promoted the recorded known-good tuple. Verify production before unfreezing.',
	)
}

if (isExecutedDirectly(import.meta.url)) {
	if (
		process.env.GITHUB_ACTIONS !== 'true' ||
		process.env.GITHUB_REF !== 'refs/heads/main'
	)
		throw new Error(
			'The production Worker ledger is managed by main-branch CI.',
		)
	const [operation] = process.argv.slice(2)
	if (operation === 'record') record()
	else if (operation === 'rollback') await rollback()
	else if (operation === 'check-package-app-limiter')
		await checkLivePackageAppLimiter()
	else if (operation === 'check-app-state-bootstrap') {
		const {
			PRODUCTION_WORKER_OPERATION,
			CLOUDFLARE_ACCOUNT_ID: accountId,
			CLOUDFLARE_API_TOKEN: apiToken,
		} = process.env
		if (
			PRODUCTION_WORKER_OPERATION !== 'bootstrap-app-state' ||
			!accountId ||
			!apiToken
		)
			throw new Error(
				'App State bootstrap preflight requires the approved production bootstrap job.',
			)
		await assertLegacyProductionStorageRunnerTopology({ accountId, apiToken })
	} else
		throw new Error(
			'Expected production-worker-ledger.ts record, rollback, check-package-app-limiter, or check-app-state-bootstrap.',
		)
}
