import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	bytesToSnapshotString,
	snapshotStringToBytes,
} from '#universal/package-file-media.ts'
import {
	buildExternalPublishSnapshotTooLargeMessage,
	externalPublishSnapshotMaxTotalBytes,
} from './external-publish-clone.ts'
import { createIsolatedArtifactRebuildRunner } from './isolated-artifact-rebuild.ts'
import { normalizeRepoWorkspacePath } from './manifest.ts'
import {
	isPackageCheckUploadId,
	packageCheckUploadKey,
} from './package-run-staging-keys.ts'
import {
	createPublishWorkTree,
	stagePublishWorkFiles,
	type PublishWorkTree,
} from './publish-work.ts'

export const packageCheckMaxFiles = 2_000

export {
	createPackageCheckUploadId,
	isPackageCheckUploadId,
	packageCheckUploadKey,
	packageRunResultKey,
} from './package-run-staging-keys.ts'

/** A tree the author must fix before any check can run. */
export class PackageCheckUploadError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PackageCheckUploadError'
	}
}

function normalizePackageCheckPath(path: string) {
	const key = normalizeRepoWorkspacePath(path).replace(/^(\.\/)+/, '')
	if (!key || key.split('/').includes('..')) {
		throw new PackageCheckUploadError(
			`File path ${JSON.stringify(path)} must be relative to the package root.`,
		)
	}
	return key
}

function decodeBinaryContent(path: string, base64: string) {
	const decoded = Result.try(() => atob(base64))
	if (Result.isFailure(decoded)) {
		throw new PackageCheckUploadError(
			`binary_contents[${JSON.stringify(path)}] is not valid base64.`,
		)
	}
	const binary = decoded.success
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes
}

function readStringRecord(value: unknown, field: string) {
	if (value === undefined) return {}
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new PackageCheckUploadError(
			`\`${field}\` must be an object of path to string.`,
		)
	}
	for (const [path, content] of Object.entries(value)) {
		if (typeof content !== 'string') {
			throw new PackageCheckUploadError(
				`\`${field}[${JSON.stringify(path)}]\` must be a string.`,
			)
		}
	}
	return value as Record<string, string>
}

function readManifestName(files: Record<string, string>): string | null {
	const content = files['package.json']
	if (typeof content !== 'string') return null
	const parsed = Result.getOrNull(
		Result.try(() => JSON.parse(content) as unknown),
	)
	if (parsed && typeof parsed === 'object' && 'name' in parsed) {
		const name = (parsed as { name?: unknown }).name
		return typeof name === 'string' && name.trim() ? name.trim() : null
	}
	return null
}

export type ParsedPackageCheckUpload = {
	tree: PublishWorkTree
	packageName: string | null
	manifestContent: string | null
	fileCount: number
	totalBytes: number
	/** Set when the tree is over the checked-out-tree cap a publish enforces. */
	tooLargeMessage: string | null
}

/**
 * The tree a git-push publish would clone, from an uploaded check body
 * (`{ files, binary_contents }`): paths normalized, binaries decoded into the
 * snapshot byte for byte, `.kodyignore` applied before anything is counted,
 * then the clone's caps.
 */
