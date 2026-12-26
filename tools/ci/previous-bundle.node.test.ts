import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	mkdtempDisposableSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createSync } from 'tar'
import { expect, test } from 'vitest'
import { findPreviousBundle, unpackPreviousBundle } from './previous-bundle.ts'
import { recordReleaseBundles } from './worker-release-bundles.ts'

const repo = 'kody-hq/kody',
	base = 'a'.repeat(40),
	tree = 'b'.repeat(40)
const run = {
	id: 1,
	path: '.github/workflows/validate.yml',
	event: 'push',
	head_branch: 'main',
	head_sha: base,
	head_repository: { full_name: repo },
	conclusion: 'success',
}
const artifact = {
	id: 7,
	digest: 'sha256:' + 'e'.repeat(64),
	expired: false,
	size_in_bytes: 10,
	name: 'worker-release-' + tree,
	workflow_run: { id: 1, head_sha: base },
}

test('reuse requires an unexpired exact archive on a successful same-repository main Validate push', async () => {
	function find(r: object = {}, a: object = {}) {
		return findPreviousBundle(
			repo,
			base,
			tree,
			<T>(url: string) =>
				(url.includes('/artifacts?')
					? { artifacts: [{ ...artifact, ...a }] }
					: { workflow_runs: [{ ...run, ...r }] }) as T,
		)
	}
	expect(await find()).toEqual(artifact)
	for (const override of [
		{ event: 'pull_request' },
		{ path: 'another' },
		{ head_branch: 'feature' },
		{ head_repository: { full_name: 'other/kody' } },
		{ head_sha: tree },
		{ conclusion: 'failure' },
	])
		expect(await find(override)).toBeNull()
	for (const override of [
		{ expired: true },
		{ name: 'another' },
		{ digest: null },
		{ size_in_bytes: 0 },
		{ workflow_run: { id: 2, head_sha: base } },
		{ workflow_run: { id: 1, head_sha: tree } },
	])
		expect(await find({}, override)).toBeNull()
})

test('verify the GitHub archive, tree, runtime and Worker bytes before exposing a complete directory', async () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'skew-check-'))
	const root = join(tmp.path, 'source')
	for (const file of [
		'platform/platform-worker.js',
		'runtime/runtime-worker.js',
		'compute/app-compute-worker.js',
		'front/package-app-front.js',
		'origin/server/index.js',
	]) {
		const path = join(root, file)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, 'export default {}')
	}
	writeFileSync(join(root, 'artifacts.json'), '{}')
	await recordReleaseBundles(root, tree)
	function archive(expected = tree, wrongDigest = false) {
		createSync(
			{
				file: join(tmp.path, 'worker-release.tar.gz'),
				cwd: root,
				gzip: true,
			},
			['.'],
		)
		const zip = execFileSync('zip', ['-q', '-', 'worker-release.tar.gz'], {
			cwd: tmp.path,
		})
		const digest = 'sha256:' + createHash('sha256').update(zip).digest('hex')
		return unpackPreviousBundle(
			zip,
			{ size_in_bytes: zip.length, digest: wrongDigest ? 'invalid' : digest },
			expected,
			tmp.path,
		)
	}
	await expect(archive(tree, true)).rejects.toThrow('digest')
	await expect(archive(base)).rejects.toThrow('tree')
	const manifest = join(root, 'release.json')
	const original = readFileSync(manifest, 'utf8')
	writeFileSync(
		manifest,
		JSON.stringify({ ...JSON.parse(original), runtime: 'other' }),
	)
	await expect(archive()).rejects.toThrow('runtime')
	writeFileSync(manifest, original)
	const client = join(root, 'origin/server/index.js')
	writeFileSync(client, 'changed')
	await expect(archive()).rejects.toThrow('hash mismatch')
	writeFileSync(client, 'export default {}')
	expect(await archive()).toBe(join(tmp.path, 'verified'))
	symlinkSync(client, join(root, 'origin/server/other.js'))
	await expect(archive()).rejects.toThrow('Invalid release archive')
})
