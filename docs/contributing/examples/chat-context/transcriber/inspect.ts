import { kody } from 'kody:runtime'
import * as settings from './settings.ts'
import { inspectRecording, type Notice } from './recording.ts'

/* oxlint-disable import/no-default-export -- Kody invokes the default export. */
/** Verify a completed recording in the configured room. Sends no audio.
 * @param notice - A chat.media notice with the last part index and sequence
 * @returns Approved source size, channel layout and number of files
 * @example
 * import inspect from 'kody:@your-org/chat-transcriber/inspect'
 * await inspect({event:'chat.media',room_id:'397b9479-2854-43f7-98b4-ad687d8f37df',
 *  participant_id:'11111111111111111111111111111111',sequence:16,thread_id:12,trust:'untrusted',
 *  media_type:'audio/wav',stream_id:'8d70d46b-2191-4a98-8f7a-74d964039b01',part_index:3,final:true,interrupted:false})
 */
export default async function inspect(notice: Notice) {
	const { files, bytes, layout } = await inspectRecording(
		kody,
		settings,
		notice,
	)
	return { files: files.length, bytes, layout }
}
