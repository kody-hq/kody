import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseBackupFullManifest } from '@kody-internal/shared/backup-full-manifest.ts'
import {
	sealedFullManifestKey,
	stagingPrefix,
	type BackupR2BucketLabel,
	type R2IndexEntry,
} from '@kody-internal/shared/backup-staging.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
	type DrBackupS3StreamingClient,
} from '#worker/dr/backup-s3.ts'
import { sha256Hex, sha256HexOfStream } from '#worker/dr/sha256.ts'

export type IncrementalR2IndexEntry = R2IndexEntry & {
	etag: string
	uploaded: string
}

export function stagingChunkKey(
	day: string,
	kind: 'mailbox-index' | 'run-log-index' | 'storage-index' | 'artifacts-index',
) {
	return `${stagingPrefix(day)}exporter/chunks/${kind}/`
}

export function stagingOwnerDumpChunkKey(
	day: string,
	lane: 'mailbox' | 'run-log',
	ownerId: string,
) {
	return `${stagingPrefix(day)}exporter/chunks/${lane}-dump/${encodeURIComponent(ownerId)}/`
}

export function stagingStorageDumpChunkKey(day: string, identity: string) {
	return `${stagingPrefix(day)}exporter/chunks/storage-dump/${encodeURIComponent(identity)}/`
}

export function stagingR2IndexChunkKey(
	day: string,
	label: BackupR2BucketLabel,
) {
	return `${stagingPrefix(day)}exporter/chunks/r2-index/${label}/`
}

type ChunkMetadata = {
	__drExporterChunk: {
		previousKey: string | null
	}
}

export async function putLinkedChunk(input: {
	s3: DrBackupS3Client
	keyPrefix: string
	entriesBody: string
	previousKey: string | null
}) {
	const metadata = {
		__drExporterChunk: { previousKey: input.previousKey },
	} satisfies ChunkMetadata
	const body = `${JSON.stringify(metadata)}\n${input.entriesBody}`
	const key = `${input.keyPrefix}${await sha256Hex(body)}.ndjson`
	try {
		await input.s3.put(key, body, {
			contentType: 'application/x-ndjson',
			ifNoneMatch: '*',
		})
	} catch (error) {
		if (!(error instanceof DrBackupPreconditionFailedError)) throw error
		const existing = await input.s3.getText(key)
		if (existing?.text !== body) {
			throw new Error(`DR exporter content-addressed chunk mismatch: ${key}`)
		}
	}
	return key
}

export async function putImmutableOutput(input: {
	s3: DrBackupS3Client
	key: string
	body: string
	contentType: string
}) {
	try {
		await input.s3.put(input.key, input.body, {
			contentType: input.contentType,
			ifNoneMatch: '*',
		})
		return input.body
	} catch (error) {
		if (!(error instanceof DrBackupPreconditionFailedError)) throw error
		const existing = await input.s3.getText(input.key)
		if (!existing) {
			throw new Error(`DR exporter immutable output disappeared: ${input.key}`)
		}
		return existing.text
	}
}

function parseNdjsonEntries<T>(body: string): Array<T> {
	return body
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line) as T)
}

function parseChunkLink(header: string) {
	const metadata = JSON.parse(header) as unknown
	if (
		!metadata ||
		typeof metadata !== 'object' ||
		Array.isArray(metadata) ||
		!('__drExporterChunk' in metadata)
	) {
		throw new Error('DR exporter chunk metadata is invalid')
	}
	const chunk = (metadata as ChunkMetadata).__drExporterChunk
	if (
		!chunk ||
		(chunk.previousKey !== null && typeof chunk.previousKey !== 'string')
	) {
		throw new Error('DR exporter chunk link is invalid')
	}
	return chunk.previousKey
}

function parseChunk(body: string) {
	const newlineIndex = body.indexOf('\n')
	if (newlineIndex < 0) throw new Error('DR exporter chunk metadata is missing')
	return {
		previousKey: parseChunkLink(body.slice(0, newlineIndex)),
		entriesBody: body.slice(newlineIndex + 1),
	}
}

