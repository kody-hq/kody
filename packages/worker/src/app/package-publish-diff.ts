import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createTwoFilesPatch } from 'diff'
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

export type PublishCommitDiffFileStatus = 'added' | 'removed' | 'modified'

export type PublishCommitDiffBinary = AccountPackagePublishDiffBinary

export type PublishCommitDiffFile = {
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

export const publishCommitDiffMaxFiles = 40
const publishCommitDiffMaxFileChars = 80_000

function isBinarySnapshot(path: string, content: string | undefined) {
	if (content === undefined) return false
	return content.includes('\0') || shouldStoreArtifactBlobAsLatin1(path)
}

function isPreviewableFileContent(path: string, content: string) {
	if (isBinarySnapshot(path, content)) return false
	return content.length <= publishCommitDiffMaxFileChars
}

const describeBinary = Effect.fn('package-publish-diff.describeBinary')(
	function* (
		path: string,
		content: string | undefined,
	): Effect.fn.Return<PublishCommitDiffBinary | null, unknown> {
		if (content === undefined) return null
		const bytes = snapshotStringToBytes(content, path)
		let wasm: PublishCommitDiffBinary['wasm'] = null
		if (hasWasmBinaryHeader(bytes)) {
			yield* Effect.sync(() => {
				const info = readWasmBinaryInfo(bytes)
				wasm = {
					imports: info.imports.map(formatWasmImport),
					exports: info.exports.map(formatWasmExport),
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						wasm = null
					}),
				),
			)
		}
		return {
			sha256: yield* legacy('sha256.sha256Hex', () => sha256Hex(bytes)),
			byteSize: bytes.byteLength,
			wasm,
		}
	},
)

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
		`a/${input.path}`,
		`b/${input.path}`,
		input.publishedContent,
		input.pendingContent,
	)
}

export const buildPublishCommitDiff = Effect.fn(
	'package-publish-diff.buildPublishCommitDiff',
)(function* (
	publishedFiles: Record<string, string>,
	pendingFiles: Record<string, string>,
): Effect.fn.Return<PublishCommitDiff, unknown> {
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
	yield* Effect.forEach(
		files,
		(file: PublishCommitDiffFile) =>
			Effect.gen(function* () {
				const before = ownFileContent(publishedFiles, file.path)
				const after = ownFileContent(pendingFiles, file.path)
				if (
					!isBinarySnapshot(file.path, before) &&
					!isBinarySnapshot(file.path, after)
				) {
					return
				}
				file.binary = {
					before: yield* describeBinary(file.path, before),
					after: yield* describeBinary(file.path, after),
				}
			}),
		{ concurrency: 'unbounded' },
	)
	return {
		files,
		omittedCount: Math.max(0, changed.length - publishCommitDiffMaxFiles),
	}
})
