import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'

/**
 * Reuse passing Validate verification for the identical tree and CI inputs.
 *
 * On `pull_request`, `stamp` records the tested merge-ref tree, base tree, and
 * CI inputs outside the tree on the PR head. On `push` to `main`, `lookup`
 * checks for a matching PR stamp first, then falls back to a passing
 * `merge_group` stamp (for merges that passed through the queue before it is
 * disabled). Any miss or lookup error returns `skip=false` so main runs the
 * selected checks. A build-only receipt has its own version and context.
 */

export const stampContext = 'kody/tested-tree'
export const buildStampContext = 'kody/built-tree'
function contextFor(description: string) {
	return description.startsWith('build-v1 ') ? buildStampContext : stampContext
}
export const queueStampContext = 'kody/queue-tested-tree'
const stampCreator = 'github-actions[bot]'
const validateWorkflowPath = '.github/workflows/validate.yml'
const validateGateJob = '✅ Validate'

export type TreeKey = {
	tree: string
	baseTree: string
	githubTree: string
	ciRunner: string
	rehearsalRunner?: string
	nodeVersion: string
	builderKeys?: string
	buildOnly?: boolean
}

export function treeStampDescription(key: TreeKey) {
	const inputs = createHash('sha256')
		.update(
			JSON.stringify({
				github: key.githubTree,
				runner: key.ciRunner,
				rehearsal: key.rehearsalRunner ?? key.ciRunner,
				node: key.nodeVersion,
				builderKeys: key.builderKeys || undefined,
			}),
		)
		.digest('hex')
		.slice(0, 16)
	// Keep the policy in the receipt, even if a caller only compares its text.
	const version = key.buildOnly ? 'build-v1' : 'v1'
	return `${version} tree=${key.tree} base=${key.baseTree} inputs=${inputs}`
}

type PullRequest = {
	number: number
	html_url: string
	merged_at?: string | null
	merge_commit_sha?: string | null
	base: { ref: string }
	head: { sha: string; repo: { full_name: string } | null }
}

type CommitStatus = {
	context: string
	state: string
	description: string | null
	target_url: string | null
	creator: { login: string } | null
}

type WorkflowRun = {
	path: string
	event: string
	head_sha: string
	head_branch?: string
	head_repository: { full_name: string } | null
}

export type LookupResult =
	| { skip: true; prUrl: string; runUrl: string }
	| { skip: false; reason: string }

// The run conclusion is `failure` whenever a job was never assigned a runner,
// even when the gate passed through a fallback, so trust the gate job itself.
async function gatePassed(
	api: <T>(path: string) => Promise<T>,
	runPath: string,
) {
	const { jobs } = await api<{
		jobs: Array<{ name: string; conclusion: string | null }>
	}>(`${runPath}/jobs?filter=latest&per_page=100`)
	return jobs.some(
		(job) => job.name === validateGateJob && job.conclusion === 'success',
	)
}

export async function prStamps(
	repository: string,
	head: string,
	api: <T>(path: string) => Promise<T>,
	context = stampContext,
) {
	const statuses = await api<Array<CommitStatus>>(
		`/repos/${repository}/commits/${head}/statuses?per_page=100`,
	)
	return statuses.filter(
		(status) =>
			status.context === context &&
			status.state === 'success' &&
			status.creator?.login === stampCreator,
	)
}

