import { execFile, execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
	assertCurrent,
	checkoutMerge,
	currentInputs,
	trustedOrigin,
} from './prepare.ts'
import {
	findQueuePrStamp,
	stampContext,
	treeStampDescription,
} from './tested-tree.ts'

export const repository = 'kody-hq/kody'
const run = promisify(execFile)
async function gh<T>(args: Array<string>): Promise<T> {
	const { stdout } = await run('gh', args, {
		timeout: 15_000,
		maxBuffer: 8 * 1024 * 1024,
	})
	return JSON.parse(stdout) as T
}
export function github<T>(path: string) {
	return gh<T>(['api', path])
}

type Pull = {
	state: string
	isDraft: boolean
	isCrossRepository: boolean
	baseRefName: string
	headRefOid: string
	mergeStateStatus: string
	mergeable?: string
	reviewDecision: string
	reviews: Array<{
		author: { login: string } | null
		state: string
		commit?: { oid: string }
	}>
	statusCheckRollup: Array<{
		name?: string
		workflowName?: string
		detailsUrl?: string
		context?: string
		targetUrl?: string
		status?: string
		state?: string
		conclusion?: string
	}>
}
const fields =
	'state,isDraft,isCrossRepository,baseRefName,headRefOid,mergeStateStatus,mergeable,reviewDecision,reviews,statusCheckRollup'
async function pull(pr: number) {
	// The PR's baseRefOid can stay on an earlier commit even after GitHub
	// rebuilds the test merge. Compare the projection to the live main ref.
	const [details, main] = await Promise.all([
		gh<Pull>([
			'pr',
			'view',
			String(pr),
			'--repo',
			repository,
			'--json',
			fields,
		]),
		github<{ object: { sha: string } }>(
			`/repos/${repository}/git/ref/heads/main`,
		),
	])
	return { ...details, mainSha: main.object.sha }
}

export async function frozen() {
	const refs = await github<Array<{ ref: string }>>(
		`/repos/${repository}/git/matching-refs/heads/deploy-state/merge-freeze`,
	)
	return refs.some(
		(item) => item.ref === 'refs/heads/deploy-state/merge-freeze',
	)
}

const deploymentWindow = 100
type Deployments = {
	totalCount: number
	nodes: Array<{
		id: string
		latestStatus: { id: string; state: string } | null
	}>
}

async function readProductionDeployments() {
	const [owner, name] = repository.split('/')
	const { data } = await gh<{
		data: { repository: { deployments: Deployments } }
	}>([
		'api',
		'graphql',
		'-f',
		`query=query {
			repository(owner: "${owner}", name: "${name}") {
				deployments(environments: ["production"], first: ${deploymentWindow},
					orderBy: {field: CREATED_AT, direction: DESC}) {
					totalCount
					nodes { id latestStatus { id state } }
				}
			}
		}`,
	])
	return data.repository.deployments
}

// The production environment records a job before it can promote a Worker.
// The successful checkpoint alone can't reveal a pending or failed promotion.
// Include status IDs because a queued job can start behind newer entries.
export async function productionActivity(read = readProductionDeployments) {
	const { totalCount, nodes } = await read()
	if (
		!nodes.length ||
		nodes.length !== Math.min(totalCount, deploymentWindow) ||
		new Set(nodes.map((node) => node.id)).size !== nodes.length
	)
		throw new Error('Could not confirm production deployment history.')
	const statuses = nodes.map(({ id, latestStatus }) => {
		if (!id || !latestStatus?.id)
			throw new Error('Could not confirm production deployment status.')
		if (
			!['SUCCESS', 'INACTIVE', 'FAILURE', 'ERROR'].includes(latestStatus.state)
		)
			throw new Error(
				'A production deployment is still pending. Verify again when it finishes.',
			)
		return [id, latestStatus.id, latestStatus.state] as const
	})
	// Concurrent jobs can have the same creation timestamp.
	statuses.sort(([left], [right]) => left.localeCompare(right))
	return JSON.stringify([totalCount, statuses])
}

