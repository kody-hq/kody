import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	appendFileSync,
	mkdirSync,
	mkdtempDisposableSync,
	renameSync,
	writeFileSync,
} from 'node:fs'
import { join, posix } from 'node:path'
import { extract } from 'tar'
import { isExecutedDirectly } from '../node-runtime.ts'
import { testRuntime } from './test-runtime.ts'
import { readReleaseBundles } from './worker-release-bundles.ts'

type Run = {
	id: number
	path: string
	event: string
	head_branch: string
	head_sha: string
	conclusion: string
	head_repository: { full_name: string } | null
}
type Artifact = {
	id: number
	name: string
	expired: boolean
	digest: string
	size_in_bytes: number
	workflow_run: { id: number; head_sha: string } | null
}
const maxBytes = 192 * 1024 * 1024

// Permanent: only a successful main push at this commit can supply the previous
// Worker versions. The new build and both compatibility checks still run.
export async function findPreviousBundle(
	repo: string,
	base: string,
	tree: string,
	api: <T>(url: string) => T,
) {
	const root = `/repos/${repo}/actions`
	const { workflow_runs } = api<{ workflow_runs: Array<Run> }>(
		`${root}/workflows/validate.yml/runs?branch=main&event=push&head_sha=${base}&status=success&per_page=5`,
	)
	for (const run of workflow_runs) {
		if (
			run.path !== '.github/workflows/validate.yml' ||
			run.event !== 'push' ||
			run.head_branch !== 'main' ||
			run.head_sha !== base ||
			run.head_repository?.full_name !== repo ||
			run.conclusion !== 'success' ||
			!Number.isSafeInteger(run.id)
		)
			continue
		const name = 'worker-release-' + tree
		const { artifacts } = api<{ artifacts: Array<Artifact> }>(
			`${root}/runs/${run.id}/artifacts?name=${name}`,
		)
		const match = artifacts.find(
			(a) =>
				a.name === name &&
				a.expired === false &&
				a.workflow_run?.id === run.id &&
				a.workflow_run.head_sha === base &&
				Number.isSafeInteger(a.id) &&
				a.size_in_bytes > 0 &&
				a.size_in_bytes <= maxBytes &&
				/^sha256:[a-f0-9]{64}$/.test(a.digest),
		)
		if (match) return match
	}
	return null
}

export async function unpackPreviousBundle(
	zip: Buffer,
	artifact: { digest: string; size_in_bytes: number },
	tree: string,
	parent: string,
) {
	if (
		zip.length > maxBytes ||
		zip.length !== artifact.size_in_bytes ||
		'sha256:' + createHash('sha256').update(zip).digest('hex') !==
			artifact.digest
	)
		throw new Error('The previous archive digest does not match GitHub.')
	using tmp = mkdtempDisposableSync(join(parent, 'skew-'))
	const archive = join(tmp.path, 'release.zip')
	const file = join(tmp.path, 'release.tar.gz')
	const cwd = join(tmp.path, 'verified')
	mkdirSync(cwd)
	writeFileSync(archive, zip)
	const options = {
		timeout: 10_000,
		maxBuffer: maxBytes,
		stdio: 'pipe' as const,
	}
	if (
		execFileSync('unzip', ['-Z1', archive], options).toString().trim() !==
		'worker-release.tar.gz'
	)
		throw new Error('Unexpected release archive.')
	writeFileSync(
		file,
		execFileSync('unzip', ['-p', archive, 'worker-release.tar.gz'], options),
	)
	let total = 0
	let invalid = false
	const paths = new Set<string>()
	await extract({
		file,
		cwd,
		strict: true,
		filter: (name, entry) => {
			const path = name.replace(/^\.\//, '').replace(/\/$/, '')
			if (!path || path === '.') return false
			total += entry.size
			if (
				!['Directory', 'File'].includes(entry.type) ||
				path.startsWith('/') ||
				path.includes('\\') ||
				path.split('/').includes('..') ||
				path !== posix.normalize(path) ||
				paths.has(path) ||
				total > 1024 * 1024 * 1024 ||
				!/^(?:(?:release|artifacts)\.json|(?:origin|platform|runtime|front|compute)(?:\/|$))/.test(
					path,
				)
			)
				invalid = true
			paths.add(path)
			return !invalid
		},
	})
	if (invalid) throw new Error('Invalid release archive entries.')
	const manifest = await readReleaseBundles(cwd, tree)
	if (manifest.runtime !== testRuntime())
		throw new Error('The prior bundle used a different runtime.')
	// Don't expose any partial extraction to the rebuild path.
	const destination = join(parent, 'verified')
	renameSync(cwd, destination)
	return destination
}

function api(url: string) {
	return execFileSync('gh', ['api', url], {
		timeout: 20_000,
		maxBuffer: maxBytes,
		stdio: 'pipe',
	})
}

async function restore() {
	const {
		GITHUB_REPOSITORY: repo,
		MIGRATION_VALIDATION_BASE: base,
		GITHUB_OUTPUT: output,
		RUNNER_TEMP: temp,
	} = process.env
	if (
		!repo ||
		!base ||
		!output ||
		!temp ||
		!/^[a-z\d_.-]+\/[a-z\d_.-]+$/i.test(repo) ||
		!/^([a-f0-9]{40})$/.test(base)
	)
		return
	const tree = execFileSync('git', ['rev-parse', base + '^{tree}'], {
		encoding: 'utf8',
	}).trim()
	const artifact = await findPreviousBundle(
		repo,
		base,
		tree,
		<T>(url: string) => JSON.parse(api(url).toString()) as T,
	)
	if (!artifact) return
	const zip = api(`/repos/${repo}/actions/artifacts/${artifact.id}/zip`)
	const parent = join(temp, 'previous-bundle-' + artifact.id)
	mkdirSync(parent)
	const directory = await unpackPreviousBundle(zip, artifact, tree, parent)
	appendFileSync(output, `base=${base}\ndirectory=${directory}\n`)
	console.log('Verified the previous release bundle for ' + base)
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		await restore()
	} catch {
		console.log('No verified previous bundle available. Rebuilding the base.')
	}
}
