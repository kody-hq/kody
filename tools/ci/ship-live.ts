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
type ApiPull = { number: number; changed_files: number }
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

async function requireIndependentApiChange(pr: ApiPull) {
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
	if (
		files !== pr.changed_files ||
		!shouldDeployApiWorker(paths) ||
		Object.values(classifyProductionDeployPaths(paths)).some(Boolean)
	)
		throw new Error('Use --target api only for independent API Worker changes.')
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

async function production(api: boolean): Promise<Production> {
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
		merge: string
		apiPull?: ApiPull
		path?: string
		expected?: string
		verifiedCommit?: string
		evidence?: string
	},
	checks = { production, readPage, contains },
) {
	const { merge, verifiedCommit, evidence } = input
	if (!oid.test(merge)) throw new Error('Use the full merge commit.')
	const direct = verifiedCommit !== undefined || evidence !== undefined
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
	const api = input.apiPull !== undefined
	if (input.apiPull) {
		if (input.path !== undefined || input.expected !== undefined)
			throw new Error(
				'API verification uses direct evidence without --page or --expect.',
			)
		await requireIndependentApiChange(input.apiPull)
	}
	const url = api ? apiHealth : publicPage(input.path ?? '/')
	const before = await checks.production(api)
	const { release } = before
	if (before.frozen || before.health !== release.commit)
		throw new Error(
			'Production is frozen or the release record differs from health.',
		)
	if (!(await checks.contains(merge, release.commit)))
		throw new Error('This release does not contain the merge.')
	if (direct && verifiedCommit !== release.commit)
		throw new Error(
			'The tested commit is no longer live. Test the current release again.',
		)
	let visible = false
	if (!api) {
		const page = await checks.readPage(url, input.expected?.trim() || undefined)
		if (page.tree !== release.tree)
			throw new Error('The page is serving a different build.')
		visible = !!input.expected?.trim() && page.visible
	}
	const after = await checks.production(api)
	if (
		after.frozen ||
		after.release.commit !== release.commit ||
		after.health !== release.commit ||
		after.release.tree !== release.tree ||
		after.release.runId !== release.runId ||
		after.release.recordedAt !== release.recordedAt
	)
		throw new Error('A new release or rollback interrupted verification.')
	return {
		state: direct || visible ? 'Live' : 'Version verified',
		evidence,
		url: url.href,
		merge,
		...release,
		superseded: merge !== release.commit,
		verifiedAt: new Date().toISOString(),
	}
}
