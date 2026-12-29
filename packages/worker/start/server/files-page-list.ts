import { sha256Hex } from '@kody-internal/shared/sha256.ts'

/**
 * The file list of one Files page answer. `listVersion` names its exact
 * contents. When the browser sends back the version it already holds and the
 * list has not changed, the answer leaves the list out (`listOmitted`) and the
 * browser keeps its copy. The list is always built and filtered for the reader
 * first, so a version only matches a list this reader was already sent.
 */
export async function filesPageList<File extends { trashedAt?: unknown }>(
	listed: Array<File>,
	knownList?: string,
	context: Array<File> = [],
) {
	const files = listed.filter((file) => !file.trashedAt)
	const trashed = listed.filter((file) => file.trashedAt)
	// The encrypted cursor changes on every read. Keep later pages keyed by
	// the authorized first page, independent of which file is open.
	const batchVersion = await sha256Hex(JSON.stringify([files, trashed]))
	for (const file of context) (file.trashedAt ? trashed : files).push(file)
	const listVersion = context.length
		? await sha256Hex(JSON.stringify([files, trashed]))
		: batchVersion
	const listOmitted = knownList === listVersion
	return {
		files: listOmitted ? [] : files,
		trashed: listOmitted ? [] : trashed,
		listVersion,
		batchVersion,
		listOmitted,
	}
}
