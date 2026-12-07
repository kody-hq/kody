import { createHash } from 'node:crypto'
import {
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
	publishBuilderArtifactPath,
	publishBuilderDigestPattern,
	publishBuilderDiscoveryPath,
} from '@kody-internal/shared/publish-builder-artifact.ts'
import { userCacheDir } from './workerd-binary.js'

const maxArtifactBytes = 24 * 1024 * 1024
const maxUnpackedBytes = 64 * 1024 * 1024
const wasmNamePattern = /^[a-zA-Z0-9_-]+\.wasm$/

export class PublishBuilderNotFoundError extends Error {
	constructor() {
		super('The advertised publish builder is not yet available (HTTP 404).')
	}
}

function sha256(data: string | Uint8Array) {
	return createHash('sha256').update(data).digest('hex')
}

export async function extractPublishBuilder(
	bytes: Uint8Array,
	directory: string,
) {
	const artifact = JSON.parse(
		gunzipSync(bytes, { maxOutputLength: maxUnpackedBytes }).toString('utf8'),
	) as { entry?: unknown; wasm?: unknown }
	if (
		typeof artifact?.entry !== 'string' ||
		!artifact.wasm ||
		typeof artifact.wasm !== 'object' ||
		Array.isArray(artifact.wasm)
	) {
		throw new Error('Invalid publish builder artifact.')
	}
	const wasm = Object.entries(artifact.wasm)
	if (
		wasm.some(
			([name, data]) => !wasmNamePattern.test(name) || typeof data !== 'string',
		)
	) {
		throw new Error('Invalid publish builder Wasm module.')
	}
	await writeFile(
		join(directory, 'publish-builder.js'),
		artifact.entry,
		'base64',
	)
	await Promise.all(
		wasm.map(([name, data]) =>
			writeFile(join(directory, name), data as string, 'base64'),
		),
	)
	return wasm.map(([name]) => name)
}

async function readCached(path: string) {
	try {
		return await readFile(path)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
	}
}

async function writeAtomic(
	directory: string,
	name: string,
	content: string | Uint8Array,
) {
	await mkdir(directory, { mode: 0o700, recursive: true })
	const temp = await mkdtemp(join(directory, '.next-'))
	try {
		await writeFile(join(temp, name), content, { mode: 0o600 })
		await rename(join(temp, name), join(directory, name))
	} finally {
		await rm(temp, { recursive: true, force: true })
	}
}

async function readBoundedResponse(response: Response, maxBytes: number) {
	if (!response.ok || !response.body) {
		throw new Error(
			`Could not download publish builder (HTTP ${response.status}).`,
		)
	}
	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let size = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			size += value.byteLength
			if (size > maxBytes) {
				await reader.cancel()
				throw new Error('Publish builder download is too large.')
			}
			chunks.push(value)
		}
	} finally {
		reader.releaseLock()
	}
	return Buffer.concat(chunks, size)
}

function parseDigest(value: unknown): string {
	if (typeof value !== 'string' || !publishBuilderDigestPattern.test(value)) {
		throw new Error('Invalid advertised publish builder digest.')
	}
	return value
}

async function offlineBuilder(directory: string, explicit = false) {
	const current = await readCached(join(directory, 'current'))
	const fallback = { fallback: 'offline' as const }
	if (!current) return fallback
	const digest = current.toString('utf8')
	if (explicit && !publishBuilderDigestPattern.test(digest)) return fallback
	const bytes = await readCached(join(directory, parseDigest(digest)))
	if (!bytes || sha256(bytes) !== digest) {
		if (explicit) return fallback
		throw new Error('The cached publish builder does not match its digest.')
	}
	return { bytes }
}

export async function resolvePublishBuilderArtifact(input: {
	apiUrl: string
	mode: 'publish' | 'check' | 'offline-check'
	digest?: string
	fetchFn?: typeof fetch
	cacheDir?: string
}): Promise<{ bytes: Uint8Array } | { fallback: 'old-server' | 'offline' }> {
	const origin = new URL(input.apiUrl).origin
	const directory = join(
		input.cacheDir ?? userCacheDir(),
		'publish-builders',
		sha256(origin),
	)
	if (input.mode === 'offline-check') return offlineBuilder(directory, true)
	const fetchFn = input.fetchFn ?? fetch
	const get = (path: string, timeout: number) =>
		fetchFn(new URL(path, origin), {
			redirect: 'manual',
			signal: AbortSignal.timeout(timeout),
		})
	let digest: string
	if (input.digest !== undefined) {
		digest = parseDigest(input.digest)
	} else {
		let response: Response
		try {
			response = await get(publishBuilderDiscoveryPath, 5_000)
		} catch (error) {
			if (input.mode === 'publish') throw error
			return offlineBuilder(directory)
		}
		if (response.status === 404) return { fallback: 'old-server' }
		const descriptor = JSON.parse(
			(await readBoundedResponse(response, 1024)).toString('utf8'),
		) as { digest?: unknown }
		digest = parseDigest(descriptor?.digest)
		if (input.mode === 'publish') {
			throw new Error(
				'Kody did not pin a builder digest for this publish. Request a fresh build and try again.',
			)
		}
	}
	let bytes = await readCached(join(directory, digest))
	if (!bytes || sha256(bytes) !== digest) {
		const response = await get(publishBuilderArtifactPath(digest), 60_000)
		if (input.mode === 'publish' && response.status === 404) {
			await response.body?.cancel()
			throw new PublishBuilderNotFoundError()
		}
		bytes = await readBoundedResponse(response, maxArtifactBytes)
		if (sha256(bytes) !== digest) {
			throw new Error(
				'The downloaded publish builder does not match its advertised digest.',
			)
		}
		await writeAtomic(directory, digest, bytes)
	}
	await writeAtomic(directory, 'current', digest)
	return { bytes }
}
