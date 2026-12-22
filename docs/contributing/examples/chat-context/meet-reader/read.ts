import { credential } from 'kody:runtime'
import { readCaptions, type Input } from './captions.ts'

/* oxlint-disable import/no-default-export -- Kody invokes the default export. */
/** Read up to eight cues from a completed Google Meet transcript. This does not post them.
 * @param input - The full conference transcript resource name, a stable stream UUID and optional continuation
 * @returns A batch ready for chat-source/meet and the next input, or null at the end
 * @example
 * import read from 'kody:@your-org/meet-reader/read'
 * await read({ transcript:'conferenceRecords/abc/transcripts/def', stream_id:crypto.randomUUID() })
 */
export default async function read(input: Input) {
	const meet = await credential('meet')
	return readCaptions(input, async (url) => {
		if (!meet.fetch)
			throw new Error('Map the Google Meet OAuth connection first.')
		return meet.fetch(url, { method: 'GET', redirect: 'error' })
	})
}
