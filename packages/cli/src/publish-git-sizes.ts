import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { artifactsLimits } from '@kody-internal/shared/artifacts-limits.ts'

const exec = promisify(execFile)

/**
 * Measure a self-contained pack of HEAD without its ancestors or submodules.
 * Both the tree and pack are streamed. A real push depends on the remote's
 * existing objects and may include history. A publish reads filtered blobs.
 */
export async function publishGitSizes(cwd: string) {
	const env = { ...process.env, GIT_NO_LAZY_FETCH: '1' }
	const refs = await exec('git', ['rev-parse', 'HEAD', 'HEAD^{tree}'], {
		cwd,
		env,
	}).catch(() => null)
	if (!refs) return null
	const [head, root] = refs.stdout.trim().split('\n')
	if (!head || !root) return null
	const tree = spawn('git', ['ls-tree', '--full-tree', '-rltz', head], {
		cwd,
		env,
		stdio: ['ignore', 'pipe', 'ignore'],
	})
	const pack = spawn(
		'git',
		[
			'pack-objects',
			'--stdout',
			'--quiet',
			'--window-memory=64m',
			'--threads=1',
		],
		{
			cwd,
			env,
			stdio: ['pipe', 'pipe', 'ignore'],
		},
	)
	let trackedFiles = 0
	let trackedBytes = 0
	const stats: { largest: { path: string; bytes: number } | null } = {
		largest: null,
	}
	async function* objects() {
		yield head + '\n' + root + '\n'
		let rest = ''
		for await (const chunk of tree.stdout.setEncoding('utf8')) {
			const lines = (rest + chunk).split('\0')
			rest = lines.pop()!
			for (const line of lines) {
				const tab = line.indexOf('\t')
				const [, type, oid, size] = line.slice(0, tab).split(/ +/)
				if (type === 'commit') continue
				if (type === 'blob') {
					const bytes = Number(size)
					if (!Number.isSafeInteger(bytes)) throw new Error('Missing Git blob.')
					trackedFiles++
					trackedBytes += bytes
					if (!stats.largest || bytes > stats.largest.bytes)
						stats.largest = { path: line.slice(tab + 1), bytes }
				}
				yield oid + '\n'
			}
		}
	}
	const header = Buffer.alloc(12)
	let bytes = 0
	async function measure() {
		for await (const chunk of pack.stdout) {
			if (bytes < header.length) chunk.copy(header, bytes)
			bytes += chunk.byteLength
		}
	}
	try {
		const [[treeCode], [packCode]] = await Promise.all([
			once(tree, 'close'),
			once(pack, 'close'),
			pipeline(objects(), pack.stdin),
			measure(),
		])
		if (treeCode || packCode || header.toString('ascii', 0, 4) !== 'PACK')
			throw new Error('Could not measure local Git objects.')
		return {
			head,
			tracked_files: trackedFiles,
			tracked_bytes: trackedBytes,
			largest_file: stats.largest,
			depth_one_pack_bytes: bytes,
			depth_one_objects: header.readUInt32BE(8),
			push_limit_bytes: artifactsLimits.pushBytes,
			push_limit_objects: artifactsLimits.pushObjects,
			file_limit_bytes: artifactsLimits.fileBytes,
			publish_download: 'filtered_blobs',
			publish_pack_bytes: 0,
		}
	} catch {
		// Partial checkouts can lack objects. A dry run must stay local.
		return {
			head,
			unavailable: 'Could not measure the full tip from local Git objects.',
		}
	} finally {
		if (tree.exitCode === null) tree.kill()
		if (pack.exitCode === null) pack.kill()
	}
}