export async function readLinkedChunkBody(input: {
	s3: DrBackupS3Client
	headKey: string | null
	chunkCount: number
}) {
	const bodies: Array<string> = []
	let key = input.headKey
	for (let index = 0; index < input.chunkCount; index += 1) {
		if (!key) throw new Error('DR exporter chunk chain ended early')
		const chunk = await input.s3.getText(key)
		if (!chunk) {
			throw new Error(`DR exporter chunk missing: ${key}`)
		}
		const parsed = parseChunk(chunk.text)
		bodies.push(parsed.entriesBody)
		key = parsed.previousKey
	}
	if (key !== null) throw new Error('DR exporter chunk chain exceeds its count')
	return bodies.reverse().join('')
}

async function summarizeNdjson(stream: ReadableStream<Uint8Array>) {
	let bytes = 0
	let entryCount = 0
	let hasEntry = false
	const sha256 = await sha256HexOfStream(
		stream.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, out) {
					bytes += chunk.byteLength
					let start = 0
					for (
						let end = chunk.indexOf(10);
						end !== -1;
						end = chunk.indexOf(10, start)
					) {
						if (hasEntry || end > start) entryCount += 1
						hasEntry = false
						start = end + 1
					}
					if (start < chunk.length) hasEntry = true
					out.enqueue(chunk)
				},
			}),
		),
	)
	return { bytes, entryCount: entryCount + Number(hasEntry), sha256 }
}

function chunkStream(chunks: () => AsyncGenerator<Uint8Array>) {
	const iterator = chunks()
	return new ReadableStream<Uint8Array>(
		{
			async pull(out) {
				const next = await iterator.next()
				if (next.done) out.close()
				else out.enqueue(next.value)
			},
			async cancel() {
				await iterator.return(undefined)
			},
		},
		{ highWaterMark: 0 },
	)
}

export async function putStorageDumpChunk(input: {
	s3: DrBackupS3StreamingClient
	keyPrefix: string
	entriesBody: string
	previousKey: string | null
}) {
	const encoder = new TextEncoder()
	const header = encoder.encode(
		`${JSON.stringify({
			__drExporterChunk: { previousKey: input.previousKey },
		} satisfies ChunkMetadata)}\n`,
	)
	const entries = encoder.encode(input.entriesBody)
	const body = () =>
		chunkStream(async function* () {
			yield header
			yield entries
		})
	const sha256 = await sha256HexOfStream(body())
	const key = `${input.keyPrefix}${sha256}.ndjson`
	try {
		await input.s3.putStream(
			key,
			body,
			header.length + entries.length,
			sha256,
			{
				contentType: 'application/x-ndjson',
				ifNoneMatch: '*',
			},
		)
	} catch (error) {
		if (!(error instanceof DrBackupPreconditionFailedError)) throw error
		const existing = await input.s3.getStream(key)
		if (!existing || (await sha256HexOfStream(existing)) !== sha256) {
			throw new Error(`DR exporter content-addressed chunk mismatch: ${key}`)
		}
	}
	return key
}

async function* readStorageChunk(s3: DrBackupS3StreamingClient, key: string) {
	const stream = await s3.getStream(key)
	if (!stream) throw new Error(`DR exporter chunk missing: ${key}`)
	const reader = stream.getReader()
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) return
			yield value
		}
	} finally {
		await reader.cancel()
		reader.releaseLock()
	}
}

async function readStorageChunkLink(
	s3: DrBackupS3StreamingClient,
	key: string,
) {
	const decoder = new TextDecoder()
	let header = ''
	for await (const bytes of readStorageChunk(s3, key)) {
		const newline = bytes.indexOf(10)
		if (newline >= 0)
			return parseChunkLink(header + decoder.decode(bytes.subarray(0, newline)))
		header += decoder.decode(bytes, { stream: true })
	}
	throw new Error('DR exporter chunk metadata is missing')
}

