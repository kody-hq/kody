import { chromium } from 'playwright'
import { readLedgerTuple } from './production-worker-ledger.ts'
import { frozen, github, repository } from './ship-readiness.ts'

const origin = 'https://kody.codes'
const oid = /^[0-9a-f]{40}$/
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

async function production(): Promise<Production> {
	const [data, health, freeze] = await Promise.all([
		github<{ content: string }>(
			`/repos/${repository}/contents/release.json?ref=deploy-state%2Fproduction`,
		),
		fetch(new URL('/health', origin), {
			cache: 'no-store',
			redirect: 'error',
			signal: AbortSignal.timeout(10_000),
		}),
		frozen(),
	])
	if (!health.ok) throw new Error('Public health failed.')
	const status = (await health.json()) as { ok?: boolean; commitSha?: string }
	if (status.ok !== true || !status.commitSha || !oid.test(status.commitSha))
		throw new Error('Public health did not confirm the running version.')
	const record = JSON.parse(
		Buffer.from(data.content, 'base64').toString(),
	) as Partial<Release> & { versions: unknown }
	readLedgerTuple(record.versions)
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
		health: status.commitSha,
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
		path: string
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
	const url = publicPage(input.path)
	const before = await checks.production()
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
	const page = await checks.readPage(url, input.expected?.trim() || undefined)
	if (page.tree !== release.tree)
		throw new Error('The page is serving a different build.')
	const after = await checks.production()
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
		state:
			direct || (input.expected?.trim() && page.visible)
				? 'Live'
				: 'Version verified',
		evidence,
		url: url.href,
		merge,
		...release,
		superseded: merge !== release.commit,
		verifiedAt: new Date().toISOString(),
	}
}
