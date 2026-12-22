import { kody } from 'kody:runtime'
import { roomId } from './settings.ts'
import { meetLines, type MeetInput } from './meet-lines.ts'

/* oxlint-disable import/no-default-export -- Kody invokes the default export. */
/** Import authorized Google Meet transcript entries. No audio or speech service needed.
 * @param input - Ordered entries with a common start time, stream UUID and consecutive index
 * @returns The last Chat cursor, discussion ID and next_index for the next batch
 * @example
 * import meet from 'kody:@your-org/chat-source/meet'
 * await meet({stream_id:crypto.randomUUID(),index:0,final:true,origin:'2026-01-01T08:00:00Z',
 *  entries:[{startTime:'2026-01-01T08:00:01Z',endTime:'2026-01-01T08:00:04Z',text:'Test the lamp.'}]})
 */
export default async function meet(input: MeetInput) {
	const cues = meetLines(input)
	let index = input.index
	for (let offset = 0; offset < cues.length; offset += 8) {
		const last = offset + 8 >= cues.length
		const { event } = await kody.chatStream({
			room_id: roomId,
			stream_id: input.stream_id,
			index,
			...(index === 0 && {
				title: 'Google Meet transcript',
				source_stream_id: input.source_stream_id,
			}),
			final: last && input.final,
			cues: cues.slice(offset, offset + 8),
		})
		index++
		if (last)
			return {
				room_id: roomId,
				sequence: event.sequence,
				thread_id: event.threadId,
				participant_id: event.actor.id,
				next_index: index,
			}
	}
	throw new Error('Expected at least one Meet caption.')
}
