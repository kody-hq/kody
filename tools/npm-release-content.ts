import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Parser } from 'tar'

async function packageContentHash(
	archive: Readable,
	integrity?: string,
	ignoreSourceMaps = false,
): Promise<string> {
	const entries = new Map<string, string>()
	const archiveHash = createHash('sha512')
	const parser = new Parser({
		strict: true,
		onReadEntry(entry) {
			if (
				entry.type === 'Directory' ||
				(ignoreSourceMaps && entry.path.endsWith('.map'))
			) {
				entry.resume()
				return
			}
			const manifest = entry.path === 'package/package.json'
			const runtimeMetadata = entry.path === 'package/dist/manifest.json'
			const chunks: Array<Buffer> = []
			const hash = createHash('sha256')
			entry.on('data', (chunk: Buffer) => {
				if (manifest || runtimeMetadata) chunks.push(chunk)
				else hash.update(chunk)
			})
			entry.on('end', () => {
				try {
					if (entries.has(entry.path))
						throw new Error(`Duplicate npm tar entry: ${entry.path}`)
					if (manifest || runtimeMetadata) {
						const metadata = JSON.parse(Buffer.concat(chunks).toString('utf8'))
						if (manifest) {
							delete metadata.version
							delete metadata.kodyBuiltAt
						} else {
							delete metadata.sourceSha
						}
						hash.update(JSON.stringify(metadata))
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
				} catch (error) {
					parser.emit('error', error)
				}
			})
		},
	})
	if (integrity) archive.on('data', (chunk) => archiveHash.update(chunk))
	await pipeline(archive, parser)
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
