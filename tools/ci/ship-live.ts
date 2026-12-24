import { chromium } from 'playwright'
import {
	classifyProductionDeployPaths,
	shouldDeployApiWorker,
} from './deploy-path-filter.ts'
import { checkpointBranch, checkpointFile } from './deploy-worker-checkpoint.ts'
import { readLedgerTuple } from './production-worker-ledger.ts'
import { frozen, github, repository } from './ship-readiness.ts'

const origin = 'https://kody.codes'
const apiHealth = new URL('https://api.kody.codes/health')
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
	const workers =
		lanes.deployJobs || lanes.deployHighlight || lanes.deployPushQueue
	return { product: product || (!api && !workers), api, workers }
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

async function publicVersion(target: Target) {
	if (target === 'workers') return undefined
	const api = target === 'api'
	const health = await fetch(api ? apiHealth : new URL('/health', origin), {
		headers: { Accept: 'application/json' },
		cache: 'no-store',
		redirect: 'error',
		signal: AbortSignal.timeout(10_000),
	})
	if (!health.ok) throw new Error('Public health failed.')
	const status = (await health.json()) as {
		ok?: boolean
		commitSha?: string
		commit?: string
	}
	const serving = api ? status?.commit : status?.commitSha
	if (status?.ok !== true || typeof serving !== 'string' || !oid.test(serving))
		throw new Error('Public health did not confirm the running version.')
	return serving
}

async function production(target: Target): Promise<Production> {
	const source =
		target === 'product'
			? 'release.json?ref=deploy-state%2Fproduction'
			: `${checkpointFile}?ref=${encodeURIComponent(checkpointBranch)}`
	const [data, serving, freeze] = await Promise.all([
		github<{ content: string }>(`/repos/${repository}/contents/${source}`),
		publicVersion(target),
		frozen(),
	])
	const record: Partial<Release> = await releaseRecord(
		Buffer.from(data.content, 'base64').toString(),
		target,
		serving,
	)
	if (!record.commit || !oid.test(record.commit))
		throw new Error('Missing production commit.')
	const { tree } = await github<{ tree: { sha: string } }>(
		`/repos/${repository}/git/commits/${record.commit}`,
	)
	if (
		!oid.test(tree.sha) ||
		(record.tree !== undefined && record.tree !== tree.sha)
	)
		throw new Error('Production tree mismatch.')
	return {
		release: {
			commit: record.commit,
			tree: tree.sha,
			workerCheckpoint: target === 'api' ? record.workerCheckpoint : undefined,
			recordedAt: record.recordedAt,
			runId: record.runId,
		},
		health: serving,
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
		verifiedWorkerCheckpoint?: string
		evidence?: string
	},
	checks = { deployTargets, production, readPage, contains },
) {
	const {
		verifiedCommit,
		verifiedApiCommit,
		verifiedWorkerCheckpoint,
		evidence,
	} = input
	const merge = input.pull.merge_commit_sha
	if (!merge || !oid.test(merge)) throw new Error('Use the full merge commit.')
	const direct =
		verifiedCommit !== undefined ||
		verifiedApiCommit !== undefined ||
		verifiedWorkerCheckpoint !== undefined ||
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
	const needsCheckpoint = workers && primary !== 'workers'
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

	const read = async (target: Target, previous?: Release) => {
		const { release, health, frozen } = await checks.production(target)
		const checkWorkers = target === 'api' && workers
		if (checkWorkers && !release.workerCheckpoint)
			throw new Error('Missing successful Worker checkpoint.')
		const unhealthy =
			frozen || (target !== 'workers' && health !== release.commit)
		if (previous) {
			if (
				unhealthy ||
				release.commit !== previous.commit ||
				release.tree !== previous.tree ||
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
	// The API read already verified the checkpoint covers its serving commit.
	// Reuse that same snapshot when Jobs, Highlight or the push queue also ship.
	const [release, apiRelease, workerRelease] = await Promise.all([
		read(primary),
		needsApiCommit ? read('api') : undefined,
		product && workers && !api ? read('workers') : undefined,
	])
	const workerCheckpoint = needsCheckpoint
		? (workerRelease?.commit ?? (apiRelease ?? release).workerCheckpoint)
		: undefined
	if (
		direct &&
		(verifiedCommit !== release.commit ||
			verifiedApiCommit !== apiRelease?.commit ||
			verifiedWorkerCheckpoint !== workerCheckpoint)
	)
		throw new Error(
			'The tested commit is no longer live. Test the current release again.',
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
	await Promise.all([
		read(primary, release),
		apiRelease && read('api', apiRelease),
		workerRelease && read('workers', workerRelease),
	])
	return {
		state: direct || visible ? 'Live' : 'Version verified',
		expected: visible ? input.expected?.trim() : undefined,
		evidence,
		url,
		target: primary,
		merge,
		...release,
		workerCheckpoint,
		apiCommit: apiRelease?.commit,
		apiTree: apiRelease?.tree,
		superseded:
			merge !== release.commit ||
			(apiRelease !== undefined && merge !== apiRelease.commit) ||
			(workerCheckpoint !== undefined && merge !== workerCheckpoint),
		verifiedAt: new Date().toISOString(),
	}
}