export async function putStorageDump(input: {
	s3: DrBackupS3StreamingClient
	headKey: string | null
	chunkCount: number
	tail?: Uint8Array
	objectKey: (sha256: string) => string
}) {
	const keys: Array<string> = []
	let key = input.headKey
	for (let index = 0; index < input.chunkCount; index += 1) {
		if (!key) throw new Error('DR exporter chunk chain ended early')
		keys.push(key)
		key = await readStorageChunkLink(input.s3, key)
	}
	if (key !== null) throw new Error('DR exporter chunk chain exceeds its count')
	keys.reverse()
	async function* chunks() {
		for (const key of keys) {
			let skipHeader = true
			for await (const bytes of readStorageChunk(input.s3, key)) {
				if (skipHeader) {
					const newline = bytes.indexOf(10)
					if (newline < 0) continue
					skipHeader = false
					if (newline + 1 < bytes.length) yield bytes.subarray(newline + 1)
				} else if (bytes.length > 0) {
					yield bytes
				}
			}
			if (skipHeader) throw new Error('DR exporter chunk metadata is missing')
		}
		if (input.tail?.length) yield input.tail
	}
	const body = () => chunkStream(chunks)
	const summary = await summarizeNdjson(body())
	const objectKey = input.objectKey(summary.sha256)
	try {
		await input.s3.putStream(objectKey, body, summary.bytes, summary.sha256, {
			contentType: 'application/x-ndjson',
			ifNoneMatch: '*',
		})
		return { objectKey, ...summary }
	} catch (error) {
		if (!(error instanceof DrBackupPreconditionFailedError)) throw error
		const existing = await input.s3.getStream(objectKey)
		if (!existing) {
			throw new Error(`DR exporter immutable output disappeared: ${objectKey}`)
		}
		return { objectKey, ...(await summarizeNdjson(existing)) }
	}
}

export async function readLinkedChunkEntries<T>(input: {
	s3: DrBackupS3Client
	headKey: string | null
	chunkCount: number
}): Promise<Array<T>> {
	return parseNdjsonEntries<T>(await readLinkedChunkBody(input))
}

function previousUtcDay(day: string, daysBack: number) {
	const date = new Date(`${day}T00:00:00.000Z`)
	date.setUTCDate(date.getUTCDate() - daysBack)
	return date.toISOString().slice(0, 10)
}

export async function resolvePreviousSealedDay(input: {
	s3: DrBackupS3Client
	day: string
	lookbackDays: number
}) {
	for (let daysBack = 1; daysBack <= input.lookbackDays; daysBack += 1) {
		const candidate = previousUtcDay(input.day, daysBack)
		const manifest = await input.s3.getText(sealedFullManifestKey(candidate))
		if (!manifest) continue
		try {
			const parsed = parseBackupFullManifest(
				JSON.parse(manifest.text) as unknown,
			)
			if (parsed.payload.day === candidate) return candidate
		} catch {
			// A malformed object is not eligible as a sealed incremental base.
		}
	}
	return null
}

function parseIncrementalR2Index(body: string) {
	const entries = new Map<string, IncrementalR2IndexEntry>()
	for (const value of parseNdjsonEntries<unknown>(body)) {
		if (!value || typeof value !== 'object' || Array.isArray(value)) continue
		const entry = value as Record<string, unknown>
		if (
			typeof entry.key !== 'string' ||
			typeof entry.size !== 'number' ||
			typeof entry.sha256 !== 'string' ||
			!/^[0-9a-f]{64}$/.test(entry.sha256) ||
			typeof entry.etag !== 'string' ||
			typeof entry.uploaded !== 'string'
		) {
			continue
		}
		entries.set(entry.key, entry as IncrementalR2IndexEntry)
	}
	return entries
}

export async function loadPreviousR2Index(input: {
	s3: DrBackupS3Client
	day: string | null
	label: BackupR2BucketLabel
}) {
	if (!input.day) return new Map<string, IncrementalR2IndexEntry>()
	const manifestText = await input.s3.getText(sealedFullManifestKey(input.day))
	if (!manifestText) return new Map<string, IncrementalR2IndexEntry>()
	try {
		const manifest = parseBackupFullManifest(
			JSON.parse(manifestText.text) as unknown,
		)
		const file = manifest.payload.r2Indexes[input.label]
		if (!file) return new Map<string, IncrementalR2IndexEntry>()
		const index = await input.s3.getText(file.objectKey)
		if (!index) return new Map<string, IncrementalR2IndexEntry>()
		if (
			new TextEncoder().encode(index.text).byteLength !== file.bytes ||
			(await sha256Hex(index.text)) !== file.sha256
		) {
			return new Map<string, IncrementalR2IndexEntry>()
		}
		return parseIncrementalR2Index(index.text)
	} catch (error) {
		reportHandledError('read-dr-incremental-index', error)
		return new Map<string, IncrementalR2IndexEntry>()
	}
}
