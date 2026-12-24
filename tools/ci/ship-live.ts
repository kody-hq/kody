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
type Target = 'product' | 'api'
type Release = {
	commit: string
	tree: string
	recordedAt?: string
	runId?: string
}
type Production = { release: Release; health: string; frozen: boolean }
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

async function deployTargets(pr: Pull): Promise<Target | 'both'> {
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
	if (!shouldDeployApiWorker(paths)) return 'product'
	return Object.values(classifyProductionDeployPaths(paths)).some(Boolean)
		? 'both'
		: 'api'
}

async function releaseRecord(content: string, api: boolean, serving: string) {
	if (api) {
		// The checkpoint advances on unrelated deploys too. It must cover
		// the version serving the API, but need not equal that version.
		const checkpoint = content.trim()
		if (!oid.test(checkpoint) || !(await contains(serving, checkpoint)))
			throw new Error(
				'The successful Worker checkpoint does not cover the API version.',
			)
		return { commit: serving }
	}
	const record = JSON.parse(content) as Partial<Release> & { versions: unknown }
	readLedgerTuple(record.versions)
	return record
}

async function production(target: Target): Promise<Production> {
	const api = target === 'api'
	const source = api
		? `${checkpointFile}?ref=${encodeURIComponent(checkpointBranch)}`
		: 'release.json?ref=deploy-state%2Fproduction'
	const [data, health, freeze] = await Promise.all([
		github<{ content: string }>(`/repos/${repository}/contents/${source}`),
		fetch(api ? apiHealth : new URL('/health', origin), {
			headers: { Accept: 'application/json' },
			cache: 'no-store',
			redirect: 'error',
			signal: AbortSignal.timeout(10_000),
		}),
		frozen(),
	])
	if (!health.ok) throw new Error('Public health failed.')
	const status = (await health.json()) as {
		ok?: boolean
		commitSha?: string
		commit?: string
	}
	const serving = api ? status?.commit : status?.commitSha
	if (status?.ok !== true || typeof serving !== 'string' || !oid.test(serving))
		throw new Error('Public health did not confirm the running version.')
	const record: Partial<Release> = await releaseRecord(
		Buffer.from(data.content, 'base64').toString(),
		api,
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
		evidence?: string
	},
	checks = { deployTargets, production, readPage, contains },
) {
	const { verifiedCommit, verifiedApiCommit, evidence } = input
	const merge = input.pull.merge_commit_sha
	if (!merge || !oid.test(merge)) throw new Error('Use the full merge commit.')
	const direct =
		verifiedCommit !== undefined ||
		verifiedApiCommit !== undefined ||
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
	const targets = await checks.deployTargets(input.pull)
	if (input.apiOnly && targets !== 'api')
		throw new Error('Use --target api only for independent API Worker changes.')
	if (
		targets === 'api' &&
		(input.path !== undefined || input.expected !== undefined)
	)
		throw new Error(
			'API verification uses direct evidence without --page or --expect.',
		)
	if (verifiedApiCommit !== undefined && targets !== 'both')
		throw new Error('Only mixed releases take --verified-api-commit.')
	if (
		targets === 'both' &&
		direct &&
		(!verifiedApiCommit || !oid.test(verifiedApiCommit))
	)
		throw new Error(
			'Pass the full --verified-api-commit for the API version you tested.',
		)

	// Deploy records the product tuple before the dependent API job runs.
	// A mixed release needs independent evidence for both serving versions.
	const primary = targets === 'api' ? 'api' : 'product'
	const url = primary === 'api' ? apiHealth : publicPage(input.path ?? '/')
	const read = async (target: Target, previous?: Release) => {
		const { release, health, frozen } = await checks.production(target)
		if (previous) {
			if (
				frozen ||
				health !== previous.commit ||
				release.commit !== previous.commit ||
				release.tree !== previous.tree ||
				release.runId !== previous.runId ||
				release.recordedAt !== previous.recordedAt
			)
				throw new Error('A new release or rollback interrupted verification.')
		} else {
			if (frozen || health !== release.commit)
				throw new Error(
					'Production is frozen or the release record differs from health.',
				)
			if (!(await checks.contains(merge, release.commit)))
				throw new Error(
					`The ${target === 'api' ? 'API' : 'product'} release does not contain the merge.`,
				)
		}
		return release
	}
	const [release, apiRelease] = await Promise.all([
		read(primary),
		targets === 'both' ? read('api') : undefined,
	])
	if (
		direct &&
		(verifiedCommit !== release.commit ||
			verifiedApiCommit !== apiRelease?.commit)
	)
		throw new Error(
			'The tested commit is no longer live. Test the current release again.',
		)
	let visible = false
	if (primary === 'product') {
		const page = await checks.readPage(url, input.expected?.trim() || undefined)
		if (page.tree !== release.tree)
			throw new Error('The page is serving a different build.')
		visible = !!input.expected?.trim() && page.visible
	}
	await Promise.all([
		read(primary, release),
		apiRelease && read('api', apiRelease),
	])
	return {
		state: direct || visible ? 'Live' : 'Version verified',
		expected: visible ? input.expected?.trim() : undefined,
		evidence,
		url: url.href,
		merge,
		...release,
		apiCommit: apiRelease?.commit,
		apiTree: apiRelease?.tree,
		superseded:
			merge !== release.commit ||
			(apiRelease !== undefined && merge !== apiRelease.commit),
		verifiedAt: new Date().toISOString(),
	}
}
