import {
	buildRepoLargeFileMessage,
	maxRepoSourceFileBytes,
} from './large-file-policy.ts'
import { publishSourceSizeLimitBuildAdvice } from './isolated-runner-limit-message.ts'
import { isTypeDeclarationFilePath } from '#worker/package-runtime/static-kody-imports.ts'
import {
	formatBytes,
	formatHintList,
	type LargePathHint,
} from './publish-size-hints.ts'

/** Bounds on the materialized snapshot and the source root checks load into memory. */
export const externalPublishSnapshotMaxTotalBytes = 32 * 1024 * 1024
export const repoChecksSourceMaxFiles = 2_000
export const repoChecksSourceMaxTotalBytes = 15 * 1024 * 1024

// Ignored declarations are only diagnostic hints. Keep one path beyond
// the detail limit to signal a summary without staging the whole path list.
export const ignoredDeclarationDetailLimit = 256

export function noteIgnoredDeclaration(paths: Array<string>, path: string) {
	if (
		paths.length <= ignoredDeclarationDetailLimit &&
		isTypeDeclarationFilePath(path)
	)
		paths.push(path)
}

export function buildExternalPublishSnapshotTooLargeMessage(input: {
	totalBytes: number
	limitBytes: number
	fileCount: number
	largest?: Array<LargePathHint>
}) {
	const limitMiB = input.limitBytes / (1024 * 1024)
	const largest = input.largest?.length
		? ` The largest files in it: ${formatHintList(input.largest)}.`
		: ''
	return (
		`packagePublishExternalPush refused to materialize this package tip: ` +
		`the checked-out tree reached ${formatBytes(input.totalBytes)} (${input.totalBytes} bytes) after ${input.fileCount} file(s), ` +
		`over the ${limitMiB} MiB publish snapshot limit.${largest} List files publish does not need in \`.kodyignore\` ` +
		`next to package.json, then push and publish again. ` +
		publishSourceSizeLimitBuildAdvice
	)
}

/** Check the same budget from Git metadata before reading blobs and from check workspaces. */
export function publishSourceLimitMessage(input: {
	sourceRoot: string
	path: string
	fileBytes: number
	fileCount: number
	totalBytes: number
}) {
	const { sourceRoot, path, fileBytes, fileCount, totalBytes } = input
	let reason: string
	if (fileCount > repoChecksSourceMaxFiles) {
		reason = `source root "${sourceRoot || '/'}" contains at least ${fileCount} files, over the ${repoChecksSourceMaxFiles}-file publish check limit.`
	} else if (fileBytes > maxRepoSourceFileBytes) {
		reason = buildRepoLargeFileMessage({ path, byteLength: fileBytes })
	} else if (totalBytes > repoChecksSourceMaxTotalBytes) {
		reason = `source root "${sourceRoot || '/'}" reached ${totalBytes} bytes, over the ${repoChecksSourceMaxTotalBytes}-byte (${Math.round(repoChecksSourceMaxTotalBytes / (1024 * 1024))} MiB) publish check limit.`
	} else return null
	return `Repo checks aborted: ${reason} List files publish does not need in \`.kodyignore\` next to package.json. ${publishSourceSizeLimitBuildAdvice}`
}