// Validate only runs the fallback when the primary never got a runner.
// GitHub still reports CANCELLED on the primary and UNSTABLE on the PR.
function coveredByMacFallback(
	pr: Pull,
	primary: Pull['statusCheckRollup'][number],
	run: string,
) {
	function inRun(job: typeof primary) {
		const url = URL.parse(job.detailsUrl ?? '')
		const id = url?.pathname.match(/\/job\/(\d+)$/)?.[1]
		return (
			job.workflowName === '✅ Validate' &&
			job.status === 'COMPLETED' &&
			id !== undefined &&
			job.detailsUrl === `${run}/job/${id}`
		)
	}
	const passed = (name: string) =>
		pr.statusCheckRollup.some(
			(job) => job.name === name && job.conclusion === 'SUCCESS' && inRun(job),
		)
	return (
		pr.mergeable === 'MERGEABLE' &&
		primary.name === '🖥️ Host commands (macOS)' &&
		primary.conclusion === 'CANCELLED' &&
		inRun(primary) &&
		passed('🖥️ Host commands (macOS fallback)') &&
		passed('✅ Validate')
	)
}

export function reviewState(
	pr: Pull & { mainSha: string },
	expected: { head: string; base: string },
	highRisk: boolean,
	stampedRun?: string,
) {
	if (
		pr.state !== 'OPEN' ||
		pr.isDraft ||
		pr.isCrossRepository ||
		pr.baseRefName !== 'main'
	)
		return 'Use an open, same-repository PR to main.'
	if (pr.headRefOid !== expected.head || pr.mainSha !== expected.base)
		return 'Head or main changed. Refresh the merge and checks.'
	if (
		pr.reviewDecision === 'CHANGES_REQUESTED' ||
		pr.reviewDecision === 'REVIEW_REQUIRED'
	)
		return 'Review still required.'
	if (highRisk) {
		const kent = pr.reviews.findLast(
			(review) =>
				review.author?.login.toLowerCase() === 'kentcdodds' &&
				review.state !== 'COMMENTED',
		)
		if (kent?.state !== 'APPROVED' || kent.commit?.oid !== expected.head)
			return 'Kent needs to approve this head.'
	}
	const outstanding = pr.statusCheckRollup.filter((check) =>
		check.status
			? check.status !== 'COMPLETED' ||
				!['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(check.conclusion ?? '')
			: check.state !== 'SUCCESS',
	)
	if (
		(pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'UNSTABLE') &&
		outstanding.length === 1 &&
		stampedRun &&
		coveredByMacFallback(pr, outstanding[0]!, stampedRun)
	)
		return null
	if (pr.mergeStateStatus !== 'CLEAN')
		return 'GitHub merge state is ' + pr.mergeStateStatus + '.'
	if (!pr.statusCheckRollup.length || outstanding.length)
		return 'GitHub checks are pending or failed.'
	return null
}

// An integration checkout may read the PR and checks but lack Actions
// variables access. Ask the operations bot for only the public runner policy.
async function validationVariables() {
	try {
		return await gh<Record<string, string>>([
			'api',
			`repos/${repository}/actions/variables?per_page=100`,
			'--jq',
			'if .total_count > 100 then error("too many variables") else [.variables[] | select(.name=="VALIDATE_RUNNER" or .name=="CI_RUNNER" or .name=="VALIDATE_NO_CACHE") | {key:.name,value:.value}] | from_entries end',
		])
	} catch (error) {
		if (!(error instanceof Error && error.message.includes('HTTP 403')))
			throw error
	}
	const { stdout } = await run(
		process.execPath,
		[
			'packages/cli/dist/bin.js',
			'execute',
			'--org',
			'kody-ops',
			'--context',
			'cloud',
			'--credential',
			'github=github-kody-bot',
			'--json',
			'--code',
			`import request from "kody:@kody-ops/github/request"
export default async () => {
	const { data } = await request({ method: "GET", path: "/repos/${repository}/actions/variables?per_page=100" })
	if (data.total_count > 100) throw new Error("too many variables")
	const names = ["VALIDATE_RUNNER", "CI_RUNNER", "VALIDATE_NO_CACHE"]
	return Object.fromEntries(data.variables.filter(v => names.includes(v.name)).map(v => [v.name, v.value]))
}`,
		],
		{ timeout: 30_000 },
	)
	const response = JSON.parse(stdout)
	const result = response.structuredContent?.result
	if (
		response.isError ||
		!result ||
		typeof result !== 'object' ||
		Array.isArray(result) ||
		Object.values(result).some((value) => typeof value !== 'string')
	) {
		throw new Error('Could not read validation variables from Kody.')
	}
	return result as Record<string, string>
}

export async function checkReadiness(pr: number, highRisk: boolean) {
	const cwd = process.cwd()
	const git = (path: string, ...args: Array<string>) =>
		execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
	if (!trustedOrigin(git(cwd, 'remote', 'get-url', 'origin')))
		throw new Error('Use the Kody checkout.')
	const inputs = currentInputs(cwd)
	const blocked = (reason: string) => ({
		state: 'Blocked' as const,
		pr,
		reason,
		...inputs,
	})
	const before = await pull(pr)
	// The advertised run is only a candidate. Recheck against the trusted
	// exact-tree stamp, passing gate and release archive before returning ready.
	const candidate = before.statusCheckRollup.find(
		(check) => check.context === stampContext && check.state === 'SUCCESS',
	)?.targetUrl
	const reason = reviewState(before, inputs, highRisk, candidate)
	if (reason) return blocked(reason)
	using temporary = mkdtempDisposableSync(join(tmpdir(), 'kody-readiness-'))
	const directory = join(temporary.path, 'source')
	const { tree } = checkoutMerge(cwd, directory, inputs)
	// Resolve the runner labels used to stamp this tree and main's cache policy.
	const variables = await validationVariables()
	// Cold PR runs still stamp the tested tree and upload the release archive.
	// Main decides whether to reuse them. Require the same proof either way.
	const description = treeStampDescription({
		tree,
		baseTree: git(cwd, 'rev-parse', inputs.base + '^{tree}'),
		githubTree: git(directory, 'rev-parse', 'HEAD:.github'),
		ciRunner:
			variables.VALIDATE_RUNNER || variables.CI_RUNNER || 'ubuntu-24.04',
		rehearsalRunner: variables.CI_RUNNER || 'ubuntu-24.04',
		nodeVersion: 'v' + readFileSync(join(directory, '.nvmrc'), 'utf8').trim(),
	})
	const stamp = await findQueuePrStamp({
		repository,
		serverUrl: 'https://github.com',
		description,
		tree,
		queuePull: pr,
		api: github,
	})
	if (!stamp.skip)
		return {
			state: 'Checking' as const,
			pr,
			tree,
			...inputs,
			reason: stamp.reason,
		}
	execFileSync(
		process.execPath,
		['tools/check-migration-prefix-against-main.ts', inputs.base],
		{ cwd, stdio: 'pipe' },
	)
	const [after, freeze] = await Promise.all([pull(pr), frozen()])
	assertCurrent(cwd, inputs)
	if (freeze) return blocked('Production merges are frozen.')
	const changed = reviewState(after, inputs, highRisk, stamp.runUrl)
	if (changed) return blocked(changed)
	return {
		state: 'Ready to ship' as const,
		pr,
		tree,
		...inputs,
		run: stamp.runUrl,
		mainValidation:
			variables.VALIDATE_NO_CACHE?.toLowerCase() === 'true'
				? 'fresh'
				: 'reuse-if-matched',
		description,
		checkedAt: new Date().toISOString(),
	}
}

type Job = {
	name: string
	status: string
	created_at: string
	started_at: string | null
}
export function backgroundCapacity(
	jobs: ReadonlyArray<Job>,
	since: number,
	now: number,
) {
	const active = jobs.filter((job) => job.status === 'in_progress').length
	const waitingMacs = jobs.filter(
		(job) =>
			/macos/i.test(job.name) &&
			job.status === 'queued' &&
			!job.started_at &&
			now - Date.parse(job.created_at) >= 60_000,
	).length
	// This advisory applies to speculative work only. Requested ships, main and
	// recovery always go first, and old requests age out of deferral.
	const waitMs = Math.max(0, now - since)
	return {
		active,
		waitingMacs,
		waitMs,
		deferBackground: active >= 16 && waitMs < 10 * 60_000,
	}
}

export async function checkCapacity(since: number) {
	const pages = await gh<Array<{ workflow_runs: Array<{ id: number }> }>>([
		'api',
		'--paginate',
		'--slurp',
		`/repos/${repository}/actions/runs?status=in_progress&per_page=100`,
	])
	const runs = [
		...new Set(
			pages.flatMap((page) => page.workflow_runs.map((run) => run.id)),
		),
	]
	const jobs: Array<Job> = []
	for (let i = 0; i < runs.length; i += 4) {
		const batch = await Promise.all(
			runs.slice(i, i + 4).map(async (run) => {
				const results = await gh<Array<{ jobs: Array<Job> }>>([
					'api',
					'--paginate',
					'--slurp',
					`/repos/${repository}/actions/runs/${run}/jobs?per_page=100`,
				])
				return results.flatMap((result) => result.jobs)
			}),
		)
		jobs.push(...batch.flat())
	}
	return backgroundCapacity(jobs, since, Date.now())
}
