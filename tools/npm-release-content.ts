import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { entries as tarEntries } from 'tar'

async function packageContentHash(
	archive: Readable,
	integrity?: string,
	ignoreSourceMaps = false,
): Promise<string> {
	const entries = new Map<string, string>()
	const archiveHash = createHash('sha512')
	async function* archiveBytes() {
		for await (const chunk of archive) {
			if (integrity) archiveHash.update(chunk)
			yield chunk as Uint8Array
		}
	}
	for await (const entry of tarEntries(archiveBytes(), { strict: true })) {
		if (
			entry.type === 'Directory' ||
			(ignoreSourceMaps && entry.path.endsWith('.map'))
		)
			continue
		if (entries.has(entry.path))
			throw new Error(`Duplicate npm tar entry: ${entry.path}`)
		const manifest = entry.path === 'package/package.json'
		const runtimeMetadata = entry.path === 'package/dist/manifest.json'
		const hash = createHash('sha256')
		if (manifest || runtimeMetadata) {
			// These small JSON documents are the only bodies normalized in memory.
			if (entry.type !== 'File' || entry.size > 1024 * 1024)
				throw new Error('Expected a regular npm metadata file up to 1 MiB.')
			const metadata = JSON.parse(await entry.text())
			if (manifest) {
				delete metadata.version
				delete metadata.kodyBuiltAt
			} else {
				delete metadata.sourceSha
			}
			hash.update(JSON.stringify(metadata))
		} else {
			for await (const chunk of entry.body) hash.update(chunk)
		}
		entries.set(
			entry.path,
			JSON.stringify([
				entry.type,
				entry.mode,
				entry.linkpath,
				hash.digest('hex'),
			]),
		)
	}
	if (integrity && `sha512-${archiveHash.digest('base64')}` !== integrity) {
		throw new Error('Published npm tarball failed integrity verification.')
	}
	if (!entries.has('package/package.json')) {
		throw new Error('Missing package.json in npm tarball.')
	}
	return createHash('sha256')
		.update(
			JSON.stringify(
				[...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
			),
		)
		.digest('hex')
}

export async function hasChangedPackageContents(
	candidate: string,
	published: { tarball: string; integrity: string },
	ignoreSourceMaps = false,
	fetchFn = fetch,
) {
	const url = new URL(published.tarball)
	if (url.protocol !== 'https:' || !published.integrity.startsWith('sha512-')) {
		throw new Error('Expected an HTTPS npm tarball with SHA-512 integrity.')
	}
	const response = await fetchFn(url, { signal: AbortSignal.timeout(120_000) })
	if (!response.ok || !response.body) {
		throw new Error(
			`Could not download published npm tarball (HTTP ${response.status}).`,
		)
	}
	const [local, remote] = await Promise.all([
		packageContentHash(
			createReadStream(candidate),
			undefined,
			ignoreSourceMaps,
		),
		packageContentHash(
			Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
			published.integrity,
			ignoreSourceMaps,
		),
	])
	return local !== remote
}