async function findPrStampForPull(input: {
	repository: string
	serverUrl: string
	description: string
	tree: string
	pr: PullRequest
	api: <T>(path: string) => Promise<T>
}): Promise<LookupResult> {
	const { repository, pr, api } = input
	if (pr.head.repo?.full_name !== repository) {
		return { skip: false, reason: `PR #${pr.number} comes from a fork.` }
	}
	const context = contextFor(input.description)
	const stamps = await prStamps(repository, pr.head.sha, api, context)
	const serverOrigin = new URL(input.serverUrl).origin
	const runPath = `/${repository}/actions/runs/`
	for (const stamp of stamps) {
		if (stamp.description !== input.description) continue
		const target = stamp.target_url ? URL.parse(stamp.target_url) : null
		const runId =
			target?.origin === serverOrigin && target.pathname.startsWith(runPath)
				? /^(\d+)/.exec(target.pathname.slice(runPath.length))?.[1]
				: undefined
		if (!runId) continue
		const run = await api<WorkflowRun>(
			`/repos/${repository}/actions/runs/${runId}`,
		)
		if (
			run.path.split('@')[0] === validateWorkflowPath &&
			run.event === 'pull_request' &&
			run.head_sha === pr.head.sha &&
			run.head_repository?.full_name === repository &&
			(await gatePassed(api, `/repos/${repository}/actions/runs/${runId}`))
		) {
			const { artifacts } = await api<{
				artifacts: Array<{ name: string; expired: boolean }>
			}>(
				`/repos/${repository}/actions/runs/${runId}/artifacts?name=worker-release-${input.tree}`,
			)
			if (
				!artifacts.some(
					(artifact) =>
						artifact.name === `worker-release-${input.tree}` &&
						artifact.expired === false,
				)
			)
				continue
			return {
				skip: true,
				prUrl: pr.html_url,
				runUrl: `${serverOrigin}${runPath}${runId}`,
			}
		}
	}
	return {
		skip: false,
		reason: stamps.length
			? `PR #${pr.number} head ${pr.head.sha} was stamped for a different tree or run (main moved after its Validate run).`
			: `PR #${pr.number} head ${pr.head.sha} has no ${context} stamp.`,
	}
}

export async function findTestedTreeStamp(input: {
	repository: string
	serverUrl: string
	sha: string
	parents: Array<string>
	before: string
	description: string
	tree: string
	api: <T>(path: string) => Promise<T>
}): Promise<LookupResult> {
	const { repository, sha, api } = input
	if (input.parents.length !== 1 || input.parents[0] !== input.before) {
		return {
			skip: false,
			reason: `push is not a single squash commit on top of ${input.before}.`,
		}
	}
	const pulls = await api<Array<PullRequest>>(
		`/repos/${repository}/commits/${sha}/pulls`,
	)
	const pr = pulls.find(
		(pull) =>
			pull.merged_at &&
			pull.merge_commit_sha === sha &&
			pull.base.ref === 'main',
	)
	if (!pr)
		return { skip: false, reason: `no merged PR has merge commit ${sha}.` }
	return findPrStampForPull({
		repository,
		serverUrl: input.serverUrl,
		description: input.description,
		tree: input.tree,
		pr,
		api,
	})
}

export async function findQueuePrStamp(input: {
	repository: string
	serverUrl: string
	description: string
	tree: string
	queuePull: number
	expectedHead?: string
	api: <T>(path: string) => Promise<T>
}): Promise<LookupResult> {
	const { repository, queuePull, api } = input
	const pr = await api<PullRequest>(`/repos/${repository}/pulls/${queuePull}`)
	if (input.expectedHead && pr.head.sha !== input.expectedHead)
		return { skip: false, reason: 'The PR head changed. Check the new head.' }
	if (pr.base.ref !== 'main')
		return { skip: false, reason: `PR #${queuePull} does not target main.` }
	return findPrStampForPull({
		repository,
		serverUrl: input.serverUrl,
		description: input.description,
		tree: input.tree,
		pr,
		api,
	})
}

