import { chromium } from 'playwright'
import {
	classifyProductionDeployPaths,
	shouldDeployApiWorker,
} from './deploy-path-filter.ts'
import { checkpointBranch, checkpointFile } from './deploy-worker-checkpoint.ts'
import { readLedgerTuple } from './production-worker-ledger.ts'
import {
	frozen,
	github,
	productionActivity,
	repository,
} from './ship-readiness.ts'
import { confirmApiDeployment } from './ship-timeline.ts'

const origin = 'https://kody.codes'
const apiHealth = new URL('https://api.kody.codes/health')
type BackgroundWorker = 'jobs' | 'highlight' | 'push-queue'
const oid = /^[0-9a-f]{40}$/
type Pull = {
	number: number
	changed_files: number
	merge_commit_sha: string | null
}
type Target = 'product' | 'api' | 'workers'
type Release = {
	commit: string
	tree: string
	apiDeployment?: string
	workerCheckpoint?: string
	recordedAt?: string
	runId?: string
}
type Production = { release: Release; health?: string; frozen: boolean }
type PageEvidence = { tree: string; visible: boolean }

export function publicPage(path: string) {
	const url = new URL(path, origin)
	if (
		url.origin !== origin ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		throw new Error(
			'Supply a public Kody page path without credentials, query or fragment.',
		)
	return url
}

async function deployTargets(pr: Pull) {
	const paths: Array<string> = []
	let files = 0
	for (let page = 1; files < pr.changed_files; page++) {
		const batch = await github<
			Array<{ filename: string; previous_filename?: string }>
		>(`/repos/${repository}/pulls/${pr.number}/files?per_page=100&page=${page}`)
		for (const file of batch) {
			paths.push(file.filename)
			if (file.previous_filename) paths.push(file.previous_filename)
		}
		files += batch.length
		if (batch.length < 100) break
	}
	if (!files || files !== pr.changed_files)
		throw new Error('Could not confirm all changed files for this PR.')
	const lanes = classifyProductionDeployPaths(paths)
	// Only these three lanes run the product promotion and write its ledger.
	// Jobs, highlight and the push queue finish before the Worker checkpoint.
	const product =
		lanes.deployMain || lanes.deployPlatform || lanes.deployRuntime
	const api = shouldDeployApiWorker(paths)
	const workers: Array<BackgroundWorker> = []
	if (lanes.deployJobs) workers.push('jobs')
	if (lanes.deployHighlight) workers.push('highlight')
	if (lanes.deployPushQueue) workers.push('push-queue')
	return { product: product || (!api && !workers.length), api, workers }
}

async function releaseRecord(
	content: string,
	target: Target,
	serving?: string,
) {
	if (target === 'workers') return { commit: content.trim() }
	if (target === 'api') {
		// The checkpoint advances on unrelated deploys too. It must cover
		// the version serving the API, but need not equal that version.
		const checkpoint = content.trim()
		if (
			!serving ||
			!oid.test(checkpoint) ||
			!(await contains(serving, checkpoint))
		)
			throw new Error(
				'The successful Worker checkpoint does not cover the API version.',
			)
		return { commit: serving, workerCheckpoint: checkpoint }
	}
	const record = JSON.parse(content) as Partial<Release> & { versions: unknown }
	readLedgerTuple(record.versions)
	return record
}

async function publicVersion(
	target: 'product' | 'api' | BackgroundWorker,
): Promise<{ commit: string; apiDeployment?: string }> {
	const url =
		target === 'product'
			? new URL('/health', origin)
			: target === 'api'
				? apiHealth
				: new URL(`https://kody-${target}.kody-a99.workers.dev/health`)
	const health = await fetch(url, {
		headers: { Accept: 'application/json' },
		cache: 'no-store',
		redirect: 'error',
		signal: AbortSignal.timeout(10_000),
	})
	if (!health.ok) throw new Error(`Public health failed for ${target}.`)
	const status = (await health.json()) as {
		ok?: boolean
		commitSha?: string
		commit?: string
		deployment?: unknown
	}
	const serving = target === 'product' ? status?.commitSha : status?.commit
	if (status?.ok !== true || typeof serving !== 'string' || !oid.test(serving))
		throw new Error(
			`Public health did not confirm the running version of ${target}.`,
		)
	return {
		commit: serving,
		apiDeployment:
			target === 'api' && typeof status.deployment === 'string'
				? status.deployment
				: undefined,
	}
}

async function production(
	target: Target,
	previous?: Release,
): Promise<Production> {
	const source =
		target === 'product'
			? 'release.json?ref=deploy-state%2Fproduction'
			: `${checkpointFile}?ref=${encodeURIComponent(checkpointBranch)}`
	const [data, serving, freeze] = await Promise.all([
		github<{ content: string }>(`/repos/${repository}/contents/${source}`),
		target === 'workers' ? undefined : publicVersion(target),
		frozen(),
	])
	const record: Partial<Release> = await releaseRecord(
		Buffer.from(data.content, 'base64').toString(),
		target,
		serving?.commit,
	)
	if (!record.commit || !oid.test(record.commit))
		throw new Error('Missing production commit.')
	// A completed job is immutable for one attempt. On subsequent reads the
	// verifier compares the serving attempt with the one confirmed here.
	const [{ tree }] = await Promise.all([
		github<{ tree: { sha: string } }>(
			`/repos/${repository}/git/commits/${record.commit}`,
		),
		target === 'api' &&
			!previous &&
			confirmApiDeployment(record.commit, serving?.apiDeployment),
	])
	if (
		!oid.test(tree.sha) ||
		(record.tree !== undefined && record.tree !== tree.sha)
	)
		throw new Error('Production tree mismatch.')
	return {
		release: {
			commit: record.commit,
			tree: tree.sha,
			apiDeployment: serving?.apiDeployment,
			workerCheckpoint: target === 'api' ? record.workerCheckpoint : undefined,
			recordedAt: record.recordedAt,
			runId: record.runId,
		},
		health: serving?.commit,
		frozen: freeze,
	}
}

async function readPage(
	url: URL,
	expected: string | undefined,
): Promise<PageEvidence> {
	const browser = await chromium.launch()
	try {
		const page = await browser.newPage({
			serviceWorkers: 'block',
			extraHTTPHeaders: { 'Cache-Control': 'no-cache' },
		})
		const response = await page.goto(url.href, {
			waitUntil: 'domcontentloaded',
			timeout: 15_000,
		})
		if (!response?.ok() || page.url() !== url.href)
			throw new Error('The requested page failed or redirected.')
		const build = page.locator('head meta[name="kody:build"]')
		const tree = await build.getAttribute('content', { timeout: 5000 })
		if (!tree || !oid.test(tree)) throw new Error('Missing page build ID.')
		if (expected)
			await page
				.getByText(expected, { exact: true })
				.waitFor({ state: 'visible', timeout: 8000 })
		if (
			page.url() !== url.href ||
			(await build.getAttribute('content')) !== tree
		)
			throw new Error('The page changed during verification.')
		return { tree, visible: !!expected }
	} finally {
		await browser.close()
	}
}

async function contains(merge: string, commit: string) {
	if (merge === commit) return true
	const diff = await github<{ status: string }>(
		`/repos/${repository}/compare/${merge}...${commit}?per_page=1`,
	)
	return diff.status === 'ahead'
}

export async function verifyRelease(
	input: {
		pull: Pull
		apiOnly?: boolean
		path?: string
		expected?: string
		verifiedCommit?: string
		verifiedApiCommit?: string
		verifiedApiDeployment?: string
		verifiedWorkerCheckpoint?: string
		verifiedWorkerVersions?: string
		evidence?: string
		loadDeployTimings?: (commits: Array<string>) => Promise<void>
	},
	checks = {
		deployTargets,
		production,
		productionActivity,
		readPage,
		contains,
		publicVersion,
	},
) {
	const {
		verifiedCommit,
		verifiedApiCommit,
		verifiedApiDeployment,
		verifiedWorkerCheckpoint,
		verifiedWorkerVersions,
		evidence,
	} = input
	const merge = input.pull.merge_commit_sha
	if (!merge || !oid.test(merge)) throw new Error('Use the full merge commit.')
	const direct =
		verifiedCommit !== undefined ||
		verifiedApiCommit !== undefined ||
		verifiedApiDeployment !== undefined ||
		verifiedWorkerCheckpoint !== undefined ||
		verifiedWorkerVersions !== undefined ||
		evidence !== undefined
	if (direct) {
		if (input.expected !== undefined)
			throw new Error('Choose either --expect or direct verification.')
		if (
			!verifiedCommit ||
			!oid.test(verifiedCommit) ||
			!evidence ||
			!/^https:\/\/factory\.kody\.build\/c\/[a-zA-Z0-9_-]+$/.test(evidence)
		)
			throw new Error(
				'Pass the full --verified-commit and a factory card URL as --evidence.',
			)
	}
	const { product, api, workers } = await checks.deployTargets(input.pull)
	const primary: Target = product ? 'product' : api ? 'api' : 'workers'
	const needsApiCommit = product && api
	const hasWorkers = workers.length > 0
	const needsCheckpoint = hasWorkers && primary !== 'workers'
	if (input.apiOnly && primary !== 'api')
		throw new Error('Use --target api only for independent API Worker changes.')
	if (!product && (input.path !== undefined || input.expected !== undefined))
		throw new Error(
			'Independent Worker verification uses direct evidence without --page or --expect.',
		)
	if (verifiedApiCommit !== undefined && !needsApiCommit)
		throw new Error('Only mixed releases take --verified-api-commit.')
	if (
		needsApiCommit &&
		direct &&
		(!verifiedApiCommit || !oid.test(verifiedApiCommit))
	)
		throw new Error(
			'Pass the full --verified-api-commit for the API version you tested.',
		)
	if (api && direct && !verifiedApiDeployment)
		throw new Error(
			'Pass --verified-api-deployment with the apiDeployment you tested.',
		)
	if (!api && verifiedApiDeployment !== undefined)
		throw new Error('Only API changes take --verified-api-deployment.')
	if (verifiedWorkerCheckpoint !== undefined && !needsCheckpoint)
		throw new Error(
			'Only mixed Worker releases take --verified-worker-checkpoint.',
		)
	if (needsCheckpoint && input.expected !== undefined)
		throw new Error(
			'Use direct evidence to verify the affected Workers instead of --expect.',
		)
	if (
		needsCheckpoint &&
		direct &&
		(!verifiedWorkerCheckpoint || !oid.test(verifiedWorkerCheckpoint))
	)
		throw new Error(
			'Pass the full --verified-worker-checkpoint for the Workers you tested.',
		)
	if (hasWorkers && direct && !verifiedWorkerVersions)
		throw new Error(
			'Pass --verified-worker-versions with the workerVersions you tested.',
		)
	if (!hasWorkers && verifiedWorkerVersions !== undefined)
		throw new Error(
			'Only Jobs, Highlight and push queue changes take --verified-worker-versions.',
		)

	const read = async (target: Target, previous?: Release) => {
		const { release, health, frozen } = await checks.production(
			target,
			previous,
		)
		const checkWorkers = target === 'api' && hasWorkers
		if (checkWorkers && !release.workerCheckpoint)
			throw new Error('Missing successful Worker checkpoint.')
		const unhealthy =
			frozen || (target !== 'workers' && health !== release.commit)
		if (previous) {
			if (
				unhealthy ||
				release.commit !== previous.commit ||
				release.tree !== previous.tree ||
				release.apiDeployment !== previous.apiDeployment ||
				(checkWorkers &&
					release.workerCheckpoint !== previous.workerCheckpoint) ||
				release.runId !== previous.runId ||
				release.recordedAt !== previous.recordedAt
			)
				throw new Error('A new release or rollback interrupted verification.')
		} else {
			if (unhealthy)
				throw new Error(
					'Production is frozen or the release record differs from health.',
				)
			if (!(await checks.contains(merge, release.commit)))
				throw new Error(
					`The ${target === 'api' ? 'API' : target} release does not contain the merge.`,
				)
		}
		return release
	}
	const activity = hasWorkers ? await checks.productionActivity() : undefined
	// The API read verifies the checkpoint covers its serving commit.
	// Reuse that same snapshot when Jobs, Highlight or the push queue also ship.
	const [release, apiRelease, workerRelease] = await Promise.all([
		read(primary),
		needsApiCommit ? read('api') : undefined,
		product && hasWorkers && !api ? read('workers') : undefined,
	])
	const apiDeployment = (apiRelease ?? release).apiDeployment
	const workerCheckpoint = needsCheckpoint
		? (workerRelease?.commit ?? (apiRelease ?? release).workerCheckpoint)
		: undefined
	// A checkpoint can move past an unchanged Worker. It can also lag a
	// running Worker if Deploy is still in progress or failed after upload.
	const checkpoint = primary === 'workers' ? release.commit : workerCheckpoint
	const readWorkers = async (recheck: boolean) => {
		if (!hasWorkers) return undefined
		if (!checkpoint) throw new Error('Missing successful Worker checkpoint.')
		const versions = await Promise.all(
			workers.map(async (worker) => {
				const { commit } = await checks.publicVersion(worker)
				if (!recheck) {
					if (!(await checks.contains(merge, commit)))
						throw new Error(
							`The running ${worker} Worker does not contain the merge.`,
						)
					if (!(await checks.contains(commit, checkpoint)))
						throw new Error(
							`The running ${worker} Worker is ahead of or outside the successful checkpoint.`,
						)
				}
				return `${worker}=${commit}`
			}),
		)
		return versions.join(',')
	}
	const workerVersions = await readWorkers(false)
	if (
		direct &&
		(verifiedCommit !== release.commit ||
			verifiedApiCommit !== apiRelease?.commit ||
			verifiedApiDeployment !== apiDeployment ||
			verifiedWorkerCheckpoint !== workerCheckpoint ||
			verifiedWorkerVersions !== workerVersions)
	)
		throw new Error(
			'The tested release is no longer live. Test the current release again.',
		)
	let visible = false
	let url: string | undefined
	if (primary === 'product') {
		const pageUrl = publicPage(input.path ?? '/')
		url = pageUrl.href
		const page = await checks.readPage(
			pageUrl,
			input.expected?.trim() || undefined,
		)
		if (page.tree !== release.tree)
			throw new Error('The page is serving a different build.')
		visible = !!input.expected?.trim() && page.visible
	} else if (primary === 'api') url = apiHealth.href
	// A timing lookup can take many GitHub requests. Finish it before the
	// closing checks so nothing slow separates those checks from the journal.
	if ((direct || visible) && (api || hasWorkers))
		await input.loadDeployTimings?.([
			release.commit,
			...(apiRelease ? [apiRelease.commit] : []),
			...(workerCheckpoint ? [workerCheckpoint] : []),
		])
	const recheckWorkers = async () => {
		if ((await readWorkers(true)) !== workerVersions)
			throw new Error(
				'A new Worker release or rollback interrupted verification.',
			)
	}
	// A Worker can start serving a new commit before Deploy advances the
	// checkpoint. Check both sides of the slower production record reads.
	if (hasWorkers) await recheckWorkers()
	// The reported observation falls between two matching sets of reads.
	// Keep the time spent confirming it in the end-to-end ship measurement.
	const observedAt = new Date().toISOString()
	await Promise.all([
		read(primary, release),
		apiRelease && read('api', apiRelease),
		workerRelease && read('workers', workerRelease),
	])
	if (hasWorkers) {
		await recheckWorkers()
		// A site or API rollout can also overtake the Worker probe.
		const recheckHealth = async (
			target: 'product' | 'api',
			expected: Release,
		) => {
			const serving = await checks.publicVersion(target)
			if (
				serving.commit !== expected.commit ||
				serving.apiDeployment !== expected.apiDeployment
			)
				throw new Error('A new release or rollback interrupted verification.')
		}
		await Promise.all([
			primary !== 'workers' && recheckHealth(primary, release),
			apiRelease && recheckHealth('api', apiRelease),
		])
		if (primary !== 'workers') await recheckWorkers()
		// Any service can move after its own last probe. A production job that
		// started or finished in the meantime invalidates the whole observation,
		// including when it failed before advancing the successful checkpoint.
		if ((await checks.productionActivity()) !== activity)
			throw new Error(
				'A production deployment interrupted verification. Verify again.',
			)
	}
	return {
		state: direct || visible ? 'Live' : 'Version verified',
		expected: visible ? input.expected?.trim() : undefined,
		evidence,
		url,
		target: primary,
		merge,
		...release,
		workerCheckpoint,
		workerVersions,
		apiCommit: apiRelease?.commit,
		apiTree: apiRelease?.tree,
		apiDeployment,
		superseded:
			merge !== release.commit ||
			(apiRelease !== undefined && merge !== apiRelease.commit) ||
			(workerCheckpoint !== undefined && merge !== workerCheckpoint),
		observedAt,
		verifiedAt: new Date().toISOString(),
	}
}
