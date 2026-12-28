import { execFileSync, spawnSync } from 'node:child_process'
import { isExecutedDirectly } from '../node-runtime.ts'
import { runBoundedGitRemoteRead } from './git-remote-read.ts'

export const checkpointBranch = 'deploy-state/successful-workers'
export const checkpointFile = 'deploy-sha'
const remoteRef = `refs/heads/${checkpointBranch}`
const trackingRef = `refs/remotes/origin/${checkpointBranch}`
const shaPattern = /^[a-f0-9]{40}$/

function git(args: Array<string>, input?: string) {
	return execFileSync('git', args, {
		encoding: 'utf8',
		input,
		maxBuffer: 32 * 1024 * 1024,
	}).trim()
}

function tryGit(...args: Array<string>) {
	const result = spawnSync('git', args, { encoding: 'utf8' })
	return result.status === 0 ? result.stdout.trim() : null
}

function readDeploySha(ref: string) {
	const commit = tryGit('show', `${ref}:${checkpointFile}`)
	return commit && shaPattern.test(commit) ? commit : null
}

export function planWorkerDeployPaths(deploySha: string, manual: boolean) {
	if (!shaPattern.test(deploySha)) throw new Error('Invalid deploy SHA.')
	const tip = tryGit('rev-parse', '--verify', trackingRef) ?? ''
	const base = tip ? readDeploySha(tip) : null
	const ancestor = (left: string, right: string) =>
		tryGit('merge-base', '--is-ancestor', left, right) !== null
	if (manual) return { mode: 'all', tip, paths: [] }
	if (base && base !== deploySha && ancestor(deploySha, base)) {
		return { mode: 'stale', tip, paths: [] }
	}
	if (!base || !ancestor(base, deploySha)) {
		return { mode: 'all', tip, paths: [] }
	}
	const paths = git([
		'log',
		'--format=',
		'--name-only',
		'--no-renames',
		'--diff-merges=first-parent',
		'-z',
		`${base}..${deploySha}`,
	])
	const touched = [...new Set(paths.split('\0').filter(Boolean))].sort()
	if (touched.some((path) => /[\r\n]/.test(path)))
		return { mode: 'all', tip, paths: [] }
	return {
		mode: 'paths',
		tip,
		paths: touched,
	}
}

function recordWorkerDeployCheckpoint(deploySha: string, expectedTip: string) {
	if (
		!shaPattern.test(deploySha) ||
		deploySha !== git(['rev-parse', 'HEAD']) ||
		(expectedTip && !shaPattern.test(expectedTip))
	)
		throw new Error('Invalid deploy checkpoint inputs.')

	const remoteRead = runBoundedGitRemoteRead({
		args: ['ls-remote', 'origin', remoteRef],
		acceptableExitCodes: [0],
	})
	if (remoteRead.status !== 0) {
		throw new Error(
			`Could not read deploy checkpoint ref ${remoteRef} from origin.`,
		)
	}
	const remote = remoteRead.stdout.trim().split(/\s/)[0] ?? ''
	if (remote) {
		const fetchRead = runBoundedGitRemoteRead({
			args: ['fetch', '--no-tags', '--depth=1', 'origin', remoteRef],
			acceptableExitCodes: [0],
		})
		if (fetchRead.status !== 0) {
			throw new Error(
				`Could not fetch deploy checkpoint ref ${remoteRef} from origin.`,
			)
		}
		if (git(['rev-parse', 'FETCH_HEAD']) !== remote)
			throw new Error('The successful Worker deploy checkpoint has moved.')
	}
	if (remote && readDeploySha(remote) === deploySha) return
	if (remote !== expectedTip)
		throw new Error('The successful Worker deploy checkpoint has moved.')
	const blob = git(['hash-object', '-w', '--stdin'], `${deploySha}\n`)
	const tree = git(['mktree'], `100644 blob ${blob}\t${checkpointFile}\n`)
	const next = git([
		'-c',
		'user.name=Kody Deploy',
		'-c',
		'user.email=41898282+github-actions[bot]@users.noreply.github.com',
		'commit-tree',
		tree,
		...(remote ? ['-p', remote] : []),
		'-m',
		deploySha,
	])
	git(['push', 'origin', `${next}:${remoteRef}`])
	console.log(`Recorded successful Worker deploy: ${deploySha}`)
}

if (isExecutedDirectly(import.meta.url)) {
	const [operation, sha = '', option = ''] = process.argv.slice(2)
	if (operation === 'paths') {
		console.log(
			JSON.stringify(
				planWorkerDeployPaths(sha, option === 'workflow_dispatch'),
			),
		)
	} else if (operation === 'record') recordWorkerDeployCheckpoint(sha, option)
	else throw new Error('Expected paths or record.')
}