function git(...args: Array<string>) {
	const result = spawnSync('git', args, { encoding: 'utf8' })
	if (result.status !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`)
	}
	return result.stdout.trim()
}

function readTreeKey(base: string): TreeKey {
	return {
		tree: git('rev-parse', 'HEAD^{tree}'),
		baseTree: base ? git('rev-parse', `${base}^{tree}`) : '',
		githubTree: git('rev-parse', 'HEAD:.github'),
		ciRunner: requireEnv('VALIDATE_RUNNER'),
		rehearsalRunner: process.env.REHEARSAL_RUNNER,
		nodeVersion: process.version,
		builderKeys: process.env.SHIP_BUILDER_KEYS,
		buildOnly: process.env.VALIDATE_BUILD_ONLY === 'true',
	}
}

const queueBranch = /^(?:refs\/heads\/)?gh-readonly-queue\/main\/pr-(\d+)-/

export async function findQueueStamp(input: {
	repository: string
	serverUrl: string
	key: TreeKey
	api: <T>(path: string) => Promise<T>
}) {
	const { repository, key, api } = input
	const path = `/repos/${repository}`
	const name = `worker-release-${key.tree}`
	const description = treeStampDescription({ ...key, baseTree: '' })
	for (let page = 1; ; page++) {
		const { artifacts } = await api<{
			artifacts: Array<{
				name: string
				expired: boolean
				workflow_run?: { id: number; head_sha: string }
			}>
		}>(`${path}/actions/artifacts?name=${name}&per_page=100&page=${page}`)
		for (const artifact of artifacts) {
			const source = artifact.workflow_run
			if (artifact.expired || artifact.name !== name || !source) continue
			const runPath = `${path}/actions/runs/${source.id}`
			const run = await api<WorkflowRun>(runPath)
			if (
				run.path.split('@')[0] !== validateWorkflowPath ||
				run.event !== 'merge_group' ||
				run.head_sha !== source.head_sha ||
				run.head_repository?.full_name !== repository ||
				!queueBranch.test(run.head_branch ?? '')
			)
				continue
			const runUrl = `${input.serverUrl}/${repository}/actions/runs/${source.id}`
			const statuses = await api<Array<CommitStatus>>(
				`${path}/commits/${run.head_sha}/statuses?per_page=100`,
			)
			if (
				statuses.some(
					(status) =>
						status.context === queueStampContext &&
						status.state === 'success' &&
						status.creator?.login === stampCreator &&
						status.description === description &&
						status.target_url === runUrl,
				) &&
				(await gatePassed(api, runPath))
			)
				return runUrl
		}
		if (artifacts.length < 100) return null
	}
}

function requireEnv(name: string) {
	const value = process.env[name]?.trim()
	if (!value) throw new Error(`Missing ${name}.`)
	return value
}

function githubApi(token: string) {
	const apiUrl = process.env.GITHUB_API_URL ?? 'https://api.github.com'
	return async <T>(path: string, init?: RequestInit): Promise<T> => {
		const response = await fetch(`${apiUrl}${path}`, {
			...init,
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${token}`,
				'X-GitHub-Api-Version': '2022-11-28',
			},
			signal: AbortSignal.timeout(15_000),
		})
		if (!response.ok) {
			throw new Error(`GitHub ${path} responded ${response.status}`)
		}
		return (await response.json()) as T
	}
}

function writeOutputs(values: Record<string, string>) {
	const outputPath = process.env.GITHUB_OUTPUT
	if (!outputPath) return
	appendFileSync(
		outputPath,
		Object.entries(values)
			.map(([key, value]) => `${key}=${value}\n`)
			.join(''),
	)
}

function writeSummary(markdown: string) {
	const summaryPath = process.env.GITHUB_STEP_SUMMARY
	if (summaryPath) appendFileSync(summaryPath, `${markdown}\n`)
}

async function lookupPr() {
	const repository = requireEnv('GITHUB_REPOSITORY')
	const sha = git('rev-parse', 'HEAD')
	let result: LookupResult
	try {
		const queuePull = Number(queueBranch.exec(requireEnv('GITHUB_REF'))?.[1])
		if (!queuePull) throw new Error('Missing PR in the queue ref.')
		const key = readTreeKey(requireEnv('EVENT_BASE'))
		result = await findQueuePrStamp({
			repository,
			serverUrl: requireEnv('GITHUB_SERVER_URL'),
			description: treeStampDescription(key),
			tree: key.tree,
			queuePull,
			api: githubApi(requireEnv('GH_TOKEN')),
		})
	} catch (error) {
		result = {
			skip: false,
			reason: `stamp lookup failed: ${error instanceof Error ? error.message : String(error)}`,
		}
	}
	if (result.skip) {
		console.log(
			`Tree of ${sha} already passed Validate on ${result.prUrl}: ${result.runUrl}`,
		)
		writeOutputs({
			skip: 'true',
			pr_url: result.prUrl,
			stamp_run_url: result.runUrl,
		})
		writeSummary(
			`### 🌳 Reusing PR verification\n\nTree of \`${sha}\` matches the tree that passed [this Validate run](${result.runUrl}) on ${result.prUrl}. Verification jobs are skipped; Deploy still runs.`,
		)
		return
	}
	const action =
		process.env.VALIDATE_BUILD_ONLY === 'true'
			? 'Building without CI tests'
			: 'Running targeted checks'
	console.log(`${action}: ${result.reason}`)
	writeOutputs({ skip: 'false' })
	writeSummary(`### 🌳 ${action}\n\n${result.reason}`)
}

