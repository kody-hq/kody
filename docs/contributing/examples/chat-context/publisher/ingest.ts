import append from './append.ts'

/* oxlint-disable import/no-default-export -- Kody invokes the default export. */
/** Accept a POST from a verified source when it has a new part.
 * @param input - Kody webhook envelope with the append input in request.json
 * @returns The acknowledged room, sequence, thread and sender
 * @example
 * import ingest from 'kody:@your-org/chat-source/ingest'
 * await ingest({webhook:{name:'ingest'}, request:{method:'POST',json:{stream_id:crypto.randomUUID(),
 *   upload_id:crypto.randomUUID(),index:0,media_type:'text/plain',content:btoa('Example'),final:true}}})
 */
export default async function ingest(input: {
	synthetic?: boolean
	webhook: { name: string }
	request: { method: string; json: Parameters<typeof append>[0] }
}) {
	if (input?.webhook?.name !== 'ingest' || input.request?.method !== 'POST')
		throw new Error('Expected a POST to the ingest webhook.')
	for (const key of Object.keys(input)) {
		if (!['webhook', 'request', 'synthetic'].includes(key))
			throw new Error(
				'Unknown key ' +
					key +
					'. Expected webhook, request and optional synthetic flag.',
			)
	}
	if (input.synthetic) return { synthetic: true, submitted: false }
	return append(input.request.json)
}
