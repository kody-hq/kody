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
) {
	const files = listed.filter((file) => !file.trashedAt)
	const trashed = listed.filter((file) => file.trashedAt)
	const listVersion = await sha256Hex(JSON.stringify([files, trashed]))
	const listOmitted = knownList === listVersion
	return {
		files: listOmitted ? [] : files,
		trashed: listOmitted ? [] : trashed,
		listVersion,
		listOmitted,
	}
}