async function lookupMain() {
	const repository = requireEnv('GITHUB_REPOSITORY')
	const serverUrl = requireEnv('GITHUB_SERVER_URL')
	const api = githubApi(requireEnv('GH_TOKEN'))
	const sha = git('rev-parse', 'HEAD')
	let result: LookupResult
	let queueRunUrl: string | null = null
	try {
		const key = readTreeKey('HEAD^1')
		result = await findTestedTreeStamp({
			repository,
			serverUrl,
			sha,
			parents: git('rev-list', '--parents', '-n1', 'HEAD').split(' ').slice(1),
			before: requireEnv('EVENT_BEFORE'),
			description: treeStampDescription(key),
			tree: key.tree,
			api,
		})
		if (!result.skip) {
			queueRunUrl = await findQueueStamp({
				repository,
				serverUrl,
				key,
				api,
			})
		}
	} catch (error) {
		result = {
			skip: false,
			reason: `stamp lookup failed: ${error instanceof Error ? error.message : String(error)}`,
		}
	}
	if (result.skip) {
		console.log(
			`Tree of ${sha} already passed Validate on ${result.prUrl}: ${result.runUrl}`,
		)
		writeOutputs({
			skip: 'true',
			pr_url: result.prUrl,
			stamp_run_url: result.runUrl,
		})
		writeSummary(
			`### 🌳 Reusing PR verification\n\nTree of \`${sha}\` matches the tree that passed [this Validate run](${result.runUrl}) on ${result.prUrl}. Verification jobs are skipped; Deploy still runs.`,
		)
		return
	}
	if (queueRunUrl) {
		console.log(
			`Tree of ${sha} already passed merge queue Validate: ${queueRunUrl}`,
		)
		writeOutputs({
			skip: 'true',
			stamp_run_url: queueRunUrl,
		})
		writeSummary(
			`### 🌳 Reusing merge queue verification\n\nTree of \`${sha}\` matches the tree that passed [this Validate run](${queueRunUrl}). Verification jobs are skipped; Deploy still runs.`,
		)
		return
	}
	const action =
		process.env.VALIDATE_BUILD_ONLY === 'true'
			? 'Building without CI tests'
			: 'Running targeted checks'
	console.log(`${action}: ${result.reason}`)
	writeOutputs({ skip: 'false' })
	writeSummary(`### 🌳 ${action}\n\n${result.reason}`)
}

async function stamp(queue: boolean) {
	const repository = requireEnv('GITHUB_REPOSITORY')
	const headSha = requireEnv(queue ? 'QUEUE_HEAD_SHA' : 'PR_HEAD_SHA')
	const testedHead = git('rev-parse', queue ? 'HEAD' : 'HEAD^2')
	if (testedHead !== headSha) {
		throw new Error(
			`Checkout tested head ${testedHead} does not match ${headSha}.`,
		)
	}
	const description = treeStampDescription(readTreeKey(queue ? '' : 'HEAD^1'))
	await githubApi(requireEnv('GH_TOKEN'))(
		`/repos/${repository}/statuses/${headSha}`,
		{
			method: 'POST',
			body: JSON.stringify({
				state: 'success',
				context: queue ? queueStampContext : contextFor(description),
				description,
				target_url: requireEnv('RUN_URL'),
			}),
		},
	)
	console.log(`Stamped ${headSha}: ${description}`)
}

if (isExecutedDirectly(import.meta.url)) {
	const command = process.argv[2]
	if (command === 'lookup') await lookupMain()
	else if (command === 'lookup-pr') await lookupPr()
	else if (command === 'stamp') await stamp(false)
	else if (command === 'stamp-queue') await stamp(true)
	else throw new Error('Expected lookup, lookup-pr, stamp, or stamp-queue.')
}
