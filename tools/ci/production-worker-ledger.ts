import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { defaultKnownMigrationDirectories } from '../check-migrations.ts'
import { isExecutedDirectly, resolveLocalBinary } from '../node-runtime.ts'
import {
	promoteWorkerVersion,
	readLiveWorkerVersion,
} from './split-worker-deploy.ts'
import { releaseWorkerNames, releaseWorkers } from './worker-release-bundles.ts'
import type { VersionTuple } from './worker-promotion.ts'

const ledgerRef = 'refs/heads/deploy-state/production'
const freezeRef = 'refs/heads/deploy-state/merge-freeze'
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

export function freezeProductionMerges() {
	if (stateTip(freezeRef)) return
	git(['push', 'origin', `HEAD:${freezeRef}`])
	console.log('Set the repository merge freeze flag.')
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

async function rollback() {
	if (
		process.env.PRODUCTION_WORKER_OPERATION !== 'rollback' ||
		!process.env.CLOUDFLARE_API_TOKEN
	)
		throw new Error(
			'Rollback must run in the approved production Worker operations job.',
		)
	const tip = stateTip(ledgerRef)
	if (!tip) throw new Error('No successful production tuple has been recorded.')
	const inputs = Object.fromEntries(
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
				tag: 'approved-rollback',
			},
		]),
	)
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
	else
		throw new Error('Expected production-worker-ledger.ts record or rollback.')
}
