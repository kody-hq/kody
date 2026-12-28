import { spawnSync } from 'node:child_process'
import { isExecutedDirectly } from '../node-runtime.ts'
import { runBoundedGitRemoteRead } from './git-remote-read.ts'

const freezeRef = 'refs/heads/deploy-state/merge-freeze'

function isFrozen() {
	const remote = runBoundedGitRemoteRead({
		args: ['ls-remote', '--exit-code', 'origin', freezeRef],
		acceptableExitCodes: [0, 2],
	})
	if (remote.status === 2) return false
	const [oid, ref] = remote.stdout?.trim().split('\t') ?? []
	if (
		remote.status !== 0 ||
		!/^[0-9a-f]{40}$/.test(oid ?? '') ||
		ref !== freezeRef
	) {
		if (remote.stdout) process.stdout.write(remote.stdout)
		throw new Error(`Could not read production state ref ${freezeRef}.`)
	}
	return true
}

export function freezeProductionMerges() {
	if (isFrozen()) return
	const result = spawnSync('git', ['push', 'origin', `HEAD:${freezeRef}`], {
		stdio: 'inherit',
	})
	if (result.status !== 0)
		throw new Error('Could not set the repository merge freeze flag.')
	console.log('Set the repository merge freeze flag.')
}

export async function shouldFreezeNightly(
	env: NodeJS.ProcessEnv,
	request = fetch,
) {
	if (env.WINDOWS_ARM_RESULT === 'failure') return true
	const {
		GITHUB_API_URL,
		GITHUB_REPOSITORY,
		GITHUB_RUN_ID,
		GITHUB_RUN_ATTEMPT,
		GITHUB_TOKEN,
	} = env
	if (
		!GITHUB_API_URL ||
		!GITHUB_REPOSITORY ||
		!GITHUB_RUN_ID ||
		!GITHUB_RUN_ATTEMPT ||
		!GITHUB_TOKEN
	)
		return true
	try {
		const url = new URL(
			`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs`,
		)
		url.searchParams.set('per_page', '100')
		const signal = AbortSignal.timeout(10_000)
		for (let page = 1; ; page++) {
			url.searchParams.set('page', String(page))
			const response = await request(url.href, {
				headers: {
					accept: 'application/vnd.github+json',
					authorization: `Bearer ${GITHUB_TOKEN}`,
				},
				signal,
			})
			if (!response.ok) return true
			type Status = { name: string; status: string; conclusion: string | null }
			const { jobs } = (await response.json()) as {
				jobs: Array<Status & { steps?: Array<Status> }>
			}
			const verdict = jobs.find((job) => job.name === 'suite / ✅ Validate')
			if (verdict) {
				if (verdict.status !== 'completed') return true
				if (verdict.conclusion === 'success') return false
				if (verdict.conclusion !== 'failure') return true
				// The verdict job can report this without passing the Validate gate.
				return !verdict.steps?.some(
					(step) =>
						step.name === 'Record nightly macOS runner unavailability' &&
						step.status === 'completed' &&
						step.conclusion === 'success',
				)
			}
			if (!response.headers.get('link')?.includes('rel="next"')) return true
		}
	} catch {
		return true
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const operation = process.argv[2]
	if (operation === 'check') {
		if (isFrozen())
			throw new Error(
				'Production merges are frozen. See docs/contributing/rollback.md#production-freeze.',
			)
	} else if (
		(operation === 'set' || operation === 'set-nightly') &&
		process.env.GITHUB_ACTIONS === 'true' &&
		process.env.GITHUB_REF === 'refs/heads/main'
	) {
		if (operation === 'set' || (await shouldFreezeNightly(process.env)))
			freezeProductionMerges()
		else
			console.log(
				'Nightly Validate found no freeze-worthy failure. Production freeze not set.',
			)
	} else
		throw new Error(
			'Expected check, or set or set-nightly from main-branch CI.',
		)
}