export function parsePackageCheckUpload(
	text: string,
): ParsedPackageCheckUpload {
	const parsed = Result.try(() => JSON.parse(text) as unknown)
	if (Result.isFailure(parsed)) {
		throw new PackageCheckUploadError('The uploaded check body is not JSON.')
	}
	const body = parsed.success
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		throw new PackageCheckUploadError(
			'The uploaded check body must be an object with `files`.',
		)
	}
	const record = body as Record<string, unknown>
	const textFiles = readStringRecord(record['files'], 'files')
	const binaryContents = readStringRecord(
		record['binary_contents'],
		'binary_contents',
	)
	if (Object.keys(textFiles).length === 0) {
		throw new PackageCheckUploadError('Provide at least package.json.')
	}
	if (
		Object.keys(textFiles).length + Object.keys(binaryContents).length >
		packageCheckMaxFiles
	) {
		throw new PackageCheckUploadError(
			`At most ${packageCheckMaxFiles} files (the publish check limit).`,
		)
	}
	const files: Record<string, string> = Object.create(null)
	for (const [path, content] of Object.entries(textFiles)) {
		files[normalizePackageCheckPath(path)] = content
	}
	for (const [rawPath, base64] of Object.entries(binaryContents)) {
		const path = normalizePackageCheckPath(rawPath)
		if (path in files) {
			throw new PackageCheckUploadError(
				`File path ${JSON.stringify(path)} is in both files and binary_contents.`,
			)
		}
		files[path] = bytesToSnapshotString(decodeBinaryContent(path, base64), path)
	}
	const tree = createPublishWorkTree({ files, sourceRoot: '' })
	let totalBytes = 0
	for (const [path, content] of Object.entries(tree.files)) {
		totalBytes += snapshotStringToBytes(content, path).byteLength
	}
	const fileCount = Object.keys(tree.files).length
	return {
		tree,
		packageName: readManifestName(files),
		manifestContent:
			typeof files['package.json'] === 'string' ? files['package.json'] : null,
		fileCount,
		totalBytes,
		tooLargeMessage:
			totalBytes > externalPublishSnapshotMaxTotalBytes
				? buildExternalPublishSnapshotTooLargeMessage({
						totalBytes,
						limitBytes: externalPublishSnapshotMaxTotalBytes,
						fileCount,
					})
				: null,
	}
}

export type PackageCheckPrepareRequest = {
	userId: OwnerId
	uploadId: string
}

export type PackageCheckPrepareResult =
	| { ok: false; message: string; packageName: string | null }
	| {
			ok: true
			packageName: string | null
			manifestContent: string | null
			fileCount: number
			totalBytes: number
			/** Staged for the shared publish work runner (checks). */
			stagingKey: string
			/** Staged for the artifact build check; null without rebuild bindings. */
			artifactStagingKey: string | null
	  }

/**
 * Body of the `RepoSession.runIsolatedPackageCheckPrepare` RPC: read the
 * uploaded body from R2 in this throwaway isolate, build the publish tree, and
 * stage it for the phases that follow. Only this isolate ever parses the body.
 */
const checkUploadIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

export const prepareStagedPackageCheckUpload = Effect.fn(
	'package-check-upload.prepareStagedPackageCheckUpload',
)(function* (input: {
	env: Env
	request: PackageCheckPrepareRequest
}): Effect.fn.Return<PackageCheckPrepareResult, unknown> {
	const { userId, uploadId } = input.request
	if (!isPackageCheckUploadId(uploadId)) {
		return { ok: false, message: 'upload_id is not valid.', packageName: null }
	}
	const object = yield* checkUploadIo('R2.get.packageCheckUpload', () =>
		input.env.REPO_SESSION_BLOBS.get(packageCheckUploadKey(userId, uploadId)),
	)
	if (!object) {
		return {
			ok: false,
			message:
				'The uploaded package tree expired or is missing; run the check again.',
			packageName: null,
		}
	}
	const parsedUpload = yield* Effect.result(
		Effect.gen(function* () {
			const text = yield* checkUploadIo('R2Object.text', () => object.text())
			return yield* Effect.try({
				try: () => parsePackageCheckUpload(text),
				catch: (error) => error,
			})
		}),
	)
	if (Result.isFailure(parsedUpload)) {
		const error = parsedUpload.failure
		if (error instanceof PackageCheckUploadError) {
			return { ok: false, message: error.message, packageName: null }
		}
		return yield* Effect.fail(error)
	}
	const parsed = parsedUpload.success
	if (parsed.tooLargeMessage) {
		return {
			ok: false,
			message: parsed.tooLargeMessage,
			packageName: parsed.packageName,
		}
	}
	const stagingKey = yield* stagePublishWorkFiles({
		kv: input.env.BUNDLE_ARTIFACTS_KV,
		userId,
		tree: parsed.tree,
	})
	const artifactRunner = createIsolatedArtifactRebuildRunner(input.env)
	const artifactStagingKey = artifactRunner
		? yield* legacy('artifactRunner.stage', () =>
				artifactRunner.stage({ userId, sourceFiles: parsed.tree.files }),
			)
		: null
	return {
		ok: true,
		packageName: parsed.packageName,
		manifestContent: parsed.manifestContent,
		fileCount: parsed.fileCount,
		totalBytes: parsed.totalBytes,
		stagingKey,
		artifactStagingKey,
	}
})
