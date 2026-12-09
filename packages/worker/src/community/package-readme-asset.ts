import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { DOMParser } from '@xmldom/xmldom'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { packageReadmeImageMaxBytes } from '#universal/package-readme-images.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readArtifactFileAtCommit } from '#worker/repo/artifact-file.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const packageReadmeAssetCacheControl = 'public, max-age=60'
export const packageReadmeAssetPrivateCacheControl = 'private, no-store'
export const packageReadmeAssetSvgContentSecurityPolicy =
	"default-src 'none'; sandbox"

export type PackageReadmeImageContentType =
	| 'image/png'
	| 'image/jpeg'
	| 'image/webp'
	| 'image/gif'
	| 'image/svg+xml'

function readAscii(bytes: Uint8Array, offset: number, length: number) {
	return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

function hasPrefix(bytes: Uint8Array, prefix: ReadonlyArray<number>) {
	return (
		bytes.byteLength >= prefix.length &&
		prefix.every((byte, index) => bytes[index] === byte)
	)
}

function extensionOfPath(path: string) {
	const name = path.split('/').pop() ?? ''
	const separator = name.lastIndexOf('.')
	if (separator <= 0 || separator === name.length - 1) return ''
	return name.slice(separator + 1).toLowerCase()
}

function isSvgMarkup(bytes: Uint8Array) {
	if (bytes.byteLength > 512 * 1024) return false
	// Bound xmldom's per-tag source scans before parsing.
	let tagStarts = 0
	for (const byte of bytes) {
		if (byte === 0x3c && ++tagStarts > 2048) return false
	}
	const svgNamespace = 'http://www.w3.org/2000/svg'
	const sodipodiNamespace = 'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd'
	const inkscapeNamespace = 'http://www.inkscape.org/namespaces/inkscape'
	const metadataNamespaces = new Set([
		'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
		'http://creativecommons.org/ns#',
		'http://purl.org/dc/elements/1.1/',
	])
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
		if (/<!DOCTYPE/i.test(text)) return false
		let malformed = false
		const doc = new DOMParser({
			errorHandler: () => {
				malformed = true
			},
		}).parseFromString(text, 'image/svg+xml')
		if (
			malformed ||
			doc.documentElement?.localName !== 'svg' ||
			doc.documentElement.namespaceURI !== svgNamespace
		)
			return false
		for (let node = doc.firstChild; node; node = node.nextSibling) {
			if (node.nodeType === 7 && node.nodeName !== 'xml') return false
		}
		const elements = doc.getElementsByTagName('*')
		const metadata = new Set<unknown>()
		const namedViews = new Set<unknown>()
		for (let i = 0; i < elements.length; i++) {
			const element = elements.item(i)!
			const name = element.localName.toLowerCase()
			const inMetadata = metadata.has(element.parentNode)
			const isNamedView =
				element.parentNode === doc.documentElement &&
				element.namespaceURI === sodipodiNamespace &&
				name === 'namedview'
			const isNamedViewChild =
				namedViews.has(element.parentNode) &&
				((element.namespaceURI === sodipodiNamespace && name === 'guide') ||
					(element.namespaceURI === inkscapeNamespace && name === 'page'))
			if (
				(inMetadata
					? !metadataNamespaces.has(element.namespaceURI ?? '')
					: namedViews.has(element.parentNode)
						? !isNamedViewChild
						: element.namespaceURI !== svgNamespace && !isNamedView) ||
				['foreignobject', 'script', 'set', 'discard'].includes(name) ||
				name.startsWith('animate')
			)
				return false
			if (inMetadata || name === 'metadata') metadata.add(element)
			if (isNamedView) namedViews.add(element)
			if (isNamedViewChild && element.firstChild) return false
			for (let j = 0; j < element.attributes.length; j++) {
				const attr = element.attributes.item(j)!
				const name = attr.localName.toLowerCase()
				if (
					name.startsWith('on') ||
					(name === 'href' && !attr.value.startsWith('#')) ||
					(name === 'base' && attr.prefix === 'xml')
				)
					return false
			}
		}
		return true
	} catch {
		return false
	}
}

/**
 * Require both an allowlisted extension and matching magic bytes so a
 * renamed `.js` or HTML file cannot be served as an image.
 */
export function sniffPackageReadmeImageContentType(
	bytes: Uint8Array,
	path: string,
): PackageReadmeImageContentType | null {
	if (bytes.byteLength === 0 || bytes.byteLength > packageReadmeImageMaxBytes) {
		return null
	}
	const extension = extensionOfPath(path)
	switch (extension) {
		case 'png':
			return hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
				? 'image/png'
				: null
		case 'jpg':
		case 'jpeg':
			return hasPrefix(bytes, [0xff, 0xd8, 0xff]) ? 'image/jpeg' : null
		case 'webp':
			return bytes.byteLength >= 12 &&
				readAscii(bytes, 0, 4) === 'RIFF' &&
				readAscii(bytes, 8, 4) === 'WEBP'
				? 'image/webp'
				: null
		case 'gif':
			return hasPrefix(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
				hasPrefix(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
				? 'image/gif'
				: null
		case 'svg':
			return isSvgMarkup(bytes) ? 'image/svg+xml' : null
		default:
			return null
	}
}

async function readPackageReadmeAssetSnapshotBytes(input: {
	env: Env
	sourceId: string
	commit: string
	relativePath: string
}) {
	if (!input.env.BUNDLE_ARTIFACTS_KV) return null
	try {
		const published = await readPublishedSourceSnapshot({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit: input.commit,
		})
		const publishedFile = published?.files[input.relativePath]
		if (publishedFile != null) {
			return snapshotStringToBytes(publishedFile, input.relativePath)
		}
	} catch (error) {
		reportHandledError('read-package-readme-asset', error)
		return null
	}
	return null
}

/**
 * Published or pinned image bytes. Prefer the git blob so rasters stay
 * byte-accurate; fall back to the published source snapshot the way
 * `/raw/` does when that blob is missing.
 */
export async function loadPackageReadmeAssetBytes(input: {
	env: Env
	sourceId: string
	commit: string
	relativePath: string
}) {
	if (!input.commit) return null
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (source?.repo_id) {
		try {
			const bytes = await withDeadline(
				{
					label: 'artifacts.read_file_at_commit',
					timeoutMs: outboundTimeoutMs.git,
				},
				() =>
					readArtifactFileAtCommit({
						env: input.env,
						repoId: source.repo_id,
						commit: input.commit,
						filePath: input.relativePath,
					}),
			)
			if (bytes) return bytes
		} catch (error) {
			console.error(
				'package-readme-asset-load-failed',
				input.sourceId,
				input.relativePath,
				error,
			)
		}
	}
	return await readPackageReadmeAssetSnapshotBytes(input)
}

export function buildPackageReadmeAssetHeaders(input: {
	contentType: PackageReadmeImageContentType
	byteLength: number
	etag: string
	cacheControl: string
}) {
	const headers: Record<string, string> = {
		'Cache-Control': input.cacheControl,
		'Content-Length': String(input.byteLength),
		'Content-Type': input.contentType,
		'Cross-Origin-Resource-Policy': 'same-origin',
		ETag: input.etag,
		'X-Content-Type-Options': 'nosniff',
	}
	if (input.contentType === 'image/svg+xml') {
		headers['Content-Security-Policy'] =
			packageReadmeAssetSvgContentSecurityPolicy
		headers['Content-Type'] = 'image/svg+xml; charset=utf-8'
	}
	return headers
}
