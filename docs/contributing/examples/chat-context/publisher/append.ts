import { kody } from 'kody:runtime'
import { appendPart, type Part } from './source.ts'

import { roomId } from './settings.ts'

/* oxlint-disable import/no-default-export -- Kody invokes the default export. */
/** Append one approved part when a source has new bytes for this room.
 * @param input - stream_id and upload_id UUIDs, index, media_type, base64 content, final, and optional title on part zero
 * @returns Room ID, durable sequence, thread ID and verified sender
 * @example
 * import append from 'kody:@your-org/chat-source/append'
 * await append({ stream_id: crypto.randomUUID(), upload_id: crypto.randomUUID(), index: 0,
 *   content: btoa('Crew ready.\n'), media_type: 'text/plain', title: 'Briefing', final: true })
 */
export default async function append(input: Part) {
	return appendPart(kody, roomId, input)
}
