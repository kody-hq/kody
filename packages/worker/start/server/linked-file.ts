import { isNotFound, isRedirect } from '@tanstack/react-router'

/** What the Files service says for a missing or unreadable file. */
const fileNotFoundError = 'File not found.'

/**
 * Reads the file a link names. A link outlives its file, so a file that is
 * gone is a state of the page, not a failure. Only a file the viewer can see
 * in Trash is named as trashed; a missing file and an unreadable one look the
 * same. Any other error still fails.
 */
export async function readLinkedFile<T>(
	fileId: string,
	read: () => Promise<T>,
	listTrash: () => Promise<ReadonlyArray<{ id: string; trashedAt?: unknown }>>,
): Promise<
	| { selected: T; unavailable?: undefined }
	| { selected: null; unavailable: 'trashed' | 'missing' }
> {
	try {
		return { selected: await read() }
	} catch (error) {
		if (isNotFound(error) || isRedirect(error) || error instanceof Response)
			throw error
		// The service reports a trashed file in more than one way, so the
		// viewer's own Trash decides.
		const trashed = await listTrash().then(
			(files) => files.some((file) => file.id === fileId && file.trashedAt),
			() => false,
		)
		if (trashed) return { selected: null, unavailable: 'trashed' }
		if (error instanceof Error && error.message === fileNotFoundError)
			return { selected: null, unavailable: 'missing' }
		throw error
	}
}
