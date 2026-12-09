import { createTwoFilesPatch } from 'diff'
import { reviewFilename } from '#universal/review-filename.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	formatWasmExport,
	formatWasmImport,
	hasWasmBinaryHeader,
	readWasmBinaryInfo,
} from '@kody-internal/shared/wasm-binary.ts'
import type { AccountPackagePublishDiffBinary } from '#universal/loader-data.ts'
import {
	shouldStoreArtifactBlobAsLatin1,
	snapshotStringToBytes,
} from '#universal/package-file-media.ts'

type PublishCommitDiffFileStatus = 'added' | 'removed' | 'modified'

type PublishCommitDiffBinary = AccountPackagePublishDiffBinary

type PublishCommitDiffFile = {
	path: string
	status: PublishCommitDiffFileStatus
	patch: string | null
	/** Present when either side is binary: old and new hash, null if absent. */
	binary?: {
		before: PublishCommitDiffBinary | null
		after: PublishCommitDiffBinary | null
	}
}

export type PublishCommitDiff = {
	files: Array<PublishCommitDiffFile>
	omittedCount: number
}

const publishCommitDiffMaxFiles = 40
const publishCommitDiffMaxFileChars = 80_000

function isBinarySnapshot(path: string, content: string | undefined) {
	if (content === undefined) return false
	return content.includes('\0') || shouldStoreArtifactBlobAsLatin1(path)
}

function isPreviewableFileContent(path: string, content: string) {
	if (isBinarySnapshot(path, content)) return false
	return content.length <= publishCommitDiffMaxFileChars
}

async function describeBinary(
	path: string,
	content: string | undefined,
): Promise<PublishCommitDiffBinary | null> {
	if (content === undefined) return null
	const bytes = snapshotStringToBytes(content, path)
	let wasm: PublishCommitDiffBinary['wasm'] = null
	if (hasWasmBinaryHeader(bytes)) {
		try {
			const info = readWasmBinaryInfo(bytes)
			wasm = {
				imports: info.imports.map(formatWasmImport),
				exports: info.exports.map(formatWasmExport),
			}
		} catch {
			wasm = null
		}
	}
	return { sha256: await sha256Hex(bytes), byteSize: bytes.byteLength, wasm }
}

function comparePaths(left: string, right: string) {
	if (left < right) return -1
	if (left > right) return 1
	return 0
}

function ownFileContent(files: Record<string, string>, path: string) {
	return Object.hasOwn(files, path) ? files[path] : undefined
}

function buildFilePatch(input: {
	path: string
	publishedContent: string
	pendingContent: string
}) {
	if (
		!isPreviewableFileContent(input.path, input.publishedContent) ||
		!isPreviewableFileContent(input.path, input.pendingContent)
	) {
		return null
	}
	return createTwoFilesPatch(
		`a/${reviewFilename(input.path)}`,
		`b/${reviewFilename(input.path)}`,
		input.publishedContent,
		input.pendingContent,
	)
}

export async function buildPublishCommitDiff(
	publishedFiles: Record<string, string>,
	pendingFiles: Record<string, string>,
): Promise<PublishCommitDiff> {
	const paths = new Set([
		...Object.keys(publishedFiles),
		...Object.keys(pendingFiles),
	])
	const changed: Array<PublishCommitDiffFile> = []
	for (const path of [...paths].sort(comparePaths)) {
		const hasPublished = Object.hasOwn(publishedFiles, path)
		const hasPending = Object.hasOwn(pendingFiles, path)
		const publishedContent = ownFileContent(publishedFiles, path)
		const pendingContent = ownFileContent(pendingFiles, path)
		if (publishedContent === pendingContent) continue
		if (!hasPublished) {
			changed.push({
				path,
				status: 'added',
				patch: buildFilePatch({
					path,
					publishedContent: '',
					pendingContent: pendingContent ?? '',
				}),
			})
			continue
		}
		if (!hasPending) {
			changed.push({
				path,
				status: 'removed',
				patch: buildFilePatch({
					path,
					publishedContent: publishedContent ?? '',
					pendingContent: '',
				}),
			})
			continue
		}
		changed.push({
			path,
			status: 'modified',
			patch: buildFilePatch({
				path,
				publishedContent: publishedContent ?? '',
				pendingContent: pendingContent ?? '',
			}),
		})
	}
	const files = changed.slice(0, publishCommitDiffMaxFiles)
	await Promise.all(
		files.map(async (file) => {
			const before = ownFileContent(publishedFiles, file.path)
			const after = ownFileContent(pendingFiles, file.path)
			if (
				!isBinarySnapshot(file.path, before) &&
				!isBinarySnapshot(file.path, after)
			) {
				return
			}
			file.binary = {
				before: await describeBinary(file.path, before),
				after: await describeBinary(file.path, after),
			}
		}),
	)
	return {
		files,
		omittedCount: Math.max(0, changed.length - publishCommitDiffMaxFiles),
	}
}
