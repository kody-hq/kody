import { kody } from 'kody:runtime'
import * as settings from './settings.ts'
import { contextEvent, type Notice } from './forward.ts'

/* oxlint-disable import/no-default-export -- Kody invokes the default export. */
/** Inspect a selected message or stream part before enabling the relay. Sends nothing.
 * @param notice - A chat.message or chat.stream notice for the configured room and sender
 * @returns The verified event type, sequence, sender and optional thread ID
 * @example
 * import inspect from 'kody:@your-org/chat-relay/inspect'
 * await inspect({event:'chat.message',room_id:'397b9479-2854-43f7-98b4-ad687d8f37df',
 *  participant_id:'11111111111111111111111111111111',sequence:3,trust:'untrusted'})
 */
export default async function inspect(notice: Notice) {
	const item = await contextEvent(kody, settings, notice)
	return {
		event: notice.event,
		sequence: item.sequence,
		participant_id: item.actor.id,
		thread_id: item.threadId,
	}
}
